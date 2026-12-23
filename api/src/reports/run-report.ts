import type { ReportJob } from '../db/reports-db';
import { csvHead, csvRow, Sheet, workbook } from './files';
import { fileKey, PAGE_ROWS, pageKey, type ReportResult } from './result';
import type { Points } from './segments';
import { DEFS, type Row, type TableKey, Totals, unitRows } from './tables';
import { dayStarts, Zone } from './zone';

/** Хэрэглэгчид ойлгомжтой, дахин оролдоод нэмэргүй алдаа (`report_runs.error`-ийн код). */
export class ReportRejected extends Error {
  constructor(readonly code: 'too_many_rows' | 'too_many_points' | 'timeout') {
    super(code);
    this.name = 'ReportRejected';
  }
}
export class ReportCancelled extends Error {}

export interface ReportIo {
  points(tenantId: string, unitId: string, from: number, to: number, signal: AbortSignal): Promise<Points>;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
}
export const MAX_ROWS = 300_000;
const READ_AHEAD = 4;
const PUT_PARALLEL = 8;
const JSON_TYPE = 'application/json';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Нэг хүснэгт: мөр ирэх бүрд хуудас, XLSX, CSV гурвыг зэрэг бичнэ. */
class TableWriter {
  rows = 0;
  readonly totals: Totals;
  readonly sheet: Sheet;
  #page: Row[] = [];
  #pages = 0;
  readonly #csv: Buffer[];

  constructor(
    readonly key: TableKey,
    index: number,
    private readonly zone: Zone,
    private readonly putPage: (table: string, page: number, body: Buffer) => Promise<void>,
  ) {
    this.totals = new Totals(DEFS[key]);
    this.sheet = new Sheet(DEFS[key].title, index, DEFS[key].columns, zone);
    this.#csv = [Buffer.from(csvHead(DEFS[key].columns), 'utf8')];
  }

