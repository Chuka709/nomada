import { describe, expect, it } from 'vitest';
import { MAX_ROWS, planRows } from '../../src/devices/devices-import.controller';

describe('planRows', () => {
  it('external_id, жижиг/том үсэг, replace, хоосон талбар → null', () => {
    const { rows, errors } = planRows(
      'external_id,device_identifier,protocol,model,sim_phone,replace\nA-1,352098110100011,Teltonika,FMB920,+97699112233,yes\nA-2,352098110100012,gt06,,,\n',
    );
    expect(errors).toEqual([]);
    expect(rows).toMatchObject([
      { line: 2, unitRef: { kind: 'external', value: 'A-1' }, protocol: 'teltonika', model: 'FMB920', replace: true },
      { line: 3, protocol: 'gt06', model: null, simPhone: null, replace: false },
    ]);
  });

  it('толгойн алдаа: unit баганагүй, хоёулаа, үл мэдэгдэх багана', () => {
    expect(planRows('device_identifier,protocol\n1234,gt06').errors[0]?.message).toContain('unit_id эсвэл external_id');
    expect(planRows('unit_id,external_id,device_identifier,protocol\n').errors.length).toBeGreaterThan(0);
    expect(planRows('external_id,device_identifier,protocol,tenant_id\nA,1234,gt06,x').errors[0]?.message).toContain(
      'tenant_id',
    );
  });

  it('мөр бүрийн алдаа мөрийн дугаартай; давхардсан танигч ба машин', () => {
    const { errors } = planRows(
      'unit_id,device_identifier,protocol,sim_phone\nnot-uuid,12,foo,abc\n019b0000-0000-7000-8000-000000000001,123456,gt06,\n019b0000-0000-7000-8000-000000000001,123456,gt06,\n',
    );
    expect(errors.filter((e) => e.line === 2).map((e) => e.field)).toEqual([
      'unit_id',
      'device_identifier',
      'protocol',
      'sim_phone',
    ]);
    expect(errors.filter((e) => e.line === 4).map((e) => e.field).sort()).toEqual(['device_identifier', 'unit_id']);
  });

  it('SIM: ICCID зай/жижиг үсэг цэвэрлэгдэнэ, буруу ба давхардсаныг барина', () => {
    const { rows, errors } = planRows(
      'external_id,device_identifier,protocol,sim_iccid,sim_operator\nA,123456,gt06,8997 6012 3456 7890 12f,Unitel\nB,123457,gt06,1234,\nC,123458,gt06,899760123456789012F,\n',
    );
    expect(rows[0]).toMatchObject({ simIccid: '899760123456789012F', simOperator: 'Unitel' });
    expect(errors).toEqual([
      expect.objectContaining({ line: 3, field: 'sim_iccid' }),
      expect.objectContaining({ line: 4, field: 'sim_iccid', message: expect.stringContaining('2') as string }),
    ]);
  });

  it('model_id: протоколгүй мөр зөвшөөрнө; буруу slug, хоёулаа хоосон → алдаа', () => {
    const { rows, errors } = planRows(
      'external_id,device_identifier,model_id,protocol\nA,123456,Teltonika-FMB920,\nB,123457,bad_slug,\nC,123458,,\n',
    );
    expect(rows[0]).toMatchObject({ modelId: 'teltonika-fmb920', protocol: '' });
    expect(errors.map((e) => [e.line, e.field])).toEqual([
      [3, 'model_id'],
      [4, 'protocol'],
    ]);
    expect(planRows('external_id,device_identifier,model_id\nA,123456,concox-gt06n').errors).toEqual([]);
  });

  it(`${String(MAX_ROWS)}-аас олон мөр`, () => {
    const body = Array.from({ length: MAX_ROWS + 1 }, (_, i) => `E${String(i)},${String(100000 + i)},gt06`).join('\n');
    expect(planRows(`external_id,device_identifier,protocol\n${body}`).errors[0]?.message).toContain(String(MAX_ROWS));
  });

  it('CSV-ийн бүтцийн алдаа мөрийн дугаартай', () => {
    expect(planRows('external_id,device_identifier,protocol\nA,"1234,gt06\n').errors[0]).toMatchObject({ field: null });
  });
});
