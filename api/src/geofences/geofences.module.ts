import { Module } from '@nestjs/common';
import { GeofenceGroupsController } from './geofence-groups.controller';
import { GeofencesController } from './geofences.controller';

@Module({ controllers: [GeofencesController, GeofenceGroupsController] })
export class GeofencesModule {}
