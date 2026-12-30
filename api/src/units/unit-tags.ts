// Машины шошго (M01, M06): чөлөөт богино үг. «Хөргүүртэй», «хөргүүртэй» нь нэг шошго: байгууллагад аль хэдийн
// хэрэглэж байгаа бичлэгийг нь авна, эс бөгөөс шүүлтүүрт хоёр болж салагдана.
import { z } from 'zod';
import type { TenantTx } from '../db/with-tenant';

export const MAX_TAGS = 10;
export const tagKey = (tag: string): string => tag.toLocaleLowerCase('mn');

export const tagText = z
  .string()
  .transform((s) => s.replace(/\s+/g, ' ').trim())
  .pipe(
    z
      .string()
      .min(1, { error: 'tags: хоосон шошго' })
      .max(30, { error: 'tags: шошго 30 тэмдэгтээс ихгүй' })
      .regex(/^[^,;\p{Cc}]+$/u, { error: 'tags: шошгонд таслал, цэгтэй таслал орохгүй' }),
  );
export const tagList = z
  .array(tagText)
  .max(MAX_TAGS, { error: `tags: хамгийн ихдээ ${String(MAX_TAGS)} шошго` })
  .refine((l) => new Set(l.map(tagKey)).size === l.length, { error: 'tags: давхардсан шошго' });

const USED_SQL = `SELECT DISTINCT t.tag FROM units u CROSS JOIN LATERAL unnest(u.tags) AS t(tag)
   WHERE u.tenant_id = $1 AND u.status <> 'deleted' AND NOT (u.id = ANY($2::uuid[])) ORDER BY t.tag`;

/** `except`-ээс бусад машинд хэрэглэж байгаа бичлэгээр солих функц: шошгыг бүх машинд нь зэрэг солиход шинэ бичлэг нь хэвээр. */
export async function canonicalTags(
  tx: TenantTx,
  tenantId: string,
  except: readonly string[],
): Promise<(tag: string) => string> {
  const rows = await tx.query<{ tag: string }>(USED_SQL, [tenantId, except]);
  const used = new Map(rows.map((r) => [tagKey(r.tag), r.tag] as const));
  return (tag) => used.get(tagKey(tag)) ?? tag;
}
