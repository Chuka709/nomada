import { Module } from '@nestjs/common';
import { ApiKeyReadsController } from './api-key-reads.controller';
import { ApiKeysController } from './api-keys.controller';

@Module({ controllers: [ApiKeysController, ApiKeyReadsController] })
export class ApiKeysModule {}
