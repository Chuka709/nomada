import { Module } from '@nestjs/common';
import { SupportViewController } from './support-view.controller';

@Module({ controllers: [SupportViewController] })
export class SupportViewModule {}
