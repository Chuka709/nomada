import { Controller, Inject } from '@nestjs/common';
import { FieldDefsController, PLACE_FIELDS } from '../common/field-defs.controller';
import { DatabaseService } from '../db/database.service';

// OpenAPI `listPlaceFields` … `deletePlaceField` (M01): цэгийн нэмэлт талбар.
@Controller('v1/place-fields')
export class PlaceFieldsController extends FieldDefsController {
  constructor(@Inject(DatabaseService) db: DatabaseService) {
    super(db, PLACE_FIELDS);
  }
}
