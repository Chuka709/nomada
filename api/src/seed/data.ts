import { BUILTIN_ROLES, type BuiltinRole, type Permission } from '../access/builtin-roles';
import { createRng, int, pick, uuidv7, withLuhn, type Rng } from './rng';

// Хиймэл өгөгдөл (scripts/dev/seed.sh, docs/17 «Өгөгдөл ба симулятор»): 3 tenant — жижиг/дунд/логистик,
// tenant бүрт 20–200 машин. Бүх нэр зохиомол. Цэвэр функц — сантай холбоогүй, unit тестээр шалгана.

export interface TenantProfile {
  key: 'small' | 'medium' | 'logistics';
  name: string;
  unitCount: number;
  unitLimit: number;
  timezone: string;
  groupNames: readonly string[];
  unitTypes: readonly string[];
}

export const TENANT_PROFILES: readonly TenantProfile[] = [
  {
    key: 'small',
    name: 'Демо Жижиг ХХК',
    unitCount: 20,
    unitLimit: 25,
    timezone: 'Asia/Ulaanbaatar',
    groupNames: ['Удирдлага', 'Түгээлт'],
    unitTypes: ['car', 'car', 'truck'],
  },
  {
    key: 'medium',
    name: 'Демо Дунд ХХК',
    unitCount: 80,
    unitLimit: 100,
    // Баруун аймгийн цагийн бүс (UTC+7) — CLAUDE.md дүрэм 3-ыг шалгахад.
    timezone: 'Asia/Hovd',
    groupNames: ['Ховд салбар', 'Улаанбаатар салбар', 'Тусгай техник'],
    unitTypes: ['car', 'truck', 'bus', 'special'],
  },
  {
    key: 'logistics',
    name: 'Демо Логистик ХХК',
    unitCount: 200,
    unitLimit: 250,
    timezone: 'Asia/Ulaanbaatar',
    groupNames: ['Хот хоорондын', 'Хот доторх', 'Хүйтэн гинжин', 'Чиргүүл'],
    unitTypes: ['truck', 'truck', 'truck', 'trailer', 'car'],
  },
];

export interface SeedTenant {
  id: string;
  name: string;
  unitLimit: number;
  timezone: string;
}
export interface SeedGroup {
  id: string;
  tenantId: string;
  parentId: string | null;
  externalId: string;
  name: string;
}
export interface SeedUnit {
  id: string;
  tenantId: string;
  externalId: string;
  name: string;
  plateNumber: string;
  vin: string;
  type: string;
  status: 'active' | 'suspended' | 'inactive';
}
export interface SeedMember {
  tenantId: string;
  groupId: string;
  unitId: string;
}
export interface SeedDevice {
  id: string;
  tenantId: string;
  unitId: string;
  deviceIdentifier: string;
  protocol: string;
  model: string;
  /** app.device_models.id */
  modelId: string;
  simPhone: string;
  installedAt: string;
}
export interface SeedGeofence {
  id: string;
  tenantId: string;
  externalId: string;
  name: string;
  kind: 'polygon' | 'circle' | 'corridor';
  /** GeoJSON geometry, WGS84 */
  geometry: string;
  radiusM: number | null;
  widthM: number | null;
  color: string;
}
export interface SeedRole {
  id: string;
  tenantId: string;
  builtin: BuiltinRole;
  name: string;
  permissions: readonly Permission[];
}
export interface SeedUser {
  id: string;
  tenantId: string;
  /** Keycloak-ийн хэрэглэгчийн ID (`sub`) — infra/local/keycloak realm-д ижил ID-тай. */
  idpSubject: string;
  email: string;
  displayName: string;
  roleId: string;
  unitAccess: 'all' | 'groups';
  /** unitAccess = 'groups' үед олгосон бүлгүүд (дэд бүлгүүд нь автоматаар). */
  groupIds: string[];
}
export interface TenantSeed {
  profile: TenantProfile;
  tenant: SeedTenant;
  groups: SeedGroup[];
  units: SeedUnit[];
  members: SeedMember[];
  devices: SeedDevice[];
  geofences: SeedGeofence[];
  roles: SeedRole[];
  users: SeedUser[];
}

