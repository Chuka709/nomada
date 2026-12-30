// nginx-ийн жинхэнэ тохиргоог жинхэнэ nginx дээр шалгана (Docker хэрэгтэй): `pnpm test:router`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { parseLine } from '../src/log.ts';
import { Stages } from '../src/stage.ts';
import { Watcher } from '../src/watch.ts';

const docker = (...args: string[]): string => execFileSync('docker', args, { encoding: 'utf8', timeout: 60_000 }).trim();
const root = new URL('..', import.meta.url).pathname;
const image = /image: (\S+)/.exec(readFileSync(join(root, 'compose.yaml'), 'utf8'))?.[1] ?? '';

// Хоёр хувилбарын оронд хуурамч серверүүдийг мөн тэр nginx дотор: хостын сүлжээнээс (Docker Desktop, CI) хамаарахгүй.
// `broken` файл байвал шинэ хувилбар холболтыг хариугүй тасална.
const fake = (name: string, port: number, file: string): string => `server {
  listen ${port};
  access_log /srv/release/log/upstream.log upstream;
  set $broken 0;
  if (-f /srv/release/broken) { set $broken ${name.startsWith('canary') ? 1 : 0}; }
  if ($broken) { return 444; }
  add_header x-host $http_host;
  add_header x-for $http_x_forwarded_for;
  location / { return 200 "${name}"; }
  location /_next/static/ { return 404; }
  location = /_next/static/${file} { return 200 "${name}"; }
}`;
const FAKES = [
  "log_format upstream '$request_method $server_port';",
  fake('stable-web', 9001, 'old.js'),
  fake('canary-web', 9002, 'new.js'),
  fake('stable-api', 9003, '-'),
  fake('canary-api', 9004, '-'),
].join('\n');

let stages: Stages;
let id = '';
let web = '';
let api = '';
const get = async (url: string, cookie = '', method = 'GET'): Promise<{ status: number; body: string; headers: Headers }> => {
  const res = await fetch(url, { method, headers: { connection: 'close', ...(cookie ? { cookie } : {}) }, signal: AbortSignal.timeout(10_000) });
  return { status: res.status, body: await res.text(), headers: res.headers };
};
const EARLY = 'a=1; nomada_ring=early; b=2';

before(async () => {
  stages = new Stages(mkdtempSync(join(tmpdir(), 'nomada-router-')));
  chmodSync(stages.dir, 0o755);
  const uid = String(process.getuid?.() ?? 1000);
  const conf = join(stages.dir, 'fakes.conf');
  writeFileSync(conf, FAKES);
  const env = { STABLE_WEB: '127.0.0.1:9001', CANARY_WEB: '127.0.0.1:9002', STABLE_API: '127.0.0.1:9003', CANARY_API: '127.0.0.1:9004' };
  id = docker(
    'run', '-d', '--rm', '--user', uid, '-p', '127.0.0.1::8080', '-p', '127.0.0.1::8081',
    '--tmpfs', `/etc/nginx/conf.d:uid=${uid}`, '-v', `${join(root, 'nginx/default.conf.template')}:/etc/nginx/templates/default.conf.template:ro`,
    '-v', `${stages.dir}:/srv/release`, '-v', `${conf}:/etc/nginx/templates/fakes.conf.template:ro`, ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), image,
  );
  web = `http://${docker('port', id, '8080')}`;
  api = `http://${docker('port', id, '8081')}`;
  for (let i = 0; ; i++) {
    try {
      await get(web);
      break;
    } catch (err) {
      if (i > 40) throw err;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
});
after(() => {
  if (id) docker('rm', '-f', id);
  rmSync(stages.dir, { recursive: true, force: true });
});

describe('хувилбар сонгогч', () => {
  it('гаргалтгүй: cookie-тэй ч бүгд одоогийн хувилбарт', async () => {
    assert.equal((await get(web, EARLY)).body, 'stable-web');
    assert.equal((await get(api)).body, 'stable-api');
  });
  it('early: зөвхөн cookie-тэй хөтөч; API түлхүүр одоогийнхоороо', async () => {
    stages.set('early', 'тест');
    assert.equal((await get(web, EARLY)).body, 'canary-web');
    assert.equal((await get(web)).body, 'stable-web');
    assert.equal((await get(web, 'nomada_ring=earlyx')).body, 'stable-web');
    assert.equal((await get(web, 'nomada_ring=')).body, 'stable-web');
    assert.equal((await get(api, EARLY)).body, 'stable-api');
  });
  it('нээлттэй хуудас нөгөө хувилбарынхаа файлыг авна; байхгүй файл 404', async () => {
    assert.equal((await get(`${web}/_next/static/new.js`)).body, 'canary-web');
    assert.equal((await get(`${web}/_next/static/old.js`, EARLY)).body, 'stable-web');
    assert.equal((await get(`${web}/_next/static/none.js`)).status, 404);
  });
  it('host, клиентийн хаягийг дамжуулна', async () => {
    const r = await get(web);
    assert.equal(r.headers.get('x-host'), new URL(web).host);
    assert.match(r.headers.get('x-for') ?? '', /^\d+\.\d+\.\d+\.\d+$/);
  });
  it('all: бүгд шинэ хувилбарт', async () => {
    stages.set('all', 'тест');
    assert.equal((await get(web)).body, 'canary-web');
    assert.equal((await get(api)).body, 'canary-api');
  });
  it('шинэ хувилбар унахад хянагч буцааж, дараагийн хүсэлт одоогийн хувилбарт; бичих хүсэлт давтагдахгүй', async () => {
    const watcher = new Watcher(stages);
    assert.equal(watcher.tick(), null);
    writeFileSync(join(stages.dir, 'broken'), '');
    for (let i = 0; i < 6; i++) assert.equal((await get(web, '', 'POST')).status, 502);
    // nginx мөрийг хариу илгээсний дараа бичдэг.
    await new Promise((r) => setTimeout(r, 300));
    const reached = readFileSync(join(stages.dir, 'log', 'upstream.log'), 'utf8').split('\n');
    assert.equal(reached.filter((l) => l === 'POST 9002').length, 6);
    assert.match(watcher.tick() ?? '', /алдаа/);
    assert.equal((await get(web, EARLY)).body, 'stable-web');
    assert.equal((await get(api)).body, 'stable-api');
  });
  it('логт хаяг, cookie байхгүй, мөр бүр уншигдана', () => {
    const lines = readFileSync(stages.logFile, 'utf8').trimEnd().split('\n');
    assert.ok(lines.length > 12);
    // Статик файл (3 хүсэлт) ороогүй.
    assert.equal(lines.filter((l) => l.split(' ')[2] === '404').length, 0);
    for (const l of lines) {
      assert.match(l, /^[\d.]+ (stable|canary) \d{3} [\d.]+ [\d. :,-]+$/);
      assert.notEqual(parseLine(l), null);
    }
  });
});
