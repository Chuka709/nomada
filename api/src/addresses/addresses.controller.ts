import { BadRequestException, Body, Controller, ForbiddenException, Header, HttpCode, Inject, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';

// OpenAPI `lookupAddresses` (M01): координат → баг, хороо, гудамж, байгууллагын геозон. POST: байршил URL, хандалтын
// логт үлдэхгүй. Хаягийн өгөгдөл ачаалаагүй (`make geo-load`) эсвэл Монголоос гадуур бол `address: null`.

export const MAX_POINTS = 200;
const Input = z.strictObject({
  points: z
    .array(z.strictObject({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }))
    .min(1, { error: 'points: хоосон байна' })
    .max(MAX_POINTS, { error: `points: ${String(MAX_POINTS)}-аас ихгүй` }),
});
/** Геозон нь `alerts` модулийнх: модульгүй байгууллагад нэрийг нь гаргахгүй. */
const SQL = `SELECT app.address(x.lat, x.lon) AS address,
         CASE WHEN $4::boolean THEN app.geofence_at($1::uuid, x.lat, x.lon) END AS geofence
    FROM unnest($2::float8[], $3::float8[]) WITH ORDINALITY x (lat, lon, n) ORDER BY x.n`;

export interface AddressView {
  address: string | null;
  geofence: string | null;
}

@Controller('v1/addresses')
export class AddressesController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async lookup(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ data: AddressView[] }> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const r = Input.safeParse(body);
    if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
    const { points } = r.data;
    const data = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<AddressView>(SQL, [p.tenantId, points.map((x) => x.lat), points.map((x) => x.lon), p.modules.includes('alerts')]),
    );
    return { data };
  }
}
