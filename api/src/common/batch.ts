import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';

// `POST …/batch` (файлаас импорт): `{items: […]}`, бүгд эсвэл юу ч үгүй. Буруу мөр бүрийг дугаартай нь (422) буцаана:
// клиент түүнийг хасаад үлдсэнийг дахин илгээж чадна.

export const MAX_BATCH = 200;

export interface BatchError {
  /** `items` доторх дугаар, 0-ээс. */
  index: number;
  field: string;
  message: string;
}

const envelope = (max: number) =>
  z.strictObject({
    items: z
      .array(z.unknown())
      .min(1, { error: 'items: хоосон байж болохгүй' })
      .max(max, { error: `items: нэг удаад ${String(max)}-аас ихгүй` }),
  });

export function rejectBatch(errors: BatchError[]): void {
  if (errors.length === 0) return;
  throw new UnprocessableEntityException({
    message: 'Зарим мөр буруу, юу ч бичигдээгүй',
    errors: errors.sort((a, b) => a.index - b.index),
  });
}

/** Мөр бүрийг `schema`-аар, дараа нь `check`-ээр шалгана; нэг `external_id` багцад хоёр удаа орохгүй. */
export function parseBatch<T extends z.ZodType<{ external_id?: string | null | undefined }>>(
  schema: T,
  body: unknown,
  check: (item: z.infer<T>) => string | null = () => null,
  max: number = MAX_BATCH,
): z.infer<T>[] {
  const env = envelope(max).safeParse(body);
  if (!env.success) throw new BadRequestException(env.error.issues.map((i) => i.message).join('; '));
  const errors: BatchError[] = [];
  const items: z.infer<T>[] = [];
  const seen = new Set<string>();
  env.data.items.forEach((raw, index) => {
    const r = schema.safeParse(raw);
    if (!r.success) {
      const issue = r.error.issues[0];
      errors.push({ index, field: String(issue?.path[0] ?? ''), message: issue?.message ?? 'буруу' });
      return;
    }
    const bad = check(r.data);
    if (bad) errors.push({ index, field: bad.split(':')[0] ?? '', message: bad });
    const ext = r.data.external_id;
    if (ext && seen.has(ext)) errors.push({ index, field: 'external_id', message: 'external_id: файлд давхардсан' });
    if (ext) seen.add(ext);
    items.push(r.data);
  });
  rejectBatch(errors);
  return items;
}

/** Санд аль хэдийн байгаа `external_id`-тай мөрүүд. */
export const takenErrors = (
  items: readonly { external_id?: string | null | undefined }[],
  taken: readonly { external_id: string }[],
): BatchError[] => {
  const set = new Set(taken.map((t) => t.external_id));
  return items.flatMap((it, index) =>
    it.external_id && set.has(it.external_id)
      ? [{ index, field: 'external_id', message: 'external_id: давхардсан' }]
      : [],
  );
};
