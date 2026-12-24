// Баримтын хугацааны и-мэйл: ганц ба олон, хоногийн үг, гарчиг, үлдсэн тоо.
import { describe, expect, it } from 'vitest';
import { sniffDocument } from '../../src/common/image';
import { composeDocuments } from '../../src/notify/messages';
import { DocumentMail } from '../../src/notify/types';

const item = (o: object = {}) => ({ unit_name: 'Ачааны 1', plate_number: '1234 УБА', kind: 'insurance', title: null, expires_on: '2026-12-31', ...o });
const mail = (items: object[], total = items.length): DocumentMail =>
  DocumentMail.parse({ tenant_id: 't', user_id: 'u', day: '2026-12-23', attempt: 1, email: 'a@b.test', name: 'Бат', today: '2026-12-24', total, items });

describe('composeDocuments', () => {
  it('нэг баримт: гарчигт машин, баримт, үлдсэн хоног (илгээж буй өдрөөр)', () => {
    const t = composeDocuments(mail([item()]), 'https://w');
    expect(t.subject).toBe('Ачааны 1 (1234 УБА): Даатгал 7 хоног үлдсэн');
    expect(t.link).toEqual({ label: 'Баримтуудыг нээх', url: 'https://w/units/documents' });
  });

  it('олон: тоо, мөр бүр, багтаагүйн тоо', () => {
    const t = composeDocuments(
      mail(
        [
          item({ expires_on: '2026-12-20', kind: 'permit', title: 'Хот хооронд' }),
          item({ expires_on: '2026-12-24', kind: 'other', title: 'Түрээсийн гэрээ', plate_number: 'Ачааны 1' }),
        ],
        25,
      ),
      'https://w',
    );
    expect(t.subject).toBe('25 баримтын хугацааг шалгана уу');
    expect(t.lines.slice(0, 3)).toEqual([
      'Ачааны 1 (1234 УБА) · Зөвшөөрөл (Хот хооронд) · 2026-12-20, 4 хоногийн өмнө дууссан',
      'Ачааны 1 · Түрээсийн гэрээ · 2026-12-24, өнөөдөр дуусна',
      'ба өөр 23',
    ]);
  });
});

it('sniffDocument: PDF, зургийг агуулгаар; бусад нь null', () => {
  expect(sniffDocument(Buffer.from('%PDF-1.4'))).toBe('application/pdf');
  expect(sniffDocument(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
  expect(sniffDocument(Buffer.from('<svg/>'))).toBeNull();
});
