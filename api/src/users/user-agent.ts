// Хөтчийн User-Agent → «Chrome · Windows». Зөвхөн хүн танихад: аюулгүй байдлын шийдвэрт хэзээ ч ашиглахгүй (хуурч болно).

export interface Device {
  browser: string | null;
  os: string | null;
  mobile: boolean;
}

// Дараалал чухал: Edge, Opera зэрэг нь өөрсдийгөө Chrome, Chrome нь Safari гэж бас бичдэг.
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\b(Edg|EdgA|EdgiOS)\//, 'Edge'],
  [/\b(OPR|OPiOS)\//, 'Opera'],
  [/\bYaBrowser\//, 'Yandex'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(Chrome|CriOS|Chromium|HeadlessChrome)\//, 'Chrome'],
  [/\bVersion\/.*\bSafari\//, 'Safari'],
];
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bWindows\b/, 'Windows'],
  [/\bMac OS X\b/, 'macOS'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bLinux\b/, 'Linux'],
];
const find = (list: typeof BROWSERS, ua: string): string | null => list.find(([re]) => re.test(ua))?.[1] ?? null;

export function parseUserAgent(ua: string): Device {
  return { browser: find(BROWSERS, ua), os: find(SYSTEMS, ua), mobile: /\b(Mobile|Android|iPhone|iPad)\b/.test(ua) };
}