// ID-ийн цагийн хэсэг: тогтмол (2026-01-01) — ID тогтвортой байна.
const BASE_MS = Date.UTC(2026, 0, 1);
const PLATE_LETTERS = Array.from('АБВГДЕЖЗИКЛМНОӨПРСТУҮХЦЧШЭЯ');
const VIN_CHARS = Array.from('ABCDEFGHJKLMNPRSTUVWXYZ0123456789');
// Улаанбаатар (Сүхбаатарын талбай орчим)
const UB: readonly [number, number] = [106.9177, 47.9189];
const DEVICE_MODELS = [
  { protocol: 'teltonika', model: 'FMB920', modelId: 'teltonika-fmb920', tac: '35630704' },
  { protocol: 'teltonika', model: 'FMC130', modelId: 'teltonika-fmc130', tac: '35209811' },
  { protocol: 'gt06', model: 'GT06N', modelId: 'concox-gt06n', tac: '86210304' },
] as const;

function plate(rng: Rng): string {
  const letters = Array.from({ length: 3 }, () => pick(rng, PLATE_LETTERS)).join('');
  return `${String(int(rng, 1000, 9999))}${letters}`;
}

const vin = (rng: Rng): string => Array.from({ length: 17 }, () => pick(rng, VIN_CHARS)).join('');

function rectangle(center: readonly [number, number], dLon: number, dLat: number): string {
  const [x, y] = center;
  const ring = [
    [x - dLon, y - dLat],
    [x + dLon, y - dLat],
    [x + dLon, y + dLat],
    [x - dLon, y + dLat],
    [x - dLon, y - dLat],
  ];
  return JSON.stringify({ type: 'Polygon', coordinates: [ring.map(round)] });
}
const round = ([x, y]: number[]): number[] => [Number((x ?? 0).toFixed(6)), Number((y ?? 0).toFixed(6))];

export function buildTenantSeed(profile: TenantProfile, tenantIndex: number): TenantSeed {
  const rng = createRng(`nomada-seed-v1:${profile.key}`);
  let seq = 0;
  const id = (): string => uuidv7(rng, BASE_MS + tenantIndex * 1_000_000 + seq++);

  const tenant: SeedTenant = {
    id: id(),
    name: profile.name,
    unitLimit: profile.unitLimit,
    timezone: profile.timezone,
  };
  const tenantId = tenant.id;

  // Бүлэг: эхнийх нь үндэс, хоёр дахь нь (байвал) эхнийхийн дэд бүлэг — шатлалыг шалгахад.
  const groups: SeedGroup[] = profile.groupNames.map((name, i) => ({
    id: id(),
    tenantId,
    parentId: null,
    externalId: `seed-group-${String(i + 1)}`,
    name,
  }));
  const [root, second] = groups;
  if (root && second && groups.length > 2) second.parentId = root.id;

  const units: SeedUnit[] = [];
  const members: SeedMember[] = [];
  const devices: SeedDevice[] = [];
  for (let n = 1; n <= profile.unitCount; n++) {
    const roll = rng();
    const status = roll < 0.9 ? 'active' : roll < 0.95 ? 'suspended' : 'inactive';
    const unit: SeedUnit = {
      id: id(),
      tenantId,
      externalId: `seed-unit-${String(n).padStart(3, '0')}`,
      name: `Машин ${String(n).padStart(3, '0')}`,
      plateNumber: plate(rng),
      vin: vin(rng),
      type: pick(rng, profile.unitTypes),
      status,
    };
    units.push(unit);
    members.push({ tenantId, groupId: pick(rng, groups).id, unitId: unit.id });

    // Идэвхгүй (архив) unit-д төхөөрөмж суулгаагүй.
    if (status !== 'inactive') {
      const dm = pick(rng, DEVICE_MODELS);
      // Tenant болон дугаараар давхцахгүй serial → IMEI бүх tenant даяар давтагдашгүй.
      const serial = String(tenantIndex * 10_000 + n).padStart(6, '0');
      devices.push({
        id: id(),
        tenantId,
        unitId: unit.id,
        deviceIdentifier: withLuhn(dm.tac + serial),
        protocol: dm.protocol,
        model: dm.model,
        modelId: dm.modelId,
        simPhone: `+9769${String(int(rng, 1_000_000, 9_999_999))}`,
        installedAt: new Date(BASE_MS + int(rng, 0, 300) * 86_400_000).toISOString(),
      });
    }
  }

  const geofences: SeedGeofence[] = [
    {
      id: id(),
      tenantId,
      externalId: 'seed-geo-office',
      name: 'Төв оффис',
      kind: 'polygon',
      geometry: rectangle([UB[0] + tenantIndex * 0.01, UB[1]], 0.004, 0.0025),
      radiusM: null,
      widthM: null,
      color: '#2563eb',
    },
    {
      id: id(),
      tenantId,
      externalId: 'seed-geo-depot',
      name: 'Агуулах',
      kind: 'circle',
      geometry: JSON.stringify({ type: 'Point', coordinates: round([UB[0] - 0.08 + tenantIndex * 0.02, UB[1] - 0.03]) }),
      radiusM: 300,
      widthM: null,
      color: '#16a34a',
    },
    {
      id: id(),
      tenantId,
      externalId: 'seed-geo-darkhan-road',
      name: 'Улаанбаатар – Дархан зам',
      kind: 'corridor',
      geometry: JSON.stringify({
        type: 'LineString',
        coordinates: [
          [106.9057, 47.9185],
          [106.7651, 48.2112],
          [106.4512, 48.6013],
          [105.9446, 49.4867],
        ],
      }),
      radiusM: null,
      widthM: 200,
      color: '#ea580c',
    },
  ];

  const { roles, users } = buildAccess(profile, tenantIndex, tenantId, groups);
  return { profile, tenant, groups, units, members, devices, geofences, roles, users };
}

