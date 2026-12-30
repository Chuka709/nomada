// Суурилуулалтын зургийн дараалал (ADR-0023 §6): сүлжээгүй авсан зураг утсанд үлдэж, сүлжээ сэргэхэд илгээгдэнэ.
// Сервер хүлээж авах хүртэл устгахгүй; татгалзсаныг ч үлдээж харуулна. Жолоочийн дараалалтай холбоогүй.
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { ApiError, errorText } from '@/api';
import { capabilities } from '@/capabilities';
import { type PhotoKind, PhotoKinds, putPhoto } from './api';
import { t } from '@/i18n/t';

const PREFIX = 'install/photo/';
const keyOf = (id: string): string => `${PREFIX}${id}`;
const Pending = z.object({
  id: z.string(),
  job: z.string(),
  unit: z.string(),
  kind: PhotoKinds,
  at: z.number(),
  image: z.instanceof(Blob),
  /** Сервер татгалзсан шалтгаан. */
  problem: z.string().nullable(),
});
export type PendingPhoto = z.infer<typeof Pending>;

const listeners = new Set<() => void>();
const changed = (): void => {
  for (const l of listeners) l();
};

export async function listPending(): Promise<PendingPhoto[]> {
  const keys = await capabilities.store.keys(PREFIX);
  const all = await Promise.all(keys.map((k) => capabilities.store.get(k)));
  return all
    .flatMap((raw) => {
      const p = Pending.safeParse(raw);
      return p.success ? [p.data] : [];
    })
    .sort((a, b) => a.at - b.at);
}

export async function addPhoto(job: string, unit: string, kind: PhotoKind, image: Blob): Promise<void> {
  const id = capabilities.newId();
  const p: PendingPhoto = { id, job, unit, kind, at: Date.now(), image, problem: null };
  await capabilities.store.set(keyOf(id), p);
  changed();
}
export async function dropPending(id: string): Promise<void> {
  await capabilities.store.remove([keyOf(id)]);
  changed();
}

let running: Promise<void> | null = null;
let again = false;
/** Бүгдийг илгээж үзнэ. Дундуур нь нэмэгдсэн зургийг мөн илгээж дуусна. Алдаа шидэхгүй. */
export function flushPhotos(): Promise<void> {
  again = true;
  running ??= (async () => {
    try {
      while (again) {
        again = false;
        await capabilities.exclusive('install-photos', send);
      }
    } catch {
      // Сан түр уншигдахгүй: дараагийн удаа.
    } finally {
      running = null;
    }
  })();
  return running;
}
async function send(): Promise<void> {
  for (const p of await listPending()) {
    try {
      await putPhoto(p.job, p.unit, p.id, p.kind, p.image);
    } catch (err) {
      // Сүлжээ, нэвтрэлт: бүгдэд нь адил тул зогсоно.
      if (!(err instanceof ApiError) || err.kind !== 'rejected') return;
      const problem = err.code === 'not_found' ? t('Ажил хаагдсан эсвэл өөр хүнийх') : errorText(err);
      if (problem !== p.problem) {
        await capabilities.store.set(keyOf(p.id), { ...p, problem });
        changed();
      }
      continue;
    }
    await capabilities.store.remove([keyOf(p.id)]);
    changed();
  }
}

/** Илгээгдээгүй зургууд. `null` — уншиж байна. `sent` — нэг нь илгээгдэх (хасагдах) бүрд. */
export function usePending(sent?: () => void): PendingPhoto[] | null {
  const [list, setList] = useState<PendingPhoto[] | null>(null);
  useEffect(() => {
    let live = true;
    let count = -1;
    const read = () => {
      listPending().then(
        (l) => {
          if (!live) return;
          setList(l);
          if (l.length < count) sent?.();
          count = l.length;
        },
        () => {
          if (live) setList([]);
        },
      );
    };
    read();
    listeners.add(read);
    void flushPhotos();
    const stop = capabilities.onWake(() => void flushPhotos());
    return () => {
      live = false;
      listeners.delete(read);
      stop();
    };
  }, [sent]);
  return list;
}
