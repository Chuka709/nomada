import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import type { Principal } from '../auth/principal';
import type { TenantTx } from '../db/with-tenant';

// Хүргэлтийн баталгаа (ADR-0021 §6). Хувилбар, хүргэлт, зайг сангийн trigger тавина; засахгүй, устгахгүй.
// Нэр, гарын үсэг, зураг нь хувийн мэдээлэл: логт, алдааны текстэд бүү оруул.

export const MAX_PHOTOS = 5;
const guid = (name: string) => z.guid({ error: `${name}: UUID биш` }).transform((v) => v.toLowerCase());
const text = (name: string, max: number) =>
  z.string().trim().min(1, { error: `${name}: хоосон` }).max(max, { error: `${name}: ${String(max)} тэмдэгтээс ихгүй` });

const fields = {
  recipient: text('recipient', 200).nullish(),
  note: text('note', 1000).nullish(),
  photos: z.array(guid('photos')).max(MAX_PHOTOS, { error: `photos: ${String(MAX_PHOTOS)}-аас олон` }).default([]),
  signature: guid('signature').nullish(),
  location: z
    .strictObject({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      accuracy_m: z.number().min(0).max(100_000).nullish(),
    })
    .nullish(),
};
interface Content {
  recipient?: string | null | undefined;
  photos: string[];
  signature?: string | null | undefined;
}
const files = (b: Content): string[] => (b.signature ? [...b.photos, b.signature] : b.photos);
const hasContent = (b: Content): boolean => b.recipient != null || files(b).length > 0;
const distinct = (b: Content): boolean => new Set(files(b)).size === files(b).length;
const EMPTY = { error: 'Хүлээн авсан хүн, зураг, гарын үсгийн дор хаяж нэг нь хэрэгтэй' };
const REPEATED = { error: 'Нэг файлыг хоёр удаа хавсаргасан' };

/** Төлөв солих хүсэлтийн `proof`. */
export const ProofBody = z.strictObject(fields).refine(hasContent, EMPTY).refine(distinct, REPEATED);
export type ProofInput = z.infer<typeof ProofBody>;
export const ProofCreate = z
  .strictObject({ ...fields, reason: text('reason', 500).nullish(), action_id: guid('action_id').nullish() })
  .refine(hasContent, EMPTY)
  .refine(distinct, REPEATED);

export interface ProofLocation {
  lat: number;
  lon: number;
  source: 'device' | 'unit';
  accuracy_m: number | null;
}
interface ProofRow {
  id: string;
  version: number;
  current: boolean;
  attempt: number;
  recipient: string | null;
  note: string | null;
  reason: string | null;
  lat: number | null;
  lon: number | null;
  location_source: 'device' | 'unit' | null;
  accuracy_m: number | null;
  distance_m: number | null;
  radius_m: number;
  photos: string[];
  signature: string | null;
  actor: string | null;
  delivered_at: Date;
  recorded_at: Date;
}
export interface ProofView {
  id: string;
  version: number;
  current: boolean;
  attempt: number;
  recipient: string | null;
  note: string | null;
  reason: string | null;
  photos: string[];
  signature: string | null;
  location: ProofLocation | null;
  distance_m: number | null;
  far: boolean;
  actor: string | null;
  delivered_at: string;
  recorded_at: string;
}

