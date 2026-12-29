import { type Component, COMPONENTS, IDS, type State } from './checks.ts';
import type { Config } from './config.ts';
import { DAY_MS, dayKey, type Day, type History, KEEP_DAYS, type Outage, uptime } from './history.ts';
import type { Note } from './notes.ts';

type View = Pick<Config, 'intervalS' | 'webUrl'>;
/** Засагдсан саатал, хаагдсан тайлбар хэдэн хоног харагдах. */
const RECENT_DAYS = 14;

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const PARTS = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ulaanbaatar', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const parts = (at: number) => {
  const p = Object.fromEntries(PARTS.formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p['month'] ?? ''}-р сарын ${p['day'] ?? ''}`, time: `${p['hour'] ?? ''}:${p['minute'] ?? ''}` };
};
const dayText = (at: number): string => parts(at).day;
const whenText = (at: number): string => `${parts(at).day}, ${parts(at).time}`;
const rangeText = (from: number, to: number): string => (dayKey(from) === dayKey(to) ? `${whenText(from)} – ${parts(to).time}` : `${whenText(from)} – ${whenText(to)}`);
/** 95 мин → `1 цаг 35 мин`. */
export function lengthText(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(m / 60);
  return h === 0 ? `${m} мин` : m % 60 === 0 ? `${h} цаг` : `${h} цаг ${m % 60} мин`;
}
/** Доош тоймлоно: саатсан бол хэзээ ч 100 гэхгүй. */
export const percentText = (v: number): string => `${String(Math.floor(v * 100) / 100)} %`;

/** Шалгалт өөрөө зогссон: хуудсан дээрх төлөв хуучин. */
export const isStale = (h: History, c: Pick<Config, 'intervalS'>, now: number): boolean => h.lastAt === null || now - h.lastAt > Math.max(5 * c.intervalS, 180) * 1_000;

export type Overall = State | 'maintenance' | 'stale' | 'starting';
export function overall(h: History, c: Pick<Config, 'intervalS'>, now: number): Overall {
  if (h.lastAt === null) return 'starting';
  if (isStale(h, c, now)) return 'stale';
  if (h.maintenance.some((m) => m.from <= now && m.until > now)) return 'maintenance';
  const s = Object.values(h.states);
  return s.includes('down') ? 'down' : s.includes('slow') ? 'slow' : s.includes('unknown') ? 'unknown' : 'ok';
}

const HEAD: Record<Overall, string> = {
  ok: 'Бүх үйлчилгээ хэвийн ажиллаж байна',
  slow: 'Зарим үйлчилгээ удааширсан байна',
  down: 'Зарим үйлчилгээ ажиллахгүй байна',
  unknown: 'Зарим үйлчилгээг шалгаж чадсангүй',
  maintenance: 'Төлөвлөсөн засвар явагдаж байна',
  stale: 'Төлөв шинэчлэгдэхгүй байна',
  starting: 'Эхний шалгалт хийгдэж байна',
};
const LABEL: Record<State, string> = { ok: 'Хэвийн', slow: 'Удааширсан', down: 'Ажиллахгүй', unknown: 'Шалгаж чадсангүй' };
/** Өнгөнөөс гадна хэлбэрээр ялгагдана. */
const ICON: Record<State, string> = {
  ok: '<path d="M5 8.4 7.2 10.6 11 6"/>',
  slow: '<path d="M8 4.6V8.4M8 11v.1"/>',
  down: '<path d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8"/>',
  unknown: '<path d="M5.4 8h5.2"/>',
};
const LOOK: Record<Overall, State> = { ok: 'ok', slow: 'slow', down: 'down', unknown: 'unknown', maintenance: 'slow', stale: 'unknown', starting: 'unknown' };
const icon = (s: State): string => `<svg class="i ${s}" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="8"/>${ICON[s]}</svg>`;

export function summary(h: History, c: Pick<Config, 'intervalS'>, now: number) {
  const stale = isStale(h, c, now);
  return {
    status: overall(h, c, now),
    checked_at: h.lastAt === null ? null : new Date(h.lastAt).toISOString(),
    components: IDS.filter((id) => h.states[id]).map((id) => ({ id, name: COMPONENTS[id][0], status: stale ? 'unknown' : h.states[id] })),
  };
}

function dayTitle(at: number, d: Day | undefined): string {
  if (!d || d[0] + d[1] + d[2] === 0) return `${dayText(at)}: мэдээлэл алга`;
  const bad = [d[2] > 0 ? `${lengthText(d[2] * 1_000)} ажиллаагүй` : '', d[1] > 0 ? `${lengthText(d[1] * 1_000)} удааширсан` : ''].filter(Boolean);
  return `${dayText(at)}: ${bad.length === 0 ? 'саатаагүй' : bad.join(', ')}`;
}
function bars(id: Component, h: History, now: number): string {
  const days = h.days[id] ?? {};
  let bad = 0;
  const rects = Array.from({ length: KEEP_DAYS }, (_, i) => {
    const at = now - (KEEP_DAYS - 1 - i) * DAY_MS;
    const d = days[dayKey(at)];
    const look = !d || d[0] + d[1] + d[2] === 0 ? 'none' : d[2] > 0 ? 'down' : d[1] > 0 ? 'slow' : 'ok';
    if (look === 'down' || look === 'slow') bad += 1;
    return `<rect class="${look}" x="${i * 4}" width="3" height="28"><title>${dayTitle(at, d)}</title></rect>`;
  }).join('');
  return `<svg class="bars" viewBox="0 0 ${KEEP_DAYS * 4 - 1} 28" preserveAspectRatio="none" role="img" aria-label="Сүүлийн ${KEEP_DAYS} хоногт ${bad === 0 ? 'саатаагүй' : `${bad} өдөр саатсан`}">${rects}</svg>`;
}
function component(id: Component, h: History, now: number, live: boolean): string {
  const state = live ? h.states[id] : 'unknown';
  if (!state || !h.states[id]) return '';
  const up = uptime(h.days[id]);
  return `<li><div class="row"><h3>${COMPONENTS[id][0]}</h3><span class="state ${state}">${icon(state)}${LABEL[state]}</span></div>
