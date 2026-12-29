import { describe, expect, it } from 'vitest';
import { addressKey, addressText, createAddressBook } from '@/addresses/addresses-api';

const reply = (data: unknown): Response => Response.json({ data });
const asked = (init: RequestInit | undefined) =>
  (JSON.parse(init?.body as string) as { points: { lat: number }[] }).points;

it('хаягийн мөр: геозон эхэнд, аль нь ч байхгүй бол null', () => {
  expect(addressText({ address: 'СБД, 8-р хороо', geofence: 'Агуулах' })).toBe('Агуулах · СБД, 8-р хороо');
  expect(addressText({ address: null, geofence: 'Агуулах' })).toBe('Агуулах');
  expect(addressText({ address: 'СБД', geofence: null })).toBe('СБД');
  expect(addressText({ address: null, geofence: null })).toBeNull();
  expect(addressText(undefined)).toBeNull();
});

describe('createAddressBook', () => {
  it('зэрэг асуусныг нэг хүсэлтэд; ойр цэг, өмнө асуусныг дахин асуухгүй; хугацаа дуусахад шинэчилнэ', async () => {
    const calls: number[][] = [];
    let now = 0;
    const book = createAddressBook(
      (_, init) => {
        const points = asked(init);
        calls.push(points.map((p) => p.lat));
        return Promise.resolve(reply(points.map((p) => ({ address: String(p.lat), geofence: null }))));
      },
      () => now,
    );
    const a = { lat: 47.90001, lon: 106.9 };
    const [x] = await Promise.all([
      book.find([a, { lat: 47.90003, lon: 106.9 }]),
      book.find([{ lat: 48, lon: 106.9 }]),
    ]);
    expect(x.get(addressKey(a))?.address).toBe('47.9');
    await book.find([a]);
    expect(calls).toEqual([[47.9, 48]]);
    now = 11 * 60_000;
    await book.find([a]);
    expect(calls).toHaveLength(2);
  });
  it('200-аас олон цэгийг хуваана', async () => {
    const sizes: number[] = [];
    const book = createAddressBook((_, init) => {
      const points = asked(init);
      sizes.push(points.length);
      return Promise.resolve(reply(points.map((p) => ({ address: String(p.lat), geofence: null }))));
    });
    const points = Array.from({ length: 450 }, (_, i) => ({ lat: 45 + i / 100, lon: 100 }));
    const found = await book.find(points);
    expect(sizes.sort((a, b) => a - b)).toEqual([50, 200, 200]);
    expect(points.every((p) => found.get(addressKey(p))?.address === String(Number(p.lat.toFixed(4))))).toBe(true);
  });
  it('алдааг санахгүй: дараагийн удаа дахин асууна', async () => {
    let n = 0;
    const book = createAddressBook(() =>
      Promise.resolve(
        (n += 1) === 1 ? new Response('{}', { status: 503 }) : reply([{ address: 'СБД', geofence: null }]),
      ),
    );
    const p = { lat: 47.9, lon: 106.9 };
    await expect(book.find([p])).rejects.toThrow();
    expect((await book.find([p])).get(addressKey(p))?.address).toBe('СБД');
  });
});
