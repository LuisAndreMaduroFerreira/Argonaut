import { API_BASE_URL } from "./api";

// Live updates: one stream per window from GET /api/events, carrying { table } for every
// change made anywhere (this window, another window, the other machine). Parts of the app
// subscribe to the tables they show and reload when one changes. A burst of changes to the
// same tables makes one reload, not many.
//
// Whenever the stream (re)opens, every subscriber reloads once: the window may have missed
// changes while it was connecting or while the connection was down.

type Reload = () => void;

interface Subscriber {
  tables: ReadonlySet<string>;
  reload: Reload;
  timer: number | null;
}

const BURST_MS = 250;
const subscribers = new Set<Subscriber>();
let source: EventSource | null = null;

function schedule(subscriber: Subscriber) {
  if (subscriber.timer !== null) return;
  subscriber.timer = window.setTimeout(() => {
    subscriber.timer = null;
    if (subscribers.has(subscriber)) subscriber.reload();
  }, BURST_MS);
}

// Whether the stream is connected: the browser version's sign that the Windows PC is there.
type ConnectionListener = (online: boolean) => void;
const connectionListeners = new Set<ConnectionListener>();
let online = true;

function setOnline(next: boolean) {
  if (next === online) return;
  online = next;
  connectionListeners.forEach((listener) => listener(next));
}

export function onConnection(listener: ConnectionListener): () => void {
  connectionListeners.add(listener);
  listener(online);
  return () => connectionListeners.delete(listener);
}

function connect() {
  if (source || typeof EventSource === "undefined") return;
  // The app is served by the API itself, so the stream carries the access-key cookie like
  // every other request.
  source = new EventSource(`${API_BASE_URL}/api/events`);
  source.addEventListener("open", () => {
    setOnline(true);
    subscribers.forEach(schedule);
  });
  source.addEventListener("error", () => {
    if (source?.readyState !== EventSource.OPEN) setOnline(false);
  });
  source.addEventListener("message", (event: MessageEvent<string>) => {
    let table: unknown;
    try {
      table = (JSON.parse(event.data) as { table?: unknown }).table;
    } catch {
      return;
    }
    if (typeof table !== "string") return;
    subscribers.forEach((subscriber) => {
      if (subscriber.tables.has(table)) schedule(subscriber);
    });
  });
  // EventSource reconnects by itself after an error; "open" then reloads everything.
}

// Calls reload when any of the tables changes. Answers the function that stops it.
export function onChange(tables: readonly string[], reload: Reload): () => void {
  const subscriber: Subscriber = { tables: new Set(tables), reload, timer: null };
  subscribers.add(subscriber);
  connect();
  return () => {
    subscribers.delete(subscriber);
    if (subscriber.timer !== null) window.clearTimeout(subscriber.timer);
    if (subscribers.size === 0) {
      source?.close();
      source = null;
    }
  };
}

// The tables behind each part of the app.
export const TABLES = {
  notes: ["notes"],
  groups: ["note_groups"],
  tests: ["tests", "test_folders", "test_attempts"],
  papers: ["papers", "paper_folders"],
  // The board also shows each imported batch's mission, ticked by passing its tests.
  missions: ["tasks", "subtasks", "task_completions", "subtask_completions", "tests", "test_attempts"],
} as const;
