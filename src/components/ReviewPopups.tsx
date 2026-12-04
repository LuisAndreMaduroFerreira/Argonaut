import type { ReviewItem } from "../hooks/useReviews";

interface ReviewPopupsProps {
  items: ReviewItem[];
  onReview: (item: ReviewItem) => void;
}

// One pop-up per note with incoming changes to review, in the app's pop-up stack. It stays until
// the review is settled; "Later" in the dialog leaves it here.
export function ReviewPopups({ items, onReview }: ReviewPopupsProps) {
  if (items.length === 0) return null;
  return (
    <div className="toast-list" aria-live="polite">
      {items.map((item) => (
        <div key={item.noteId} className="toast toast-review" role="status">
          <div className="toast-kicker">Incoming changes</div>
          <div className="toast-title">“{item.title.trim() || "Untitled"}”</div>
          <div className="toast-meta">{item.from === "elsewhere" ? "Changed elsewhere while open here" : `From ${item.from}`}</div>
          <div className="save-alert-actions">
            <button type="button" className="pill-btn primary" onClick={() => onReview(item)}>
              Review
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
