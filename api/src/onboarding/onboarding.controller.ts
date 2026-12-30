import { Controller, Get, Header, Inject, Logger } from '@nestjs/common';
import type { Permission } from '../access/builtin-roles';
import type { Module } from '../access/modules';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { ClickHouseStates } from '../state/clickhouse-states';
import { StateStore, StateUnavailableError } from '../state/state-store';

// OpenAPI `getOnboarding` (M09): шинэ байгууллагын эхлэх алхмууд. Юу ч хадгалахгүй: бодит өгөгдлөөс тооцно.

export const STEPS = ['units', 'devices', 'data', 'users', 'geofences', 'alert_rules', 'drivers'] as const;
export type StepKey = (typeof STEPS)[number];
export interface OnboardingStep {
  key: StepKey;
  /** `null` — одоогоор шалгаж чадсангүй. */
  done: boolean | null;
}

/** Алхмыг хийж чадах хүнд л харуулна. */
const NEEDS: Record<StepKey, { permission: Permission; module?: Module }> = {
  units: { permission: 'units.configure' },
  devices: { permission: 'units.configure' },
  data: { permission: 'units.configure' },
  users: { permission: 'users.manage' },
  geofences: { permission: 'geofences.edit', module: 'alerts' },
  alert_rules: { permission: 'geofences.edit', module: 'alerts' },
  drivers: { permission: 'drivers.manage' },
};
export const stepsFor = (p: Pick<Principal, 'permissions' | 'modules'>): StepKey[] =>
  STEPS.filter((k) => {
    const n = NEEDS[k];
    return p.permissions.includes(n.permission) && (!n.module || p.modules.includes(n.module));
  });

const FACTS_SQL = `WITH v AS MATERIALIZED (
    SELECT u.id FROM units u WHERE u.tenant_id = $1 AND u.status <> 'deleted' AND u.archived_at IS NULL
       AND u.id IN (SELECT unit_id FROM app.visible_unit_ids($2))
  )
  SELECT EXISTS (SELECT 1 FROM v) AS units,
         EXISTS (SELECT 1 FROM users WHERE tenant_id = $1 AND kind = 'staff' AND status = 'active' AND id <> $2) AS users,
         EXISTS (SELECT 1 FROM geofences WHERE tenant_id = $1) AS geofences,
         EXISTS (SELECT 1 FROM alert_rules WHERE tenant_id = $1 AND archived_at IS NULL) AS alert_rules,
         EXISTS (SELECT 1 FROM drivers WHERE tenant_id = $1 AND status = 'active') AS drivers,
         -- Хамгийн эрт суурилуулсан нь мэдээлэл илгээсэн байх магадлал өндөр.
         ARRAY(SELECT d.unit_id::text FROM devices d JOIN v ON v.id = d.unit_id
                WHERE d.tenant_id = $1 AND d.removed_at IS NULL ORDER BY d.installed_at LIMIT 100) AS device_units`;
type Facts = Record<Exclude<StepKey, 'devices' | 'data'>, boolean> & { device_units: string[] };

@Controller('v1/onboarding')
export class OnboardingController {
  private readonly log = new Logger(OnboardingController.name);

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(StateStore) private readonly live: StateStore,
    @Inject(ClickHouseStates) private readonly history: ClickHouseStates,
  ) {}

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async steps(@CurrentPrincipal() p: Principal): Promise<{ data: OnboardingStep[] }> {
    const keys = stepsFor(p);
    if (keys.length === 0) return { data: [] };
    const [facts] = await this.db.withTenant(p.tenantId, (tx) => tx.query<Facts>(FACTS_SQL, [p.tenantId, p.userId]));
    if (!facts) throw new Error('onboarding: асуулга мөр буцаасангүй');
    const done: Record<StepKey, boolean | null> = {
      ...facts,
      devices: facts.device_units.length > 0,
      data: keys.includes('data') ? await this.received(p.tenantId, facts.device_units) : null,
    };
    return { data: keys.map((key) => ({ key, done: done[key] })) };
  }

  /** Аль нэг төхөөрөмжөөс мессеж ирсэн эсэх: Valkey, унтарсан бол ClickHouse. */
  private async received(tenantId: string, unitIds: string[]): Promise<boolean | null> {
    if (unitIds.length === 0) return false;
    for (const source of [this.live, this.history]) {
      try {
        return (await source.getMany(tenantId, unitIds)).some((s) => s.seenMs !== null);
      } catch (err) {
        if (!(err instanceof StateUnavailableError)) throw err;
        this.log.warn(`Эхлэх алхам: төлөв уншигдсангүй: ${err.message}`);
      }
    }
    return null;
  }
}
