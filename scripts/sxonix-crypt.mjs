#!/usr/bin/env node
/**
 * SXoniX Image Cipher CLI
 *
 * Encrypt or decrypt SXoniX campaign images using the original game's XOR 0x55 cipher.
 * The algorithm is symmetric — the same XOR operation both encrypts and decrypts.
 *
 * Usage (from the go_test repo root):
 *   node scripts/sxonix-crypt.mjs encrypt [dir]   Encrypt all eligible images in dir
 *   node scripts/sxonix-crypt.mjs decrypt [dir]   Decrypt all encrypted images in dir
 *   node scripts/sxonix-crypt.mjs status  [dir]   Show encryption status without modifying files
 *
 * Default dir: game/editions/assets/sxonix/
 *
 * Only these filename patterns are eligible for encryption/decryption:
 *   classic_image_*.png   (campaign level backgrounds — classic quality)
 *   hd_image_*.png        (campaign level backgrounds — HD quality)
 *   sxonix-home*.png     (home/title screen image)
 *
 * Sprite assets (player_cursor.png, bouncer_ring.png, patrol_spark.png) are intentionally
 * excluded because they are loaded via a different code path that does not support decryption.
 *
 * The sha256 values stored in game/editions/assets.json always reflect the PLAINTEXT bytes.
 * The game transparently decrypts images at load time (see game/content-design/assets.mjs).
 */

import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// Crypto primitives — inline so this script works standalone without bundling
// ---------------------------------------------------------------------------

const XOR_KEY = 0x55;

/**
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
function isSxonixEncrypted(bytes) {
  if (!bytes || bytes.length < 8) return false;

  // Already valid PNG magic — not encrypted.
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  )
    return false;
  // Already valid JPEG magic — not encrypted.
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return false;
  // Already valid WebP RIFF magic — not encrypted.
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  )
    return false;

  const b = (i) => bytes[i] ^ XOR_KEY;

  // XOR reveals PNG magic.
  if (
    b(0) === 0x89 &&
    b(1) === 0x50 &&
    b(2) === 0x4e &&
    b(3) === 0x47 &&
    b(4) === 0x0d &&
    b(5) === 0x0a &&
    b(6) === 0x1a &&
    b(7) === 0x0a
  )
    return true;
  // XOR reveals JPEG magic.
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return true;
  // XOR reveals WebP RIFF magic.
  if (b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46)
    return true;

  return false;
}

/**
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
function xorTransform(bytes) {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ XOR_KEY;
  return out;
}

// ---------------------------------------------------------------------------
// File filtering
// ---------------------------------------------------------------------------

/** Filename patterns eligible for cipher operations (campaign images only). */
const ELIGIBLE_PATTERNS = [
  /^classic_image_\d+\.(?:png|enc|pic)$/,
  /^hd_image_\d+\.(?:png|enc|pic)$/,
  /^sxonix-home.*\.(?:png|enc|pic)$/,
];

/** @param {string} name */
function isEligible(name) {
  return ELIGIBLE_PATTERNS.some((re) => re.test(name));
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/**
 * @param {string} dir
 * @param {'encrypt'|'decrypt'|'status'} command
 */
async function run(dir, command) {
  let files;
  try {
    files = await readdir(dir);
  } catch (err) {
    console.error(`\x1b[31mError:\x1b[0m Cannot read directory: ${dir}`);
    console.error(err.message);
    process.exit(1);
  }

  const eligible = files.filter(isEligible).sort();

  if (eligible.length === 0) {
    console.log(`No eligible images found in: ${dir}`);
    console.log(
      'Eligible patterns: classic_image_*.png, hd_image_*.png, sxonix-home*.png',
    );
    return;
  }

  let encrypted = 0;
  let plaintext = 0;
  let transformed = 0;
  let skipped = 0;
  let errors = 0;

  for (const name of eligible) {
    const path = join(dir, name);
    let bytes;
    try {
      bytes = new Uint8Array(await readFile(path));
    } catch (err) {
      console.error(`  \x1b[31m✗\x1b[0m ${name}: read error — ${err.message}`);
      errors++;
      continue;
    }

    const isEnc = isSxonixEncrypted(bytes);

    if (command === 'status') {
      const label = isEnc
        ? '\x1b[33m🔒 encrypted\x1b[0m'
        : '\x1b[32m🔓 plaintext\x1b[0m';
      console.log(`  ${label}  ${name}`);
      if (isEnc) encrypted++;
      else plaintext++;
      continue;
    }

    if (command === 'encrypt') {
      if (isEnc) {
        console.log(`  \x1b[90m⟳ skip\x1b[0m  ${name}  (already encrypted)`);
        skipped++;
        encrypted++;
        continue;
      }
      const encBytes = xorTransform(bytes);
      await writeFile(path, encBytes);
      console.log(`  \x1b[36m🔒 encrypted\x1b[0m  ${name}`);
      transformed++;
    } else if (command === 'decrypt') {
      if (!isEnc) {
        console.log(`  \x1b[90m⟳ skip\x1b[0m  ${name}  (already plaintext)`);
        skipped++;
        plaintext++;
        continue;
      }
      const decBytes = xorTransform(bytes);
      await writeFile(path, decBytes);
      console.log(`  \x1b[36m🔓 decrypted\x1b[0m  ${name}`);
      transformed++;
    }
  }

  console.log('');
  if (command === 'status') {
    console.log(
      `Summary: ${eligible.length} images — ${encrypted} encrypted, ${plaintext} plaintext`,
    );
  } else {
    const verb = command === 'encrypt' ? 'Encrypted' : 'Decrypted';
    console.log(
      `${verb}: ${transformed} file(s), skipped: ${skipped}, errors: ${errors}`,
    );
  }
  if (errors > 0) process.exit(1);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const DEFAULT_DIR = join(
  fileURLToPath(new URL('.', import.meta.url)),
  '..',
  'game',
  'editions',
  'assets',
  'sxonix',
);

const [, , command, dirArg] = process.argv;
const validCommands = ['encrypt', 'decrypt', 'status'];

if (!validCommands.includes(command)) {
  console.error(
    `Usage: node scripts/sxonix-crypt.mjs <${validCommands.join('|')}> [dir]`,
  );
  console.error(`Default dir: game/editions/assets/sxonix/`);
  process.exit(1);
}

const targetDir = dirArg ?? DEFAULT_DIR;
console.log(`SXoniX image cipher — command: \x1b[1m${command}\x1b[0m`);
console.log(`Directory: ${targetDir}`);
console.log('');

run(targetDir, command).catch((err) => {
  console.error('\x1b[31mFatal:\x1b[0m', err.message);
  process.exit(1);
});

