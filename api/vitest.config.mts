import { defineConfig } from 'vitest/config';

// unit — Docker-гүй, хурдан. int — Testcontainers (docs/17 «Тест ба local орчин»):
// контейнерийг globalSetup нэг удаа асааж, бүх тестийн файл хуваалцана.
export default defineConfig({
  test: {
    projects: [
      {
        test: { name: 'unit', include: ['test/unit/**/*.test.ts'], environment: 'node' },
      },
      {
        test: {
          name: 'int',
          include: ['test/int/**/*.int.test.ts'],
          environment: 'node',
          globalSetup: ['test/int/global-setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 180_000,
          // Файлууд нэг сантай; with-tenant тестүүд DB-ийн нийтийн эрхийг (TEMP, PUBLIC) түр өөрчилдөг тул
          // зэрэг ажиллавал бусад файлын апп-ын boot шалгалт (assertSafeLoginRole) санамсаргүй унана.
          fileParallelism: false,
        },
      },
      {
        test: {
          name: 'perf',
          include: ['test/perf/**/*.perf.test.ts'],
          environment: 'node',
          globalSetup: ['test/int/global-setup.ts'],
          testTimeout: 60_000,
          hookTimeout: 300_000,
          fileParallelism: false,
        },
      },
    ],
  },
});
