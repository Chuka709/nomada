import type { TenantTx } from '../db/with-tenant';

/** Татсан файлыг үйлдлийн бүртгэлд (M09). Хэн татсаныг сан `app.actor`-оос авна. Бичиж чадахгүй бол файлыг өгөхгүй. */
export async function recordExport(
  tx: TenantTx,
  e: { type: 'report' | 'unit_messages' | 'data_export'; id: string; name: string; details: Record<string, string | number> },
): Promise<void> {
  await tx.query('SELECT app.audit_export($1, $2::uuid, $3, $4::jsonb)', [e.type, e.id, e.name, JSON.stringify(e.details)]);
}
