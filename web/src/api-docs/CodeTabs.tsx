'use client';
// Сонгосон хэл бүх жишээнд, дараагийн хуудсанд ч үлдэнэ.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Code } from './Code';
import type { Sample } from './samples';

const KEY = 'nomada_docs_code';
const CHANGED = 'nomada-docs-code';
const subscribe = (notify: () => void) => {
  window.addEventListener(CHANGED, notify);
  window.addEventListener('storage', notify);
  return () => {
    window.removeEventListener(CHANGED, notify);
    window.removeEventListener('storage', notify);
  };
};
let picked: string | null = null;
const read = (): string => {
  try {
    return localStorage.getItem(KEY) ?? picked ?? 'curl';
  } catch {
    return picked ?? 'curl';
  }
};
const pick = (id: string) => {
  picked = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Хувийн цонх: сонголт энэ хуудсанд л үлдэнэ.
  }
  window.dispatchEvent(new Event(CHANGED));
};

export interface CodeWords {
  copy: string;
  copied: string;
  failed: string;
}

export function CodeTabs({ title, samples, words }: { title: string; samples: Sample[]; words: CodeWords }) {
  const id = useSyncExternalStore(subscribe, read, () => 'curl');
  const at = samples.find((s) => s.id === id) ?? samples[0];
  if (!at) return null;
  return (
    <figure className="dv-panel">
      <figcaption>
        <span className="dv-panel__title">{title}</span>
        <span className="dv-tabs" role="group" aria-label={title}>
          {samples.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={s.id === at.id}
              onClick={() => {
                pick(s.id);
              }}
            >
              {s.name}
            </button>
          ))}
        </span>
        <Copy code={at.code} words={words} />
      </figcaption>
      <Code code={at.code} />
    </figure>
  );
}

export function Copy({ code, words }: { code: string; words: CodeWords }) {
  const [state, setState] = useState<'copy' | 'copied' | 'failed'>('copy');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  const copy = async () => {
    const ok = await navigator.clipboard.writeText(code).then(
      () => true,
      () => false,
    );
    setState(ok ? 'copied' : 'failed');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setState('copy');
    }, 2000);
  };
  return (
    <button type="button" className="dv-copy" onClick={() => void copy()}>
      <span aria-live="polite">{words[state]}</span>
    </button>
  );
}
