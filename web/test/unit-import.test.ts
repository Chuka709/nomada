// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { BatchRejected } from '@/geofences/geofence-api';
import { parseCsv, readSheet } from '@/orders/sheet';
import { checkRows } from '@/ui/check-rows';
import type { Group } from '@/units/groups-api';
import { sendUnits } from '@/units/import-api';
import { toUnits } from '@/units/import-rows';
import type { FieldDef } from '@/units/units-list';

const group = (id: string, name: string, parent_id: string | null = null): Group => ({
  id,
  name,
  parent_id,
  unit_count: 0,
});
const def = (key: string, label: string, type: FieldDef['type'], options: string[] | null = null): FieldDef => ({
  key,
  label,
  type,
  options,
  position: 0,
});
const ctx = {
  groups: [group('g1', 'Хот'), group('g2', 'Орон нутаг'), group('g3', 'Ачаа', 'g1'), group('g4', 'Ачаа', 'g2')],
  defs: [
    def('company', 'Компани', 'select', ['А ХХК']),
    def('leased', 'Түрээс', 'boolean'),
    def('until', 'Гэрээ дуусах', 'date'),
  ],
  models: [{ id: 'teltonika-fmb920', vendor: 'Teltonika', name: 'FMB920', protocol: 'teltonika', port: 5027 }],
};
const csv = (text: string) => toUnits(parseCsv(text), ctx);
const errors = (text: string) => csv(text).rows.map((r) => r.errors);

describe('машины файл', () => {
  it('загвар файл: бүх багана танигдана, жишээ мөргүй (бүртгэгдээд төлбөр бодогдохгүй)', async () => {
    const sheet = await readSheet(new Blob([readFileSync('public/templates/nomada-units.xlsx')]));
    expect(sheet.rows).toHaveLength(1);
    const head = sheet.rows[0]?.cells ?? [];
    const { rows, ignored } = toUnits({ ...sheet, rows: [...sheet.rows, { n: 2, cells: [null, 'А'] }] }, ctx);
    expect(ignored).toEqual([]);
    expect(head).toHaveLength(18);
    expect(rows[0]?.errors).toEqual([]);
  });

  it('шошго: цэгтэй таслал, таслалаар; хэт урт бол алдаа', () => {
    const { rows } = csv(['Нэр;Шошго', 'А;"Хөргүүртэй; Уурхай, уурхай"', `Б;${'а'.repeat(31)}`, 'В;'].join('\n'));
    expect(rows[0]?.body).toEqual({
      name: 'А',
      type: 'car',
      ignition_sensor: 'connected',
      stop_min_minutes: 5,
      stop_speed_kmh: 3,
      tags: ['Хөргүүртэй', 'Уурхай'],
    });
    expect(rows[1]?.errors).toEqual(['Шошго: 30 тэмдэгтээс ихгүй']);
    expect(rows[2]?.body).not.toHaveProperty('tags');
  });

  it('бүх талбар, нэмэлт талбар, бүлгийн зам, төхөөрөмж; танигдаагүй багана', () => {
    const { rows, ignored } = csv(
      [
        'Код;Нэр;Улсын дугаар;Төрөл;Марк;Загвар;Он;Түлш;Даац, т;Бүлэг;Асаалтын мэдрэгч;IMEI;Төхөөрөмжийн загвар;SIM дугаар;ICCID;Компани;Түрээс;Гэрээ дуусах;Өнгө',
        'A1;Ачааны 1;1234 УБА;ачааны машин;Howo;A7;2019;дизель;20,5;Орон нутаг / Ачаа;Үгүй;356307042441013;Teltonika FMB-920;9911-2233;8997612345678901234;а ххк;Тийм;2027.01.05;улаан',
        ';;5678 УБА;;;;;;;Хот;;861111111100001;gt06;;;;;;',
      ].join('\n'),
    );
    expect(ignored).toEqual(['Өнгө']);
    expect(rows.flatMap((r) => r.errors)).toEqual([]);
    expect(rows[0]?.body).toEqual({
      external_id: 'A1',
      name: 'Ачааны 1',
      plate_number: '1234 УБА',
      type: 'truck',
      ignition_sensor: 'none',
      make: 'Howo',
      model: 'A7',
      year: 2019,
      fuel_type: 'diesel',
      capacity_kg: 20500,
      stop_min_minutes: 5,
      stop_speed_kmh: 3,
      custom_fields: { company: 'А ХХК', leased: true, until: '2027-01-05' },
      group_ids: ['g4'],
      device: {
        device_identifier: '356307042441013',
        model_id: 'teltonika-fmb920',
        sim_phone: '99112233',
        sim_iccid: '8997612345678901234',
      },
    });
    // Нэргүй бол улсын дугаар нь нэр болно.
    expect(rows[1]?.body).toEqual({
      name: '5678 УБА',
      plate_number: '5678 УБА',
      type: 'car',
      ignition_sensor: 'connected',
      stop_min_minutes: 5,
      stop_speed_kmh: 3,
      group_ids: ['g1'],
      device: { device_identifier: '861111111100001', protocol: 'gt06' },
    });
  });

  it('алдаа бүр ойлгомжтой; таамаглахгүй', () => {
    expect(
      errors(
        [
          'Нэр,Төрөл,Он,Даац,Бүлэг,IMEI,Төхөөрөмжийн загвар,SIM дугаар,ICCID,Компани,Түрээс',
          'A,пуужин,19,20000,Ачаа,3.56307E+14,FMB920,,8.99761E+18,,',
          'B,,,,Байхгүй,12,ABC,,123,В ХХК,магадгүй',
          'C,,,,,,FMB920,,,,',
          'D,,,,,86111111110,,,,,',
          ',,,,,,,,,А ХХК,',
        ].join('\n'),
      ),
    ).toEqual([
      [
        expect.stringMatching(/^Төрөл танигдсангүй: пуужин/),
        expect.stringContaining('«Дээд бүлэг / Ачаа»'),
        'Он: 1950–2100 хоорондох он',
        'Даац: 0–200 тонн',
        expect.stringMatching(/^IMEI: Excel/),
        expect.stringMatching(/^ICCID: Excel/),
      ],
      [
        'Бүлэг олдсонгүй: Байхгүй',
        expect.stringMatching(/^Түрээс: «Тийм»/),
        'Компани: Жагсаалтаас сонгоно уу',
        'IMEI буруу: 12',
        'Төхөөрөмжийн загвар танигдсангүй: ABC',
        'ICCID буруу: 123',
      ],
      ['Төхөөрөмжийн мэдээлэл байгаа ч IMEI алга'],
      ['Төхөөрөмжийн загвар алга'],
      ['Нэр алга'],
    ]);
    // Excel-ийн тоон нүд: 15 оронтой IMEI бүтэн, 19 оронтой ICCID дугуйрсан.
    const row = (imei: number, iccid: number) =>
      toUnits(
        {
          date1904: false,
          rows: [
            { n: 1, cells: ['Нэр', 'IMEI', 'Төхөөрөмжийн загвар', 'ICCID'] },
            { n: 2, cells: ['A', imei, 'FMB920', iccid] },
          ],
        },
        ctx,
      ).rows[0]?.errors;
    expect(row(356307042441013, 8997612345678901000)).toEqual([expect.stringMatching(/^ICCID: Excel/)]);
    // «000069290000017» тоо болж эхний тэгээ алдсан.
    expect(row(69290000017, 0)?.[0]).toMatch(/эхний 0/);
  });

  it('файл доторх давхардал мөрийн дугаартай; «Нэр», «Улсын дугаар» байхгүй бол ойлгомжтой алдаа', () => {
    expect(
      errors(
        'Код,Нэр,Дугаар,IMEI,Протокол\nA,x,1234 УБА,8611,gt06\nA,y,1234уба,8611,gt06\n,Кран,,,\n,кран,,,\n,Кран,77,,',
      ),
    ).toEqual([
      [],
      ['Код 2-р мөртэй давхардсан', 'Улсын дугаар 2-р мөртэй давхардсан', 'IMEI 2-р мөртэй давхардсан'],
      [],
      ['Нэр 4-р мөртэй давхардсан'],
      [],
    ]);
    expect(() => csv('а,б\n1,2')).toThrow('«Нэр» эсвэл «Улсын дугаар»');
  });
});

