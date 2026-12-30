import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { canonicalTags, MAX_TAGS, tagKey, tagList, tagText } from './unit-tags';

const MAX_UNITS = 1000;
const MAX_REMOVE = 100;
const Body_ = z
  .strictObject({
    unit_ids: z
      .array(z.uuid({ error: 'unit_ids: UUID биш' }).transform((v) => v.toLowerCase()))
      .min(1, { error: 'unit_ids: машин сонгоно уу' })
      .max(MAX_UNITS, { error: `unit_ids: нэг удаад ${String(MAX_UNITS)} машин` }),
    add: tagList.default([]),
    // Олон машины шошго нийлээд 10-аас их байж болно.
    remove: z.array(tagText).max(MAX_REMOVE, { error: `remove: нэг удаад ${String(MAX_REMOVE)} шошго` }).default([]),
  })
  .refine((b) => b.add.length + b.remove.length > 0, { error: 'add эсвэл remove өгнө үү' });

const LIST_SQL = `SELECT min(t.tag) AS tag, count(*)::int AS units
    FROM app.visible_unit_ids($2) v
    JOIN units u ON u.tenant_id = $1 AND u.id = v.unit_id
   CROSS JOIN LATERAL unnest(u.tags) AS t(tag)
   WHERE u.status <> 'deleted'
   GROUP BY lower(t.tag) ORDER BY lower(t.tag) LIMIT 1000`;
const LOCK_SQL = `SELECT u.id::text AS id, u.name, u.tags
    FROM app.visible_unit_ids($2) v
    JOIN units u ON u.tenant_id = $1 AND u.id = v.unit_id
   WHERE u.id = ANY($3::uuid[]) AND u.status <> 'deleted'
   ORDER BY u.id
     FOR NO KEY UPDATE OF u`;
const WRITE_SQL = `UPDATE units u SET tags = r.tags
    FROM jsonb_to_recordset($2::jsonb) AS r(id uuid, tags text[])
   WHERE u.tenant_id = $1 AND u.id = r.id`;

@Controller('v1/units/tags')
export class UnitTagsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  /** OpenAPI `listUnitTags`: харагдах машинуудад хэрэглэж байгаа шошго, машины тоотой. */
  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: { tag: string; units: number }[] }> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    return { data: await this.db.withTenant(p.tenantId, (tx) => tx.query(LIST_SQL, [p.tenantId, p.userId])) };
  }

  /**
   * OpenAPI `updateUnitTags` (M01, M06): олон машинд шошго нэмэх, хасах. Бүгд эсвэл юу ч үгүй. Эрх `units.configure`;
   * харагдахгүй машин орсон бол 404. `remove` түрүүлж хийгдэнэ: шошгыг солих нь хуучныг хасаж, шинийг нэмэх.
   */
  @Post()
  @HttpCode(200)
  async update(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ updated: number }> {
    if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
    const r = Body_.safeParse(body);
    if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
    const ids = [...new Set(r.data.unit_ids)];
    const remove = new Set(r.data.remove.map(tagKey));
    return this.db.withTenant(p.tenantId, async (tx) => {
      const units = await tx.query<{ id: string; name: string; tags: string[] }>(LOCK_SQL, [p.tenantId, p.userId, ids]);
      if (units.length !== ids.length) throw new NotFoundException();
      const canonical = await canonicalTags(tx, p.tenantId, ids);
      const add = r.data.add.map(canonical);
      const adding = new Set(add.map(tagKey));
      const changed = units.flatMap((u) => {
        const next = u.tags.flatMap((t) => {
          const k = tagKey(t);
          // Нэмэх шошго өөр бичлэгтэй байсан бол байранд нь солино.
          return adding.has(k) ? add.filter((a) => tagKey(a) === k) : remove.has(k) ? [] : [t];
        });
        const has = new Set(next.map(tagKey));
        next.push(...add.filter((a) => !has.has(tagKey(a))));
        if (next.length > MAX_TAGS) {
          throw new BadRequestException(`tags: «${u.name}» машин ${String(MAX_TAGS)}-аас олон шошготой болох гэж байна`);
        }
        return next.length === u.tags.length && next.every((t, i) => t === u.tags[i]) ? [] : [{ id: u.id, tags: next }];
      });
      if (changed.length > 0) await tx.query(WRITE_SQL, [p.tenantId, JSON.stringify(changed)]);
      return { updated: changed.length };
    });
  }
}
