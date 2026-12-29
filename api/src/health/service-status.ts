import { connect } from 'node:net';

// Нийтийн төлөвийн хуудсанд (ADR-0028) зориулсан дотоод шалгалт: процесс бүрийн /metrics, /healthz-ийг уншиж
// зөвхөн «хэвийн, удааширсан, ажиллахгүй» гэсэн ерөнхий төлөв гаргана. Тоо, хаяг, алдааны текст гадагш гарахгүй.

export type State = 'ok' | 'slow' | 'down' | 'unknown';
export const SERVICES = ['data', 'location', 'devices', 'alerts', 'messages', 'history', 'reports'] as const;
export type Service = (typeof SERVICES)[number];

const TIMEOUT_MS = 2_000;
/** Уншаагүй бичлэг үүнээс олон бол дэлгэц хоцорч байна. Гацсан процессыг StallWatchdog өөрөө дахин асаадаг. */
const LAG_SLOW = 20_000;
const MESSAGE_SLOW_S = 300;
const REPORT_SLOW_S = 600;

/** Шалгах зүйл: `null` — тохируулаагүй (`unknown`). Дуудлага бүр унавал алдаа шиднэ. */
export interface Probes {
  database: () => Promise<unknown>;
  clickhouse: () => Promise<unknown>;
  valkey: () => Promise<unknown>;
  centrifugo: () => Promise<unknown>;
  kafka: (() => Promise<unknown>) | null;
  gateway: (() => Promise<string>) | null;
  stream: (() => Promise<string>) | null;
  alerts: (() => Promise<string>) | null;
  notify: (() => Promise<string>) | null;
  reports: (() => Promise<string>) | null;
}

/** Prometheus текстээс `name`-ийн хамгийн их утга; байхгүй бол 0. `label` — мөрөнд заавал байх шошго. */
export function metricMax(text: string, name: string, label = ''): number {
  let max = 0;
  for (const line of text.split('\n')) {
    if (!line.startsWith(name) || (line[name.length] !== '{' && line[name.length] !== ' ') || !line.includes(label)) continue;
    const v = Number(line.slice(line.lastIndexOf(' ') + 1));
    if (Number.isFinite(v)) max = Math.max(max, v);
  }
  return max;
}

const RANK: Record<State, number> = { ok: 0, unknown: 1, slow: 2, down: 3 };
const worst = (...s: State[]): State => s.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'ok');

/** Унасан бол `failed`, тохируулаагүй бол `unknown`, уншсан бол `read`-ийн дүгнэлт. */
async function check<T>(probe: (() => Promise<T>) | null, read: (v: T) => State = () => 'ok', failed: State = 'down'): Promise<State> {
  if (!probe) return 'unknown';
  try {
    return read(await probe());
  } catch {
    return failed;
  }
}
const lag = (group: string) => (m: string): State =>
  metricMax(m, 'stream_consumer_lag_records', `group="${group}"`) > LAG_SLOW ? 'slow' : 'ok';

export async function serviceStatus(p: Probes): Promise<Record<Service, State>> {
  // Нэг хуулбарыг нэг л удаа уншина.
  const once = <T>(probe: (() => Promise<T>) | null): (() => Promise<T>) | null => {
    if (!probe) return null;
    let r: Promise<T> | undefined;
    return () => (r ??= probe());
  };
  const stream = once(p.stream);
  const kafka = once(p.kafka);
  const clickhouse = once(p.clickhouse);
  const [data, kafkaS, gateway, core, live, cache, socket, ch, chLag, alerts, notify, reports] = await Promise.all([
    check(p.database),
    // Kafka тохируулаагүй нь бусдыг «тодорхойгүй» болгохгүй: gateway, stream өөрсдөө шалгагдана.
    kafka ? check(kafka) : Promise.resolve<State>('ok'),
    check(p.gateway),
    check(stream, lag('nomada-stream')),
    check(stream, lag('nomada-stream-centrifugo')),
    // Valkey, Centrifugo унавал байршил удааширна, зогсохгүй (docs/12).
    check(p.valkey, undefined, 'slow'),
    check(p.centrifugo, undefined, 'slow'),
    check(clickhouse),
    check(stream, lag('nomada-stream-clickhouse')),
    check(p.alerts, (m) => worst(lag('nomada-alerts')(m), lag('nomada-alerts-sink')(m))),
    check(p.notify, (m) => (metricMax(m, 'notify_oldest_due_seconds') > MESSAGE_SLOW_S ? 'slow' : 'ok')),
    check(p.reports, (m) => (metricMax(m, 'reports_oldest_queued_seconds') > REPORT_SLOW_S ? 'slow' : 'ok')),
  ]);
  return {
    data,
    location: worst(kafkaS, core, live, cache, socket),
    // Kafka унавал gateway төхөөрөмжид баталгаа өгөхгүй: өгөгдөл төхөөрөмжийн санах ойд үлдэнэ.
    devices: worst(kafkaS, gateway),
    alerts: worst(kafkaS, data, alerts),
    messages: worst(data, notify),
    // Stream зогссон ч хуучин түүх харагдана.
    history: worst(ch, chLag === 'down' ? 'slow' : chLag),
    reports: worst(ch, data, reports),
  };
}

export async function getText(url: string, init: RequestInit = {}): Promise<string> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
  return body;
}

/** `/healthz` 200 биш бол унасан; дараа нь `/metrics`. */
export const healthyMetrics = (base: string) => async (): Promise<string> => {
  await getText(`${base}/healthz`);
  return getText(`${base}/metrics`);
};

const dial = (host: string, port: number): Promise<void> =>
  new Promise((resolve, reject) => {
    const s = connect({ host, port });
    const end = (err?: Error): void => {
      s.destroy();
      if (err) reject(err);
      else resolve();
    };
    s.setTimeout(TIMEOUT_MS, () => { end(new Error('timeout')); });
    s.once('connect', () => { end(); });
    s.once('error', end);
  });

/** Broker-уудын ядаж нэг нь холболт авбал ажиллаж байна. */
export const anyBroker = (list: string) => (): Promise<void> =>
  Promise.any(
    list.split(',').map((b) => {
      const at = b.lastIndexOf(':');
      return dial(b.slice(0, at).trim(), Number(b.slice(at + 1)));
    }),
  );
