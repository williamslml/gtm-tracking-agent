/**
 * Ver SECURITY.md 15.4 — cifrado en reposo de API keys de modelos de IA.
 */
import { describe, it, expect } from 'vitest';
import { decrypt, encrypt, maskApiKey } from '../src/lib/crypto.js';

describe('encrypt/decrypt', () => {
  it('recupera el texto original', () => {
    const secret = 'sk-ant-abcdef1234567890';
    expect(decrypt(encrypt(secret))).toBe(secret);
  });

  it('nunca guarda el texto plano dentro del payload cifrado', () => {
    const secret = 'sk-ant-abcdef1234567890';
    expect(encrypt(secret)).not.toContain(secret);
  });

  it('produce un payload distinto cada vez (IV aleatorio)', () => {
    const secret = 'sk-ant-abcdef1234567890';
    expect(encrypt(secret)).not.toBe(encrypt(secret));
  });

  it('rechaza un authTag manipulado', () => {
    const [iv, , ciphertext] = encrypt('secreto').split(':');
    const tampered = [iv, Buffer.alloc(16, 0).toString('base64'), ciphertext].join(':');
    expect(() => decrypt(tampered)).toThrow();
  });
});

describe('maskApiKey', () => {
  it('nunca muestra la key completa', () => {
    const secret = 'sk-ant-abcdef1234567890';
    const masked = maskApiKey(secret);
    expect(masked).not.toBe(secret);
    expect(masked.endsWith('7890')).toBe(true);
    expect(masked).toContain('••••');
  });
});
