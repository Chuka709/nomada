import { Module } from '@nestjs/common';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { UserIdp } from '../idp/user-idp';
import { RealtimeKick } from '../realtime/realtime-kick';
import { DeviceSessions } from './device-sessions';
import { LoginEventsController } from './login-events.controller';
import { MeMfaController } from './me-mfa.controller';
import { MeSessionsController } from './me-sessions.controller';
import { MfaPolicyController } from './mfa-policy.controller';
import { RolesController } from './roles.controller';
import { UserSessionsController } from './user-sessions.controller';
import { UsersController } from './users.controller';

@Module({
  controllers: [LoginEventsController, MeMfaController, MeSessionsController, MfaPolicyController, UserSessionsController, UsersController, RolesController],
  providers: [
    DeviceSessions,
    RealtimeKick,
    {
      provide: UserIdp,
      inject: [ENV],
      useFactory: (env: Env) =>
        new UserIdp({
          issuer: env.USER_IDP_REALM_URL ?? env.OIDC_ISSUER,
          clientId: env.USER_IDP_CLIENT_ID,
          clientSecret: env.USER_IDP_CLIENT_SECRET,
          timeoutMs: env.USER_IDP_TIMEOUT_MS,
          webUrl: env.WEB_URL,
          webClientId: env.WEB_CLIENT_ID,
        }),
    },
  ],
})
export class UsersModule {}
