// Замын үйлчилгээний орлуулга: хөрш хоёр цэг бүр 5 км, 500 секунд.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

type Road = 'ok' | 'none' | 'down';
interface LatLon {
  lat: number;
  lon: number;
}
const encode = (points: readonly LatLon[]): string => {
  let [a, b, out] = [0, 0, ''];
  const put = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    for (; n >= 32; n >>= 5) out += String.fromCharCode(((n & 31) | 32) + 63);
    out += String.fromCharCode(n + 63);
  };
  for (const p of points) {
    const [y, x] = [Math.round(p.lat * 1e6), Math.round(p.lon * 1e6)];
    put(y - a);
    put(x - b);
    [a, b] = [y, x];
  }
  return out;
};

export interface FakeValhalla {
  url: string;
  road: Road;
  close(): void;
}
export async function fakeValhalla(): Promise<FakeValhalla> {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      const { road } = fake;
      const { locations } = JSON.parse(raw) as { locations: LatLon[] };
      res.statusCode = road === 'ok' ? 200 : road === 'none' ? 400 : 503;
      const legs = locations.slice(1).map((l, i) => ({ shape: encode([locations[i] ?? l, l]), summary: { time: 500, length: 5 } }));
      res.end(JSON.stringify(road === 'ok' ? { trip: { legs } } : road === 'none' ? { error_code: 442 } : {}));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const fake: FakeValhalla = {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    road: 'ok',
    close: () => server.close(),
  };
  return fake;
}
