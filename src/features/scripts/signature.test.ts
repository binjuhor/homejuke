// @vitest-environment node
import { generateKeyPairSync, sign } from 'node:crypto';
import { expect, it } from 'vitest';
import { isSigned, SIGNING_KEY } from './signature';

const newKey = () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { privateKey, modulus: Buffer.from(publicKey.export({ format: 'jwk' }).n!, 'base64url').toString('hex') };
};
const content = new TextEncoder().encode('return "Tết"\n');

it('accepts only the signed content, signed with the right key', () => {
  const { privateKey, modulus } = newKey();
  const signature = sign('sha256', content, privateKey).toString('base64');
  expect(isSigned(content, signature, modulus)).toBe(true);
  // Published signatures are split into lines.
  expect(isSigned(content, `${signature.replace(/.{64}/g, '$&\n')}\n`, modulus)).toBe(true);
  expect(isSigned(new TextEncoder().encode('return "Tet"\n'), signature, modulus)).toBe(false);
  expect(isSigned(content, signature, newKey().modulus)).toBe(false);
  expect(isSigned(content, signature)).toBe(false);
  expect(isSigned(content, sign('sha512', content, privateKey).toString('base64'), modulus)).toBe(false);
});

it('refuses things that are not signatures', () => {
  const { modulus } = newKey();
  const zeros = Buffer.alloc(modulus.length / 2);
  const one = Buffer.from(zeros);
  one[one.length - 1] = 1;
  const tooLarge = Buffer.alloc(zeros.length, 0xff);
  for (const signature of ['', 'QUJD', '404: Not Found', ...[zeros, one, tooLarge].map((bytes) => bytes.toString('base64'))]) {
    expect(isSigned(content, signature, modulus), signature.slice(0, 20)).toBe(false);
  }
});

it('has a complete key', () => {
  expect(SIGNING_KEY).toMatch(/^[0-9a-f]{1024}$/);
});
