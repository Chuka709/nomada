'use client';
import type { ReactNode } from 'react';
import { forgetModules } from './modules-store';

/** «Гарах»: дараагийн хэрэглэгчид өмнөх байгууллагын модуль үлдэхгүй. */
export function LogoutForm({ children }: { children: ReactNode }) {
  return (
    <form action="/auth/logout" method="post" onSubmit={forgetModules}>
      {children}
    </form>
  );
}
