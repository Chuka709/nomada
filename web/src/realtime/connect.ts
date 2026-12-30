// Centrifugo-д холбогдож токены сувгуудын (tenant-ийн эсвэл бүлгийн) байршлыг store руу багцалж оруулна. Суваг нь серверт
// (токены `channels` claim) — клиент өөрөө ямар ч суваг руу бүртгүүлэхгүй (docs/05).
import type { NoFix, UnitsStore } from '@/units/units-store';
import { AuthRequiredError } from '@/units/load-states';
import { reconnectIfAsked } from './kick';
import { FLUSH_INTERVAL_MS, PositionBuffer } from './position-buffer';
import { parseNoFix, parsePublication } from './positions';
import { fetchRealtimeToken, RealtimeForbiddenError } from './realtime-token';

export type RealtimeStatus = 'connecting' | 'live' | 'reconnecting' | 'forbidden' | 'error';

/** Холбогдоно; буцаах функц нь салгаж, таймерыг зогсооно. */
export async function connectRealtime(
  store: UnitsStore,
  onStatus: (s: RealtimeStatus) => void,
  onAuthRequired: () => void,
): Promise<() => void> {
  onStatus('connecting');
  let first;
  try {
    first = await fetchRealtimeToken();
  } catch (err) {
    if (err instanceof RealtimeForbiddenError) onStatus('forbidden');
    else if (err instanceof AuthRequiredError) onAuthRequired();
    else {
      console.error('Бодит цагийн токен авч чадсангүй:', err);
      onStatus('error');
    }
    return () => undefined;
  }

  // Холболтын сан ~40 KB — газрын зураг шиг зөвхөн хэрэгтэй үед ачаална (docs/15).
  const { Centrifuge, UnauthorizedError } = await import('centrifuge');
  const buffer = new PositionBuffer();
  let noFix = new Map<string, NoFix>();
  const client = new Centrifuge(first.url, {
    token: first.token,
    name: 'nomada-web',
    // Хугацаа дуусахад шинэ токен; эрх хасагдсан бол UnauthorizedError — дахин оролдохгүй.
    getToken: async () => {
      try {
        return (await fetchRealtimeToken()).token;
      } catch (err) {
        if (err instanceof AuthRequiredError) onAuthRequired();
        if (err instanceof RealtimeForbiddenError || err instanceof AuthRequiredError) {
          throw new UnauthorizedError(err.message);
        }
        throw err;
      }
    },
  });

  let everConnected = false;
  client.on('connected', () => {
    everConnected = true;
    onStatus('live');
  });
  client.on('connecting', () => {
    onStatus(everConnected ? 'reconnecting' : 'connecting');
  });
  // Анхны холболт амжилтгүй (Centrifugo унтарсан үед хуудас нээсэн): клиент `connecting` төлөвтөө үлдэж дахин оролдоно,
  // шинэ `connecting` үйл явдал ирэхгүй. Энд мэдэгдэхгүй бол polling хэзээ ч эхлэхгүй.
  client.on('error', () => {
    if (!everConnected) onStatus('reconnecting');
  });
  client.on('disconnected', (ctx) => {
    if (reconnectIfAsked(client, ctx.code)) return;
    console.warn('Centrifugo салсан:', ctx.code, ctx.reason);
    onStatus('error');
  });
  client.on('publication', (ctx) => {
    buffer.add(parsePublication(ctx.data));
    for (const n of parseNoFix(ctx.data)) noFix.set(n.unit_id, n);
  });

  const timer = setInterval(() => {
    const batch = buffer.drain();
    if (batch.length > 0) store.getState().upsert(batch);
    if (noFix.size > 0) {
      store.getState().noFix([...noFix.values()]);
      noFix = new Map();
    }
  }, FLUSH_INTERVAL_MS);

  client.connect();
  return () => {
    clearInterval(timer);
    client.removeAllListeners();
    client.disconnect();
  };
}
