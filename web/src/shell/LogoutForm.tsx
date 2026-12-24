'use client';
import type { ReactNode, SyntheticEvent } from 'react';
import { leavePush, rawPush } from '@/alerts/push';
import { forgetModules } from './modules-store';

/** «Гарах»: дараагийн хэрэглэгчид өмнөх байгууллагын модуль, анхааруулга үлдэхгүй. */
export function LogoutForm({ children }: { children: ReactNode }) {
  const leave = (e: SyntheticEvent<HTMLFormElement>) => {
    forgetModules();
    if (rawPush() === '') return;
    const form = e.currentTarget;
    e.preventDefault();
    // `submit()` энэ сонсогчийг дахин дуудахгүй.
    void leavePush().then(() => {
      form.submit();
    });
  };
  return (
    <form action="/auth/logout" method="post" onSubmit={leave}>
      {children}
    </form>
  );
}
