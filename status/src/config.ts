export interface Config {
  host: string;
  port: number;
  dataDir: string;
  intervalS: number;
  webUrl: string;
  apiUrl: string;
  loginUrl: string;
  mapUrl: string | null;
  device: { host: string; port: number } | null;
}

export function readConfig(env: Record<string, string | undefined>): Config {
  const get = (name: string): string | null => {
    const v = env[name]?.trim();
    return v ? v : null;
  };
  const url = (name: string): string | null => {
    const v = get(name);
    if (v === null) return null;
    if (!URL.canParse(v) || !/^https?:/.test(v)) throw new Error(`${name}: http(s) хаяг биш`);
    return v.replace(/\/+$/, '');
  };
  const required = (name: string): string => {
    const v = url(name);
    if (v === null) throw new Error(`${name}: заавал`);
    return v;
  };
  const int = (name: string, fallback: number, min: number, max: number): number => {
    const v = get(name);
    const n = v === null ? fallback : Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name}: ${min}–${max}`);
    return n;
  };
  const addr = get('STATUS_DEVICE_ADDR');
  const m = addr === null ? null : /^([\w.-]+):(\d{1,5})$/.exec(addr);
  if (addr !== null && !m) throw new Error('STATUS_DEVICE_ADDR: host:port биш');
  return {
    host: get('STATUS_HOST') ?? '127.0.0.1',
    port: int('STATUS_PORT', 3400, 0, 65_535),
    dataDir: get('STATUS_DATA_DIR') ?? 'data',
    intervalS: int('STATUS_INTERVAL_S', 60, 5, 600),
    webUrl: required('STATUS_WEB_URL'),
    apiUrl: required('STATUS_API_URL'),
    loginUrl: required('STATUS_LOGIN_URL'),
    mapUrl: url('STATUS_MAP_URL'),
    device: m ? { host: m[1] ?? '', port: Number(m[2]) } : null,
  };
}
