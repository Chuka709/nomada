import { blocks } from './announcement-text';

export function AnnouncementBody({ text }: { text: string }) {
  return (
    <div className="nm-prose">
      {blocks(text).map((b, i) =>
        b.type === 'p' ? (
          <p key={i}>{b.text}</p>
        ) : (
          <ul key={i}>
            {b.items.map((t, j) => (
              <li key={j}>{t}</li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}
