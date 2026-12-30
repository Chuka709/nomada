// Valkey-ийн сүүлийн төлөв (stream/…/ValkeySink.java-гийн бичдэг): `unit_state:{tenant}:unit` hash —
// `pos` (JSON), `device_ms`, `seen_ms`, `nofix_from`, `nofix_ms`. API зөвхөн уншина. Command бүр timeout-тай, offline queue-гүй:
// Valkey унтарсан бол хүсэлт хүлээлгүй шууд 503 (CLAUDE.md: гадагш дуудлага бүр timeout-той).
import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import Redis from 'iovalkey';
import { VALKEY } from '../valkey/valkey.module';

/** Нэг page-ийн дээд хэмжээ (OpenAPI `limit` ≤ 1000) — нэг pipeline. */
const MAX_KEYS = 1_000;

export interface RawState {
  pos: string | null;
  seenMs: string | null;
  /** Сүүлийн байршлаас хойших GPS дохиогүй эхний ба сүүлийн бичлэг (төхөөрөмжийн цаг, мс). */
  noFixFrom?: string | null;
  noFixMs?: string | null;
}

export class StateUnavailableError extends Error {
  constructor(options?: { cause: unknown }) {
    super('Valkey-ээс төлөв уншиж чадсангүй', options);
    this.name = 'StateUnavailableError';
  }
}

export const stateKey = (tenantId: string, unitId: string): string => `unit_state:{${tenantId}}:${unitId}`;

/** Параметр бүрийн сүүлийн утга, цагтай нь: `1<нэр>` асаалттай эсвэл тодорхойгүй, `0<нэр>` унтраалттай → `<мс>:<тоо>`. */
export const paramsKey = (tenantId: string, unitId: string): string => `unit_params:{${tenantId}}:${unitId}`;

@Injectable()
export class StateStore implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(@Inject(VALKEY) private readonly valkey: Redis) {}

  /**
   * Эхний хүсэлт холболтоос түрүүлж 503 авахгүйн тулд холболтыг хүлээнэ — гэхдээ connectTimeout-оос
   * удаан биш, амжаагүй ч апп асна (Valkey-гүй үед ч /healthz, /v1/me ажиллана; docs/12).
   */
  async onApplicationBootstrap(): Promise<void> {
    if (this.valkey.status === 'ready') return;
    const timeoutMs = this.valkey.options.connectTimeout ?? 2_000;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, timeoutMs);
      const valkey = this.valkey;
      valkey.once('ready', done);
      function done(): void {
        clearTimeout(timer);
        valkey.off('ready', done);
        resolve();
      }
    });
  }

  /**
   * Unit бүрийн түүхий төлөв. Түлхүүр нь дуудагчийн өгсөн tenant + unit — дуудагч unit-ийг
   * ACL-ээр (`app.visible_unit_ids`) шүүсэн байх ёстой. Мэдээгүй unit → `{ pos: null, seenMs: null }`.
   */
  async getMany(tenantId: string, unitIds: readonly string[]): Promise<RawState[]> {
    if (unitIds.length === 0) return [];
    if (unitIds.length > MAX_KEYS) throw new RangeError(`StateStore.getMany: ${String(unitIds.length)} > ${String(MAX_KEYS)}`);
    const rows = await this.hmget(unitIds.map((id) => [stateKey(tenantId, id), ['pos', 'seen_ms', 'nofix_from', 'nofix_ms']]));
    return rows.map(([pos, seenMs, noFixFrom, noFixMs]) => ({
      pos: pos ?? null,
      seenMs: seenMs ?? null,
      noFixFrom: noFixFrom ?? null,
      noFixMs: noFixMs ?? null,
    }));
  }

  /** Машин бүрийн хүссэн параметрүүдийн талбар (`paramsKey`), асуусан дарааллаар. ACL-ийг дуудагч шалгасан байна. */
  async getParams(tenantId: string, wanted: readonly { unitId: string; fields: readonly string[] }[]): Promise<(string | null)[][]> {
    if (wanted.length === 0) return [];
    if (wanted.length > MAX_KEYS) throw new RangeError(`StateStore.getParams: ${String(wanted.length)} > ${String(MAX_KEYS)}`);
    return this.hmget(wanted.map((w) => [paramsKey(tenantId, w.unitId), w.fields]));
  }

  /** Машины параметр ядаж нэг удаа бичигдсэн эсэх. */
  async hasParams(tenantId: string, unitId: string): Promise<boolean> {
    try {
      return (await this.valkey.exists(paramsKey(tenantId, unitId))) === 1;
    } catch (err) {
      throw new StateUnavailableError({ cause: err });
    }
  }

  private async hmget(reads: readonly (readonly [key: string, fields: readonly string[]])[]): Promise<(string | null)[][]> {
    const pipeline = this.valkey.pipeline();
    for (const [key, fields] of reads) pipeline.hmget(key, ...fields);
    let results;
    try {
      results = await pipeline.exec();
    } catch (err) {
      throw new StateUnavailableError({ cause: err });
    }
    if (results?.length !== reads.length) throw new StateUnavailableError();
    return results.map(([err, value]) => {
      if (err) throw new StateUnavailableError({ cause: err });
      return Array.isArray(value) ? (value as (string | null)[]) : [];
    });
  }

  onModuleDestroy(): void {
    this.valkey.disconnect();
  }
}
