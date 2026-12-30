'use client';
import { t } from '@/i18n/t';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ITEM_LABEL, type Module } from '@/billing/module-text';
import { useModules } from './modules-store';

/** Модуль унтарсан бол харуулахгүй. */
export function IfModule({ module, children }: { module: Module; children: ReactNode }) {
  const list = useModules();
  return list && !list.includes(module) ? null : children;
}

/** Модулийн хуудас: унтарсан бол шалтгаан, асаах замыг хэлнэ. */
export function ModuleGate({ module, children }: { module: Module; children: ReactNode }) {
  const list = useModules();
  if (!list || list.includes(module)) return children;
  return (
    <div className="nm-empty module-off">
      <p className="nm-strong">{t('«{0}» модуль идэвхгүй байна', ITEM_LABEL[module])}</p>
      <p className="nm-muted">{t('Өмнөх өгөгдөл хадгалагдсан. Байгууллагын эзэн асаах хүсэлт илгээнэ.')}</p>
      <Link href="/settings/billing" className="nm-btn nm-btn--secondary nm-btn--sm">
        {t('Модуль, үнэ')}
      </Link>
    </div>
  );
}