<div class="row"><p>${COMPONENTS[id][1]}</p><p class="up">${up === null ? 'Мэдээлэл цуглаж байна' : `${percentText(up)} ажилласан`}</p></div>${bars(id, h, now)}</li>`;
}

const note = (n: Note): string => `<article class="note${n.closed === null ? ' open' : ''}"><h3>${esc(n.title)}</h3>
<ol>${[...n.updates].reverse().map((u) => `<li><time>${whenText(u.at)}</time><p>${esc(u.text)}</p></li>`).join('')}</ol>
${n.closed === null ? '' : `<p class="done">Шийдсэн: ${whenText(n.closed)}</p>`}</article>`;

const outage = (o: Outage): string =>
  `<li><span class="state ${o.state}">${icon(o.state)}</span><div><b>${COMPONENTS[o.component][0]}</b> ${o.state === 'down' ? 'ажиллаагүй' : 'удааширсан'}
<p>${o.to === null ? `${whenText(o.from)}-аас үргэлжилж байна` : `${rangeText(o.from, o.to)} · ${lengthText(o.to - o.from)}`}</p></div></li>`;

const face = (weight: number, subset: string, range: string): string =>
  `@font-face{font-family:Plex;font-weight:${weight};font-display:swap;src:url(/fonts/ibm-plex-sans-${subset}-${weight}-normal.woff2) format('woff2');unicode-range:${range}}`;
const FONTS = [400, 600]
  .map((w) => face(w, 'latin', 'U+0000-00FF,U+2000-206F') + face(w, 'cyrillic', 'U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116') + face(w, 'cyrillic-ext', 'U+0460-052F'))
  .join('');
// Өнгө нь web/src/styles/tokens.css-тэй ижил.
const CSS = `${FONTS}
:root{color-scheme:light dark;--bg:#f3f4f1;--card:#fff;--line:#dcdfd8;--ink:#1a1f1c;--muted:#59615b;--brand:#0b6b61;--ok:#15803d;--slow:#a65a05;--down:#b42318;--unknown:#6b736d;--none:#dcdfd8;--on:#fff;--ok-t:#e6f6ee;--slow-t:#fef4e2;--down-t:#fdeceb;--unknown-t:#eceee9}
@media (prefers-color-scheme:dark){:root{--bg:#0f1211;--card:#171b19;--line:#2b322e;--ink:#e8ebe7;--muted:#a3aba5;--brand:#3fb7a6;--ok:#4ade80;--slow:#fdb022;--down:#f97066;--unknown:#8b948e;--none:#2b322e;--on:#0f1211;--ok-t:#0f2e20;--slow-t:#36280b;--down-t:#3a1714;--unknown-t:#1e2321}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:400 15px/1.5 Plex,"Segoe UI",system-ui,sans-serif}
.wrap{max-width:760px;margin:0 auto;padding:24px 16px 48px}h1,h2,h3,p,ol,ul{margin:0;padding:0}ol,ul{list-style:none}a{color:var(--brand)}
header{display:flex;align-items:center;gap:8px;margin-bottom:20px;font-weight:600;font-size:17px}header img{width:24px;height:24px}header span{color:var(--muted);font-weight:400}header a{margin-left:auto;font-size:14px;font-weight:400}
.i{width:16px;height:16px;flex:none;fill:currentColor}.i path{fill:none;stroke:var(--on);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.ok{color:var(--ok);fill:var(--ok)}.slow{color:var(--slow);fill:var(--slow)}.down{color:var(--down);fill:var(--down)}.unknown{color:var(--unknown);fill:var(--unknown)}.none{fill:var(--none)}
.head{display:flex;gap:14px;align-items:center;padding:20px;border-radius:10px;background:var(--t);fill:none}.head h1{font-size:22px;line-height:1.3;font-weight:600;color:var(--ink)}.head p{color:var(--muted);font-size:14px}.head .i{width:32px;height:32px}
.head.ok{--t:var(--ok-t)}.head.slow{--t:var(--slow-t)}.head.down{--t:var(--down-t)}.head.unknown{--t:var(--unknown-t)}
h2{font-size:16px;font-weight:600;margin:32px 0 10px}h3{font-size:15px;font-weight:600}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px}.card>li{padding:14px 16px}.card>li+li{border-top:1px solid var(--line)}
.row{display:flex;justify-content:space-between;gap:12px}.row p,.log p,time,.empty,footer{color:var(--muted);font-size:13px}
.state{display:inline-flex;gap:6px;align-items:center;height:22px;white-space:nowrap;font-size:14px;font-weight:600}
.bars{display:block;width:100%;height:24px;margin-top:8px}.bars .ok{opacity:.45}.bars rect:hover{opacity:1}.up{text-align:right;flex:none}
.note{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin-top:12px}.note.open{border-color:var(--slow);border-width:2px}.note li{margin-top:10px}.note p{white-space:pre-line;overflow-wrap:anywhere}.note h3{overflow-wrap:anywhere}.note .done{margin-top:12px;color:var(--ok);font-weight:600;font-size:14px}
.log>li{display:flex;gap:10px}.empty{padding:14px 16px}.legend{display:flex;justify-content:space-between;color:var(--muted);font-size:13px;margin-top:8px}
footer{margin-top:32px}`;

export function renderPage(h: History, notes: Note[], c: View, now: number): string {
  const all = overall(h, c, now);
  const live = all !== 'stale' && all !== 'starting';
  const recent = now - RECENT_DAYS * DAY_MS;
  const open = notes.filter((n) => n.closed === null).reverse();
  const closed = notes.filter((n) => n.closed !== null && n.closed > recent).reverse();
  const outages = h.outages.filter((o) => o.to === null || o.to > recent).sort((a, b) => b.from - a.from).slice(0, 50);
  const works = h.maintenance.filter((m) => m.until > now);
  const head = all === 'ok' && open.length > 0 ? 'Саатал бүртгэгдсэн, шийдэж байна' : HEAD[all];
  const look = all === 'ok' && open.length > 0 ? 'slow' : LOOK[all];
  const when = h.lastAt === null ? 'Хэдэн секундийн дараа дахин нээнэ үү.' : `Сүүлд шалгасан: ${whenText(h.lastAt)}`;
  return `<!doctype html><html lang="mn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60">
<title>${head} — Nomada</title><link rel="icon" href="/icon.svg"><style>${CSS}</style></head><body><div class="wrap">
<header><img src="/icon.svg" alt="">Nomada <span>Системийн төлөв</span><a href="${esc(c.webUrl)}">Nomada нээх</a></header>
<main><div class="head ${look}">${icon(look)}<div><h1>${head}</h1><p>${when}</p></div></div>
${open.map(note).join('')}
${works.length === 0 ? '' : `<h2>Төлөвлөсөн засвар</h2><ul class="card">${works.map((m) => `<li><h3>${esc(m.title)}</h3><time>${rangeText(m.from, m.until)}${m.from <= now ? ' · явагдаж байна' : ''}</time></li>`).join('')}</ul>`}
${h.lastAt === null ? '' : `<h2>Үйлчилгээ</h2><ul class="card">${IDS.map((id) => component(id, h, now, live)).join('')}</ul><p class="legend"><span>${KEEP_DAYS} хоногийн өмнө</span><span>Өнөөдөр</span></p>`}
<h2>Сүүлийн ${RECENT_DAYS} хоногийн саатал</h2>${closed.map(note).join('')}
${outages.length === 0 ? (closed.length === 0 ? '<p class="card empty">Саатал бүртгэгдээгүй.</p>' : '') : `<ul class="card log"${closed.length > 0 ? ' style="margin-top:12px"' : ''}>${outages.map(outage).join('')}</ul>`}
</main><footer>Улаанбаатарын цагаар. Хуудас минут тутам шинэчлэгдэнэ. Nomada-гаас тусдаа ажилладаг тул систем унасан үед ч нээгдэнэ.</footer></div></body></html>`;
}
