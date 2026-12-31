'use client';
// Холбоогүй машины `<dl>`-ийн мөр: энэ орчимд сүлжээ тасардаг эсэх. Мэдэгдэхгүй бол юу ч харуулахгүй.
import { t } from '@/i18n/t';
import { gapText } from './gaps-api';
import { useGaps } from './use-gaps';

export function GapRow({ unitId }: { unitId: string }) {
  const gap = useGaps([unitId]).find((g) => g.unit_id === unitId);
  const text = gap && gapText(gap);
  if (!text) return null;
  return (
    <>
      <dt>{t('Сүлжээний түүх')}</dt>
      <dd>{text}</dd>
    </>
  );
}
