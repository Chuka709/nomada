import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { ValkeyModule } from '../valkey/valkey.module';
import { AuthGuard, DRIVER_TOKEN_VERIFIER, INSTALLER_TOKEN_VERIFIER, TOKEN_VERIFIER } from './auth.guard';
import { MeController } from './me.controller';
import { KeyReadInterceptor, KeyReads } from './key-reads';
import { KeyUsage } from './key-usage';
import { RateLimiter } from './rate-limiter';
import { TokenVerifier } from './token-verifier';

@Module({
  imports: [ValkeyModule],
  providers: [
    {
      provide: TOKEN_VERIFIER,
      inject: [ENV],
      useFactory: (env: Env) =>
        new TokenVerifier({
          issuer: env.OIDC_ISSUER,
          audience: env.OIDC_AUDIENCE,
          jwksUrl: env.OIDC_JWKS_URL ?? `${env.OIDC_ISSUER}/protocol/openid-connect/certs`,
          jwksTimeoutMs: env.OIDC_JWKS_TIMEOUT_MS,
          clockToleranceSec: env.OIDC_CLOCK_TOLERANCE_SEC,
        }),
    },
    {
      provide: DRIVER_TOKEN_VERIFIER,
      inject: [ENV],
      useFactory: (env: Env) =>
        env.DRIVER_OIDC_ISSUER
          ? new TokenVerifier({
              issuer: env.DRIVER_OIDC_ISSUER,
              audience: env.DRIVER_OIDC_AUDIENCE,
              jwksUrl: env.DRIVER_OIDC_JWKS_URL ?? `${env.DRIVER_OIDC_ISSUER}/protocol/openid-connect/certs`,
              jwksTimeoutMs: env.OIDC_JWKS_TIMEOUT_MS,
              clockToleranceSec: env.OIDC_CLOCK_TOLERANCE_SEC,
            })
          : null,
    },
    {
      provide: INSTALLER_TOKEN_VERIFIER,
      inject: [ENV],
      useFactory: (env: Env) =>
        env.INSTALLER_OIDC_ISSUER
          ? new TokenVerifier({
              issuer: env.INSTALLER_OIDC_ISSUER,
              audience: env.INSTALLER_OIDC_AUDIENCE,
              jwksUrl: env.INSTALLER_OIDC_JWKS_URL ?? `${env.INSTALLER_OIDC_ISSUER}/protocol/openid-connect/certs`,
              jwksTimeoutMs: env.OIDC_JWKS_TIMEOUT_MS,
              clockToleranceSec: env.OIDC_CLOCK_TOLERANCE_SEC,
            })
          : null,
    },
    RateLimiter,
    KeyUsage,
    KeyReads,
    { provide: APP_INTERCEPTOR, useClass: KeyReadInterceptor },
    // Глобал: шинэ controller анхдагчаар хаалттай (нээхийн тулд @Public() тодорхой бичнэ).
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  controllers: [MeController],
  exports: [RateLimiter],
})
export class AuthModule {}
