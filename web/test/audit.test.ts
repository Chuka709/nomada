import { describe, expect, it } from 'vitest';
import { type AuditEntry, auditQuery, NO_FILTER } from '@/audit/audit-api';
import { actionText, actorText, byDay, changeLine, dayTitle, lines } from '@/audit/audit-text';

const TZ = 'Asia/Ulaanbaatar';
const entry = (p: Partial<AuditEntry> = {}): AuditEntry => ({
  id: '1',
  at: '2026-12-23T01:05:00Z',
  actor: { kind: 'user', id: 'u', name: 'Болд' },
  action: 'update',
  object: { type: 'role', id: 'r', name: 'Ээлж' },
  changes: [],
  ...p,
});
const line = (type: string, c: AuditEntry['changes'][number], action = 'update') =>
  changeLine(entry({ action, object: { type, id: 'x', name: 'X' } }), c, TZ);

describe('үйлдлийн бүртгэл', () => {
  it('шүүлт → асуулга', () => {
    const now = Date.parse('2026-12-23T00:00:00Z');
    expect(auditQuery(NO_FILTER, null, now)).toBe('limit=50&from=2026-11-23T00%3A00%3A00.000Z');
    const q = new URLSearchParams(auditQuery({ days: 0, actor: 'kind:support', type: 'unit', q: ' а&б ' }, '7', now));
    expect(Object.fromEntries(q)).toEqual({
      limit: '50',
      actor_kind: 'support',
      object_type: 'unit',
      q: 'а&б',
      after: '7',
    });
    expect(auditQuery({ ...NO_FILTER, actor: 'abc' }, null, now)).toContain('actor_id=abc');
  });

  it('удирдагч ажилтны төхөөрөмжийг гаргасан', () => {
    const c = { field: 'signed_out', added: [], removed: [{ id: '1a', name: 'Chrome (Windows)' }], removed_count: 1 };
    expect(line('user', c)).toEqual({ label: 'Нэвтэрсэн төхөөрөмж', removed: 'Chrome (Windows)' });
  });

  it('утгыг хүний хэлээр', () => {
    expect(line('unit', { field: 'fuel_type', old: 'diesel', new: 'gasoline' }).value).toEqual({
      from: 'Дизель',
      to: 'Бензин',
    });
    expect(line('unit', { field: 'type', new: 'truck' }).value).toEqual({ from: 'хоосон', to: 'Ачааны' });
    expect(line('unit', { field: 'type', new: 'truck' }, 'create').value).toEqual({ from: null, to: 'Ачааны' });
    expect(line('unit_field', { field: 'type', new: 'number' }, 'create').value?.to).toBe('Тоо');
    expect(line('user', { field: 'role_id', old: { id: 'a', name: 'Диспетчер' }, new: { id: 'b' } }).value).toEqual({
      from: 'Диспетчер',
      to: 'Устсан',
    });
    expect(line('webhook', { field: 'enabled', old: true, new: false }).value).toEqual({ from: 'Тийм', to: 'Үгүй' });
    expect(
      line('alert_rule', { field: 'conditions', new: [{ type: 'speed', over_kmh: 80 }] }, 'create').value?.to,
    ).toBe('Хурд хэтэрсэн');
    expect(line('api_key', { field: 'expires_at', new: '2026-12-31T16:00:00Z' }).value?.to).toBe('2027-01-01 00:00');
    expect(line('driver', { field: 'custom_fields.Цол', new: 'Ахлах' }).label).toBe('Цол');
  });

  it('утгагүй эсвэл дүрслэх боломжгүй бол зөвхөн «өөрчилсөн»; танихгүйг унагахгүй', () => {
    expect(line('driver', { field: 'phone' })).toEqual({ label: 'Утас' });
    expect(line('alert_rule', { field: 'schedule', new: [{ days: [1] }] })).toEqual({ label: 'Ажиллах цаг' });
    // Ижил нэртэй ч параметр нь өөр нөхцөл.
    expect(
      line('alert_rule', {
        field: 'conditions',
        old: [{ type: 'speed', over_kmh: 80 }],
        new: [{ type: 'speed', over_kmh: 90 }],
      }),
    ).toEqual({
      label: 'Нөхцөл',
    });
    expect(line('x', { field: 'y', new: { z: 1 } })).toEqual({ label: 'y' });
    expect(actionText(entry({ action: 'merge' }))).toBe('merge');
  });

  it('нэмсэн, хассан: эрхийн нэр, олон бол тоо', () => {
    expect(
      line('role', {
        field: 'permissions',
        added: [{ id: 'reports.view', name: 'reports.view' }],
        removed: [],
        added_count: 1,
        removed_count: 0,
      }),
    ).toEqual({
      label: 'Эрх',
      added: 'Тайлан',
    });
    expect(
      line('unit_group', { field: 'units', added: [], removed: [{ id: 'a', name: '1234' }], removed_count: 25 })
        .removed,
    ).toBe('1234 ба өөр 24');
  });

  it('татсан файл: өмнөх утгагүй, уншигдах хэлбэрээр', () => {
    const e = entry({
      action: 'export',
      object: { type: 'unit_messages', id: 'u', name: '1234' },
      changes: [
        { field: 'to_at', new: '2026-12-22T17:30:00Z' },
        { field: 'format', new: 'csv' },
        { field: 'from_at', new: '2026-12-22T16:30:00Z' },
      ],
    });
    expect(actionText(e)).toBe('татсан');
    expect(lines(e, TZ)).toEqual([
      { label: 'Файл', value: { from: null, to: 'CSV' } },
      { label: 'Хугацаа', value: { from: null, to: '2026-12-23 00:30 – 2026-12-23 01:30' } },
    ]);
    const report = entry({
      action: 'export',
      object: { type: 'report', id: 'r', name: 'Бүх машин' },
      changes: Object.entries({
        table: 'Аялал',
        format: 'csv',
        to_date: '2026-11-07',
        from_date: '2026-11-01',
        units_total: 5,
      }).map(([field, v]) => ({ field, new: v })),
    });
    expect(lines(report, TZ).map((l) => `${l.label}: ${l.value?.to ?? ''}`)).toEqual([
      'Файл: CSV',
      'Хүснэгт: Аялал',
      'Хугацаа: 2026-11-01 – 2026-11-07',
      'Машины тоо: 5',
    ]);
    expect(new URLSearchParams(auditQuery({ ...NO_FILTER, type: 'action:export' }, null, 0)).get('action')).toBe(
      'export',
    );
  });

  it('машины архив, сэргээлт, архиваас устгасан', () => {
    const unit = { type: 'unit', id: 'u', name: '1234' };
    const e = (action: string, ...changes: AuditEntry['changes']) => entry({ action, object: unit, changes });
    const archived = e(
      'delete',
      { field: 'archived_at', new: '2026-12-23T00:00:00Z' },
      { field: 'status', old: 'active', new: 'deleted' },
    );
    expect([actionText(archived), lines(archived, TZ)]).toEqual(['архивласан', []]);
    expect(actionText(e('restore', { field: 'archived_at', old: '2026-12-23T00:00:00Z' }))).toBe('сэргээсэн');
    expect(actionText(e('update', { field: 'archived_at', old: '2026-12-23T00:00:00Z' }))).toBe('устгасан');
    expect(actionText(e('delete', { field: 'status', old: 'active', new: 'deleted' }))).toBe('устгасан');
  });

  it('хэн, үйлдэл, гарчигт байгаа нэрийг давтахгүй', () => {
    expect(actorText({ kind: 'support', id: null, name: null })).toBe('Nomada дэмжлэг');
    expect(actorText({ kind: 'api_key', id: 'k', name: 'TMS' })).toBe('TMS (API түлхүүр)');
    expect(actionText(entry({ action: 'delete', object: { type: 'device', id: 'd', name: '1' } }))).toBe('салгасан');
    const changes = [{ field: 'name', new: 'Ээлж' }];
    expect(lines(entry({ action: 'create', changes }), TZ)).toEqual([]);
    expect(lines(entry({ changes }), TZ)).toHaveLength(1);
  });

  it('байгууллагын цагаар өдөрлөнө', () => {
    const d = byDay([entry({ at: '2026-12-22T16:30:00Z' }), entry({ id: '0', at: '2026-12-22T15:30:00Z' })], TZ);
    expect(d.map((x) => [x.day, x.entries[0]?.time])).toEqual([
      ['2026-12-23', '00:30'],
      ['2026-12-22', '23:30'],
    ]);
    const now = Date.parse('2026-12-23T02:00:00Z');
    expect(d.map((x) => dayTitle(x.day, TZ, now))).toEqual(['Өнөөдөр', 'Өчигдөр']);
  });

  it('дэмжлэгийн харалт: хэн, хэнээр, ямар шалтгаанаар', () => {
    const e = entry({
      actor: { kind: 'support', id: null, name: 'Дорж' },
      action: 'create',
      object: { type: 'support_view', id: 's', name: 'Бат' },
      changes: [{ field: 'reason', new: 'Хүсэлт 12' }],
    });
    expect(actorText(e.actor)).toContain('Дорж');
    expect(actionText(e)).toContain('хэрэглэгчээр нэвтэрч харсан');
    expect(lines(e, TZ)).toEqual([{ label: 'Шалтгаан', value: { from: null, to: 'Хүсэлт 12' } }]);
  });
});
