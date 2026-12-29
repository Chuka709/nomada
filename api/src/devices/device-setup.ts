// Төхөөрөмжийг манай сервер рүү тохируулах заавар (M08 «стандарт тохиргооны профайл»).
// Командын загвар app.device_models.config_profile-д, серверийн хаяг орчны тохиргоонд: домэйн солигдоход зөвхөн орчин.
import { z } from 'zod';
import type { Env } from '../config/env';
import type { TenantTx } from '../db/with-tenant';

const Profile = z.object({
  steps: z.array(z.object({ key: z.string(), command: z.string() })).default([]),
  leading_spaces: z.number().int().positive().optional(),
  factory_password: z.string().optional(),
  settings: z.array(z.object({ name: z.string(), value: z.string() })).default([]),
  confirmed: z.boolean().default(false),
});

const MODEL_SQL = `SELECT vendor || ' ' || name AS model, port, config_profile AS profile FROM app.device_models WHERE id = $1`;

type Server = Pick<Env, 'DEVICE_SERVER_HOST' | 'DEVICE_SERVER_IP' | 'DEVICE_BACKUP_HOST'>;

export interface DeviceSetupView {
  model: string;
  server: { host: string | null; ip: string | null; backup_host: string | null; port: number };
  steps: {
    key: string;
    /** `{apn}`-ийг хэрэглэгч нөхнө. `null` — серверийн хаяг тохируулаагүй тул илгээж болохгүй. */
    command: string | null;
  }[];
  /** Командын өмнөх зайн тоо: SMS-ийн нэвтрэх нэр, нууц үггүй Teltonika. */
  leading_spaces: number;
  factory_password: string | null;
  settings: { name: string; value: string }[];
  /** `false` — нийтийн баримтаас авсан, бодит төхөөрөмж дээр шалгаагүй. */
  confirmed: boolean;
}

export async function readDeviceSetup(tx: TenantTx, id: string, env: Server): Promise<DeviceSetupView | null> {
  const [row] = await tx.query<{ model: string; port: number; profile: unknown }>(MODEL_SQL, [id]);
  if (!row) return null;
  const p = Profile.parse(row.profile);
  const server = {
    host: env.DEVICE_SERVER_HOST ?? null,
    ip: env.DEVICE_SERVER_IP ?? null,
    backup_host: env.DEVICE_BACKUP_HOST ?? null,
    port: row.port,
  };
  const values: Record<string, string | null> = { ...server, port: String(row.port), apn: '{apn}' };
  const render = (command: string): string | null => {
    const names = [...command.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '');
    if (names.some((n) => (values[n] ?? null) === null)) return null;
    return command.replace(/\{(\w+)\}/g, (_, n: string) => values[n] ?? '');
  };
  return {
    model: row.model,
    server,
    // Нөөц сервер сонголт: байхгүй бол алхам нь ч байхгүй.
    steps: p.steps
      .filter((s) => s.key !== 'backup' || server.backup_host !== null)
      .map((s) => ({ key: s.key, command: render(s.command) })),
    leading_spaces: p.leading_spaces ?? 0,
    factory_password: p.factory_password ?? null,
    settings: p.settings,
    confirmed: p.confirmed,
  };
}
