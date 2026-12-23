import { Module } from '@nestjs/common';
import { MapMatcher } from './map-matcher';
import { RoutePlanner } from './route-planner';

@Module({ providers: [MapMatcher, RoutePlanner], exports: [MapMatcher, RoutePlanner] })
export class RoutingModule {}
