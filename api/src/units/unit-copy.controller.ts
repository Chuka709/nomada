import { BadRequestException, Body, Controller, ForbiddenException, HttpCode, Inject, NotFoundException, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { applySettings, assertFound, type CopyView, Id, isSelected, lockUnits, NOTHING, readSettings, SELECTION, UnitIds } from './unit-settings';

// OpenAPI `copyUnitSettings` (M08): нэг машины тохиргоог бусад руу. Мэдрэгчийг нэрээр нь тааруулна (copy-sensors.ts, ADR-0025 §7).

const CopyBody = z
  .strictObject({ unit_ids: UnitIds, ...SELECTION, validate_only: z.boolean().default(false) })
  .refine(isSelected, { error: NOTHING });

@Controller('v1/units')
export class UnitCopyController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Post(':unit_id/copy-settings')
  @HttpCode(200)
  async copy(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Body() body: unknown,
  ): Promise<CopyView> {
    if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
    const id = Id.safeParse(unitParam);
    if (!id.success) throw new BadRequestException('unit_id: UUID биш');
    const parsed = CopyBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.message).join('; '));
    const b = parsed.data;
    if (b.unit_ids.includes(id.data)) throw new BadRequestException('unit_ids: эх машин өөрөө орсон байна');

    return this.db.withTenant(p.tenantId, async (tx) => {
      const rows = await lockUnits(tx, p, [id.data, ...b.unit_ids]);
      const source = rows.find((r) => r.id === id.data);
      if (!source) throw new NotFoundException();
      const targets = rows.filter((r) => r !== source);
      assertFound(b.unit_ids.length, targets.length);
      return applySettings(tx, p, await readSettings(tx, p, source, b), targets, { write: !b.validate_only, stored: false });
    });
  }
}
