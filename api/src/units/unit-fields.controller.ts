import { Controller, Inject } from '@nestjs/common';
import { FieldDefsController, UNIT_FIELDS } from '../common/field-defs.controller';
import { DatabaseService } from '../db/database.service';

// OpenAPI `listUnitFields` … `deleteUnitField` (M06): машины нэмэлт талбар.
@Controller('v1/unit-fields')
export class UnitFieldsController extends FieldDefsController {
  constructor(@Inject(DatabaseService) db: DatabaseService) {
    super(db, UNIT_FIELDS);
  }
}
