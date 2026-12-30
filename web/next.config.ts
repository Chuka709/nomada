import type { NextConfig } from 'next';

// Чатын дохионы WebSocket. Build хийх үед тогтоно; буруу, хоосон бол апп зөвхөн асуулгаар ажиллана (docs/17).
const REALTIME_ORIGIN =
  process.env['REALTIME_ORIGIN'] ?? (process.env.NODE_ENV === 'production' ? '' : 'ws://localhost:8000');
if (REALTIME_ORIGIN !== '' && !/^wss?:\/\/[\w.-]+(:\d+)?$/.test(REALTIME_ORIGIN))
  throw new Error('REALTIME_ORIGIN нь ws(s)://host[:port] байна');

const DRIVER_APP_CSP = [
  "default-src 'self'",
  // Баркод уншигчийн WebAssembly (ADR-0023 §5). JS-ийн `unsafe-eval` биш: eval, new Function хориотой хэвээр.
  "script-src 'self' 'wasm-unsafe-eval'",
  // react-native-web хэв маягаа ажиллах үедээ <style>-д бичдэг. Скриптэд inline, eval зөвшөөрөхгүй.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  `connect-src 'self' ${REALTIME_ORIGIN}`.trim(),
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Зураг боловсруулалт ашиглахгүй (sharp-гүй): газрын зураг WebGL, лого SVG.
  images: { unoptimized: true },
  // Жолоочийн апп (`mobile/`, ADR-0017): `public/m/`-д тавьсан статик build. `/m/api`, `/m/auth`, `/m/install/api`,
  // `/m/install/auth` нь route handler.
  redirects: () => Promise.resolve([{ source: '/m', destination: '/m/home', permanent: false }]),
  rewrites: () =>
    Promise.resolve({
      beforeFiles: [],
      afterFiles: [],
      // Байхгүй файл 404 байна: HTML-ийг JS гэж хадгалуулахгүй.
      fallback: [
        {
          source: '/m/:path((?!_expo/|assets/|fonts/|icons/|(?:install/)?(?:api|auth)/).*)',
          destination: '/m/index.html',
        },
      ],
    }),
  headers: () =>
    Promise.resolve([
      {
        // Хуудасны CSP нь nonce-той: `src/proxy.ts`. Доорх `/m/`-ийнх энэ хоёрыг дарж бичнэ.
        source: '/:path*',
        headers: [
          { key: 'x-content-type-options', value: 'nosniff' },
          // `no-referrer` биш: маягтын POST `Origin: null` болж, «Гарах» 403 авна.
          { key: 'referrer-policy', value: 'same-origin' },
        ],
      },
      {
        // Нэр нь агуулгын hash-тай. index.html, sw.js нь анхдагчаар (`max-age=0`) дахин шалгагдана.
        source: '/m/_expo/static/:path*',
        headers: [{ key: 'cache-control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        // Нэрэнд нь багцын хувилбар бий.
        source: '/m/assets/:file(zxing_reader-.*\\.wasm)',
        headers: [{ key: 'cache-control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        source: '/m/:path((?!(?:install/)?(?:api|auth)/).*)',
        headers: [
          { key: 'content-security-policy', value: DRIVER_APP_CSP },
          { key: 'x-content-type-options', value: 'nosniff' },
          // Нэг удаагийн холбоосны хаяг гадагш гарахгүй.
          { key: 'referrer-policy', value: 'no-referrer' },
        ],
      },
    ]),
};

export default config;
