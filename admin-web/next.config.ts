import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  images: { unoptimized: true },
  headers: () =>
    Promise.resolve([
      {
        source: '/:path*',
        headers: [
          { key: 'content-security-policy', value: "frame-ancestors 'none'; object-src 'none'; base-uri 'none'" },
          { key: 'x-content-type-options', value: 'nosniff' },
          // `no-referrer` биш: маягтын POST `Origin: null` болж, «Гарах» 403 авна.
          { key: 'referrer-policy', value: 'same-origin' },
          { key: 'x-robots-tag', value: 'noindex, nofollow' },
        ],
      },
    ]),
};

export default config;
