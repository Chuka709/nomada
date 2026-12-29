import { Body, Controller, Get, Header, Headers, HttpCode, Inject, Param, Post, Put, Query, Res, type StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, driverOf, ForDriver, type Principal } from '../auth/principal';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { knownOrder, occurredAt } from '../driver-app/my-work.controller';
import { parse, pathId } from '../drivers/shared';
import { time } from '../orders/order-data';
import { type RealtimeToken, signRealtimeToken } from '../realtime/realtime-token';
import { ChatData, messageId, type MessagePage, messageText, type MessageView, orderId, PageQuery, ReadBody } from './chat-data';
import { driverChatChannel } from './chat-signal';

// OpenAPI `listMyMessages` … (ADR-0022 §6): жолооч зөвхөн өөрийн яриаг. Сүлжээгүй бичсэн мессеж хожуу ирнэ: `written_at`
// бичсэн мөч, дараалал нь серверт ирсэн дарааллаар.

const when = { written_at: time('written_at'), sent_at: time('sent_at') };
const PostBody = z.strictObject({ id: messageId, body: messageText, order_id: orderId, ...when });
const FileQuery = z.strictObject({ order_id: orderId, ...when });

@NeedsModule('delivery')
@Controller('v1/my')
@ForDriver()
export class MyChatController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ChatData) private readonly chat: ChatData,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get('messages')
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<MessagePage & { unread: number }> {
    const driver = driverOf(p);
    const q = parse(PageQuery, query);
    return this.db.withTenant(p.tenantId, async (tx) => ({
      ...(await this.chat.page(tx, p.tenantId, driver, q)),
      unread: await this.chat.driverUnread(tx, p.tenantId, driver),
    }));
  }

  @Post('messages')
  @HttpCode(200)
  async post(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<MessageView> {
    const driver = driverOf(p);
    const b = parse(PostBody, body);
    const m = { id: b.id, body: b.body, order: b.order_id ?? null, writtenAt: writtenAt(b) };
    return this.chat.post(p, driver, 'driver', m, (tx) => mine(tx, p, driver, m.order));
  }

  @Post('messages/read')
  @HttpCode(204)
  async read(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<void> {
    await this.chat.read(p, driverOf(p), 'driver', parse(ReadBody, body).seq);
  }

  @Put('messages/:message_id')
  @HttpCode(200)
  async upload(
    @CurrentPrincipal() p: Principal,
    @Param('message_id') raw: string,
    @Query() query: unknown,
    @Headers('x-file-name') name: string | undefined,
    @Body() body: unknown,
  ): Promise<MessageView> {
    const driver = driverOf(p);
    const q = parse(FileQuery, query);
    const m = { id: pathId(raw), body: null, order: q.order_id ?? null, writtenAt: writtenAt(q) };
    return this.chat.postFile(p, driver, 'driver', m, body, name, (tx) => mine(tx, p, driver, m.order));
  }

  @Get('messages/:message_id/photo')
  async photo(
    @CurrentPrincipal() p: Principal,
    @Param('message_id') raw: string,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<StreamableFile> {
    return this.chat.download(p, driverOf(p), pathId(raw), 'photo', res);
  }

  @Get('messages/:message_id/file')
  async file(
    @CurrentPrincipal() p: Principal,
    @Param('message_id') raw: string,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<StreamableFile> {
    return this.chat.download(p, driverOf(p), pathId(raw), 'file', res);
  }

  /** Зөвхөн өөрийн ярианы дохионы суваг; агуулга дамжихгүй. */
  @Post('realtime/token')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async token(@CurrentPrincipal() p: Principal): Promise<RealtimeToken & { url: string }> {
    const token = await signRealtimeToken(p.userId, [driverChatChannel(p.tenantId, driverOf(p))], {
      hmacSecret: this.env.CENTRIFUGO_TOKEN_HMAC_SECRET,
      ttlSec: this.env.CENTRIFUGO_TOKEN_TTL_SEC,
    });
    return { ...token, url: this.env.CENTRIFUGO_WS_URL };
  }
}

const writtenAt = (b: { written_at: string; sent_at: string }): string =>
  new Date(occurredAt(b.written_at, b.sent_at, Date.now())).toISOString();
/** Өөрт нь огт оноогдож байгаагүй захиалга — 404. */
async function mine(tx: TenantTx, p: Principal, driver: string, order: string | null): Promise<void> {
  if (order !== null) await knownOrder(tx, p, driver, order, new Date().toISOString());
}
