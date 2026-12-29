/** Манай ажилтны бичсэн тайлбар (`src/note.ts`). Систем бүхэлдээ унасан ч бичигдэнэ. */
export interface Note {
  id: number;
  title: string;
  opened: number;
  closed: number | null;
  updates: { at: number; text: string }[];
}

const USAGE = `Төлөвийн хуудсанд тайлбар бичих:
  pnpm note list
  pnpm note open "Гарчиг" "Юу болсон, хэзээ засагдах"
  pnpm note add <дугаар> "Нэмэлт мэдээ"
  pnpm note close <дугаар> ["Юу засав"]`;

/** Командыг гүйцэтгэж, хэвлэх мөрийг буцаана. Буруу бол алдаа шиднэ. */
export function runNote(notes: Note[], args: string[], now: number): string {
  const [verb, ...rest] = args.map((a) => a.trim());
  const text = (v: string | undefined, name: string, max: number): string => {
    if (!v) throw new Error(`${name} хоосон\n\n${USAGE}`);
    if (v.length > max) throw new Error(`${name} ${max} тэмдэгтээс урт`);
    return v;
  };
  const find = (): Note => {
    const n = notes.find((x) => String(x.id) === rest[0]);
    if (!n) throw new Error(`${rest[0] ?? '?'} дугаартай тайлбар алга`);
    if (n.closed !== null) throw new Error(`${n.id} дугаартай тайлбар хаагдсан`);
    return n;
  };
  switch (verb) {
    case 'list':
      return notes.length === 0
        ? 'Тайлбар алга'
        : notes.map((n) => `${n.id}  ${n.closed === null ? 'НЭЭЛТТЭЙ' : 'хаагдсан'}  ${new Date(n.opened).toISOString()}  ${n.title}`).join('\n');
    case 'open': {
      const title = text(rest[0], 'Гарчиг', 120);
      const body = text(rest[1], 'Тайлбар', 1_000);
      const id = Math.max(0, ...notes.map((n) => n.id)) + 1;
      notes.push({ id, title, opened: now, closed: null, updates: [{ at: now, text: body }] });
      return `${id} дугаартай тайлбар нийтлэгдлээ`;
    }
    case 'add': {
      const n = find();
      n.updates.push({ at: now, text: text(rest[1], 'Тайлбар', 1_000) });
      return `${n.id} дугаартай тайлбар шинэчлэгдлээ`;
    }
    case 'close': {
      const n = find();
      if (rest[1]) n.updates.push({ at: now, text: text(rest[1], 'Тайлбар', 1_000) });
      n.closed = now;
      return `${n.id} дугаартай тайлбар хаагдлаа`;
    }
    default:
      throw new Error(USAGE);
  }
}
