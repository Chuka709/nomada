import type { NextConfig } from 'next';

const DRIVER_APP_CSP = [
  "default-src 'self'",
  // react-native-web хэв маягаа ажиллах үедээ <style>-д бичдэг. Скриптэд inline, eval зөвшөөрөхгүй.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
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
  // Жолоочийн апп (`mobile/`, ADR-0017): `public/m/`-д тавьсан статик build. `/m/api`, `/m/auth` нь route handler.
  redirects: () => Promise.resolve([{ source: '/m', destination: '/m/home', permanent: false }]),
  rewrites: () =>
    Promise.resolve({
      beforeFiles: [],
      afterFiles: [],
      // Байхгүй файл 404 байна: HTML-ийг JS гэж хадгалуулахгүй.
      fallback: [{ source: '/m/:path((?!_expo/|assets/|fonts/|icons/|api/|auth/).*)', destination: '/m/index.html' }],
    }),
  headers: () =>
    Promise.resolve([
      {
        // Нэр нь агуулгын hash-тай. index.html, sw.js нь анхдагчаар (`max-age=0`) дахин шалгагдана.
        source: '/m/_expo/static/:path*',
        headers: [{ key: 'cache-control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        source: '/m/:path((?!api/|auth/).*)',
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
