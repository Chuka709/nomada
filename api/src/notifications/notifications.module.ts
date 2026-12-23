import { Module } from '@nestjs/common';
import { MeNotificationsController } from './me-notifications.controller';
import { WebhooksController } from './webhooks.controller';

@Module({ controllers: [MeNotificationsController, WebhooksController] })
export class NotificationsModule {}
