// Мөр, тайлбарыг л ялгаж өнгөлнө: гурван хэлний жишээнд хангалттай, сан ачаалахгүй.
const PARTS = /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|(?<=^|\s)(?:#|\/\/).*$)/m;

export function Code({ code }: { code: string }) {
  const parts = code.split(new RegExp(PARTS, 'gm'));
  return (
    <pre className="dv-code" tabIndex={0}>
      <code>
        {parts.map((p, i) => {
          if (i % 2 === 0) return p;
          const note = p.startsWith('#') || p.startsWith('//');
          // JSON-ы түлхүүр утгаасаа ялгарна.
          const key = !note && /^\s*:/.test(parts[i + 1] ?? '');
          return (
            <span key={i} className={note ? 'is-note' : key ? 'is-key' : 'is-text'}>
              {p}
            </span>
          );
        })}
      </code>
    </pre>
  );
}
