import { describe, expect, it, vi } from 'vitest';
import {
  addFile,
  createDocument,
  documentName,
  EMPTY,
  expiryText,
  expiryTone,
  fileSize,
  fileUrl,
  listDocuments,
  prepareFile,
  renewalOf,
  toPayload,
  type UnitDocument,
} from '@/units/documents-api';

const doc = (o: Partial<UnitDocument> = {}): UnitDocument => ({
  id: 'd1',
  unit: {
    id: 'u1',
    name: 'Ачааны 1',
    plate_number: null,
    type: 'truck',
    icon: null,
    color: null,
  },
  kind: 'insurance',
  title: null,
  number: 'Д-1',
  issuer: 'Даатгал ХХК',
  issued_on: '2026-01-01',
  expires_on: '2026-12-31',
  note: 'x',
  state: 'expiring',
  days_left: 7,
  files: [],
  ...o,
});
const ok = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

describe('машины баримт', () => {
  it('хугацааны үг, өнгө', () => {
    const t = (state: UnitDocument['state'], days_left: number | null) => expiryText({ state, days_left });
    expect([
      t('expired', -1),
      t('expiring', 0),
      t('expiring', 7),
      t('valid', 300),
      t('no_expiry', null),
      t('replaced', null),
    ]).toEqual(['1 хоног хэтэрсэн', 'Өнөөдөр дуусна', '7 хоног үлдсэн', '300 хоног үлдсэн', 'Хугацаагүй', 'Сунгасан']);
    expect(expiryTone('valid')).toBe('');
    expect(expiryTone('expired')).toContain('overdue');
  });

  it('нэр: төрөл, гарчиг; «Бусад» бол зөвхөн гарчиг', () => {
    expect(documentName({ kind: 'permit', title: 'Хот хооронд' })).toBe('Зөвшөөрөл · Хот хооронд');
    expect(documentName({ kind: 'inspection', title: null })).toBe('Техникийн үзлэг');
    expect(documentName({ kind: 'other', title: 'Гэрээ' })).toBe('Гэрээ');
  });

  it('сунгалт: төрөл, нэр, олгогч хэвээр; дугаар, тэмдэглэл шинэ; дараагийн өдрөөс (жил дамжина)', () => {
    expect(renewalOf(doc({ title: 'А' }))).toEqual({
      ...EMPTY,
      kind: 'insurance',
      title: 'А',
      issuer: 'Даатгал ХХК',
      issued_on: '2027-01-01',
    });
    expect(renewalOf(doc({ expires_on: null })).issued_on).toBe('');
  });

  it('маягт: хоосон → null; дүрэм', () => {
    expect(toPayload({ ...EMPTY, number: ' 1 ', note: ' ' })).toEqual({
      ok: true,
      body: {
        kind: 'insurance',
        title: null,
        number: '1',
        issuer: null,
        issued_on: null,
        expires_on: null,
        note: null,
      },
    });
    const bad = toPayload({ ...EMPTY, kind: 'other', issued_on: '2026-02-01', expires_on: '2026-01-31' });
    expect(bad.ok ? [] : Object.keys(bad.errors).sort()).toEqual(['expires_on', 'title']);
  });

  it('сунгалт: шинэ хугацаа заавал, хуучнаас хойш', () => {
    const error = (expires_on: string) => {
      const r = toPayload({ ...EMPTY, expires_on }, '2026-12-31');
      return r.ok ? null : r.errors.expires_on;
    };
    expect(error('')).toBe('Шинэ дуусах өдрийг оруулна уу');
    expect(error('2026-12-31')).toContain('хойш');
    expect(error('2027-12-31')).toBeNull();
  });

  it('хүсэлт: шүүлт, үүсгэх, файл төрлөөрөө', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ data: [doc()], next_cursor: 'c' }))
      .mockResolvedValueOnce(ok(doc(), 201))
      .mockResolvedValueOnce(ok({ id: 'f', content_type: 'application/pdf', size_bytes: 1 }, 201));
    await listDocuments({ state: 'expired', q: ' аб ', unit: 'u1' }, 'cur', 10, f);
    await createDocument(
      'u1',
      {
        kind: 'permit',
        title: null,
        number: null,
        issuer: null,
        issued_on: null,
        expires_on: null,
        note: null,
      },
      f,
    );
    const pdf = new File(['%PDF-'], 'a.pdf', { type: 'application/pdf' });
    await addFile('d1', await prepareFile(pdf), f);
    expect(f.mock.calls.map(([u]) => u)).toEqual([
      `/api/v1/unit-documents?limit=10&unit_id=u1&state=expired&q=${encodeURIComponent('аб')}&after=cur`,
      '/api/v1/units/u1/documents',
      '/api/v1/unit-documents/d1/files',
    ]);
    expect(f.mock.calls[2]?.[1]).toMatchObject({
      body: pdf,
      headers: { 'content-type': 'application/pdf' },
    });
    expect(fileUrl('d1', 'f')).toBe('/api/v1/unit-documents/d1/files/f');
  });

  it('хэт том PDF илгээхээс өмнө татгалзана; хэмжээ', async () => {
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'том.pdf', {
      type: 'application/pdf',
    });
    await expect(prepareFile(big)).rejects.toThrow('10 МБ-аас том');
    expect([fileSize(10), fileSize(250_000), fileSize(2_340_000)]).toEqual(['1 КБ', '250 КБ', '2.3 МБ']);
  });
});
