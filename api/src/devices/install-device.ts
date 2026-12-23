// Машинд төхөөрөмж суурилуулах (`installUnitDevice`, суурилуулагчийн горим). Дуудагч эрхийг шалгаж, машины мөрийг түгжсэн байна.
import { BadRequestException } from '@nestjs/common';
import type { TenantTx } from '../db/with-tenant';
import { loadModels, modelProblem } from './models';

/** Gateway-ийн протоколууд (`gateway/.../protocol/*Spec`). Шинэ протокол нэмэхэд энд нэмнэ. */
export const PROTOCOLS = ['teltonika', 'gt06', 'h02', 'gps103', 'meitrack', 'ruptela', 'wialon', 'fifotrack'] as const;

/** Сангийн CHECK-тэй ижил (20261213000200, 20261217000100). Импорт ч ашиглана. */
export const DEVICE_RE = {
  identifier: /^[0-9A-Za-z_-]{4,32}$/,
  phone: /^\+?[0-9]{6,15}$/,
  iccid: /^89[0-9]{16,20}F?$/,
};

export interface DeviceRow {
  id: string;
  unit_id: string;
  device_identifier: string;
  protocol: string;
  model: string | null;
  sim_phone: string | null;
  sim_iccid: string | null;
  sim_operator: string | null;
  model_id: string | null;
  installed_at: Date;
  removed_at: Date | null;
}
export interface DeviceInput {
  device_identifier: string;
  /** `model_id`-ийн аль нэг нь заавал. */
  protocol?: string | undefined;
  model_id?: string | undefined;
  model?: string | undefined;
  sim_phone?: string | undefined;
  sim_iccid?: string | undefined;
  sim_operator?: string | undefined;
  /** Машины одоогийн төхөөрөмжийг салгана. */
  replace: boolean;
}

const INSERT_SQL = `INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, model, sim_phone, sim_iccid,
    sim_operator, model_id)
  VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8, $9)
  RETURNING id::text, unit_id::text, device_identifier, protocol, model, sim_phone, sim_iccid, sim_operator,
    model_id, installed_at, removed_at`;
const REMOVE_SQL = `UPDATE devices SET removed_at = now(), updated_at = now()
  WHERE tenant_id = $1 AND unit_id = $2::uuid AND removed_at IS NULL RETURNING id::text AS id`;

/** Танигч, SIM давхардвал pg-ийн unique violation шиднэ: `isUniqueViolation`, `conflictMessage`. */
export async function installDevice(
  tx: TenantTx,
  tenantId: string,
  unitId: string,
  b: DeviceInput,
): Promise<{ row: DeviceRow; replaced: string | null }> {
  let protocol = b.protocol;
  let modelName = b.model;
  if (b.model_id !== undefined) {
    const m = (await loadModels(tx, [b.model_id])).get(b.model_id);
    const problem = modelProblem(m, b.protocol);
    if (problem !== null || m === undefined) throw new BadRequestException(`model_id: ${problem ?? ''}`);
    protocol = m.protocol;
    modelName ??= m.name;
  }
  const removed = b.replace ? await tx.query<{ id: string }>(REMOVE_SQL, [tenantId, unitId]) : [];
  const [row] = await tx.query<DeviceRow>(INSERT_SQL, [
    tenantId,
    unitId,
    b.device_identifier,
    protocol,
    modelName ?? null,
    b.sim_phone ?? null,
    b.sim_iccid ?? null,
    b.sim_operator ?? null,
    b.model_id ?? null,
  ]);
  if (!row) throw new Error('INSERT RETURNING хоосон');
  return { row, replaced: removed[0]?.id ?? null };
}

/** pg-ийн unique violation (23505). */
export const isUniqueViolation = (err: unknown): err is { constraint?: string } =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';

/** Unique constraint → хэрэглэгчийн мессеж. Аль tenant, аль машин гэдгийг задруулахгүй. RLS-тэй хүснэгтэд DETAIL нуугдах ч constraint-ийн нэр ирнэ. */
export function conflictMessage(constraint: string | undefined): string {
  if (constraint === 'devices_unit_active_key') return 'машинд идэвхтэй төхөөрөмж байна — replace=true-ээр солино';
  if (constraint === 'devices_sim_iccid_active_key') return 'энэ SIM (ICCID) өөр төхөөрөмжид бүртгэлтэй байна';
  return 'энэ танигчтай төхөөрөмж өөр машинд суурилуулсан байна';
}
