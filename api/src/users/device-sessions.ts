import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../db/database.service';
import { type IdpSession, UserIdp } from '../idp/user-idp';
import { RealtimeKick } from '../realtime/realtime-kick';

// Нэг хүний нэвтэрсэн төхөөрөмжүүд (M09). Аль session нээлттэйг Keycloak мэднэ; санд зөвхөн хөтчийн нэр, цуцалсан тэмдэг,
// танил хөтчүүд. Өөрийнхөө (`v1/me/sessions`) ба ажилтныхаа (`v1/users/:id/sessions`) төхөөрөмжид ижил.

const DEVICES_SQL = `SELECT session_id, browser, os, mobile FROM user_sessions
   WHERE tenant_id = $1 AND user_id = $2 AND session_id = ANY($3::text[])`;
const REVOKE_SQL = `INSERT INTO user_sessions AS s (tenant_id, user_id, session_id, revoked_at)
  SELECT $1, $2, x, now() FROM unnest($3::text[]) x
  ON CONFLICT (tenant_id, user_id, session_id) DO UPDATE SET revoked_at = coalesce(s.revoked_at, excluded.revoked_at)`;
// $3 NULL: үлдээх session алга, бүгд.
const NOT_KEPT = '($3::text IS NULL OR session_id IS DISTINCT FROM $3)';
const OTHER_PUSH_SQL = `SELECT count(*)::int AS n FROM user_push_devices WHERE tenant_id = $1 AND user_id = $2 AND ${NOT_KEPT}`;
const DROP_PUSH_SQL = 'DELETE FROM user_push_devices WHERE tenant_id = $1 AND user_id = $2 AND session_id = $3';
const DROP_OTHER_PUSH_SQL = `DELETE FROM user_push_devices WHERE tenant_id = $1 AND user_id = $2 AND ${NOT_KEPT}`;
// Гаргасан төхөөрөмж дахин нэвтэрвэл шинэ гэж тооцно. Үлдээх хөтөч өөр session-тойгоо хамт мартагдахгүй.
const KEPT_HASH = `(SELECT s.device_hash FROM user_sessions s WHERE s.tenant_id = $1 AND s.user_id = $2 AND s.session_id = $3)`;
const FORGET_SQL = `DELETE FROM user_devices d WHERE d.tenant_id = $1 AND d.user_id = $2 AND d.device_hash IS DISTINCT FROM ${KEPT_HASH}
   AND d.device_hash = (SELECT s.device_hash FROM user_sessions s WHERE s.tenant_id = $1 AND s.user_id = $2 AND s.session_id = $4)`;
const FORGET_OTHERS_SQL = `DELETE FROM user_devices d WHERE d.tenant_id = $1 AND d.user_id = $2 AND d.device_hash IS DISTINCT FROM ${KEPT_HASH}`;
/** Keycloak руу зэрэг явуулах дуудлага. */
const PARALLEL = 10;

/** Хэний төхөөрөмж. `keep` — энэ хүсэлтийг илгээсэн өөрийнх нь session. */
export interface DeviceOwner {
  tenantId: string;
  userId: string;
  sub: string;
  keep: string | null;
}
export interface SessionView {
  id: string;
  current: boolean;
  /** `null` — танигдаагүй, эсвэл энэ боломжоос өмнө нэвтэрсэн. */
  browser: string | null;
  os: string | null;
  mobile: boolean;
  ip: string | null;
  started_at: string;
  last_seen_at: string;
}
export interface SessionList {
  data: SessionView[];
  other_push_devices: number;
}
interface DeviceRow {
  session_id: string;
  browser: string | null;
  os: string | null;
  mobile: boolean;
}

@Injectable()
export class DeviceSessions {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(UserIdp) private readonly idp: UserIdp,
    @Inject(RealtimeKick) private readonly realtime: RealtimeKick,
  ) {}

  async list(o: DeviceOwner): Promise<SessionList> {
    const open = await this.idp.sessions(o.sub);
    const { rows, push } = await this.db.withTenant(o.tenantId, async (tx) => {
      const [c] = await tx.query<{ n: number }>(OTHER_PUSH_SQL, [o.tenantId, o.userId, o.keep]);
      return { rows: await tx.query<DeviceRow>(DEVICES_SQL, [o.tenantId, o.userId, open.map((s) => s.id)]), push: c?.n ?? 0 };
    });
    const devices = new Map(rows.map((r) => [r.session_id, r]));
    const data = open.map((s) => view(s, devices.get(s.id), o.keep));
    // Одоогийнх эхэнд, дараа нь сүүлд ашигласнаар.
    data.sort((a, b) => Number(b.current) - Number(a.current) || b.last_seen_at.localeCompare(a.last_seen_at) || a.id.localeCompare(b.id));
    return { data, other_push_devices: push };
  }

  /** `false` — энэ хүнд ийм нээлттэй session алга (бусдынх ч мөн). */
  async end(o: DeviceOwner, id: string): Promise<boolean> {
    if (!(await this.idp.sessions(o.sub)).some((s) => s.id === id)) return false;
    await this.db.withTenant(o.tenantId, async (tx) => {
      await tx.query(REVOKE_SQL, [o.tenantId, o.userId, [id]]);
      await tx.query(DROP_PUSH_SQL, [o.tenantId, o.userId, id]);
      await tx.query(FORGET_SQL, [o.tenantId, o.userId, o.keep, id]);
    });
    await this.#close(o.userId, [id]);
    return true;
  }

  /** `keep`-ээс бусад бүх session, бусад хөтчийн push. */
  async endOthers(o: DeviceOwner): Promise<void> {
    const ids = (await this.idp.sessions(o.sub)).filter((s) => s.id !== o.keep).map((s) => s.id);
    await this.db.withTenant(o.tenantId, async (tx) => {
      if (ids.length > 0) await tx.query(REVOKE_SQL, [o.tenantId, o.userId, ids]);
      await tx.query(DROP_OTHER_PUSH_SQL, [o.tenantId, o.userId, o.keep]);
      await tx.query(FORGET_OTHERS_SQL, [o.tenantId, o.userId, o.keep]);
    });
    if (ids.length > 0) await this.#close(o.userId, ids);
  }

  // Санд цуцалсны дараа: Keycloak дундаас нь унасан ч төхөөрөмж API-д хүрэхгүй. Дахин дарахад үлдсэнийг нь хаана.
  async #close(userId: string, ids: string[]): Promise<void> {
    await this.realtime.renewQuietly(userId);
    for (let i = 0; i < ids.length; i += PARALLEL) {
      await Promise.all(ids.slice(i, i + PARALLEL).map((id) => this.idp.endSession(id)));
    }
  }
}

const view = (s: IdpSession, d: DeviceRow | undefined, keep: string | null): SessionView => ({
  id: s.id,
  current: s.id === keep,
  browser: d?.browser ?? null,
  os: d?.os ?? null,
  mobile: d?.mobile ?? false,
  ip: s.ipAddress ?? null,
  started_at: new Date(s.start).toISOString(),
  last_seen_at: new Date(s.lastAccess).toISOString(),
});
