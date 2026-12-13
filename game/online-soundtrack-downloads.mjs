import { assetDigest, DOWNLOAD_STATE_CACHE } from './official-downloads.mjs';
import { throwIfSoundtrackAborted } from './mp3.mjs';

export const ONLINE_SOUNDTRACK_CATALOGUE_CACHE = 'revealline-online-soundtrack-catalogues-v1';

export const onlineSourceGroupId = (url) => `online-source:${url}`;

export function onlineTrackDownloadFile(track) {
  return {
    sha256: track.sha256,
    bytes: track.bytes,
    path: track.fileName || `${track.sha256}.mp3`,
    mime: 'audio/mpeg',
    url: track.url,
  };
}

export async function cacheOnlineSoundtrackCatalogue(
  url,
  rawJSON,
  { caches = globalThis.caches } = {},
) {
  if (!caches || typeof url !== 'string' || typeof rawJSON !== 'string') return false;
  try {
    const cache = await caches.open(ONLINE_SOUNDTRACK_CATALOGUE_CACHE);
    await cache.put(
      url,
      new Response(rawJSON, {
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export async function readCachedOnlineSoundtrackCatalogue(
  url,
  { caches = globalThis.caches } = {},
) {
  if (!caches || typeof url !== 'string') return null;
  try {
    const cache = await caches.open(ONLINE_SOUNDTRACK_CATALOGUE_CACHE);
    const hit = await cache.match(url);
    if (!hit || hit.status !== 200) return null;
    return await hit.text();
  } catch {
    return null;
  }
}

export async function removeCachedOnlineSoundtrackCatalogue(
  url,
  { caches = globalThis.caches } = {},
) {
  if (!caches || typeof url !== 'string') return false;
  try {
    const cache = await caches.open(ONLINE_SOUNDTRACK_CATALOGUE_CACHE);
    return await cache.delete(url);
  } catch {
    return false;
  }
}

export async function hasOfflineSourceCheckpoint(
  url,
  { caches = globalThis.caches, origin = globalThis.location?.origin } = {},
) {
  if (!caches || !origin || origin === 'null' || typeof url !== 'string') return false;
  try {
    const key = new URL(
      `/.revealline-official/groups/${encodeURIComponent('soundtracks')}/${encodeURIComponent(
        onlineSourceGroupId(url),
      )}`,
      origin,
    ).href;
    const cache = await caches.open(DOWNLOAD_STATE_CACHE);
    const hit = await cache.match(key);
    return Boolean(hit);
  } catch {
    return false;
  }
}

/** Download and verify a single online soundtrack MP3 against its pinned size and SHA-256. */
export async function fetchVerifiedOnlineTrackBlob(
  file,
  { fetch: request = globalThis.fetch, signal, onBytes } = {},
) {
  throwIfSoundtrackAborted(signal);
  const response = await request(file.url, {
    signal,
    redirect: 'error',
    credentials: 'omit',
    mode: 'cors',
    cache: 'no-store',
  });
  if (
    !response?.ok ||
    response.status === 206 ||
    response.redirected ||
    response.type === 'opaque'
  ) {
    throw new Error(
      `Download failed: ${file.path || file.sha256} (HTTP ${response?.status ?? 'network'}).`,
    );
  }
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) !== file.bytes)) {
    throw new Error('Downloaded file size does not match its catalogue entry.');
  }
  const reader = response.body?.getReader?.();
  if (!reader) throw new Error('This browser cannot read a download safely.');
  const buffer = new Uint8Array(file.bytes);
  let length = 0;
  try {
    for (;;) {
      throwIfSoundtrackAborted(signal);
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > file.bytes) throw new Error('Download exceeds its declared size.');
      buffer.set(value, length - value.byteLength);
      onBytes?.(length);
    }
    if (length !== file.bytes || (await assetDigest(buffer)) !== file.sha256) {
      throw new Error('Downloaded file does not match its published hash and size.');
    }
    throwIfSoundtrackAborted(signal);
    return new Blob([buffer], { type: file.mime || 'audio/mpeg' });
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function downloadOnlineSource({
  store,
  sourceURL,
  group = onlineSourceGroupId(sourceURL),
  tracks,
  rawCatalogue = null,
  soundtrackSource = null,
  fetch = globalThis.fetch,
  signal,
  onProgress,
  caches = globalThis.caches,
}) {
  const uniqueFiles = [
    ...new Map(tracks.map((track) => [track.sha256, onlineTrackDownloadFile(track)])).values(),
  ];
  const knownOfficialHashes = new Set(
    soundtrackSource?.catalogue?.tracks?.map((track) => track.asset.sha256) ?? [],
  );
  if (typeof rawCatalogue === 'string') {
    await cacheOnlineSoundtrackCatalogue(sourceURL, rawCatalogue, { caches });
  }
  return store.download({
    edition: 'soundtracks',
    group,
    files: uniqueFiles,
    signal,
    acquire: (file, options) =>
      knownOfficialHashes.has(file.sha256)
        ? soundtrackSource.readAsset(file.sha256, { ...options, download: true })
        : fetchVerifiedOnlineTrackBlob(file, { fetch, signal: options?.signal }),
    onProgress,
  });
}

export async function removeOnlineSourceDownload({ store, sourceURL, caches = globalThis.caches }) {
  await store.remove('soundtracks', onlineSourceGroupId(sourceURL));
  await removeCachedOnlineSoundtrackCatalogue(sourceURL, { caches });
}
