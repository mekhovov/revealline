/**
 * SXoniX (1994 DOS DaisyField) XOR 0x55 Image Cipher
 *
 * The original MS-DOS game SXoniX stored its images in SXONIX.PIC encrypted with
 * a 1-byte symmetric XOR cipher using key 0x55 (85 decimal).
 * Reference implementation: desxonix (C) Popov Evgeniy Alekseyevich.
 */

export const SXONIX_XOR_KEY = 0x55;

/**
 * Check whether a byte buffer is encrypted with the SXoniX XOR 0x55 cipher.
 * Inspects whether XORing the header with 0x55 yields standard image signatures (PNG, JPEG, WebP).
 *
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
export function isSxonixEncrypted(bytes) {
  if (!bytes || bytes.length < 8) return false;

  // 1. If already valid unencrypted PNG, JPEG, or WebP magic, return false.
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return false;
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return false;
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    return false;
  }

  // 2. Check if XORing with 0x55 reveals valid PNG magic (\x89PNG\r\n\x1a\n)
  const b0 = bytes[0] ^ SXONIX_XOR_KEY;
  const b1 = bytes[1] ^ SXONIX_XOR_KEY;
  const b2 = bytes[2] ^ SXONIX_XOR_KEY;
  const b3 = bytes[3] ^ SXONIX_XOR_KEY;
  const b4 = bytes[4] ^ SXONIX_XOR_KEY;
  const b5 = bytes[5] ^ SXONIX_XOR_KEY;
  const b6 = bytes[6] ^ SXONIX_XOR_KEY;
  const b7 = bytes[7] ^ SXONIX_XOR_KEY;

  if (
    b0 === 0x89 &&
    b1 === 0x50 &&
    b2 === 0x4e &&
    b3 === 0x47 &&
    b4 === 0x0d &&
    b5 === 0x0a &&
    b6 === 0x1a &&
    b7 === 0x0a
  ) {
    return true;
  }

  // 3. Check if XORing with 0x55 reveals valid JPEG magic (\xFF\xD8\xFF)
  if (b0 === 0xff && b1 === 0xd8 && b2 === 0xff) {
    return true;
  }

  // 4. Check if XORing with 0x55 reveals valid WebP RIFF magic ('RIFF')
  if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46) {
    return true;
  }

  return false;
}

/**
 * Transform bytes using symmetric XOR 0x55 cipher.
 *
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function transformSxonixBytes(bytes) {
  const result = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    result[i] = bytes[i] ^ SXONIX_XOR_KEY;
  }
  return result;
}

/**
 * Decrypt bytes if encrypted with XOR 0x55; if already decrypted, returns unchanged.
 *
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function decryptSxonixBytes(bytes) {
  if (!isSxonixEncrypted(bytes)) return bytes;
  return transformSxonixBytes(bytes);
}

/**
 * Encrypt bytes if not already encrypted with XOR 0x55; if already encrypted, returns unchanged.
 *
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function encryptSxonixBytes(bytes) {
  if (isSxonixEncrypted(bytes)) return bytes;
  return transformSxonixBytes(bytes);
}

