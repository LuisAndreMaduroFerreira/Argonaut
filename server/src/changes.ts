import type { Request, Response } from "express";
import pg from "pg";

// Live updates. The database announces each change on argonaut_changes, naming the table
// (migration 0004); one connection here listens, and every open window holds a stream of
// server-sent events at GET /api/events, receiving { "table": … } for each change. A window
// on another machine sees an edit within about a second.
//
// The listening connection opens with the first window and closes after the last one, and
// reconnects by itself if the database restarts. Windows that lost the stream reconnect too
// (EventSource does that), and then reload everything, since they may have missed changes.

const CHANNEL = "argonaut_changes";
const HEARTBEAT_MS = 25_000;
const RECONNECT_MS = 2_000;

type Listener = (table: string) => void;

export function createChangeFeed(connect: () => pg.Client = () => new pg.Client()) {
  const listeners = new Set<Listener>();
  // Every stream a window holds open, so shutting down can end them instead of waiting on them.
  const streams = new Set<Response>();
  let client: pg.Client | null = null;
  let retry: NodeJS.Timeout | null = null;
  // Settles once LISTEN is in place: true, or false if the database couldn't be reached.
  let ready: Promise<boolean> = Promise.resolve(false);

  const open = () => {
    if (client || listeners.size === 0) return;
    const connection = connect();
    client = connection;
    const lost = () => {
      if (client !== connection) return;
      client = null;
      connection.end().catch(() => undefined);
      if (listeners.size > 0 && !retry) {
        retry = setTimeout(() => {
          retry = null;
          open();
        }, RECONNECT_MS);
        retry.unref();
      }
    };
    connection.on("error", lost);
    connection.on("end", lost);
    connection.on("notification", (message) => {
      if (message.channel !== CHANNEL || !message.payload) return;
      for (const listener of listeners) listener(message.payload);
    });
    ready = connection
      .connect()
      .then(() => connection.query(`LISTEN ${CHANNEL}`))
      .then(
        () => true,
        () => {
          lost();
          return false;
        },
      );
  };

  const close = () => {
    if (retry) clearTimeout(retry);
    retry = null;
    const connection = client;
    client = null;
    connection?.end().catch(() => undefined);
  };

  return {
    // On shutdown: windows reconnect by themselves once the API is back, and reload.
    closeStreams(): void {
      for (const res of streams) res.end();
      streams.clear();
      close();
    },

    subscribe(listener: Listener): () => void {
      listeners.add(listener);
      open();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) close();
      };
    },

    // GET /api/events: the stream one window holds open. It opens only once the database is
    // being listened to, so a window that reloads when its stream opens can't miss a change
    // made in between. If the database can't be reached, the window is told to try again.
    async stream(req: Request, res: Response): Promise<void> {
      const pending: string[] = [];
      let live = false;
      const unsubscribe = this.subscribe((table) => {
        const event = `data: ${JSON.stringify({ table })}\n\n`;
        if (live) res.write(event);
        else pending.push(event);
      });
      let closed = false;
      // Keeps proxies from closing a quiet stream; only sent once the stream has begun.
      const heartbeat = setInterval(() => {
        if (live) res.write(": ping\n\n");
      }, HEARTBEAT_MS);
      heartbeat.unref();
      streams.add(res);
      // Once only: on a refused stream it runs at once, and the socket may stay open after
      // the 503 (keep-alive), so waiting for "close" would keep the listener subscribed.
      const finish = () => {
        if (closed) return;
        closed = true;
        streams.delete(res);
        clearInterval(heartbeat);
        unsubscribe();
      };
      req.on("close", finish);
      const listening = await ready;
      if (closed) return;
      if (!listening) {
        finish();
        res.status(503).json({ error: "Live updates aren't available right now" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
        // Proxies (Tailscale Serve among them) must pass events on at once, not in batches.
        "X-Accel-Buffering": "no",
      });
      res.write(`retry: ${RECONNECT_MS}\n: connected\n\n${pending.join("")}`);
      live = true;
    },
  };
}
