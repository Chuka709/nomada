'use client';
// Трек тоглуулагчийн цаг: цагийн шугамын байрлал, тоглуулах/зогсоох, хурд. Нэг ба олон машины самбарт нийтлэг.
import { t as tr } from '@/i18n/t';
import { useEffect, useRef, useState } from 'react';

const SPEEDS = [1, 2, 4, 8, 16, 32, 64] as const;
type Speed = (typeof SPEEDS)[number];
/** ×1 үед 1 секундэд замын 60 секунд. */
const BASE_RATE = 60;

export interface Playback {
  /** Unix мс, үргэлж [start, end] дотор. */
  cursor: number;
  setCursor: (t: number) => void;
  playing: boolean;
  setPlaying: (on: boolean) => void;
  speed: Speed;
  setSpeed: (s: Speed) => void;
}

export function usePlayback(start: number, end: number): Playback {
  const [raw, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>(8);
  const cursor = Math.min(end, Math.max(start, raw));
  // Давталт сүүлийн утгыг ref-ээс уншина (setState-ийн updater дотор side effect хийхгүй).
  const cursorRef = useRef(cursor);
  useEffect(() => {
    cursorRef.current = cursor;
  }, [cursor]);

  // Frame бүрт хугацааг урагшлуулна; төгсгөлд зогсоно.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number): void => {
      const next = Math.min(end, cursorRef.current + (now - last) * BASE_RATE * speed);
      last = now;
      cursorRef.current = next;
      setCursor(next);
      if (next >= end) setPlaying(false);
      else raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [playing, speed, end]);

  return { cursor, setCursor, playing, setPlaying, speed, setSpeed };
}

/** Тоглуулах товч ба хурд. */
export function PlayControls({ pb, start, end }: { pb: Playback; start: number; end: number }) {
  return (
    <>
      <button
        type="button"
        className="nm-btn nm-btn--secondary nm-btn--icon nm-btn--sm"
        aria-label={pb.playing ? tr('Түр зогсоох') : tr('Тоглуулах')}
        onClick={() => {
          if (!pb.playing && pb.cursor >= end) pb.setCursor(start);
          pb.setPlaying(!pb.playing);
        }}
      >
        {pb.playing ? (
          <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
            <rect x="4" y="3" width="3" height="10" rx="1" />
            <rect x="9" y="3" width="3" height="10" rx="1" />
          </svg>
        ) : (
          <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
            <path d="M5 3.5v9l7-4.5z" />
          </svg>
        )}
      </button>
      <select
        className="nm-select track__speed"
        aria-label={tr('Тоглуулах хурд')}
        value={pb.speed}
        title={tr('×1 — 1 секундэд замын 1 минут')}
        onChange={(e) => {
          pb.setSpeed(Number(e.target.value) as Speed);
        }}
      >
        {SPEEDS.map((s) => (
          <option key={s} value={s}>
            ×{s}
          </option>
        ))}
      </select>
    </>
  );
}
