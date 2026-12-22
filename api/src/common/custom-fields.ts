import { z } from 'zod';

// Байгууллагын нэмэлт талбар (машин — M06, цэг — M01): тодорхойлолт ба утгыг шалгах. Тодорхойлолт tenant бүрт ≤ 50.

export const FIELD_TYPES = ['text', 'number', 'boolean', 'date', 'select'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export const MAX_FIELDS = 50;
const TEXT_MAX = 500;

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  options: string[] | null;
  position: number;
}

export const fieldKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, { error: 'key: a-z, 0-9, _ (≤ 40)' });
const label = z.string().trim().min(1).max(100);
const options = z
  .array(z.string().trim().min(1).max(100))
  .min(1)
  .max(50)
  .refine((o) => new Set(o).size === o.length, { error: 'options: давхардсан утга' });
const position = z.number().int().min(0).max(999);

export const CreateFieldBody = z
  .strictObject({ key: fieldKey, label, type: z.enum(FIELD_TYPES), options: options.optional(), position })
  .partial({ position: true })
  .refine((b) => (b.type === 'select') === (b.options !== undefined), {
    error: 'options: зөвхөн select төрөлд, заавал',
  });

// key, type өөрчлөгдөхгүй (утгууд хүчинтэй хэвээр байх). options — зөвхөн select-д (controller шалгана).
export const UpdateFieldBody = z
  .strictObject({ label, options, position })
  .partial()
  .refine((b) => Object.keys(b).length > 0, { error: 'өөрчлөх талбар алга' });

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function validDate(v: string): boolean {
  if (!DATE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Хүсэлтийн `custom_fields` (утгыг `checkCustomFields` шалгана). */
export const customFieldsInput = z
  .record(z.string().max(40), z.unknown())
  .refine((o) => Object.keys(o).length <= MAX_FIELDS, { error: `custom_fields: ≤ ${String(MAX_FIELDS)} талбар` });

/** Нэг утга тодорхойлолтод таарч байвал null, үгүй бол алдааны текст. */
export function checkValue(def: FieldDef, v: unknown): string | null {
  switch (def.type) {
    case 'text':
      return typeof v === 'string' && v.trim().length > 0 && v.length <= TEXT_MAX
        ? null
        : `${def.key}: 1–${String(TEXT_MAX)} тэмдэгт текст`;
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? null : `${def.key}: тоо`;
    case 'boolean':
      return typeof v === 'boolean' ? null : `${def.key}: true/false`;
    case 'date':
      return typeof v === 'string' && validDate(v) ? null : `${def.key}: огноо (YYYY-MM-DD)`;
    case 'select':
      return typeof v === 'string' && (def.options ?? []).includes(v) ? null : `${def.key}: сонголтын нэг утга`;
  }
}

/**
 * PATCH-ийн `custom_fields`-ийг тодорхойлолттой тулгана: `null` — арилгана, бусад нь төрлөө шалгана. Тодорхойлогдоогүй
 * түлхүүр → алдаа. Буцаах: { set: бичих утгууд, remove: арилгах түлхүүрүүд } эсвэл алдааны жагсаалт.
 */
export function checkCustomFields(
  defs: readonly FieldDef[],
  input: Record<string, unknown>,
): { set: Record<string, unknown>; remove: string[] } | { errors: string[] } {
  const byKey = new Map(defs.map((d) => [d.key, d]));
  const set: Record<string, unknown> = {};
  const remove: string[] = [];
  const errors: string[] = [];
  for (const [k, v] of Object.entries(input)) {
    const def = byKey.get(k);
    if (!def) {
      errors.push(`${k}: тодорхойлогдоогүй талбар`);
      continue;
    }
    if (v === null) {
      remove.push(k);
      continue;
    }
    const err = checkValue(def, typeof v === 'string' ? v.trim() : v);
    if (err) errors.push(err);
    else set[k] = typeof v === 'string' ? v.trim() : v;
  }
  return errors.length > 0 ? { errors } : { set, remove };
}
