// Төхөөрөмжийн загварын сан (app.device_models) — суурилуулах, PATCH, CSV импортын нийтлэг шалгалт.
import type { TenantTx } from '../db/with-tenant';

/** Загварын slug (сангийн CHECK-тэй ижил). */
export const MODEL_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export interface ModelRef {
  id: string;
  protocol: string;
  name: string;
  status: 'active' | 'deprecated';
}

export async function loadModels(tx: TenantTx, ids: readonly string[]): Promise<Map<string, ModelRef>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.query<ModelRef>(
    `SELECT id, protocol, name, status FROM app.device_models WHERE id = ANY($1::text[])`,
    [[...new Set(ids)]],
  );
  return new Map(rows.map((m) => [m.id, m]));
}

/**
 * Шинээр суурилуулах (эсвэл загвар солих) үеийн шалгалт: загвар байх, хуучраагүй байх, протокол таарах.
 * Алдааны текст эсвэл null.
 */
export function modelProblem(model: ModelRef | undefined, protocol: string | undefined): string | null {
  if (model === undefined) return 'загварын санд алга';
  if (model.status !== 'active') return 'хуучирсан загвар — шинээр суурилуулахгүй';
  if (protocol !== undefined && protocol !== model.protocol) return `загварын протокол ${model.protocol}`;
  return null;
}
