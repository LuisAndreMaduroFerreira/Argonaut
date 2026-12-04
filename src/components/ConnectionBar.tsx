import { useEffect, useState } from "react";
import { onConnection } from "../lib/liveUpdates";
import { useSession } from "../hooks/useSession";

interface ConnectionBarProps {
  // Notes edited here that the database doesn't have yet.
  unsaved: number;
  onSaveAll: () => Promise<void>;
}

const notes = (count: number) => `${count} note${count === 1 ? "" : "s"}`;

// A bar above the tabs while the Windows PC can't be reached: edits stay on this device, and
// saving waits. Once it's back, the bar offers to save everything kept meanwhile, then goes.
export function ConnectionBar({ unsaved, onSaveAll }: ConnectionBarProps) {
  const session = useSession();
  const [online, setOnline] = useState(!session.offline);
  // Only after an outage: unsaved notes while simply typing are normal, and need no bar.
  const [hadOutage, setHadOutage] = useState(session.offline);
  const [saving, setSaving] = useState(false);

  useEffect(
    () =>
      onConnection((connected) => {
        setOnline(connected);
        if (!connected) setHadOutage(true);
      }),
    [],
  );

  useEffect(() => {
    if (online && unsaved === 0) setHadOutage(false);
  }, [online, unsaved]);

  if (!online) {
    return (
      <div className="connection-bar connection-bar-offline" role="status">
        <span className="connection-bar-text">
          The Windows PC can't be reached. What you write stays on this device
          {unsaved > 0 ? ` (${notes(unsaved)} so far)` : ""}; save again once it's back.
        </span>
      </div>
    );
  }
  if (!hadOutage || unsaved === 0) return null;
  return (
    <div className="connection-bar" role="status">
      <span className="connection-bar-text">
        The Windows PC is back. {notes(unsaved)} edited here {unsaved === 1 ? "isn't" : "aren't"} saved yet.
      </span>
      <button
        type="button"
        className="pill-btn primary"
        disabled={saving}
        onClick={() => {
          setSaving(true);
          void onSaveAll().finally(() => setSaving(false));
        }}
      >
        {saving ? "Saving…" : "Save all"}
      </button>
    </div>
  );
}
