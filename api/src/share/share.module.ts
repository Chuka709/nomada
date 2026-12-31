import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { StateModule } from '../state/state.module';
import { ShareLinksController } from './share-links.controller';
import { SharedLocationController } from './shared-location.controller';

@Module({ imports: [AuthModule, StateModule], controllers: [ShareLinksController, SharedLocationController] })
export class ShareModule {}
