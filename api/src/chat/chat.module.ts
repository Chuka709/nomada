import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { ChatController } from './chat.controller';
import { ChatData } from './chat-data';
import { ChatSignal } from './chat-signal';
import { MyChatController } from './my-chat.controller';

@Module({ imports: [StorageModule], controllers: [ChatController, MyChatController], providers: [ChatData, ChatSignal] })
export class ChatModule {}
