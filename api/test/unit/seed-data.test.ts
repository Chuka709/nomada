import { describe, expect, it } from 'vitest';
import { BUILTIN_ROLES, PERMISSIONS } from '../../src/access/builtin-roles';
import { buildSeed } from '../../src/seed/data';
import { parseSeedArgs } from '../../src/seed/main';
import { withLuhn } from '../../src/seed/rng';

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('buildSeed', () => {
  const seed = buildSeed();

  it('3 tenant: жижиг/дунд/логистик, tenant бүрт 20–200 машин, лимитээс хэтрэхгүй', () => {
    expect(seed.map((t) => t.profile.key)).toEqual(['small', 'medium', 'logistics']);
    for (const t of seed) {
      expect(t.units.length).toBeGreaterThanOrEqual(20);
      expect(t.units.length).toBeLessThanOrEqual(200);
      expect(t.units.length).toBeLessThanOrEqual(t.tenant.unitLimit);
    }
  });

  it('тогтмол: дахин үүсгэхэд яг ижил', () => {
    expect(buildSeed()).toEqual(seed);
  });

  it('бүх ID нь давтагдашгүй UUIDv7', () => {
    const ids = seed.flatMap((t) => [
      t.tenant.id,
      ...t.groups.map((g) => g.id),
      ...t.units.map((u) => u.id),
      ...t.devices.map((d) => d.id),
      ...t.geofences.map((g) => g.id),
      ...t.roles.map((r) => r.id),
      ...t.users.flatMap((u) => [u.id, u.idpSubject]),
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(UUIDV7);
  });

  it('мөр бүр өөрийн tenant-д, холбоос нь ижил tenant дотор (нийлмэл FK-д нийцнэ)', () => {
    for (const t of seed) {
      const tid = t.tenant.id;
      const unitIds = new Set(t.units.map((u) => u.id));
      const groupIds = new Set(t.groups.map((g) => g.id));
      for (const row of [...t.groups, ...t.units, ...t.members, ...t.devices, ...t.geofences]) {
        expect(row.tenantId).toBe(tid);
      }
      for (const m of t.members) {
        expect(unitIds.has(m.unitId)).toBe(true);
        expect(groupIds.has(m.groupId)).toBe(true);
      }
      for (const g of t.groups) if (g.parentId) expect(groupIds.has(g.parentId)).toBe(true);
      for (const d of t.devices) expect(unitIds.has(d.unitId)).toBe(true);
    }
  });

  it('IMEI: 15 орон, Luhn зөв, бүх tenant даяар давтагдашгүй; идэвхгүй unit-д төхөөрөмжгүй', () => {
    const imeis = seed.flatMap((t) => t.devices.map((d) => d.deviceIdentifier));
    expect(new Set(imeis).size).toBe(imeis.length);
    for (const imei of imeis) {
      expect(imei).toMatch(/^[0-9]{15}$/);
      expect(withLuhn(imei.slice(0, 14))).toBe(imei);
    }
    for (const t of seed) {
      const inactive = new Set(t.units.filter((u) => u.status === 'inactive').map((u) => u.id));
      for (const d of t.devices) expect(inactive.has(d.unitId)).toBe(false);
    }
  });

  it('сангийн CHECK-д нийцнэ: улсын дугаар ≤ 20, VIN 17, утас +976', () => {
    for (const t of seed) {
      for (const u of t.units) {
        expect(u.plateNumber.length).toBeLessThanOrEqual(20);
        expect(u.vin).toMatch(/^[A-HJ-NPR-Z0-9]{17}$/);
      }
      for (const d of t.devices) expect(d.simPhone).toMatch(/^\+976[0-9]{8}$/);
      expect(new Set(t.geofences.map((g) => g.kind))).toEqual(new Set(['polygon', 'circle', 'corridor']));
    }
  });

  it('хэрэглэгч ба үүргийг нэмсэн ч өмнөх ID өөрчлөгдөөгүй (seed хийгдсэн сантай нийцнэ)', () => {
    expect(seed.map((t) => t.tenant.id)).toEqual(PREVIOUS_TENANT_IDS);
    expect(seed.map((t) => t.geofences.at(-1)?.id)).toEqual(PREVIOUS_LAST_GEOFENCE_IDS);
  });

  it('tenant бүрт 6 анхны үүрэг, хэрэглэгч: эзэн/диспетчер бүх unit, харагч эхний бүлэг', () => {
    for (const t of seed) {
      expect(t.roles.map((r) => r.builtin)).toEqual(BUILTIN_ROLES.map((r) => r.key));
      const roleIds = new Set(t.roles.map((r) => r.id));
      const groupIds = new Set(t.groups.map((g) => g.id));
      for (const r of t.roles) for (const p of r.permissions) expect(PERMISSIONS).toContain(p);
      expect(t.users.map((u) => u.email)).toEqual(['owner', 'dispatcher', 'viewer'].map((l) => `${l}@${t.profile.key}.demo.local`));
      for (const u of t.users) {
        expect(u.tenantId).toBe(t.tenant.id);
        expect(roleIds.has(u.roleId)).toBe(true);
        expect(u.email).toBe(u.email.toLowerCase());
        for (const g of u.groupIds) expect(groupIds.has(g)).toBe(true);
        expect(u.unitAccess === 'groups').toBe(u.groupIds.length > 0);
      }
    }
  });

  it('Luhn: мэдэгдэж буй IMEI', () => {
    expect(withLuhn('49015420323751')).toBe('490154203237518');
  });
});

describe('parseSeedArgs (seed.sh-ийн гэрээ)', () => {
  it('аргументгүй', () => {
    expect(parseSeedArgs([])).toEqual({ historyDays: null });
  });
  it('pnpm-ийн «--»-ийг алгасаад --history=7d', () => {
    expect(parseSeedArgs(['--', '--history=7d'])).toEqual({ historyDays: 7 });
  });
  it.each(['--history=0d', '--history=7', '--history=7h', '--foo'])('татгалзана: %s', (a) => {
    expect(() => parseSeedArgs([a])).toThrow();
  });
});

// main-ийн (хэрэглэгч нэмэхээс өмнөх) seed-ийн утгууд — local/staging санд аль хэдийн бичигдсэн.
const PREVIOUS_TENANT_IDS = [
  '019b76e9-ea40-7ea1-8569-05cf5691a602',
  '019b76f9-2c80-770c-af2b-08bf1473d029',
  '019b7708-6ec0-77b0-8667-7fd76beac5e5',
];
const PREVIOUS_LAST_GEOFENCE_IDS = [
  '019b76e9-ea6b-7dfd-b6da-67779efd1d14',
  '019b76f9-2d23-7134-95e3-82d6c73304e3',
  '019b7708-704c-7d7a-8e52-bc38545f71a7',
];
