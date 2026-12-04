import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { compareVersions, joinPieces, pickValue, type Pick, type Piece } from "../../shared/diff";
import type { OpenReview } from "../hooks/useReviews";
import type { NoteVersion } from "../lib/reviewsApi";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { MOD_KEY } from "../lib/platform";
import { Icon } from "./Icon";

interface MergeReviewDialogProps {
  review: OpenReview;
  busy: boolean;
  onAccept: () => void;
  onConfirm: (version: NoteVersion) => void;
  onLater: () => void;
}

const sameTags = (a: string[], b: string[]) => a.join("\n") === b.join("\n");
const PICKS: { pick: Pick; label: string }[] = [
  { pick: "mine", label: "Mine" },
  { pick: "theirs", label: "Theirs" },
  { pick: "both", label: "Both" },
];

// The merge review: this peer's text against the incoming one, word by word. Text the incoming
// version takes out is red, text it adds is green; each change starts on the side that made it,
// and can be switched, or the result typed by hand.
export function MergeReviewDialog({ review, busy, onAccept, onConfirm, onLater }: MergeReviewDialogProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  useFocusTrap(ref, true, onLater);
  const { base, mine, theirs, item, round, proposal } = review;

  const initial = useMemo(() => compareVersions(base?.content ?? null, mine.content, theirs.content), [base, mine, theirs]);
  const [pieces, setPieces] = useState<Piece[]>(initial);
  const [title, setTitle] = useState(() => pickValue(base?.title ?? null, mine.title, theirs.title));
  const [tags] = useState(() => pickValue(base?.tags ?? null, mine.tags, theirs.tags, sameTags));
  const [language] = useState(() => pickValue(base?.language ?? null, mine.language, theirs.language));
  // Typed by hand: the picks no longer apply.
  const [edited, setEdited] = useState<string | null>(null);

  const changes = pieces.filter((piece) => piece.kind === "change");
  const both = changes.filter((piece) => piece.changedBy === "both").length;
  const content = edited ?? joinPieces(pieces);
  const merged: NoteVersion = { title, content, tags, language };
  // Exactly the incoming version: confirming it is accepting it.
  const isTheirs =
    title === theirs.title && content === theirs.content && sameTags(tags, theirs.tags) && language === theirs.language;

  const setPick = (index: number, pick: Pick) =>
    setPieces((current) => current.map((piece, i) => (i === index && piece.kind === "change" ? { ...piece, pick } : piece)));

  const confirm = () => {
    if (busy) return;
    if (isTheirs) onAccept();
    else onConfirm(merged);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      confirm();
    }
  };

  return (
    <div className="dialog-layer">
      <div className="scrim" aria-hidden="true" onClick={onLater} />
      <div
        ref={ref}
        className="dialog merge-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="merge-title"
        aria-describedby="merge-intro"
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="dialog-header">
          <h2 id="merge-title" className="dialog-title">
            Incoming changes to “{mine.title.trim() || theirs.title.trim() || "Untitled"}”
          </h2>
          <button type="button" className="icon-btn" aria-label="Later (Esc)" title="Later (Esc)" onClick={onLater}>
            <Icon name="close" />
          </button>
        </header>
        <div className="dialog-body">
          <p id="merge-intro" className="dialog-intro merge-intro">
            {proposal ? `A merge from ${item.from}` : `Changed ${item.from === "elsewhere" ? "elsewhere" : `on ${item.from}`}`}
            {round ? ` · round ${round}` : ""}. {changes.length === 0 ? "The text is the same on both sides." : null}
            {changes.length > 0 &&
              `${changes.length} ${changes.length === 1 ? "change" : "changes"}${both > 0 ? `, ${both} made on both sides` : ""}.`}
          </p>

          {mine.title !== theirs.title ? (
            <div className="merge-field" role="group" aria-label="Title">
              <span className="merge-field-label">Title</span>
              <button type="button" className={`merge-pick${title === mine.title ? " merge-pick-on" : ""}`} aria-pressed={title === mine.title} onClick={() => setTitle(mine.title)}>
                Mine: {mine.title || "Untitled"}
              </button>
              <button type="button" className={`merge-pick${title === theirs.title ? " merge-pick-on" : ""}`} aria-pressed={title === theirs.title} onClick={() => setTitle(theirs.title)}>
                Theirs: {theirs.title || "Untitled"}
              </button>
            </div>
          ) : null}

          <div className="merge-legend" aria-hidden="true">
            <span className="merge-mine">taken out</span> <span className="merge-theirs">added</span> by the incoming version
          </div>

          {edited === null ? (
            <div className="merge-text" aria-label="Merged text">
              {pieces.map((piece, index) =>
                piece.kind === "same" ? (
                  <span key={index}>{piece.text}</span>
                ) : (
                  <span key={index} className={`merge-change merge-by-${piece.changedBy}`}>
                    {piece.mine && <del className={`merge-mine${piece.pick === "theirs" ? " merge-dropped" : ""}`}>{piece.mine}</del>}
                    {piece.theirs && <ins className={`merge-theirs${piece.pick === "mine" ? " merge-dropped" : ""}`}>{piece.theirs}</ins>}
                    <span className="merge-picks" role="group" aria-label={`Change ${changes.indexOf(piece) + 1}`}>
                      {PICKS.filter(({ pick }) => pick !== "both" || (piece.mine && piece.theirs)).map(({ pick, label }) => (
                        <button
                          key={pick}
                          type="button"
                          className={`merge-pick${piece.pick === pick ? " merge-pick-on" : ""}`}
                          aria-pressed={piece.pick === pick}
                          onClick={() => setPick(index, pick)}
                        >
                          {label}
                        </button>
                      ))}
                    </span>
                  </span>
                ),
              )}
            </div>
          ) : (
            <textarea
              className="merge-edit"
              aria-label="Merged text"
              value={edited}
              onChange={(event) => setEdited(event.target.value)}
            />
          )}
          <div className="merge-edit-toggle">
            {edited === null ? (
              <button type="button" className="ghost-btn" onClick={() => setEdited(joinPieces(pieces))}>
                Edit the result
              </button>
            ) : (
              <button type="button" className="ghost-btn" onClick={() => setEdited(null)}>
                Back to the changes (drops what you typed)
              </button>
            )}
          </div>

          <footer className="dialog-footer">
            <span className="dialog-status">{MOD_KEY}+Enter confirms · Esc decides later</span>
            <button type="button" className="pill-btn" onClick={onLater} disabled={busy}>
              Later
            </button>
            {/* When the result is the incoming version, the main button accepts it already. */}
            {!isTheirs && (
              <button type="button" className="pill-btn" onClick={onAccept} disabled={busy}>
                {proposal ? "Accept theirs as is" : "Take theirs"}
              </button>
            )}
            <button type="button" className="pill-btn primary" onClick={confirm} disabled={busy} data-autofocus>
              {busy ? "Saving…" : isTheirs ? (proposal ? "Accept as is" : "Take theirs") : "Confirm merge"}
            </button>
          </footer>
        </div>
      </div>
    </div>
  );
}
