'use client';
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
      <p className="nm-strong">«{ITEM_LABEL[module]}» модуль идэвхгүй байна</p>
      <p className="nm-muted">Өмнөх өгөгдөл хадгалагдсан. Байгууллагын эзэн асаах хүсэлт илгээнэ.</p>
      <Link href="/settings/billing" className="nm-btn nm-btn--secondary nm-btn--sm">
        Модуль, үнэ
      </Link>
    </div>
  );
}
