import { z } from 'zod';
import type { Cell } from './tables';

/** Дэлгэцийн нэг хуудас = S3-ийн нэг объект: API тайлан бүхэлд нь уншихгүй. */
export const PAGE_ROWS = 500;

const CellSchema: z.ZodType<Cell> = z.union([z.string(), z.number(), z.null()]);
export const RowsSchema = z.array(z.array(CellSchema));
/** `report_runs.result`. Багана нь кодод (`DEFS`) биш энд хадгалагдана: хуучин тайлан шинэ хувилбарт ч зөв уншигдана. */
export const ReportResult = z.object({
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
