import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { parseApi, runChecks } from '../src/checks.ts';
import { readConfig } from '../src/config.ts';
import { loadHistory, loadNotes, saveHistory, saveNotes } from '../src/files.ts';
import { emptyHistory, record } from '../src/history.ts';
import { type Note, runNote } from '../src/notes.ts';
import { serve } from '../src/server.ts';

const env = { STATUS_WEB_URL: 'http://a', STATUS_API_URL: 'http://b/', STATUS_LOGIN_URL: 'http://c' };
const dir = await mkdtemp(join(tmpdir(), 'status-'));
after(() => rm(dir, { recursive: true }));
async function listen(handler: RequestListener) {
  const s = createServer(handler).listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const { port } = s.address() as AddressInfo;
  return { port, url: `http://127.0.0.1:${port}`, close: () => s.close() };
}
const unexpected = (t: string): void => {
  throw new Error(t);
};
const inner = { data: 'ok', location: 'slow', devices: 'ok', alerts: 'ok', messages: 'ok', history: 'ok', reports: 'ok' };

describe('config', () => {
  it('заавал хэсэг, буруу утга', () => {
    const c = readConfig({ ...env, STATUS_DEVICE_ADDR: 'gps.example.mn:5027', STATUS_MAP_URL: '' });
    assert.deepEqual([c.apiUrl, c.device, c.mapUrl, c.intervalS], ['http://b', { host: 'gps.example.mn', port: 5027 }, null, 60]);
    assert.throws(() => readConfig({ ...env, STATUS_WEB_URL: undefined }), /STATUS_WEB_URL/);
    assert.throws(() => readConfig({ ...env, STATUS_INTERVAL_S: '1' }), /STATUS_INTERVAL_S/);
    assert.throws(() => readConfig({ ...env, STATUS_DEVICE_ADDR: 'x' }), /STATUS_DEVICE_ADDR/);
  });
});

describe('runChecks', () => {
  it('бодит HTTP: дахин чиглүүлэлт хэвийн, 500 ба холбогдохгүй нь унасан', async () => {
    const s = await listen((req, res) => {
      if (req.url === '/v1/service-status') res.end(JSON.stringify({ services: inner, maintenance: [] }));
      else if (req.url === '/web') res.writeHead(307, { location: '/auth/login' }).end();
      else res.writeHead(req.url === '/map' ? 500 : 200).end();
    });
    const base = readConfig({ ...env, STATUS_WEB_URL: `${s.url}/web`, STATUS_API_URL: s.url, STATUS_LOGIN_URL: s.url, STATUS_MAP_URL: `${s.url}/map` });
    const r = await runChecks(base);
    assert.deepEqual(r, { states: { ...inner, web: 'ok', login: 'ok', map: 'down' }, maintenance: [] });
    assert.equal((await runChecks({ ...base, device: { host: '127.0.0.1', port: 1 } })).states.devices, 'down');
    s.close();
    const dead = (await runChecks(base)).states;
    assert.deepEqual([dead.web, dead.login, dead.data, dead.location, dead.reports], ['down', 'down', 'down', 'unknown', 'unknown']);
  });
  it('API-ийн танихгүй хариу «шалгаж чадсангүй» болно', () => {
    const p = parseApi({ services: { data: 'ok', alerts: 'boom' }, maintenance: [{ id: 'a', title: 'x', work_from: 'буруу', until: '2026-12-30T00:00:00Z' }] });
    assert.deepEqual([p.inner.data, p.inner.alerts, p.maintenance], ['ok', 'unknown', []]);
  });
});

describe('файл', () => {
  it('хадгалж, унших; эвдэрсэн түүхийг хажуу тийш тавина', async () => {
    assert.deepEqual(await loadHistory(dir, unexpected), emptyHistory());
    const h = emptyHistory();
    record(h, { states: { web: 'ok' }, maintenance: null }, Date.now(), 60);
    await saveHistory(dir, h);
    assert.deepEqual(await loadHistory(dir, unexpected), h);
    await writeFile(join(dir, 'history.json'), '{"version":');
    let warned = '';
    assert.deepEqual(await loadHistory(dir, (t) => (warned = t)), emptyHistory());
    assert.match(warned, /уншигдсангүй/);
    assert.ok((await readdir(dir)).some((f) => f.endsWith('.bad')));
  });
});

describe('runNote', () => {
  it('нээх, нэмэх, хаах; буруу команд алдаа', async () => {
    const notes: Note[] = [];
    runNote(notes, ['open', 'Саатал', 'Шалгаж байна'], 1);
    runNote(notes, ['add', '1', 'Олдсон'], 2);
    runNote(notes, ['close', '1', 'Зассан'], 3);
    assert.deepEqual(notes, [{ id: 1, title: 'Саатал', opened: 1, closed: 3, updates: [{ at: 1, text: 'Шалгаж байна' }, { at: 2, text: 'Олдсон' }, { at: 3, text: 'Зассан' }] }]);
    assert.throws(() => runNote(notes, ['add', '1', 'x'], 4), /хаагдсан/);
    assert.throws(() => runNote(notes, ['close', '9'], 4), /алга/);
    assert.throws(() => runNote(notes, ['open', 'Гарчиг'], 4), /хоосон/);
    assert.throws(() => runNote(notes, [], 4), /pnpm note open/);
    await saveNotes(dir, notes);
    assert.deepEqual(await loadNotes(dir), notes);
    await writeFile(join(dir, 'notes.json'), '[{"id":1,"title":"x"}]');
    await assert.rejects(loadNotes(dir), /бүтэц буруу/);
  });
});

it('сервер: хуудас, JSON, фонт, эрүүл байдал; бусад зам хаалттай', async () => {
  const h = emptyHistory();
  const s = await serve({ host: '127.0.0.1', port: 0, webUrl: 'http://a', intervalS: 60 }, { history: h, notes: () => Promise.resolve([]) });
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  assert.equal((await fetch(`${url}/healthz`)).status, 503);
  record(h, { states: { web: 'ok' }, maintenance: null }, Date.now(), 60);
  assert.equal((await fetch(`${url}/healthz`)).status, 200);
  const page = await fetch(url);
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  assert.match(await page.text(), /Бүх үйлчилгээ хэвийн/);
  assert.deepEqual(((await (await fetch(`${url}/status.json`)).json()) as { status: string }).status, 'ok');
  assert.equal((await fetch(`${url}/fonts/ibm-plex-sans-cyrillic-400-normal.woff2`)).headers.get('content-type'), 'font/woff2');
  for (const p of ['/fonts/../../package.json', '/fonts/%2e%2e/OFL.txt', '/data/history.json', '/.env']) assert.equal((await fetch(url + p)).status, 404, p);
  assert.equal((await fetch(url, { method: 'POST' })).status, 405);
  s.close();
});
