import { Controller, Inject } from '@nestjs/common';
import { DRIVER_FIELDS, FieldDefsController } from '../common/field-defs.controller';
import { DatabaseService } from '../db/database.service';

// OpenAPI `listDriverFields` … `deleteDriverField` (M04): жолоочийн нэмэлт талбар.
@Controller('v1/driver-fields')
export class DriverFieldsController extends FieldDefsController {
  constructor(@Inject(DatabaseService) db: DatabaseService) {
    super(db, DRIVER_FIELDS);
  }
}
