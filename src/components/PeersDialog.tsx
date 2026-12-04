import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { errorMessage } from "../lib/api";
import { fetchPeers, forgetPeer, joinPeer, renameThisPeer, startPairing, type PeersState } from "../lib/reviewsApi";
import { Icon } from "./Icon";

interface PeersDialogProps {
  open: boolean;
  onClose: () => void;
}

// Shown again this often while the dialog is open, so a pairing done from the other PC appears.
const REFRESH_MS = 3000;

function seen(at: string | null): string {
  if (!at) return "never connected";
  const minutes = Math.round((Date.now() - Date.parse(at)) / 60_000);
  if (minutes < 1) return "connected just now";
  if (minutes < 60) return `last seen ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `last seen ${hours} h ago` : `last seen ${Math.round(hours / 24)} days ago`;
}

// Settings › Peers: the other installations this one shares notes with. Pairing is a one-time
// code shown on one PC and typed on the other; after that they know each other's certificate
// and talk only to each other.
export function PeersDialog({ open, onClose }: PeersDialogProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  useFocusTrap(ref, open, onClose);
  const [state, setState] = useState<PeersState | null>(null);
  const [problem, setProblem] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [address, setAddress] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [forgetting, setForgetting] = useState<string | null>(null);

  const refresh = useCallback(() => {
    fetchPeers()
      .then(setState)
      .catch((cause: unknown) => setProblem(errorMessage(cause)));
  }, []);

  useEffect(() => {
    if (!open) return;
    refresh();
    const timer = window.setInterval(refresh, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [open, refresh]);

  if (!open) return null;

  const run = async (work: () => Promise<PeersState | void>) => {
    setBusy(true);
    setProblem("");
    try {
      const next = await work();
      if (next) setState(next);
    } catch (cause) {
      setProblem(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const self = state?.peers.find((peer) => peer.self);
  const others = state?.peers.filter((peer) => !peer.self && !peer.forgotten) ?? [];

  const saveName = (event: FormEvent) => {
    event.preventDefault();
    if (name === null) return;
    void run(async () => {
      const next = await renameThisPeer(name);
      setName(null);
      return next;
    });
  };

  const join = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const next = await joinPeer(address.trim(), joinCode.trim());
      setAddress("");
      setJoinCode("");
      return next;
    });
  };

  return (
    <div className="dialog-layer">
      <div className="scrim" aria-hidden="true" onClick={onClose} />
      <div ref={ref} className="dialog peers-dialog" role="dialog" aria-modal="true" aria-labelledby="peers-title" tabIndex={-1}>
        <header className="dialog-header">
          <h2 id="peers-title" className="dialog-title">
            Peers
          </h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <div className="dialog-body">
          <p className="dialog-intro">
            Other Argonaut installations that share notes, folders, papers and kept spellings with this one. Tests and
            tasks stay on each PC.
          </p>

          {state && !state.connector && (
            <p className="peers-warning">The peer connector is off here (SYNC_PORT is 0), so no peer can reach this PC.</p>
          )}

          <section className="peers-section" aria-labelledby="peers-self">
            <h3 id="peers-self" className="peers-heading">
              This PC
            </h3>
            <form className="peers-row" onSubmit={saveName}>
              <label className="field peers-grow">
                <span>Name other peers see</span>
                <input value={name ?? self?.name ?? ""} onChange={(event) => setName(event.target.value)} maxLength={60} />
              </label>
              {name !== null && name !== self?.name && (
                <button type="submit" className="pill-btn" disabled={busy}>
                  Rename
                </button>
              )}
            </form>
            <p className="peers-meta">
              {state?.address ? (
                <>
                  Reached at <code>{state.address}</code>
                </>
              ) : (
                "No address set: add SYNC_ADDRESS to .env so peers can reach this PC."
              )}
            </p>
          </section>

          <section className="peers-section" aria-labelledby="peers-list">
            <h3 id="peers-list" className="peers-heading">
              Paired
            </h3>
            {others.length === 0 ? (
              <p className="peers-meta">None yet.</p>
            ) : (
              <ul className="peers-list">
                {others.map((peer) => (
                  <li key={peer.id} className="peers-peer">
                    <div className="peers-grow">
                      <div className="peers-name">{peer.name}</div>
                      <div className="peers-meta">
                        {peer.address ?? "no address"} · {seen(peer.lastSeenAt)}
                      </div>
                      {peer.problem && <div className="peers-problem">{peer.problem}</div>}
                    </div>
                    {forgetting === peer.id ? (
                      <>
                        <button
                          type="button"
                          className="ghost-btn danger"
                          disabled={busy}
                          onClick={() => void run(() => forgetPeer(peer.id)).then(() => setForgetting(null))}
                        >
                          Forget {peer.name}
                        </button>
                        <button type="button" className="ghost-btn" onClick={() => setForgetting(null)}>
                          Keep
                        </button>
                      </>
                    ) : (
                      <button type="button" className="ghost-btn" onClick={() => setForgetting(peer.id)}>
                        Forget…
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="peers-section" aria-labelledby="peers-pair">
            <h3 id="peers-pair" className="peers-heading">
              Pair another PC
            </h3>
            <p className="peers-meta">Show a code here and type it on the other PC, with this PC's address. Or the other way round.</p>
            <div className="peers-row">
              <button
                type="button"
                className="pill-btn"
                disabled={busy || !state?.connector}
                onClick={() => void run(async () => setCode(await startPairing()))}
              >
                Show a code
              </button>
              {code && Date.parse(code.expiresAt) > Date.now() && (
                <span className="peers-code" aria-label="Pairing code">
                  {code.code}
                </span>
              )}
            </div>
            {code && <p className="peers-meta">Works once, for 10 minutes.</p>}
            <form className="peers-row" onSubmit={join}>
              <label className="field peers-grow">
                <span>Other PC's address</span>
                <input value={address} onChange={(event) => setAddress(event.target.value)} placeholder="192.168.1.20:8795" />
              </label>
              <label className="field">
                <span>Its code</span>
                <input value={joinCode} onChange={(event) => setJoinCode(event.target.value)} placeholder="XXXX-XXXX-XXXX" />
              </label>
              <button type="submit" className="pill-btn primary" disabled={busy || !address.trim() || !joinCode.trim()}>
                Pair
              </button>
            </form>
          </section>

          {problem && (
            <p className="peers-problem" role="alert">
              {problem}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