describe('шалгах, илгээх', () => {
  it('буруу мөрийг тэмдэглээд үлдсэнийг дахин шалгана; нэг мөрийн хэд хэдэн алдаа', async () => {
    const send = vi
      .fn<(items: object[]) => Promise<string[]>>()
      .mockRejectedValueOnce(
        new BatchRejected([
          { index: 1, message: 'device: IMEI давхардсан' },
          { index: 1, message: 'name: буруу' },
        ]),
      )
      .mockResolvedValueOnce(['created', 'unchanged']);
    const rows = await checkRows(
      [
        { n: 2, body: { a: 1 }, errors: [] },
        { n: 3, body: { a: 2 }, errors: [] },
        { n: 4, body: null, errors: ['өмнөх'] },
        { n: 5, body: { a: 3 }, errors: [] },
      ],
      send,
      () => undefined,
    );
    expect(send.mock.calls.map((c) => c[0].length)).toEqual([3, 2]);
    expect(rows.map((r) => [r.n, r.result, r.errors])).toEqual([
      [2, 'created', []],
      [3, null, ['IMEI давхардсан', 'Буруу']],
      [4, null, ['өмнөх']],
      [5, 'unchanged', []],
    ]);
    expect(rows[1]?.body).toBeNull();
  });
  it('sendUnits: зам, бие, үлдсэн тоо', async () => {
    const f = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ data: [{ result: 'created', id: null }], units_left: 4 })),
    );
    expect(await sendUnits([{ name: 'A' }], true, f)).toEqual({ results: ['created'], unitsLeft: 4 });
    expect(f.mock.calls[0]?.[0]).toBe('/api/v1/units/batch');
    expect(JSON.parse(f.mock.calls[0]?.[1]?.body as string)).toEqual({ items: [{ name: 'A' }], validate_only: true });
  });
});
