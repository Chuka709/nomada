import { Module } from '@nestjs/common';
import { MapMatcher } from './map-matcher';

@Module({ providers: [MapMatcher], exports: [MapMatcher] })
export class RoutingModule {}
