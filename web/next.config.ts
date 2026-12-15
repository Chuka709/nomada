import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Зураг боловсруулалт ашиглахгүй (sharp-гүй): газрын зураг WebGL, лого SVG.
  images: { unoptimized: true },
};

export default config;
