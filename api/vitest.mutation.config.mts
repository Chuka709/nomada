import { defineConfig } from 'vitest/config';

// Stryker mutant бүрд дахин ажиллуулна: stryker.config.mjs-ийн модулиудыг шалгадаг, Docker-гүй тестүүд.
const files = ['admin-auth-guard', 'alert-rules', 'api-key', 'auth-guard', 'flags', 'rate-limiter', 'reports', 'sensors', 'token-verifier', 'track-simplify', 'trips'];

export default defineConfig({
  test: { include: files.map((f) => `test/unit/${f}.test.ts`), environment: 'node', testTimeout: 60_000 },
});
