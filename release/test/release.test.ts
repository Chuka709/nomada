import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { finish, promote, Refused, rollback, start, type Targets } from '../src/commands.ts';
import { type Stats, verdict } from '../src/judge.ts';
import { parseLine } from '../src/log.ts';
import { Stages } from '../src/stage.ts';
import { Watcher } from '../src/watch.ts';

const NOW = Date.parse('2026-12-30T12:00:00Z');
const line = (ring: string, status: number, ago = 1, header = '0.050', total = '0.060'): string =>
  `${((NOW - ago * 1000) / 1000).toFixed(3)} ${ring} ${status} ${total} ${header}\n`;

describe('логийн мөр', () => {
  it('үр дүн, хугацаа', () => {
    assert.deepEqual(parseLine('1798632000.123 canary 200 0.060 0.050'), { at: 1798632000123, ring: 'canary', bad: false, seconds: 0.05 });
    assert.equal(parseLine('1798632000.123 stable 502 0.001 -')?.bad, true);
    assert.equal(parseLine('1798632000.123 stable 502 0.001 -')?.seconds, null);
    assert.equal(parseLine('1798632000.123 stable 404 0.001 0.001')?.bad, false);
  });
  it('хүлээж чадалгүй салсан нь алдаа, хуудас сольсон нь биш', () => {
    assert.equal(parseLine('1798632000.123 canary 499 7.200 -')?.bad, true);
    assert.equal(parseLine('1798632000.123 canary 499 0.300 -')?.bad, false);
  });
  it('эвдэрсэн, гадны мөрийг алгасна', () => {
    for (const bad of ['', 'x', '1798632000.1 other 200 0.1 0.1', '1798632000.1 canary', 'NaN canary 200 0.1 0.1']) assert.equal(parseLine(bad), null, bad);
  });
});

describe('буцаах эсэх', () => {
  const s = (total: number, errors: number, p95: number | null = 0.1, timed = total): Stats => ({ total, errors, p95, timed });
  it('цөөн алдаагаар буцаахгүй, 5 алдаанаас', () => {
    assert.equal(verdict(s(4, 4), s(1000, 0)), null);
    assert.match(verdict(s(5, 5), s(1000, 0)) ?? '', /алдаа 100\.0% \(5\/5\)/);
  });
  it('2%-иас их байх ёстой', () => {
    assert.equal(verdict(s(250, 5), s(1000, 0)), null);
    assert.notEqual(verdict(s(249, 5), s(1000, 0)), null);
  });
  it('хоёулаа муудвал (сан унасан) буцаахгүй', () => {
    assert.equal(verdict(s(100, 50), s(100, 50)), null);
    assert.notEqual(verdict(s(100, 50), s(100, 10)), null);
  });
  it('удаашрал: одоогийнхоос 2 дахин, 1 секундээс их', () => {
    assert.equal(verdict(s(50, 0, 0.9), s(50, 0, 0.1)), null);
    assert.match(verdict(s(50, 0, 1.1), s(50, 0, 0.1)) ?? '', /p95 1\.10/);
    assert.equal(verdict(s(50, 0, 1.9), s(50, 0, 1)), null);
    assert.equal(verdict(s(49, 0, 9), s(50, 0, 0.1)), null);
  });
  it('харьцуулах хүсэлтгүй бол 3 секунд', () => {
    assert.equal(verdict(s(50, 0, 2.9), s(0, 0, null)), null);
    assert.notEqual(verdict(s(50, 0, 3.1), s(0, 0, null)), null);
  });
});

let stages: Stages;
const stagedAt = (ms: number): void => {
  utimesSync(join(stages.dir, stages.current()), ms / 1000, ms / 1000);
};
beforeEach(() => {
  stages = new Stages(mkdtempSync(join(tmpdir(), 'nomada-release-')));
});
afterEach(() => {
  rmSync(stages.dir, { recursive: true, force: true });
});

