import { z } from 'zod';

// Суурилуулалтын ажлын оролт, гаралт (ADR-0023): харилцагчийн API ба платформын дэмжлэгийн (`admin/`) нийтлэг хэсэг.

export const MAX_JOB_UNITS = 100;
export const MAX_DAYS = 30;

export const Day = z.iso.date({ error: 'expires_on: YYYY-MM-DD' });
export const JobFields = {
  installer_name: z.string().trim().min(1, { error: 'installer_name: суурилуулагчийн нэр' }).max(100),
  installer_phone: z.string().trim().min(1).max(40),
  unit_ids: z
    .array(z.uuid().transform((v) => v.toLowerCase()))
    .max(MAX_JOB_UNITS, { error: `unit_ids: нэг ажилд ${String(MAX_JOB_UNITS)} хүртэл машин` })
    .default([]),
  new_unit_limit: z.int().min(0).max(100).default(0),
  note: z.string().trim().max(1000).nullish(),
  expires_on: Day,
};
export const hasWork = (b: { unit_ids: string[]; new_unit_limit: number }): boolean => b.unit_ids.length > 0 || b.new_unit_limit > 0;
export const HAS_WORK = { error: 'Машин сонгох эсвэл шинэ машины тоо оруулна уу' };
export const ListQuery = z.object({
  status: z.enum(['open', 'closed']).default('open'),
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export interface JobRow {
  id: string;
  status: 'open' | 'done' | 'cancelled';
  over: boolean;
  installer_name: string;
  installer_login: string;
  note: string | null;
  new_unit_limit: number;
  expires_at: Date;
  expires_on: string;
  linked: boolean;
  accepted_at: Date | null;
  detached_at: Date | null;
  closed_at: Date | null;
  created_at: Date;
  created_by: string | null;
  by_support: boolean;
  result_note: string | null;
  finished_units: number;
  invite_expires_at: Date | null;
  units: { id: string; name: string; plate_number: string | null }[];
}
export interface JobView {
  id: string;
  /** invited — холбоос хүлээгдэж байна; link_needed — хүчинтэй холбоосгүй, хүлээж аваагүй; accepted; expired; done; cancelled. */
  status: 'invited' | 'link_needed' | 'accepted' | 'expired' | 'done' | 'cancelled';
  installer_name: string;
  installer_phone: string;
  note: string | null;
  new_unit_limit: number;
  units: JobRow['units'];
  expires_at: string;
  /** Хүчинтэй сүүлийн өдөр, байгууллагын цагаар. */
  expires_on: string;
  accepted_at: string | null;
  /** Суурилуулагч PIN-ээ шинэчилсэн тул шинэ холбоос хэрэгтэй. */
  detached: boolean;
  invite_expires_at: string | null;
  closed_at: string | null;
  created_at: string;
  created_by: string | null;
  /** Платформын дэмжлэг үүсгэсэн (ADR-0016); `created_by` null. */
  by_support: boolean;
  /** Суурилуулагчийн дуусгахдаа бичсэн тайлбар. */
  result_note: string | null;
  finished_units: number;
}
export interface JobInvite {
  token: string;
  expires_at: string;
}

export function toView(r: JobRow): JobView {
  const status =
    r.status !== 'open' ? r.status : r.over ? 'expired' : r.linked ? 'accepted' : r.invite_expires_at ? 'invited' : 'link_needed';
  return {
    id: r.id,
    status,
    installer_name: r.installer_name,
    installer_phone: r.installer_login,
    note: r.note,
    new_unit_limit: r.new_unit_limit,
    units: r.units,
    expires_at: r.expires_at.toISOString(),
    expires_on: r.expires_on,
    accepted_at: r.linked ? (r.accepted_at?.toISOString() ?? null) : null,
    detached: r.detached_at !== null && !r.linked,
    invite_expires_at: r.status === 'open' && !r.over ? (r.invite_expires_at?.toISOString() ?? null) : null,
    closed_at: r.closed_at?.toISOString() ?? null,
    created_at: r.created_at.toISOString(),
    created_by: r.created_by,
    by_support: r.by_support,
    result_note: r.result_note,
    finished_units: r.finished_units,
  };
}
