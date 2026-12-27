import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

// myMPD can check signatures itself, but version 27.0.0 refuses every real one: it doesn't accept line
// breaks in them, and can't read them without. The browser's own crypto needs HTTPS, which home networks
// often don't have.

/** Public key (RSA, 4096 bits) that the myMPD project signs its scripts with, from myMPD's source code. */
export const SIGNING_KEY =
  'da2322b3c471310091e3d045a87fe2be873e5c18d8c9202f1b9e4f0ca9e9ed19434a149821efccdbb51935868e243500c3b496bc9c03be' +
  'ef93b4afa9f826aac2e8482a259f4626fb1f7fd2934ee95758764396d5cc7db9d35b3cba69e932b8597ec521578ebf4239d3e9f03cfee8' +
  'b8b31426e7b8439cedfad0e5726f3ecd33ff053687257d9bc95b36b198808e7294e85033c3f9ee05a6e1bc0edc3f17bb87528990756ea4' +
  '0c24c09f15cc7c87d3bb2d78f71ffa6f992185e656ee9137853481811f555d0a1103b594bbc56bebed24b5d1205f8f6b86d782817d8db2' +
  'c23575d72523e945aca18edea9fef74607756382137bab319d2eb8b24c02d2b7a50a876bb2570adf4746ec2a58424179d5cdc890d89b6a' +
  'c13da6b1ebb22dc1309a35286970cf55ef93d0716beeacdebe3d14aa47dfcc69aa66e146fe1890b32c22a4d65c2fc4a61904ff598ff8d8' +
  '24c43f92b57417c3a80b8d95c848e585e2cabb78a3b9255cae75b4fbdb958ffea76900141db5ec20d8e0b24e19170052a7aa213ec17b2f' +
  'b0851f782f8ba5c2c427214c25a011b7587ab088c65908a9946643c5fc7c4f98cd2a3f8f232f2bda6d20a75de86323d28c12a4893bd625' +
  '90870ea9efab45d4239e2c134e17ea4b9492e086938db54affcda2cc528636d44531d497ed4cc4cb1eea6cbf10d563cb76de34df0082d2' +
  '208c59ea7ff11b595f508d32c0a59e9e83';
const EXPONENT = 65_537n;
/** Says "SHA-256" in front of the hash (RFC 8017, section 9.2). */
const SHA256_PREFIX = '3031300d060960864801650304020105000420';

function power(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  for (let factor = base, rest = exponent; rest > 0n; rest >>= 1n) {
    if (rest & 1n) result = (result * factor) % modulus;
    factor = (factor * factor) % modulus;
  }
  return result;
}

/** Whether a base64 signature (RSA PKCS #1 v1.5 with SHA-256) fits the content. */
export function isSigned(content: Uint8Array, signature: string, key = SIGNING_KEY): boolean {
  let hex: string;
  try {
    hex = bytesToHex(Uint8Array.from(atob(signature), (character) => character.charCodeAt(0)));
  } catch {
    return false; // Not base64.
  }
  const modulus = BigInt(`0x${key}`);
  if (hex.length !== key.length || BigInt(`0x${hex}`) >= modulus) return false;
  const end = `00${SHA256_PREFIX}${bytesToHex(sha256(content))}`;
  // Comparing the whole block, not just the hash, leaves no room for forged padding.
  const expected = `0001${end.padStart(key.length - 4, 'f')}`;
  return power(BigInt(`0x${hex}`), EXPONENT, modulus) === BigInt(`0x${expected}`);
}
