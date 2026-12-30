// Машиныг файлаас бөөнөөр бүртгэх (`POST /v1/units/batch`, M06, M08).
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

export interface DeviceBody {
  device_identifier: string;
  model_id?: string;
  protocol?: string;
  sim_phone?: string;
  sim_iccid?: string;
  sim_operator?: string;
}
export type UnitBody = Record<string, unknown> & { device?: DeviceBody };

export const UnitResult = z.enum(['created', 'device_installed', 'unchanged']);
export type UnitResult = z.infer<typeof UnitResult>;
const Results = z.object({ data: z.array(z.object({ result: UnitResult })), units_left: z.number() });

export async function sendUnits(
  items: UnitBody[],
  validateOnly: boolean,
  fetchFn: typeof fetch = fetch,
): Promise<{ results: UnitResult[]; unitsLeft: number }> {
  const body = await call('units/batch', json('POST', { items, validate_only: validateOnly }), fetchFn, 60_000);
  const r = parse(Results, body);
  return { results: r.data.map((d) => d.result), unitsLeft: r.units_left };
}

const DeviceModel = z.object({
  id: z.string(),
  vendor: z.string(),
  name: z.string(),
  protocol: z.string(),
  port: z.number(),
});
export type DeviceModel = z.infer<typeof DeviceModel>;
export const listDeviceModels = async (fetchFn: typeof fetch = fetch): Promise<DeviceModel[]> =>
  parse(z.object({ data: z.array(DeviceModel) }), await call('device-models', {}, fetchFn)).data;
