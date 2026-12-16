import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { StatusGlyph, UnitBadge } from '@/ui/UnitBadge';
import { UnitIcon } from '@/ui/UnitIcon';
import { UNIT_COLORS, UNIT_ICON_CATEGORIES, UNIT_ICONS, UNIT_STATUS_LABEL, type UnitStatus } from '@/ui/unit-visuals';

export const metadata: Metadata = { title: 'UI суурь — Nomada' };

const STATUSES = Object.keys(UNIT_STATUS_LABEL) as UnitStatus[];

// Зөвхөн хөгжүүлэлтэд: дизайн системийн token, фонт, машины тэмдэг вэб дээр зөв харагдаж буйг шалгах.
// Production build-д 404. Нэвтрэлт шаардахгүй, өгөгдөлгүй.
export default function UiPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  return (
    <main style={{ display: 'grid', gap: 'var(--space-6)', padding: 'var(--space-6) var(--space-8)', maxWidth: 1200 }}>
      <header className="nm-pagehead">
        <h1 style={{ margin: 0, font: '600 22px/30px var(--font-sans)' }}>UI суурь</h1>
      </header>

      <section style={{ display: 'flex', gap: 'var(--space-6)', alignItems: 'center', flexWrap: 'wrap' }}>
        {STATUSES.map((s, i) => (
          <span key={s} style={{ display: 'inline-flex', gap: 'var(--space-2)', alignItems: 'center' }}>
            <UnitBadge icon="truck" color={UNIT_COLORS[i]?.key} status={s} course={45} size="lg" />
            <StatusGlyph status={s} course={45} />
            {UNIT_STATUS_LABEL[s]}
          </span>
        ))}
      </section>

      <section style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
        {UNIT_COLORS.map((c) => (
          <span key={c.key} style={{ display: 'grid', justifyItems: 'center', gap: 4, fontSize: 12, color: 'var(--ink-muted)' }}>
            <UnitBadge icon="car" color={c.key} size="lg" />
            {c.label}
          </span>
        ))}
      </section>

      {UNIT_ICON_CATEGORIES.map((cat) => (
        <section key={cat.key}>
          <h2 className="nm-field__label">{cat.label}</h2>
          <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
            {cat.icons.map((k) => (
              <span key={k} style={{ display: 'grid', justifyItems: 'center', gap: 4, width: 72, fontSize: 12 }}>
                <UnitIcon icon={k} size={24} />
                {UNIT_ICONS[k].label}
              </span>
            ))}
          </div>
        </section>
      ))}

      <section style={{ display: 'flex', gap: 'var(--space-2)' }}>
        <button className="nm-btn nm-btn--primary">Хадгалах</button>
        <button className="nm-btn nm-btn--secondary">Болих</button>
        <button className="nm-btn nm-btn--danger">Устгах</button>
        <input className="nm-input" placeholder="Нэр, улсын дугаар" aria-label="Жишээ талбар" style={{ width: 240 }} />
        <span className="nm-num nm-mono">352098110200043</span>
      </section>
    </main>
  );
}
