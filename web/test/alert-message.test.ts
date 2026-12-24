import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fill, messageError, sampleValues, VARIABLES } from '@/alerts/message-text';
import { TEMPLATES } from '@/alerts/rule-form';
import type { RuleInput } from '@/alerts/rules-api';

const sample = { unit: 'Приус {rule}', plate: '1234 УБА', place: 'Гараж', time: '14:05' };
const speed = TEMPLATES.find((t) => t.key === 'speed')?.rule as RuleInput;

describe('мэдэгдлийн текст', () => {
  it('хувьсагч гэрээтэй ижил', () => {
    const file = readFileSync(join(__dirname, '../../schemas/alert-rules/message-variables.json'), 'utf8');
    expect(VARIABLES.map((v) => v.key).sort()).toEqual((JSON.parse(file) as string[]).sort());
  });
  it('шалгалт', () => {
    expect(messageError(null)).toBeUndefined();
    expect(messageError(VARIABLES.map((v) => `{${v.key}}`).join(' '))).toBeUndefined();
    expect(messageError('{address} дээр')).toMatch(/«\{address\}»/);
    expect(messageError('{unit')).toMatch(/дутуу/);
    expect(messageError('х'.repeat(301))).toMatch(/300/);
  });
  it('жишээ: дүрмийн хязгаараас, нэг дамжилтаар', () => {
    expect(fill('{unit} {place} орчимд {speed} км/ц, {duration} ', sampleValues(speed, sample, []))).toBe(
      'Приус {rule} Гараж орчимд 92 км/ц, 30 сек',
    );
    const volt: RuleInput = { ...speed, conditions: [{ type: 'sensor', name: 'Тэжээл', op: 'below', value: 22 }] };
    const known = [{ name: 'тэжээл', kind: 'voltage' as const, units_of_measure: ['В'], unit_count: 1 }];
    expect(fill('{sensor}', sampleValues(volt, sample, known))).toBe('Тэжээл: 21.4 В');
    expect(fill('{sensor}', sampleValues(speed, sample, []))).toBe('—');
  });
});
