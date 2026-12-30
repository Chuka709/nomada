// `web/`-ийн нийтлэг файлыг энд хуулна (ADR-0024 §6): нэвтрэлт, proxy, дизайны token, цонх. Засварыг `web/`-д хийнэ.
// Хуулбар нь git-д орохгүй (.gitignore), dev/build/test/lint бүрийн өмнө шинэчлэгдэнэ. Зам нь `web/`-ийнхтэй ижил:
// `./env`, `@/server/env` нь энэ аппын өөрийн тохиргоог авна.
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, '..', 'web');

const FILES = [
  'src/announcements/AnnouncementBody.tsx',
  'src/announcements/announcement-text.ts',
  'src/api-keys/usage.ts',
  'src/app/api/v1/[...path]/route.ts',
  'src/app/auth/callback/route.ts',
  'src/app/auth/login/route.ts',
  'src/app/auth/logout/route.ts',
  'src/billing/InvoiceSheet.tsx',
  'src/billing/invoice-text.ts',
  'src/billing/module-text.ts',
  'src/i18n/t.ts',
  'src/installations/job-text.ts',
  'src/logins/login-text.ts',
  'src/server/api-proxy.ts',
  'src/server/auth-flow.ts',
  'src/server/csp.ts',
  'src/server/oidc.ts',
  'src/server/proxy-route.ts',
  'src/server/proxy-text.ts',
  'src/server/same-origin.ts',
  'src/server/seal.ts',
  'src/server/session.ts',
  'src/server/support-view.ts',
  'src/shell/AccountMenu.tsx',
  'src/shell/Logo.tsx',
  'src/shell/to-login.ts',
  'src/styles/components.css',
  'src/styles/tokens.css',
  'src/support/Thread.tsx',
  'src/support/ticket-text.ts',
  'src/ui/Qr.tsx',
  'src/ui/dialogs.tsx',
  'src/ui/fields.tsx',
  'src/ui/units.ts',
  'src/ui/use-modal.ts',
  'src/ui/when.ts',
  'src/ui/zone.ts',
];
const BINARY = ['src/app/favicon.ico', 'src/app/icon.svg'];

const same = (path, text) => {
  try {
    return readFileSync(path, 'utf8') === text;
  } catch {
    return false;
  }
};

const ignored = readFileSync(join(root, '.gitignore'), 'utf8').split('\n');
for (const f of [...FILES, ...BINARY]) {
  // `[...path]` нь gitignore-д тэмдэгтийн багц болно: `\[...path\]`.
  if (!ignored.includes(`/${f.replaceAll('[', '\\[').replaceAll(']', '\\]')}`)) {
    throw new Error(`${f}: .gitignore-д нэмнэ үү (хуулбар commit болохгүй)`);
  }
  mkdirSync(dirname(join(root, f)), { recursive: true });
}
for (const f of FILES) {
  const src = readFileSync(join(web, f), 'utf8');
  // 'use client' заавал эхэнд байх тул тэмдэглэгээг төгсгөлд нь.
  const text = `${src}\n/* web/${f}-ийн хуулбар. Энд бүү зас. */\n`;
  // Өөрчлөгдөөгүйг дахин бичихгүй: dev сервер дэмий дахин ачаалахгүй.
  if (!same(join(root, f), text)) writeFileSync(join(root, f), text);
}
for (const f of BINARY) cpSync(join(web, f), join(root, f));
mkdirSync(join(root, 'public/fonts'), { recursive: true });
for (const f of readdirSync(join(web, 'public/fonts')))
  cpSync(join(web, 'public/fonts', f), join(root, 'public/fonts', f));
