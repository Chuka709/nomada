// Keycloak-ийн access token-ийг шалгана (docs/05 API2: iss/aud/exp). Нууц түлхүүр хадгалахгүй — зөвхөн
// realm-ийн нийтийн JWKS. Сүлжээний дуудлага timeout-той (CLAUDE.md: гадагш дуудлага бүр timeout-той).
import { createRemoteJWKSet, decodeJwt, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Санд хадгалах, Keycloak руу зам болгож явуулах хэлбэр. */
export const SESSION_ID = /^[A-Za-z0-9._-]{8,64}$/;
/** JWT-ийн дээд урт: Keycloak-ийн token ~1–2 KB. Том оролтыг parse хийхээс өмнө татгалзана. */
export const MAX_TOKEN_LENGTH = 8_192;

export interface TokenVerifierOptions {
  issuer: string;
  audience: string;
  jwksUrl: string;
  jwksTimeoutMs: number;
  clockToleranceSec: number;
}

/** Token-оос авах цорын ганц мэдээлэл. Үүрэг, эрх, ACL-ийг санаас уншина (Postgres = эх сурвалж). */
export interface VerifiedToken {
  sub: string;
  tenantId: string;
  /** Keycloak-ийн session (`sid`). */
  sessionId?: string;
}

/** Token хүчингүй (гарын үсэг, хугацаа, iss/aud, claim). Шалтгааныг хэрэглэгчид буцаахгүй. */
export class InvalidTokenError extends Error {
  constructor(reason: string, options?: { cause: unknown }) {
    super(`Token хүчингүй: ${reason}`, options);
    this.name = 'InvalidTokenError';
  }
}

/** JWKS-ийг татаж чадсангүй (Keycloak унасан, timeout) — 401 биш 503. */
export class TokenVerifierUnavailableError extends Error {
  constructor(options?: { cause: unknown }) {
    super('JWKS татаж чадсангүй', options);
    this.name = 'TokenVerifierUnavailableError';
  }
}

export class TokenVerifier {
  readonly #options: TokenVerifierOptions;
  readonly #jwks: JWTVerifyGetKey;

  constructor(options: TokenVerifierOptions, jwks?: JWTVerifyGetKey) {
    this.#options = options;
    this.#jwks =
      jwks ??
      createRemoteJWKSet(new URL(options.jwksUrl), {
        timeoutDuration: options.jwksTimeoutMs,
        // Үл мэдэгдэх kid-ээр JWKS-ийг дахин дахин татуулахаас (DoS) сэргийлнэ.
        cooldownDuration: 30_000,
        cacheMaxAge: 10 * 60_000,
      });
  }

  /** Token өөрийгөө энэ issuer-ийнх гэж байгаа эсэх. Гарын үсэг ШАЛГААГҮЙ: зөвхөн verifier сонгоход. */
  issued(token: string): boolean {
    if (token.length > MAX_TOKEN_LENGTH) return false;
    try {
      return decodeJwt(token).iss === this.#options.issuer;
    } catch {
      return false;
    }
  }

  /** Харилцагчийн (`gps` realm) access token: `tenant_id` заавал. */
  async verify(token: string): Promise<VerifiedToken> {
    const payload = await this.#payload(token);
    const sub = subOf(payload);
    const tenantId = payload['tenant_id'];
    if (typeof tenantId !== 'string' || !UUID.test(tenantId)) throw new InvalidTokenError('tenant_id');
    const sid = payload['sid'];
    return { sub, tenantId, ...(typeof sid === 'string' && SESSION_ID.test(sid) ? { sessionId: sid } : {}) };
  }

  /**
   * Байгууллагад уягдаагүй realm: платформын ажилтан (`nomada-staff`, ADR-0016), суурилуулагч (`nomada-installers`, ADR-0023).
   * `tenant_id` байвал татгалзана: харилцагчийн token энд хэзээ ч биш.
   */
  async verifyTenantless(token: string): Promise<{ sub: string }> {
    const payload = await this.#payload(token);
    if (payload['tenant_id'] !== undefined) throw new InvalidTokenError('tenant_id');
    return { sub: subOf(payload) };
  }

  async #payload(token: string): Promise<JWTPayload> {
    if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) throw new InvalidTokenError('урт');
    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.#jwks, {
        issuer: this.#options.issuer,
        audience: this.#options.audience,
        // Тэгш хэмт (HS*) ба `none`-ийг хэзээ ч зөвшөөрөхгүй.
        algorithms: ['RS256', 'PS256', 'ES256'],
        clockTolerance: this.#options.clockToleranceSec,
        requiredClaims: ['exp', 'iat', 'sub'],
      }));
    } catch (err) {
      if (
        err instanceof errors.JWKSTimeout ||
        // ERR_JOSE_GENERIC: JWKS-ийн HTTP хариу 200 биш.
        (err instanceof errors.JOSEError && (err.code === 'ERR_JWKS_INVALID' || err.code === 'ERR_JOSE_GENERIC')) ||
        !(err instanceof errors.JOSEError)
      ) {
        throw new TokenVerifierUnavailableError({ cause: err });
      }
      throw new InvalidTokenError(err.code, { cause: err });
    }
    // ID token, refresh token нь access token биш (Keycloak-ийн `typ`).
    if (payload.typ !== 'Bearer') throw new InvalidTokenError('typ');
    return payload;
  }
}

function subOf(payload: JWTPayload): string {
  const { sub } = payload;
  if (typeof sub !== 'string' || sub.length === 0 || sub.length > 255) throw new InvalidTokenError('sub');
  return sub;
}
