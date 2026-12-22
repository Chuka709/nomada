import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { PlaceFieldsController } from './place-fields.controller';
import { PlacePhotosController } from './place-photos.controller';
import { PlacesController } from './places.controller';

@Module({ imports: [StorageModule], controllers: [PlacesController, PlaceFieldsController, PlacePhotosController] })
export class PlacesModule {}
