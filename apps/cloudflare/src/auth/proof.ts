import { calculateJwkThumbprint, decodeProtectedHeader, errors, importJWK, jwtVerify } from 'jose';
import type { VerifiedProof } from '../env.js';
import { ServiceError, sha256Base64Url } from '../http.js';

export const MAX_PROOF_LIFETIME_SECONDS = 90;
const CLOCK_TOLERANCE_SECONDS = 60;

/**
 * Comprueba que quien envía la solicitud posee la clave privada del dispositivo
 * y que firmó exactamente este método, dirección y cuerpo. No concede acceso:
 * la autorización y el registro contra repeticiones se hacen después.
 */
export async function verifyRequestProof(input: {
  proof: string;
  url: string;
  method: string;
  body: Uint8Array<ArrayBuffer>;
}): Promise<VerifiedProof> {
  const invalid = () => new ServiceError('unauthorized', 401);
  if (!input.proof || input.proof.length > 8192) throw invalid();
  const target = new URL(input.url);
  if (target.protocol !== 'https:') throw invalid();
  try {
    const header = decodeProtectedHeader(input.proof);
    const jwk = header.jwk;
    if (header.alg !== 'ES256' || header.typ !== 'gtm-agent-request+jwt' || header.crit !== undefined || !jwk ||
        jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string' || 'd' in jwk) throw invalid();
    const publicJwk = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
    const deviceId = await calculateJwkThumbprint(publicJwk, 'sha256');
    const { payload } = await jwtVerify(input.proof, await importJWK(publicJwk, 'ES256'), {
      algorithms: ['ES256'],
      issuer: deviceId,
      audience: target.origin,
      requiredClaims: ['iss', 'aud', 'iat', 'exp', 'jti'],
      maxTokenAge: `${MAX_PROOF_LIFETIME_SECONDS}s`,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
    });
    if (payload.htm !== input.method || payload.htu !== target.href ||
        payload.body !== await sha256Base64Url(input.body) ||
        typeof payload.jti !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(payload.jti) ||
        typeof payload.iat !== 'number' || typeof payload.exp !== 'number' ||
        payload.exp <= payload.iat || payload.exp - payload.iat > MAX_PROOF_LIFETIME_SECONDS) throw invalid();
    return { deviceId, proofId: payload.jti, retainUntil: Math.ceil(payload.exp) + CLOCK_TOLERANCE_SECONDS + 10 };
  } catch (error) {
    // La firma se valida antes que las fechas: un error de fechas solo puede
    // venir del propio dispositivo (o de una prueba capturada hace tiempo).
    if (error instanceof errors.JWTExpired ||
        (error instanceof errors.JWTClaimValidationFailed && error.claim === 'iat')) {
      throw new ServiceError('device_clock_invalid', 401);
    }
    throw invalid();
  }
}
