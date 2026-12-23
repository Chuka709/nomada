import { Module } from '@nestjs/common';
import { RoutingModule } from '../routing/routing.module';
import { RoutesController } from './routes.controller';

@Module({ imports: [RoutingModule], controllers: [RoutesController] })
export class RoutesModule {}