describe('хянагч', () => {
  const log = (text: string): void => {
    appendFileSync(stages.logFile, text);
  };
  it('шинэ хувилбарын алдаанд өөрөө буцааж, шалтгааныг түүхэнд бичнэ', () => {
    stages.set('early', 'v2');
    stagedAt(NOW - 60_000);
    const w = new Watcher(stages);
    log(line('stable', 200).repeat(20) + line('canary', 500).repeat(4));
    assert.equal(w.tick(NOW), null);
    assert.equal(stages.current(), 'early');
    log(line('canary', 502));
    assert.match(w.tick(NOW) ?? '', /алдаа 100\.0%/);
    assert.equal(stages.current(), 'off');
    assert.match(stages.history().at(-1) ?? '', /off АВТОМАТ БУЦААЛТ: алдаа 100\.0% \(5\/5\)/);
  });
  it('бүгдэд гарсан үед ч буцаана', () => {
    stages.set('all', 'v2');
    stagedAt(NOW - 60_000);
    log(line('canary', 500).repeat(5));
    assert.notEqual(new Watcher(stages).tick(NOW), null);
    assert.equal(stages.current(), 'off');
  });
  it('өмнөх оролдлогын болон 5 минутаас хуучин алдаа тооцогдохгүй', () => {
    log(line('canary', 500, 100).repeat(10));
    stages.set('early', 'дахин');
    stagedAt(NOW - 50_000);
    const w = new Watcher(stages);
    assert.equal(w.tick(NOW), null);
    stagedAt(NOW - 3_600_000);
    assert.equal(new Watcher(stages).tick(NOW + 300_000), null);
  });
  it('мөрийн дундуур уншсан ч нэг мөрийг нэг л удаа тоолно; файл огтлогдвол эхнээс', () => {
    stages.set('early', 'v2');
    stagedAt(NOW - 60_000);
    const w = new Watcher(stages);
    const one = line('canary', 500);
    log(one + one.slice(0, 12));
    w.tick(NOW);
    log(one.slice(12));
    assert.equal(w.summary(NOW).canary.errors, 2);
    truncateSync(stages.logFile);
    log(one);
    assert.equal(w.summary(NOW).canary.errors, 3);
  });
  it('гаргалтгүй үед юу ч хийхгүй, ажиллаж байгаагаа тэмдэглэнэ', () => {
    assert.equal(stages.watched(), false);
    log(line('canary', 500).repeat(50));
    assert.equal(new Watcher(stages).tick(NOW), null);
    assert.equal(stages.watched(), true);
    assert.equal(stages.watched(Date.now() + 31_000), false);
  });
});

describe('тушаал', () => {
  let server: Server;
  let code = 200;
  let targets: Targets;
  before(async () => {
    server = createServer((_, res) => res.writeHead(code).end());
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    targets = { canaryWeb: url, canaryApi: url };
  });
  after(() => server.close());

  it('start → promote → finish', async () => {
    stages.beat();
    code = 200;
    await start(stages, targets, 'v2');
    assert.equal(stages.current(), 'early');
    await assert.rejects(start(stages, targets, 'v3'), Refused);
    await assert.rejects(promote(stages, targets, 'бүгдэд', false), /30 минут үлдсэн/);
    stagedAt(Date.now() - 31 * 60_000);
    await promote(stages, targets, 'бүгдэд', false);
    assert.equal(stages.current(), 'all');
    assert.equal(existsSync(join(stages.dir, 'early')), false);
    finish(stages, 'v2 суурь болсон');
    assert.equal(stages.current(), 'off');
    assert.equal(stages.history().length, 3);
  });
  it('promote шалгаж байх хооронд буцаагдсан бол бүгдэд нээхгүй', async () => {
    stages.beat();
    stages.set('early', 'v2');
    stagedAt(Date.now() - 31 * 60_000);
    code = 200;
    const pending = promote(stages, targets, 'бүгдэд', false);
    rollback(stages, 'алдаа');
    await assert.rejects(pending, /Энэ хооронд буцаагдсан/);
    assert.equal(stages.current(), 'off');
  });
  it('хянагчгүй, эсвэл шинэ хувилбар эвдэрсэн бол эхлүүлэхгүй', async () => {
    await assert.rejects(start(stages, targets, 'v2'), /Хянагч ажиллахгүй/);
    stages.beat();
    code = 503;
    await assert.rejects(start(stages, targets, 'v2'), /503/);
    await assert.rejects(start(stages, { ...targets, canaryWeb: 'http://127.0.0.1:1' }, 'v2'), /хариу өгөхгүй/);
    assert.equal(stages.current(), 'off');
  });
  it('early дуусаагүй бол finish татгалзана; rollback үргэлж ажиллана', () => {
    assert.throws(() => { finish(stages, 'x'); }, Refused);
    stages.set('early', 'v2');
    assert.throws(() => { finish(stages, 'x'); }, Refused);
    rollback(stages, 'хэрэглэгч\nгомдоллов');
    assert.equal(stages.current(), 'off');
    assert.match(readFileSync(join(stages.dir, 'history.log'), 'utf8'), /off буцаалт: хэрэглэгч гомдоллов\n$/);
    rollback(stages, 'дахин');
  });
  it('шилжихэд файл завсаргүй: шинэ нь үүссэний дараа хуучин нь арилна', () => {
    stages.set('early', 'v2');
    const at = statSync(join(stages.dir, 'early')).mtimeMs;
    assert.equal(stages.since(), at);
    stages.set('all', 'v2');
    assert.equal(stages.current(), 'all');
    writeFileSync(join(stages.dir, 'early'), '');
    assert.equal(stages.current(), 'all');
  });
});
