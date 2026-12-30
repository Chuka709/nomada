'use client';
// Decoder задалж чадаагүй пакет: аль протокол, хэдэн төхөөрөмж, зассаны дараа хэд нь нөхөгдсөн.
import Link from 'next/link';
import { useCallback, useState } from 'react';
import { count } from '@/api-keys/usage';
import { useLoad } from '@/lib/use-load';
import { Problem } from '@/ui/Problem';
import { whenText } from '@/ui/when';
import { DAYS } from './devices-api';
import { canMend, reasonLabel, sortUndecoded, undecodedSummary } from './undecoded';

export function UndecodedView() {
  const [days, setDays] = useState<(typeof DAYS)[number]>(7);
  const load = useCallback(() => undecodedSummary(days), [days]);
  const { data, error, reload } = useLoad(load);
  const now = new Date();

  return (
    <div className="ad-page">
      <nav className="nm-crumbs" aria-label="Зам">
        <Link href="/devices">Танигдаагүй төхөөрөмж</Link>
      </nav>
      <header className="ad-head">
        <div>
          <h1>Задраагүй пакет</h1>
          <p className="nm-muted">
            Төхөөрөмжөөс ирсэн ч уншиж чадаагүй өгөгдөл. 30 хоног хадгална; засвар гарсны дараа нөхөж болно.
          </p>
        </div>
        <button type="button" className="nm-btn nm-btn--secondary" onClick={reload}>
          Шинэчлэх
        </button>
      </header>
      <div className="ad-filter">
        <div className="nm-segmented" role="group" aria-label="Хугацаа">
          {DAYS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => {
                setDays(d);
              }}
            >
              {d === 1 ? 'Сүүлийн 24 цаг' : `${String(d)} хоног`}
            </button>
          ))}
        </div>
      </div>
      {error && <Problem text={error} onRetry={reload} />}
      {!data && !error && (
        <p className="nm-muted" role="status">
          Ачаалж байна…
        </p>
      )}
      {data?.items.length === 0 && (
        <div className="nm-empty">
          <p>Энэ хугацаанд бүх пакет задарсан</p>
        </div>
      )}
      {data && data.items.length > 0 && (
        <div className="ad-table">
          <table className="nm-table">
            <thead>
              <tr>
                <th>Шалтгаан</th>
                <th>Протокол</th>
                <th>Decoder</th>
                <th className="is-num">Төхөөрөмж</th>
                <th className="is-num">Пакет</th>
                <th className="is-num">Нөхсөн</th>
                <th className="is-num">Үлдсэн</th>
                <th>Сүүлд</th>
              </tr>
            </thead>
            <tbody>
              {sortUndecoded(data.items).map((r) => {
                const left = r.packets - r.resolved;
                return (
                  <tr key={`${r.reason} ${r.protocol} ${r.decoder_version}`}>
                    <td>{reasonLabel(r.reason)}</td>
                    <td>{r.protocol}</td>
                    <td className="nm-num">{r.decoder_version}</td>
                    <td className="is-num">{count(r.devices)}</td>
                    <td className="is-num">{count(r.packets)}</td>
                    <td className="is-num">{canMend(r.reason) ? count(r.resolved) : '—'}</td>
                    <td className="is-num">
                      {!canMend(r.reason) ? '—' : left > 0 ? <strong className="nm-strong">{count(left)}</strong> : 0}
                    </td>
                    <td className="nm-num">{whenText(r.last_seen, now)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data?.items.some((r) => !canMend(r.reason)) && (
        <p className="nm-muted">
          «—»: нөхөх боломжгүй. Бүртгэлгүй, идэвхгүй төхөөрөмжийн өгөгдөл хэнийх болох нь тодорхойгүй; эвдэрснийг
          төхөөрөмж өөрөө дахин илгээдэг.
        </p>
      )}
    </div>
  );
}
