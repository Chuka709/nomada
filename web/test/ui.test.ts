import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initials } from '@/shell/TopBar';
import { UnitBadge } from '@/ui/UnitBadge';
import { statusPaint } from '@/units/units-layer';
import { UnitIcon } from '@/ui/UnitIcon';
import { isUnitIconKey, UNIT_COLORS, UNIT_ICON_CATEGORIES, UNIT_ICONS, unitColor } from '@/ui/unit-visuals';

// WCAG 2.x харьцангуй гэрэлтэлт ба ялгарал.
function luminance(hex: string): number {
  const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = ch.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [
    number,
    number,
    number,
  ];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('unit visuals', () => {
  it('every colour keeps its icon readable (>= 4.5:1)', () => {
    for (const c of UNIT_COLORS) expect(contrast(c.hex, c.ink), c.key).toBeGreaterThanOrEqual(4.5);
  });

  it('every category icon exists and every icon is in exactly one category', () => {
    const listed = UNIT_ICON_CATEGORIES.flatMap((c) => [...c.icons]);
    for (const k of listed) expect(isUnitIconKey(k), k).toBe(true);
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual(Object.keys(UNIT_ICONS).sort());
  });

  it('falls back to silver and pin for unknown values', () => {
    expect(unitColor('nope').key).toBe('silver');
    expect(unitColor(null).key).toBe('silver');
    const unknown = renderToStaticMarkup(createElement(UnitIcon, { icon: 'nope' }));
    const pin = renderToStaticMarkup(createElement(UnitIcon, { icon: 'pin' }));
    expect(unknown).toBe(pin);
  });

  it('renders the badge with colour, status pip and an accessible name when labelled', () => {
    const html = renderToStaticMarkup(
      createElement(UnitBadge, { icon: 'truck', color: 'red', status: 'moving', course: 40, label: 'Ачааны 12' }),
    );
    expect(html).toContain('data-color="red"');
    expect(html).toContain('--unit-color:#c62828');
    expect(html).toContain('class="nm-unitbadge__st"');
    expect(html).toContain('data-status="moving"');
    expect(html).toContain('aria-label="Ачааны 12, Явж буй"');
  });

  it('takes map status colours from tokens and falls back when a token is missing', () => {
    const tokens: Record<string, string> = { '--status-moving': ' #111111', '--status-stopped': '#222222' };
    expect(statusPaint((n) => tokens[n] ?? '')).toEqual([
      'match',
      ['get', 'status'],
      'moving',
      '#111111',
      'idle',
      '#a65a05',
      'stopped',
      '#222222',
      'no_gps',
      '#8b2fa0',
      '#6b736d',
    ]);
  });

  it('derives avatar initials from the email', () => {
    expect(initials('bat.erdene@example.mn')).toBe('BE');
    expect(initials('dispatch@example.mn')).toBe('DI');
    expect(initials('a@example.mn')).toBe('A');
    expect(initials('@example.mn')).toBe('?');
  });

  it('is hidden from screen readers without a label and has no pip without a status', () => {
    const html = renderToStaticMarkup(createElement(UnitBadge, { icon: 'bus', color: 'white', size: 'xl' }));
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('nm-unitbadge--xl');
    expect(html).not.toContain('nm-unitbadge__st');
    expect(html).toContain('data-status="none"');
  });
});
