import { z } from 'zod';
import { LANGUAGES } from '../i18n/t';
import { Measures } from '../common/measures';
import type { Cell } from './tables';

/** Дэлгэцийн нэг хуудас = S3-ийн нэг объект: API тайлан бүхэлд нь уншихгүй. */
export const PAGE_ROWS = 500;

const CellSchema: z.ZodType<Cell> = z.union([z.string(), z.number(), z.null()]);
export const RowsSchema = z.array(z.array(CellSchema));
/** Графикийн бэлэн утга: дэлгэц, PDF хоёр нэг тооноос зурна. `values[цуврал][шошго]`. */
export const Chart = z.object({
  key: z.string(),
  title: z.string(),
  unit: z.string(),
  /** `day` — `labels` нь `YYYY-MM-DD` дараалсан; `unit` — машины нэр, ихээс нь. */
  kind: z.enum(['day', 'unit']),
  series: z.array(z.string()),
  labels: z.array(z.string()),
  values: z.array(z.array(z.number())),
  /** Багтаагүй машины тоо. */
  more: z.number(),
});
export type Chart = z.infer<typeof Chart>;
/** Нэг мэдрэгчийн өдрийн бага, дундаж, их. Утгагүй өдөр null: 0 гэж зурахгүй. */
export const SensorChart = z.object({
  unit: z.string(),
  sensor: z.string(),
  /** Хэмжих нэгж; хоосон байж болно. */
  measure: z.string(),
  labels: z.array(z.string()),
  min: z.array(z.number().nullable()),
  max: z.array(z.number().nullable()),
  avg: z.array(z.number().nullable()),
});
export type SensorChart = z.infer<typeof SensorChart>;

/** `report_runs.result`. Багана нь кодод (`DEFS`) биш энд хадгалагдана: хуучин тайлан шинэ хувилбарт ч зөв уншигдана. */
export const ReportResult = z.object({
  /** Хүснэгт, багана, тайлбар, файлын хэл: гаргах үед захиалагчийн сонгосон. */
  language: z.enum(LANGUAGES).default('mn'),
  /** Хүснэгтийн утга ямар нэгжээр гарсан: гаргах үед захиалагчийн сонгосон. Хуучин тайланд алга. */
  measures: Measures.optional(),
  /** `compare` хүснэгтийн өмнөх үе, хоёр өдөр хоёулаа орно. */
  previous: z.object({ from_date: z.string(), to_date: z.string() }).optional(),
  units: z.number(),
  units_hidden: z.number(),
  units_without_data: z.number(),
  tables: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      columns: z.array(z.object({ key: z.string(), label: z.string(), type: z.string() })),
      rows: z.number(),
      total: z.array(CellSchema).nullable(),
    }),
  ),
  // Эдгээргүй хуучин тайлан 30 хоног үлдэнэ.
  charts: z.array(Chart).default([]),
  sensor_charts: z.array(SensorChart).default([]),
  sensor_charts_more: z.number().default(0),
  map: z.boolean().default(false),
  pdf: z.boolean().default(false),
});
export type ReportResult = z.infer<typeof ReportResult>;

/** Оролдлого бүр өөр замд бичнэ: түрээсээ алдсан процесс файлаа устгахад дараагийн оролдлогынх хэвээр үлдэнэ. */
export interface RunRef {
  tenant_id: string;
  id: string;
  attempt: number;
}
export const fileKey = (r: RunRef, name: string): string => `reports/${r.tenant_id}/${r.id}/${String(r.attempt)}/${name}`;
export const pageKey = (r: RunRef, table: string, page: number): string => fileKey(r, `${table}/${String(page)}.json`);