// Хэрэглэгч, үүрэг: тусдаа PRNG ба ID-ийн цагийн муж — дээрх өгөгдлийн ID (аль хэдийн seed хийгдсэн сан) өөрчлөгдөхгүй.
// Хэрэглэгч бүр: owner (бүх unit), dispatcher (бүх unit), viewer (зөвхөн эхний бүлэг + дэд бүлэг — ACL шалгахад).
// Нууц үг энд байхгүй: нэвтрэлт нь Keycloak (local realm).
function buildAccess(
  profile: TenantProfile,
  tenantIndex: number,
  tenantId: string,
  groups: readonly SeedGroup[],
): { roles: SeedRole[]; users: SeedUser[] } {
  const rng = createRng(`nomada-seed-access-v1:${profile.key}`);
  let seq = 0;
  const id = (): string => uuidv7(rng, BASE_MS + tenantIndex * 1_000_000 + 500_000 + seq++);
  const roles: SeedRole[] = BUILTIN_ROLES.map((r) => ({
    id: id(),
    tenantId,
    builtin: r.key,
    name: r.name,
    permissions: r.permissions,
  }));
  const role = (key: BuiltinRole): string => {
    const r = roles.find((x) => x.builtin === key);
    if (!r) throw new Error(`seed: үүрэг алга: ${key}`);
    return r.id;
  };
  const root = groups[0];
  if (!root) throw new Error('seed: бүлэг алга');
  const user = (
    login: string,
    displayName: string,
    roleKey: BuiltinRole,
    unitAccess: SeedUser['unitAccess'],
    groupIds: string[],
  ): SeedUser => ({
    id: id(),
    tenantId,
    idpSubject: id(),
    email: `${login}@${profile.key}.demo.local`,
    displayName,
    roleId: role(roleKey),
    unitAccess,
    groupIds,
  });
  const users = [
    user('owner', 'Демо эзэн', 'owner', 'all', []),
    user('dispatcher', 'Демо диспетчер', 'dispatcher', 'all', []),
    user('viewer', `Демо харагч (${root.name})`, 'viewer', 'groups', [root.id]),
  ];
  return { roles, users };
}

export function buildSeed(): TenantSeed[] {
  return TENANT_PROFILES.map((p, i) => buildTenantSeed(p, i + 1));
}
