// M08 «CSV-ээр бөөнөөр бүртгэх» (docs/07: «Unit / төхөөрөмж — CSV-ээр бөөнөөр оруулах»). Бүгд эсвэл юу ч үгүй:
// нэг мөр буруу бол юу ч бичихгүй, бүх алдааг мөрийн дугаартай буцаана. `dry_run` — зөвхөн шалгана.
// Нэг transaction: машинуудыг ACL-ээр шалгаж id-ийн дарааллаар түгжинэ (deadlock-гүй), солих мөрийн хуучин
// төхөөрөмжийг салгаж, бүгдийг нэг INSERT-ээр (registry trigger statement-level — outbox нэг удаа).
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  HttpCode,
  Inject,
  Post,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { CsvError, parseCsv } from './csv';
import { DEVICE_RE, PROTOCOLS } from './devices.controller';
import { loadModels, MODEL_ID, modelProblem } from './models';

/** Нэг файлын дээд мөр — нэг transaction-д багтах хэмжээ (≈ 1 сек). Илүү бол хуваана. */
export const MAX_ROWS = 2000;

const ImportBody = z.strictObject({
  csv: z.string().min(1).max(1_000_000),
  dry_run: z.boolean().default(false),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KNOWN = [
  'unit_id',
  'external_id',
  'device_identifier',
  'protocol',
  'model',
  'model_id',
  'sim_phone',
  'sim_iccid',
  'sim_operator',
  'replace',
];

export interface RowError {
  line: number;
  field: string | null;
  message: string;
}

interface Planned {
  line: number;
  unitRef: { kind: 'id' | 'external'; value: string };
  unitId?: string;
  deviceIdentifier: string;
  /** Хоосон бол загвараас (model_id) авна. */
  protocol: string;
  modelId: string | null;
  model: string | null;
  simPhone: string | null;
  simIccid: string | null;
  simOperator: string | null;
  replace: boolean;
}

/** Толгой ба мөр бүрийн хэлбэрийг шалгана (сангүй). */
export function planRows(csv: string): { rows: Planned[]; errors: RowError[] } {
  let table;
  try {
    table = parseCsv(csv);
  } catch (err) {
    if (err instanceof CsvError) return { rows: [], errors: [{ line: err.line, field: null, message: err.message }] };
    throw err;
  }
  const errors: RowError[] = [];
  const col = (name: string): number => table.header.indexOf(name);
  const unknown = table.header.filter((h) => !KNOWN.includes(h));
  if (unknown.length > 0) errors.push({ line: 1, field: null, message: `үл мэдэгдэх багана: ${unknown.join(', ')}` });
  if (col('device_identifier') < 0 || (col('protocol') < 0 && col('model_id') < 0)) {
    errors.push({ line: 1, field: null, message: 'device_identifier ба protocol эсвэл model_id багана заавал' });
  }
  if ((col('unit_id') < 0) === (col('external_id') < 0)) {
    errors.push({ line: 1, field: null, message: 'unit_id эсвэл external_id баганын яг нэг нь' });
  }
  if (table.rows.length === 0) errors.push({ line: 1, field: null, message: 'мөр алга' });
  if (table.rows.length > MAX_ROWS) {
    errors.push({ line: 1, field: null, message: `${String(table.rows.length)} мөр — нэг файлд ≤ ${String(MAX_ROWS)}` });
  }
  if (errors.length > 0) return { rows: [], errors };

  const rows: Planned[] = [];
  const seenIdent = new Map<string, number>();
  const seenUnit = new Map<string, number>();
  const seenIccid = new Map<string, number>();
  for (const { line, values } of table.rows) {
    const get = (name: string): string => {
      const i = col(name);
      return i < 0 ? '' : (values[i] ?? '').trim();
    };
    const bad = (field: string, message: string): void => {
      errors.push({ line, field, message });
    };
    const byId = col('unit_id') >= 0;
    const unitValue = byId ? get('unit_id').toLowerCase() : get('external_id');
    if (byId ? !UUID.test(unitValue) : unitValue.length === 0 || unitValue.length > 128) {
      bad(byId ? 'unit_id' : 'external_id', byId ? 'UUID биш' : 'хоосон эсвэл 128-аас урт');
    }
    const ident = get('device_identifier');
    if (!DEVICE_RE.identifier.test(ident)) bad('device_identifier', '4–32 тэмдэгт: тоо, латин үсэг, _ -');
    const protocol = get('protocol').toLowerCase();
    const modelId = get('model_id').toLowerCase();
    if (modelId !== '' && (modelId.length > 64 || !MODEL_ID.test(modelId))) bad('model_id', 'загварын id (teltonika-fmb920)');
    if (protocol === '' && modelId === '') {
      bad('protocol', 'protocol эсвэл model_id');
    } else if (protocol !== '' && !(PROTOCOLS as readonly string[]).includes(protocol)) {
      bad('protocol', `${PROTOCOLS.join(', ')}-ийн нэг`);
    }
    const model = get('model');
    if (model.length > 100) bad('model', '100-аас урт');
    const phone = get('sim_phone');
    if (phone !== '' && !DEVICE_RE.phone.test(phone)) bad('sim_phone', '+97699112233 хэлбэрээр');
    // Хэвлэсэн ICCID-д зай, жижиг f байж болно.
    const iccid = get('sim_iccid').replace(/\s/g, '').toUpperCase();
    if (iccid !== '' && !DEVICE_RE.iccid.test(iccid)) bad('sim_iccid', '89-өөр эхэлсэн 18–22 орон');
    const operator = get('sim_operator');
    if (operator.length > 50) bad('sim_operator', '50-аас урт');
    const replaceRaw = get('replace').toLowerCase();
    if (!['', 'true', 'false', '1', '0', 'yes', 'no'].includes(replaceRaw)) bad('replace', 'true/false');

    const dupIdent = seenIdent.get(ident);
    if (dupIdent !== undefined) bad('device_identifier', `${String(dupIdent)}-р мөртэй давхардсан`);
    seenIdent.set(ident, line);
    const unitKey = `${byId ? 'id' : 'ext'}:${unitValue}`;
    const dupUnit = seenUnit.get(unitKey);
    if (dupUnit !== undefined) bad(byId ? 'unit_id' : 'external_id', `${String(dupUnit)}-р мөртэй ижил машин`);
    seenUnit.set(unitKey, line);
    if (iccid !== '') {
      const dupIccid = seenIccid.get(iccid);
      if (dupIccid !== undefined) bad('sim_iccid', `${String(dupIccid)}-р мөртэй давхардсан`);
      seenIccid.set(iccid, line);
    }

    rows.push({
      line,
      unitRef: { kind: byId ? 'id' : 'external', value: unitValue },
      deviceIdentifier: ident,
      protocol,
      modelId: modelId === '' ? null : modelId,
      model: model === '' ? null : model,
      simPhone: phone === '' ? null : phone,
      simIccid: iccid === '' ? null : iccid,
      simOperator: operator === '' ? null : operator,
      replace: ['true', '1', 'yes'].includes(replaceRaw),
    });
  }
  return { rows, errors };
}

const isUniqueViolation = (err: unknown): err is { constraint?: string; detail?: string } =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';

/** Алдааг буцаахад шидэх (transaction-ийг буцаана). */
class ImportRejected extends Error {
  constructor(readonly errors: RowError[]) {
    super('import rejected');
  }
}

/** Туршилтын INSERT-ийг буцаах (probe). */
class ProbeRollback extends Error {}

const PROBE_INSERT_SQL = `INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, sim_iccid)
  SELECT $1, u, d, pr, i FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[]) AS t(u, d, pr, i)`;
const PROBE_FREE_SQL = `UPDATE devices SET removed_at = now(), updated_at = now()
  WHERE tenant_id = $1 AND removed_at IS NULL
    AND (unit_id = ANY($2::uuid[]) OR device_identifier = ANY($3::text[]) OR sim_iccid = ANY($4::text[]))`;

const iccids = (rows: Planned[]): string[] => rows.flatMap((r) => (r.simIccid === null ? [] : [r.simIccid]));

@Controller('v1/devices/import')
export class DevicesImportController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  /** OpenAPI `importDevices`. */
  @Post()
  @HttpCode(200)
  async import(
    @CurrentPrincipal() p: Principal,
    @Body() body: unknown,
  ): Promise<{ dry_run: boolean; installed: number; replaced: number }> {
    if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
    const parsed = ImportBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const { csv, dry_run: dryRun } = parsed.data;
    const plan = planRows(csv);
    if (plan.errors.length > 0) throw new UnprocessableEntityException({ message: 'CSV буруу', errors: plan.errors });
    const rows = plan.rows;

    let result: { dry_run: boolean; installed: number; replaced: number };
    try {
      result = await this.db.withTenant(p.tenantId, async (tx) => {
        // Машин: ACL-ээр харагдах, id-ийн дарааллаар түгжинэ.
        const ids = rows.filter((r) => r.unitRef.kind === 'id').map((r) => r.unitRef.value);
        const exts = rows.filter((r) => r.unitRef.kind === 'external').map((r) => r.unitRef.value);
        const units = await tx.query<{ id: string; external_id: string | null }>(
          `SELECT u.id::text, u.external_id FROM units u
            WHERE u.tenant_id = $1 AND (u.id = ANY($3::uuid[]) OR u.external_id = ANY($4::text[]))
              AND u.id IN (SELECT unit_id FROM app.visible_unit_ids($2))
            ORDER BY u.id
            FOR NO KEY UPDATE`,
          [p.tenantId, p.userId, ids, exts],
        );
        const byId = new Set(units.map((u) => u.id));
        const byExt = new Map(units.filter((u) => u.external_id !== null).map((u) => [u.external_id, u.id]));
        const errors: RowError[] = [];
        for (const r of rows) {
          const id = r.unitRef.kind === 'id' ? (byId.has(r.unitRef.value) ? r.unitRef.value : undefined) : byExt.get(r.unitRef.value);
          if (id === undefined) {
            errors.push({ line: r.line, field: r.unitRef.kind === 'id' ? 'unit_id' : 'external_id', message: 'машин олдсонгүй' });
          } else {
            r.unitId = id;
          }
        }
        const unitIds = rows.flatMap((r) => (r.unitId === undefined ? [] : [r.unitId]));
        // Загвар: байх, хуучраагүй, протокол таарах; протокол ба нэрийг загвараас бөглөнө.
        const models = await loadModels(
          tx,
          rows.flatMap((r) => (r.modelId === null ? [] : [r.modelId])),
        );
        for (const r of rows) {
          if (r.modelId === null) continue;
          const m = models.get(r.modelId);
          const problem = modelProblem(m, r.protocol === '' ? undefined : r.protocol);
          if (problem !== null || m === undefined) {
            errors.push({ line: r.line, field: 'model_id', message: problem ?? '' });
            continue;
          }
          r.protocol = m.protocol;
          r.model ??= m.name;
        }
        if (errors.length === 0 && new Set(unitIds).size !== unitIds.length) {
          // unit_id ба external_id нь ижил машиныг заасан (planRows барихгүй) — зөвхөн нэг багана тул болохгүй ч хамгаалалт.
          errors.push({ line: 1, field: null, message: 'нэг машин хоёр мөрөнд' });
        }

        // Энэ tenant-ийн идэвхтэй төхөөрөмж (RLS): машинд байгаа ба replace-гүй; танигч эсвэл SIM өөр машинд.
        const active = await tx.query<{ unit_id: string; device_identifier: string; sim_iccid: string | null }>(
          `SELECT unit_id::text, device_identifier, sim_iccid FROM devices
            WHERE tenant_id = $1 AND removed_at IS NULL
              AND (unit_id = ANY($2::uuid[]) OR device_identifier = ANY($3::text[]) OR sim_iccid = ANY($4::text[]))`,
          [p.tenantId, unitIds, rows.map((r) => r.deviceIdentifier), iccids(rows)],
        );
        const replacing = new Set(rows.filter((r) => r.replace && r.unitId !== undefined).map((r) => r.unitId));
        const activeUnits = new Set(active.map((a) => a.unit_id));
        for (const r of rows) {
          if (r.unitId === undefined) continue;
          if (activeUnits.has(r.unitId) && !r.replace) {
            errors.push({ line: r.line, field: 'replace', message: 'машинд идэвхтэй төхөөрөмж байна — replace=true' });
          }
          const holder = active.find((a) => a.device_identifier === r.deviceIdentifier);
          // Солигдож буй машинд байгаа бол чөлөөлөгдөнө.
          if (holder !== undefined && !replacing.has(holder.unit_id)) {
            errors.push({ line: r.line, field: 'device_identifier', message: 'өөр машинд суурилуулсан' });
          }
          const simHolder = r.simIccid === null ? undefined : active.find((a) => a.sim_iccid === r.simIccid);
          if (simHolder !== undefined && !replacing.has(simHolder.unit_id)) {
            errors.push({ line: r.line, field: 'sim_iccid', message: 'өөр төхөөрөмжид бүртгэлтэй' });
          }
        }
        if (errors.length > 0) throw new ImportRejected(errors.sort((a, b) => a.line - b.line));

        const replaced = active.filter((a) => replacing.has(a.unit_id)).length;
        if (dryRun) return { dry_run: true, installed: rows.length, replaced };

        if (replacing.size > 0) {
          await tx.query(
            `UPDATE devices SET removed_at = now(), updated_at = now()
              WHERE tenant_id = $1 AND unit_id = ANY($2::uuid[]) AND removed_at IS NULL`,
            [p.tenantId, [...replacing]],
          );
        }
        await tx.query(
          `INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, model, sim_phone, sim_iccid, sim_operator,
               model_id)
           SELECT $1, u, d, pr, m, s, i, o, mi
             FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[])
               AS t(u, d, pr, m, s, i, o, mi)`,
          [
            p.tenantId,
            unitIds,
            rows.map((r) => r.deviceIdentifier),
            rows.map((r) => r.protocol),
            rows.map((r) => r.model),
            rows.map((r) => r.simPhone),
            rows.map((r) => r.simIccid),
            rows.map((r) => r.simOperator),
            rows.map((r) => r.modelId),
          ],
        );
        return { dry_run: false, installed: rows.length, replaced };
      });
    } catch (err) {
      if (err instanceof ImportRejected) throw new UnprocessableEntityException({ message: 'CSV буруу', errors: err.errors });
      if (isUniqueViolation(err)) throw await this.conflict(p, rows);
      throw err;
    }
    // dry_run: өөр tenant-д идэвхтэй танигчийг туршилтын INSERT-ээр шалгана (бичихгүй).
    if (result.dry_run && (await this.conflicts(p, rows)) !== null) throw await this.conflict(p, rows);
    return result;
  }

  /**
   * Өөр tenant-д идэвхтэй танигч: RLS-тэй хүснэгтэд PostgreSQL unique алдааны DETAIL-ийг (утгыг) нуудаг тул аль
   * мөр гэдгийг туршилтын INSERT-ээр (дараа нь буцаана) хоёр хуваан хайна — ≤ log2(2000) ≈ 11 transaction, зөвхөн
   * алдааны замд. Хариу аль tenant гэдгийг задруулахгүй.
   */
  private async conflict(p: Principal, rows: Planned[]): Promise<ConflictException> {
    let span = rows;
    let constraint = await this.conflicts(p, rows);
    while (span.length > 1) {
      const half = span.slice(0, Math.ceil(span.length / 2));
      const c = await this.conflicts(p, half);
      if (c === null) {
        span = span.slice(half.length);
      } else {
        span = half;
        constraint = c;
      }
    }
    const sim = constraint === 'devices_sim_iccid_active_key';
    return new ConflictException({
      message: sim ? 'SIM (ICCID) өөр төхөөрөмжид бүртгэлтэй байна' : 'танигч өөр машинд суурилуулсан байна',
      errors: [
        {
          line: span[0]?.line ?? 1,
          field: sim ? 'sim_iccid' : 'device_identifier',
          message: sim ? 'өөр төхөөрөмжид бүртгэлтэй' : 'өөр машинд суурилуулсан',
        },
      ],
    });
  }

  /**
   * `rows`-ийн аль нэг танигч эсвэл SIM өөр tenant-д идэвхтэй эсэх: энэ tenant-ийнхийг чөлөөлж INSERT хийгээд
   * үргэлж буцаана. Зөрчсөн constraint-ийн нэр (RLS-тэй ч ирнэ), эсвэл null.
   */
  private async conflicts(p: Principal, rows: Planned[]): Promise<string | null> {
    const units = rows.flatMap((r) => (r.unitId === undefined ? [] : [r.unitId]));
    const idents = rows.map((r) => r.deviceIdentifier);
    try {
      await this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(PROBE_FREE_SQL, [p.tenantId, units, idents, iccids(rows)]);
        await tx.query(PROBE_INSERT_SQL, [
          p.tenantId,
          units,
          idents,
          rows.map((r) => r.protocol),
          rows.map((r) => r.simIccid),
        ]);
        throw new ProbeRollback();
      });
    } catch (err) {
      if (err instanceof ProbeRollback) return null;
      if (isUniqueViolation(err)) return err.constraint ?? 'unknown';
      throw err;
    }
    return null;
  }
}
