import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ARTICLES } from '@/help/articles';
import { doneCount, getSteps, nextStep, STEP, STEP_KEYS } from '@/help/onboarding-api';
import { helpFor, lines, pieces, searchHelp } from '@/help/search';

const ROOT = join(import.meta.dirname, '..');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
const one = (s: string): string => s.replace(/\s+/g, ' ');
const SCREENS = files(join(ROOT, 'src'))
  .filter((f) => /\.tsx?$/.test(f) && !f.includes(join('src', 'help')))
  .map((f) => one(readFileSync(f, 'utf8').replace(/^\s*\/\/.*$/gm, '')))
  .join('\n');
const LOGIN = readFileSync(join(ROOT, '../infra/keycloak/themes/nomada/login/messages/messages_mn.properties'), 'utf8');
const isPage = (path: string): boolean => {
  try {
    return statSync(join(ROOT, 'src/app', path, 'page.tsx')).isFile();
  } catch {
    return false;
  }
};

describe('тусламжийн бичвэр дэлгэцтэй таарна', () => {
  it('«…» доторх бичиг бүр дэлгэц дээр яг тэр хэвээрээ бий', () => {
    const missing = ARTICLES.flatMap((a) =>
      lines(a.body)
        .flatMap(pieces)
        .flatMap((p) =>
          'label' in p && !SCREENS.includes(p.label) && !LOGIN.includes(p.label) ? [`${a.slug}: ${p.label}`] : [],
        ),
    );
    expect(missing).toEqual([]);
  });
  it('холбоос, хуудас, алхам бүр байгаа хуудас руу заана', () => {
    const slugs = ARTICLES.map((a) => a.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    const links = ARTICLES.flatMap((a) => [
      ...(a.pages ?? []),
      ...lines(a.body)
        .flatMap(pieces)
        .flatMap((p) => ('href' in p ? [p.href] : [])),
    ]);
    const steps = STEP_KEYS.map((k) => STEP[k]);
    expect([...links, ...steps.map((s) => s.href)].filter((l) => !isPage(l))).toEqual([]);
    expect(steps.map((s) => s.help).filter((h) => !slugs.includes(h))).toEqual([]);
  });
});

describe('хайлт', () => {
  const top = (q: string) => searchHelp(q)[0]?.slug;
  it('хүний хэлдэг үгээр, нөхцөлтэй ч олно', () => {
    expect(top('машин нэмэх')).toBe('add-vehicle');
    expect(top('Машинаас мэдээлэл ирэхгүй')).toBe('no-data');
    expect(top('нууц үгээ мартсан')).toBe('login-problems');
    expect(top('excel тайлан')).toBe('reports');
    expect(top('telegram')).toBe('notifications');
    expect(top('жолоочийн pin')).toBe('driver-app');
  });
  it('хоосон, утгагүй хайлт', () => {
    expect(searchHelp(' а ')).toEqual([]);
    expect(searchHelp('ххххх')).toEqual([]);
  });
  it('ирсэн хуудсанд тохирох нийтлэл', () => {
    expect(helpFor('/reports').map((a) => a.slug)).toEqual(['reports', 'scheduled-reports']);
    expect(helpFor('/байхгүй')).toEqual([]);
    expect(helpFor(null)).toEqual([]);
  });
});

it('бичвэрийн задлал', () => {
  expect(pieces('А [Б](/b) в «Г».')).toEqual([
    { text: 'А ' },
    { text: 'Б', href: '/b' },
    { text: ' в ' },
    { label: 'Г' },
    { text: '.' },
  ]);
  // Гадагш холбоос бичвэр хэвээр.
  expect(pieces('[x](https://x.mn)')).toEqual([{ text: '[x](https://x.mn)' }]);
});

it('эхлэх алхам: танихгүй алхмыг алгасна, тодорхойгүйг дараагийнх гэхгүй', async () => {
  const data = [
    { key: 'units', done: true },
    { key: 'data', done: null },
    { key: 'users', done: false },
    { key: 'future', done: false },
  ];
  const steps = await getSteps(vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ data }))));
  expect(steps.map((s) => s.key)).toEqual(['units', 'data', 'users']);
  expect(nextStep(steps)?.key).toBe('users');
  expect(doneCount(steps)).toBe(1);
});
