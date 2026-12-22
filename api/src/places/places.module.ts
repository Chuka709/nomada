import { Module } from '@nestjs/common';
import { PlaceFieldsController } from './place-fields.controller';
import { PlacesController } from './places.controller';

@Module({ controllers: [PlacesController, PlaceFieldsController] })
export class PlacesModule {}