  async add(rows: readonly Row[]): Promise<void> {
    if (rows.length === 0) return;
    this.rows += rows.length;
    this.sheet.write(rows);
    this.#csv.push(Buffer.from(rows.map((r) => csvRow(r, DEFS[this.key].columns, this.zone)).join(''), 'utf8'));
    for (const r of rows) {
      this.totals.add(r);
      this.#page.push(r);
      if (this.#page.length === PAGE_ROWS) await this.#flush();
    }
  }
  /** Хоосон хүснэгт ч нэг хуудастай. */
  async end(): Promise<Buffer> {
    if (this.#page.length > 0 || this.#pages === 0) await this.#flush();
    return Buffer.concat(this.#csv);
  }
  async #flush(): Promise<void> {
    const body = Buffer.from(JSON.stringify(this.#page), 'utf8');
    this.#page = [];
    this.#pages += 1;
    await this.putPage(this.key, this.#pages, body);
  }
}

export interface RunOptions {
  signal: AbortSignal;
  /** Дууссан машины тоо. */
  onProgress: (done: number) => void;
}

/**
 * Нэг тайлан: машин бүрийн цэгийг дарааллаар уншиж (4 урьдчилан), мөр болгож, S3-д бичнэ. Хамгийн ихдээ хэдхэн машины
 * цэг санах ойд байна. `keys` дуудагчийнх: алдаа, цуцлалтын дараа бичсэн объектоо устгана.
 */
export async function runReport(job: ReportJob, io: ReportIo, keys: string[], o: RunOptions): Promise<ReportResult> {
  const zone = new Zone(job.timezone);
  const days = dayStarts(zone, job.from_date, job.to_date);
  const from = days[0] ?? 0;
  const to = days.at(-1) ?? 0;
  const puts = new Set<Promise<void>>();
  let failed: unknown;
  const put = async (key: string, body: Buffer, type: string): Promise<void> => {
    while (puts.size >= PUT_PARALLEL) await Promise.race(puts);
    if (failed !== undefined) throw failed as Error;
    keys.push(key);
    const p: Promise<void> = io
      .put(key, body, type)
      .catch((err: unknown) => {
        failed ??= err;
      })
      .finally(() => {
        puts.delete(p);
      });
    puts.add(p);
  };

  const writers = job.tables.map(
    (key, i) =>
      // 1-р хуудас нь «Тайлангийн тухай».
      new TableWriter(key, i + 2, zone, (table, page, body) => put(pageKey(job, table, page), body, JSON_TYPE)),
  );
  const wanted = new Set(job.tables);
  const ahead: Promise<Points>[] = [];
  let empty = 0;
  let total = 0;
  try {
    for (let i = 0; i < job.units.length; i++) {
      while (ahead.length < READ_AHEAD) {
        const u = job.units[i + ahead.length];
        if (!u) break;
        const read = io.points(job.tenant_id, u.id, from, to, o.signal);
        // Энэ амлалтыг хараахан хүлээж аваагүй байхад өөр машины алдаанаас болж зогсож болно.
        read.catch(() => undefined);
        ahead.push(read);
      }
      const points = await ahead.shift();
      const unit = job.units[i];
      if (!points || !unit) break;
      o.signal.throwIfAborted();
      if (points.length === 0) empty += 1;
      const rows = unitRows(unit, points, zone, days, wanted);
      for (const w of writers) {
        const list = rows[w.key] ?? [];
        total += list.length;
        if (total > MAX_ROWS) throw new ReportRejected('too_many_rows');
        await w.add(list);
      }
      o.onProgress(i + 1);
      // Тооцоо event loop-ийг түгжихгүй: түрээс сунгах, /healthz хариулна.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    const sheets = [];
    const tables: ReportResult['tables'] = [];
    for (const w of writers) {
      const csv = await w.end();
      await put(fileKey(job, `${w.key}.csv`), csv, 'text/csv; charset=utf-8');
      const totalRow = w.totals.row();
      sheets.push({ name: DEFS[w.key].title, entry: w.sheet.end(totalRow) });
      tables.push({ key: w.key, title: DEFS[w.key].title, columns: DEFS[w.key].columns, rows: w.rows, total: totalRow });
    }
    const result: ReportResult = {
      units: job.units.length,
      units_hidden: job.units_hidden,
      units_without_data: empty,
      tables,
    };
    await put(fileKey(job, 'report.xlsx'), workbook(about(job, result, zone), sheets), XLSX_TYPE);
    await Promise.all(puts);
    if (failed !== undefined) throw failed as Error;
    return result;
  } finally {
    // Дуудагч keys-ийг устгахаас өмнө явж буй бичилт дуусна.
    await Promise.all(puts);
  }
}

function about(job: ReportJob, r: ReportResult, zone: Zone): [string, string][] {
  return [
    ['Байгууллага', job.tenant_name],
    ['Хугацаа', `${job.from_date} – ${job.to_date}`],
    ['Цагийн бүс', job.timezone],
    ['Хамрах хүрээ', `${job.scope_label} (${String(r.units)} машин)`],
    ...(r.units_hidden > 0
      ? ([['Орхигдсон', `${String(r.units_hidden)} машиныг харах эрх хасагдсан эсвэл устгасан`]] as [string, string][])
      : []),
    ['Мэдээлэлгүй машин', String(r.units_without_data)],
    ['Үүсгэсэн', zone.text(Date.now())],
    ['Зогсолт', 'Хурд 3 км/ц-ээс бага, 5 минут ба түүнээс удаан. Түр зогсолт: 30 секундээс 5 минут.'],
    [
      'Холбоогүй гүйлт',
      'Мэдээлэл 5 минутаас удаан тасарсан үед туулсан шулуун зай. Гүйлтэд орсон, дундаж хурдад ороогүй. Бодит зам үүнээс урт байж болно.',
    ],
    ['Дээд хурд', '200 км/ц-ээс их хурдыг GPS-ийн алдаа гэж үзэж оруулаагүй.'],
  ];
}
