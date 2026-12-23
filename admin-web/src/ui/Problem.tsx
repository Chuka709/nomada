export function Problem({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div className="nm-empty" role="alert">
      <p>{text}</p>
      {onRetry && (
        <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={onRetry}>
          Дахин оролдох
        </button>
      )}
    </div>
  );
}