const PROOFS_SQL = `SELECT p.id::text AS id, p.version,
         o.status = 'delivered' AND p.version = max(p.version) OVER ()
           AND p.event_id = (SELECT max(x.id) FROM order_events x
                              WHERE x.tenant_id = p.tenant_id AND x.order_id = p.order_id AND x.to_status = 'delivered') AS current,
         p.attempt, p.recipient, p.note, p.reason, ST_Y(p.location) AS lat, ST_X(p.location) AS lon, p.location_source,
         p.accuracy_m, p.distance_m, p.radius_m,
         ARRAY(SELECT f.file_id::text FROM delivery_proof_files f
                WHERE f.tenant_id = p.tenant_id AND f.proof_id = p.id AND f.role = 'photo' ORDER BY f.position) AS photos,
         (SELECT f.file_id::text FROM delivery_proof_files f
           WHERE f.tenant_id = p.tenant_id AND f.proof_id = p.id AND f.role = 'signature') AS signature,
         u.display_name AS actor, e.occurred_at AS delivered_at, p.recorded_at
    FROM delivery_proofs p JOIN orders o ON o.tenant_id = p.tenant_id AND o.id = p.order_id
    JOIN order_events e ON e.id = p.event_id
    LEFT JOIN users u ON u.tenant_id = p.tenant_id AND u.id = p.actor_id
   WHERE p.tenant_id = $1 AND p.order_id = $2::uuid
   ORDER BY p.version DESC`;
const INSERT_SQL = `INSERT INTO delivery_proofs
    (tenant_id, order_id, action_id, recipient, note, reason, location, location_source, accuracy_m, actor_id)
  VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, ST_SetSRID(ST_MakePoint($7::float8, $8::float8), 4326), $9, $10, $11::uuid)
  RETURNING id::text AS id`;
const ATTACH_SQL = `UPDATE order_files SET attached = true WHERE tenant_id = $1 AND order_id = $2::uuid AND id = ANY($3::uuid[])
  RETURNING id`;
const LINK_SQL = `INSERT INTO delivery_proof_files (tenant_id, order_id, proof_id, file_id, role, position)
  SELECT $1, $2::uuid, $3::uuid, f.id, f.role, f.n FROM unnest($4::uuid[], $5::text[], $6::int[]) AS f (id, role, n)`;

/** Шинээс хуучин руу. Дуудагч захиалгыг харах эрхийг шалгасан байна. */
export async function listProofs(tx: TenantTx, tenantId: string, order: string): Promise<ProofView[]> {
  const rows = await tx.query<ProofRow>(PROOFS_SQL, [tenantId, order]);
  return rows.map(({ lat, lon, location_source, accuracy_m, radius_m, ...r }) => ({
    ...r,
    location: lat === null || lon === null || !location_source ? null : { lat, lon, source: location_source, accuracy_m },
    distance_m: r.distance_m === null ? null : Math.round(r.distance_m),
    far: r.distance_m !== null && r.distance_m > radius_m,
    delivered_at: r.delivered_at.toISOString(),
    recorded_at: r.recorded_at.toISOString(),
  }));
}

/** Захиалга түгжээтэй, `delivered` байх ёстой. Буцаах: шинэ баталгааны id. */
export async function insertProof(
  tx: TenantTx,
  p: Principal,
  order: string,
  b: ProofInput,
  extra: { action: string | null; reason: string | null; location: ProofLocation | null },
): Promise<string> {
  const ids = files(b);
  if (ids.length > 0 && (await tx.query(ATTACH_SQL, [p.tenantId, order, ids])).length !== ids.length) {
    throw new BadRequestException('Хавсаргах файл олдсонгүй. Дахин илгээнэ үү');
  }
  const at = extra.location;
  const [row] = await tx.query<{ id: string }>(INSERT_SQL, [
    p.tenantId,
    order,
    extra.action,
    b.recipient ?? null,
    b.note ?? null,
    extra.reason,
    at?.lon ?? null,
    at?.lat ?? null,
    at?.source ?? null,
    at?.accuracy_m ?? null,
    p.userId,
  ]);
  if (!row) throw new Error('баталгаа үүссэнгүй');
  if (ids.length > 0) {
    const roles = ids.map((x) => (x === b.signature ? 'signature' : 'photo'));
    const positions = ids.map((x, i) => (x === b.signature ? 1 : i + 1));
    await tx.query(LINK_SQL, [p.tenantId, order, row.id, ids, roles, positions]);
  }
  return row.id;
}
