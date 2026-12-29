import { connect } from 'node:net';
import type { Config } from './config.ts';

export type State = 'ok' | 'slow' | 'down' | 'unknown';
/** Дэлгэцийн дараалал, нэр. */
export const COMPONENTS = {
  web: ['Вэб', 'Диспетчерийн самбар, тохиргоо'],
  login: ['Нэвтрэлт', 'Нэр, нууц үгээр нэвтрэх'],
  location: ['Бодит цагийн байршил', 'Машины хөдөлгөөн зураг дээр шинэчлэгдэх'],
  devices: ['Төхөөрөмжийн холболт', 'GPS төхөөрөмжөөс өгөгдөл хүлээж авах'],
  alerts: ['Анхааруулга', 'Хурд, геозон, асаалтын дүрэм шалгах'],
  messages: ['Мэдэгдэл хүргэх', 'И-мэйл, Telegram, компьютер, утас руу'],
  history: ['Түүх, аялал', 'Өнгөрсөн хугацааны маршрут, зогсолт'],
  reports: ['Тайлан', 'Тайлан гаргах, татах'],
  data: ['Бүртгэл', 'Машин, жолооч, захиалга үүсгэх, засах'],
  map: ['Газрын зураг', 'Суурь зураг'],
} as const;
export type Component = keyof typeof COMPONENTS;
export const IDS = Object.keys(COMPONENTS) as Component[];
/** API-ийн `getServiceStatus`-аас ирдэг хэсгүүд. */
const INNER = ['data', 'location', 'devices', 'alerts', 'messages', 'history', 'reports'] as const;

export interface Work {
  id: string;
  title: string;
  from: number;
  until: number;
}
export interface Result {
  /** Тохируулаагүй хэсэг байхгүй. */
  states: Partial<Record<Component, State>>;
  /** `null` — мэдэх боломжгүй: өмнөх нь хэвээр. */
  maintenance: Work[] | null;
}

const TIMEOUT_MS = 8_000;
const SLOW_MS = 4_000;

/** Хариу 500-аас бага бол ажиллаж байна; 4 секундээс удаан бол «удааширсан». */
async function http(url: string, okOnly = false): Promise<State> {
  const at = performance.now();
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    await res.arrayBuffer();
    if (okOnly ? !res.ok : res.status >= 500) return 'down';
  } catch {
    return 'down';
  }
  return performance.now() - at > SLOW_MS ? 'slow' : 'ok';
}

const tcp = (host: string, port: number): Promise<State> =>
  new Promise((resolve) => {
    const s = connect({ host, port });
    const end = (state: State): void => {
      s.destroy();
      resolve(state);
    };
    s.setTimeout(TIMEOUT_MS, () => {
      end('down');
    });
    s.once('connect', () => {
      end('ok');
    });
    s.once('error', () => {
      end('down');
    });
  });

const isState = (v: unknown): v is State => v === 'ok' || v === 'slow' || v === 'down' || v === 'unknown';
const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? { ...v } : {});

export function parseApi(body: unknown): Pick<Result, 'maintenance'> & { inner: Record<(typeof INNER)[number], State> } {
  const { services, maintenance } = record(body);
  const s = record(services);
  const inner = Object.fromEntries(INNER.map((k) => [k, isState(s[k]) ? s[k] : 'unknown'])) as Record<(typeof INNER)[number], State>;
  if (!Array.isArray(maintenance)) return { inner, maintenance: null };
  const works: Work[] = [];
  for (const m of maintenance.slice(0, 5).map(record)) {
    const from = Date.parse(String(m['work_from']));
    const until = Date.parse(String(m['until']));
    if (typeof m['title'] === 'string' && Number.isFinite(from) && Number.isFinite(until))
      works.push({ id: String(m['id']), title: m['title'].slice(0, 200), from, until });
  }
  return { inner, maintenance: works };
}

async function api(base: string): Promise<ReturnType<typeof parseApi>> {
  try {
    const res = await fetch(`${base}/v1/service-status`, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseApi(await res.json());
  } catch {
    // API хариугүй бол бүртгэл ажиллахгүй нь тодорхой, бусдыг нь эндээс мэдэх боломжгүй.
    return { ...parseApi(null), inner: { ...parseApi(null).inner, data: 'down' } };
  }
}

export async function runChecks(c: Config): Promise<Result> {
  const [web, login, map, device, { inner, maintenance }] = await Promise.all([
    http(c.webUrl),
    http(`${c.loginUrl}/.well-known/openid-configuration`, true),
    c.mapUrl ? http(c.mapUrl) : null,
    c.device ? tcp(c.device.host, c.device.port) : null,
    api(c.apiUrl),
  ]);
  return {
    states: {
      ...inner,
      web,
      login,
      // Гаднаас холбогдож чадахгүй бол дотроо хэвийн байсан ч төхөөрөмжид ажиллахгүй.
      ...(device === 'down' || (device && inner.devices === 'unknown') ? { devices: device } : {}),
      ...(map ? { map } : {}),
    },
    maintenance,
  };
}
