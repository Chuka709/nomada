// Хүсэлтийн жишээ гурван хэлээр. Ижил өгөгдлөөс үүсдэг тул хоорондоо зөрөхгүй.
export interface Call {
  method: string;
  path: string;
  params?: Record<string, string>;
  query?: Record<string, string | number | boolean>;
  body?: unknown;
  /** JSON биш хариуг файлд хадгална. */
  file?: string;
}
export interface Sample {
  id: 'curl' | 'ts' | 'python';
  name: string;
  code: string;
}

export function callUrl(base: string, c: Call): string {
  const path = c.path.replace(/\{(\w+)\}/g, (_, k: string) => encodeURIComponent(c.params?.[k] ?? `{${k}}`));
  const query = Object.entries(c.query ?? {})
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v)).replaceAll('%3A', ':').replaceAll('%2C', ',')}`)
    .join('&');
  return `${base}/v1${path}${query === '' ? '' : `?${query}`}`;
}

/** JSON-той ижил мөрийн бүтэц, хэл бүрийн тогтмолоор. */
function literal(
  v: unknown,
  words: { yes: string; no: string; none: string; key: (k: string) => string },
  pad: string,
  step = '  ',
): string {
  if (v === null || v === undefined) return words.none;
  if (typeof v === 'boolean') return v ? words.yes : words.no;
  if (typeof v !== 'object') return JSON.stringify(v);
  const next = pad + step;
  if (Array.isArray(v)) return `[\n${v.map((x) => `${next}${literal(x, words, next, step)},\n`).join('')}${pad}]`;
  const rows = Object.entries(v).map(([k, x]) => `${next}${words.key(k)}: ${literal(x, words, next, step)},\n`);
  return `{\n${rows.join('')}${pad}}`;
}

export function samplesOf(base: string, c: Call): Sample[] {
  const url = callUrl(base, c);
  const has = c.body !== undefined;
  const get = c.method === 'GET';
  // 204: унших биегүй.
  const empty = c.method === 'DELETE';
  const curl = [
    `curl ${get ? '' : `-X ${c.method} `}"${url}" \\`,
    `  -H "X-API-Key: $NOMADA_KEY"${has || c.file ? ' \\' : ''}`,
    ...(c.file ? [`  -o ${c.file}`] : []),
    ...(has
      ? [
          `  -H "Content-Type: application/json" \\`,
          `  -d '${JSON.stringify(c.body, null, 2).replaceAll("'", "'\\''")}'`,
        ]
      : []),
  ].join('\n');

  const js = { yes: 'true', no: 'false', none: 'null', key: (k: string) => k };
  const options = [
    ...(get ? [] : [`  method: '${c.method}',`]),
    `  headers: { 'X-API-Key': process.env.NOMADA_KEY ?? ''${has ? ", 'Content-Type': 'application/json'" : ''} },`,
    ...(has ? [`  body: JSON.stringify(${literal(c.body, js, '  ')}),`] : []),
    '  signal: AbortSignal.timeout(30_000),',
  ];
  const ts = [
    ...(c.file ? ["import { writeFile } from 'node:fs/promises';", ''] : []),
    `const res = await fetch('${url}', {`,
    ...options,
    '});',
    'if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);',
    ...(c.file
      ? [`await writeFile('${c.file}', Buffer.from(await res.arrayBuffer()));`]
      : empty
        ? []
        : ['const data = await res.json();']),
  ].join('\n');

  const py = { yes: 'True', no: 'False', none: 'None', key: (k: string) => JSON.stringify(k) };
  const python = [
    'import os',
    'import requests',
    '',
    `res = requests.${c.method.toLowerCase()}(`,
    `    "${url}",`,
    '    headers={"X-API-Key": os.environ["NOMADA_KEY"]},',
    ...(has ? [`    json=${literal(c.body, py, '    ', '    ')},`] : []),
    '    timeout=30,',
    ')',
    'res.raise_for_status()',
    ...(c.file
      ? [`with open("${c.file}", "wb") as f:`, '    f.write(res.content)']
      : empty
        ? []
        : ['data = res.json()']),
  ].join('\n');
  return [
    { id: 'curl', name: 'curl', code: curl },
    { id: 'ts', name: 'TypeScript', code: ts },
    { id: 'python', name: 'Python', code: python },
  ];
}
