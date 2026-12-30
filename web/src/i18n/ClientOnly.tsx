'use client';
// Англи, орос хэлээр хуудсыг зөвхөн хөтөч зурна: серверт `t` үргэлж монгол (ADR-0031 §5).
import { type ReactNode, useSyncExternalStore } from 'react';

const never = () => () => undefined;

export function ClientOnly({ children }: { children: ReactNode }) {
  return useSyncExternalStore(
    never,
    () => true,
    () => false,
  )
    ? children
    : null;
}
