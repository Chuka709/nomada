import { Module } from '@nestjs/common';
import { StateModule } from '../state/state.module';
import { OnboardingController } from './onboarding.controller';

@Module({ imports: [StateModule], controllers: [OnboardingController] })
export class OnboardingModule {}
