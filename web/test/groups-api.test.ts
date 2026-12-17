import { describe, expect, it } from 'vitest';
import {
  addGroupUnits,
  buildTree,
  createGroup,
  type Group,
  GroupsError,
  listGroups,
  loadAccess,
  matchUnits,
  subtreeOf,
} from '@/units/groups-api';

const g = (id: string, name: string, parent_id: string | null = null, unit_count = 0): Group => ({
  id,
  name,
  parent_id,
  unit_count,
});

const respond =
  (status: number, body: unknown, seen?: string[]): typeof fetch =>
  (input) => {
    seen?.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    return Promise.resolve(new Response(status === 204 ? null : JSON.stringify(body), { status }));
  };

describe('buildTree', () => {
  it('эх, дараа нь дэд бүлэг; ах дүүс монгол цагаан толгойгоор (Ө, Ү зөв байранд)', () => {
    const tree = buildTree([
      g('1', 'Өмнөговь'),
      g('2', 'Архангай'),
      g('3', 'Уурхай', '1'),
      g('4', 'Ачаа', '1'),
      g('5', 'Яармаг'),
    ]);
    expect(tree.map((n) => [n.group.name, n.depth])).toEqual([
      ['Архангай', 0],
      ['Өмнөговь', 0],
      ['Ачаа', 1],
      ['Уурхай', 1],
      ['Яармаг', 0],
    ]);
    expect(tree.find((n) => n.group.id === '1')?.children).toBe(2);
  });

  it('харагдахгүй дээд бүлэг → үндсэн түвшин; давталттай өгөгдөл алдагдахгүй', () => {
    expect(buildTree([g('a', 'A', 'hidden')]).map((n) => n.depth)).toEqual([0]);
    const cyc = buildTree([g('x', 'X', 'y'), g('y', 'Y', 'x')]);
    expect(cyc.map((n) => n.group.id).sort()).toEqual(['x', 'y']);
  });

  it('subtreeOf: өөрөө ба бүх үр удам', () => {
    const list = [g('1', 'A'), g('2', 'B', '1'), g('3', 'C', '2'), g('4', 'D')];
    expect([...subtreeOf(list, '1')].sort()).toEqual(['1', '2', '3']);
  });
});

describe('API', () => {
  it('listGroups хуудсуудыг дагана', async () => {
    const seen: string[] = [];
    let n = 0;
    const fetchFn: typeof fetch = (input) => {
      seen.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      n += 1;
      const body = n === 1 ? { data: [g('1', 'A')], next_cursor: 'c1' } : { data: [g('2', 'B')], next_cursor: null };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    };
    expect((await listGroups(fetchFn)).map((x) => x.id)).toEqual(['1', '2']);
    expect(seen[1]).toContain('after=c1');
  });

  it('алдааны мессеж API-аас, 403-д ойлгомжтой', async () => {
    await expect(
      createGroup(
        { name: 'x', parent_id: null, external_id: null },
        respond(409, { message: 'external_id: давхардсан' }),
      ),
    ).rejects.toThrow('external_id: давхардсан');
    const err = await createGroup({ name: 'x', parent_id: null, external_id: null }, respond(403, {})).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(GroupsError);
    expect((err as GroupsError).message).toBe('Бүлэг тохируулах эрх танд алга');
  });

  it('loadAccess: эрх ба хандалт; алдаа бол зөвхөн харах', async () => {
    expect(await loadAccess(respond(200, { permissions: ['units.configure'], unit_access: 'all' }))).toEqual({
      canEdit: true,
      unitAccess: 'all',
    });
    expect(await loadAccess(respond(500, {}))).toEqual({ canEdit: false, unitAccess: 'groups' });
  });
});

describe('гишүүнчлэл', () => {
  it('matchUnits: нэр эсвэл дугаараар, зай/том үсэг харгалзахгүй, монгол эрэмбээр', () => {
    const u = (id: string, name: string, plate: string | null) => ({ id, name, plate_number: plate, group_ids: [] });
    const list = [u('1', 'Өмнөд 2', '1234 УБА'), u('2', 'Ачаа 1', '5678 УНА'), u('3', 'Экскаватор', null)];
    expect(matchUnits(list, '').map((x) => x.id)).toEqual(['2', '1', '3']);
    expect(matchUnits(list, '1234уба').map((x) => x.id)).toEqual(['1']);
    expect(matchUnits(list, '  экс ').map((x) => x.id)).toEqual(['3']);
  });

  it('addGroupUnits: 500-аар хэсэглэж, нэмэгдсэн тоог нийлүүлнэ', async () => {
    const sizes: number[] = [];
    const fetchFn: typeof fetch = (_input, init) => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { unit_ids: string[] };
      sizes.push(body.unit_ids.length);
      return Promise.resolve(new Response(JSON.stringify({ added: body.unit_ids.length - 1 }), { status: 200 }));
    };
    const ids = Array.from({ length: 1001 }, (_, i) => `u${String(i)}`);
    expect(await addGroupUnits('g', ids, fetchFn)).toBe(998);
    expect(sizes).toEqual([500, 500, 1]);
  });
});
