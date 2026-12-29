import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { emptyHistory, type History } from './history.ts';
import type { Note } from './notes.ts';

const missing = (err: unknown): boolean => err instanceof Error && 'code' in err && err.code === 'ENOENT';

async function read(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    if (missing(err)) return null;
    throw err;
  }
}

/** Бичиж дуусаад нэрийг нь солино: дундуур унтарсан ч хуучин файл бүтэн үлдэнэ. */
async function write(dir: string, name: string, data: unknown): Promise<void> {
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `${name}.${process.pid}.tmp`);
  await writeFile(tmp, JSON.stringify(data));
  await rename(tmp, join(dir, name));
}

const HISTORY = 'history.json';
const NOTES = 'notes.json';

/** Эвдэрсэн файлыг хажуу тийш тавиад шинээр эхэлнэ: хуудас түүхгүй ч ажиллах ёстой. */
export async function loadHistory(dir: string, warn: (text: string) => void): Promise<History> {
  const path = join(dir, HISTORY);
  try {
    const h = (await read(path)) as Partial<History> | null;
    if (h === null) return emptyHistory();
    if (h.version !== 1 || !Array.isArray(h.outages)) throw new Error('хувилбар таарсангүй');
    return { ...emptyHistory(), ...h };
  } catch (err) {
    const aside = `${path}.${Date.now()}.bad`;
    warn(`${path} уншигдсангүй (${String(err)}); ${aside} болгов`);
    await rename(path, aside);
    return emptyHistory();
  }
}
export const saveHistory = (dir: string, h: History): Promise<void> => write(dir, HISTORY, h);

const isNote = (v: unknown): v is Note => {
  if (typeof v !== 'object' || v === null) return false;
  const n = v as Partial<Record<keyof Note, unknown>>;
  return (
    typeof n.id === 'number' &&
    typeof n.title === 'string' &&
    typeof n.opened === 'number' &&
    (n.closed === null || typeof n.closed === 'number') &&
    Array.isArray(n.updates) &&
    n.updates.every((u: unknown) => typeof u === 'object' && u !== null && 'at' in u && typeof u.at === 'number' && 'text' in u && typeof u.text === 'string')
  );
};

export async function loadNotes(dir: string): Promise<Note[]> {
  const n = await read(join(dir, NOTES));
  if (n === null) return [];
  // Гараар засаж эвдсэн файл хуудсыг унагахгүй: дуудагч өмнөхөө үлдээнэ.
  if (!Array.isArray(n) || !n.every(isNote)) throw new Error(`${NOTES}: бүтэц буруу`);
  return n;
}
export const saveNotes = (dir: string, notes: Note[]): Promise<void> => write(dir, NOTES, notes);
