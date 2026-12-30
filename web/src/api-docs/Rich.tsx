import Link from 'next/link';

const TOKEN = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/;

/** `код`, **тод**, [холбоос](/зам) агуулсан нэг өгүүлбэр. */
export function Rich({ text }: { text: string }) {
  return text.split(TOKEN).map((p, i) => {
    if (p.startsWith('`')) return <code key={i}>{p.slice(1, -1)}</code>;
    if (p.startsWith('**')) return <b key={i}>{p.slice(2, -2)}</b>;
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(p);
    if (link) {
      const [, label, href = ''] = link;
      // Тохиргоо нэвтрэлт шаардана: нэвтрэх хуудас өөр хаягт тул бүрэн ачаална.
      if (!href.startsWith('/developers')) {
        return (
          <a key={i} href={href}>
            {label}
          </a>
        );
      }
      return (
        <Link key={i} href={href} prefetch={false}>
          {label}
        </Link>
      );
    }
    return p;
  });
}
export const Paragraphs = ({ text }: { text: string }) =>
  text.split('\n\n').map((p, i) => (
    <p key={i}>
      <Rich text={p} />
    </p>
  ));
