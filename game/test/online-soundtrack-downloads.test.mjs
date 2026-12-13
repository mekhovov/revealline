import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryCaches } from './helpers/official-caches.mjs';
import {
  assetDigest,
  createOfficialDownloads,
  OFFICIAL_CACHE,
  officialAssetURL,
} from '../official-downloads.mjs';
import {
  ONLINE_SOUNDTRACK_CATALOGUE_CACHE,
  downloadOnlineSource,
  removeOnlineSourceDownload,
} from '../online-soundtrack-downloads.mjs';
import { createOnlineSoundtrackSourceManager } from '../online-soundtrack-sources.mjs';
import { ONLINE_SOUNDTRACK_CATALOGUE_URL } from '../online-soundtrack-catalogue.mjs';
import { createSoundtrackPlayer } from '../ui/soundtrack-player.mjs';
import {
  publicCatalogueFixture,
  publicCatalogueResponse,
} from './helpers/soundtrack-public-catalogue.mjs';
import { audioHarness } from './helpers/soundtrack-audio.mjs';

const locks = {
  async request(name, options, work) {
    return (work || options)({ name });
  },
};
const origin = 'https://game.example';
const customSourceURL = 'https://music.example.net/fpv/catalogue.json';

function mockResponse(url, body, init = {}) {
  const response = new Response(body, { status: 200, ...init });
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

function customUnknownCatalogue({ sha256, bytes, audioPath }) {
  const baseURL = 'https://music.example.net/fpv/';
  return JSON.stringify({
    format: 'revealline-public-soundtrack-catalogue.v1',
    archive: { id: 'revealline-soundtracks-fpv', baseURL },
    sources: [],
    counts: {
      declaredTracks: 1,
      uniqueRecordings: 1,
      duplicateAliases: 0,
      audioBytes: bytes,
    },
    tracks: [
      {
        id: 'fpv.track-1',
        title: 'FPV Track',
        artist: 'FPV Artist',
        durationSeconds: 120,
        tags: ['electronic', 'any'],
        source: 'https://music.example.net/fpv',
        license: 'Unknown — uploader-confirmed rights',
        licenseURL: null,
        credit: 'FPV Artist — FPV Track',
        rights: {
          licenseId: 'UNKNOWN',
          licenseVersion: null,
          licenseURL: null,
          rightsEvidenceURL: 'https://music.example.net/fpv',
          attribution: 'FPV Artist — FPV Track',
          derivativeChangeNotice: 'Exact submitted MP3 bytes retained.',
          permissionBasis: 'uploader-confirmed-public-redistribution-and-web-playback',
          shareAlike: {
            required: null,
            deliveryLicenseId: null,
            deliveryLicenseVersion: null,
            deliveryLicenseURL: null,
          },
        },
        fileName: 'fpv-track.mp3',
        archiveId: 'fpv-batch',
        collection: 'FPV',
        status: 'licensed-preview',
        listeningApproval: 'not-reviewed',
        gameCatalogueAdmission: false,
        contentId: 'unknown',
        recordingModeEligible: false,
        default: false,
        audio: {
          path: audioPath,
          bytes,
          sha256,
        },
        aliases: [],
      },
    ],
  });
}

test('downloadOnlineSource downloads custom unknown-licence source, caches catalogue, and supports offline fallback and removal', async (t) => {
  const caches = memoryCaches();
  const prevCaches = globalThis.caches;
  const prevLocation = globalThis.location;
  globalThis.caches = caches;
  globalThis.location = { origin };
  t.after(() => {
    globalThis.caches = prevCaches;
    globalThis.location = prevLocation;
  });

  const audioBytes = new TextEncoder().encode('fake-mp3-audio-payload-for-fpv');
  const sha256 = await assetDigest(audioBytes);
  const audioPath = `objects/${sha256}.mp3`;
  const audioURL = `https://music.example.net/fpv/${audioPath}`;
  const rawCustom = customUnknownCatalogue({ sha256, bytes: audioBytes.byteLength, audioPath });

  let offline = false;
  const fetchMock = async (url) => {
    if (offline) throw new TypeError('Network request failed (offline)');
    if (url === ONLINE_SOUNDTRACK_CATALOGUE_URL) {
      return publicCatalogueResponse(publicCatalogueFixture());
    }
    if (url === customSourceURL) {
      return mockResponse(url, rawCustom, {
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === audioURL) {
      return mockResponse(url, audioBytes, {
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Length': String(audioBytes.byteLength),
        },
      });
    }
    return new Response('not found', { status: 404 });
  };

  const manager = createOnlineSoundtrackSourceManager({
    sources: [
      { url: ONLINE_SOUNDTRACK_CATALOGUE_URL, enabled: true },
      { url: customSourceURL, enabled: true },
    ],
    fetch: fetchMock,
  });
  t.after(() => manager.dispose());

  const snapshot = await manager.refresh();
  const customTrack = snapshot.tracks.find((track) => track.sha256 === sha256);
  assert(customTrack, 'custom source track should be resolved');

  const store = createOfficialDownloads({ caches, origin, locks, fetch: fetchMock });
  const report = await downloadOnlineSource({
    store,
    sourceURL: customSourceURL,
    tracks: [customTrack],
    rawCatalogue: manager.rawCatalogue(customSourceURL),
    fetch: fetchMock,
    caches,
  });
  assert.equal(report.ready, true);
  assert.equal(report.totalBytes, audioBytes.byteLength);

  // Verify MP3 is stored in OFFICIAL_CACHE and raw catalogue is in ONLINE_SOUNDTRACK_CATALOGUE_CACHE
  const officialCache = await caches.open(OFFICIAL_CACHE);
  const cachedMP3 = await officialCache.match(officialAssetURL(sha256, origin));
  assert(cachedMP3, 'MP3 should be stored in OFFICIAL_CACHE');
  const catCache = await caches.open(ONLINE_SOUNDTRACK_CATALOGUE_CACHE);
  assert(await catCache.match(customSourceURL), 'raw catalogue should be cached');

  // Now simulate going offline: downloaded custom source still loads from cache, non-downloaded main source errors
  offline = true;
  const offlineSnapshot = await manager.refresh();
  const customStatus = offlineSnapshot.sources.find((s) => s.url === customSourceURL);
  const mainStatus = offlineSnapshot.sources.find((s) => s.url === ONLINE_SOUNDTRACK_CATALOGUE_URL);
  assert.equal(customStatus.status, 'ready');
  assert.equal(customStatus.trackCount, 1);
  assert.equal(mainStatus.status, 'error');

  // Verify createSoundtrackPlayer plays the remote track from OFFICIAL_CACHE via object URL
  const h = audioHarness();
  const h2 = audioHarness();
  const player = createSoundtrackPlayer({
    soundscape: h.soundscape,
    audioElement: h.media,
    secondAudioElement: h2.media,
    URLImpl: h.URLImpl,
    readAsset: async () => null,
    onlineSourceManager: manager,
  });
  t.after(() => {
    player.dispose();
    h.soundscape.dispose();
    h2.soundscape.dispose();
  });

  const started = await player.playRemotePlaylist(offlineSnapshot.tracks);
  assert.equal(started, true);
  assert.match(
    h.media.src,
    /^blob:/,
    'remote track should play from cached local Blob URL offline',
  );

  // Remove downloaded custom source and verify cleanup
  await removeOnlineSourceDownload({ store, sourceURL: customSourceURL, caches });
  assert.equal(await officialCache.match(officialAssetURL(sha256, origin)), undefined);
  assert.equal(await catCache.match(customSourceURL), undefined);

  // Offline refresh now reports error for custom source since it was removed
  const afterRemove = await manager.refresh();
  assert.equal(afterRemove.sources.find((s) => s.url === customSourceURL).status, 'error');
});

test('downloadOnlineSource rejects tampered audio bytes', async (t) => {
  const caches = memoryCaches();
  const audioBytes = new TextEncoder().encode('legitimate-audio');
  const sha256 = await assetDigest(audioBytes);
  const audioURL = `https://music.example.net/fpv/objects/${sha256}.mp3`;
  const rawCustom = customUnknownCatalogue({
    sha256,
    bytes: audioBytes.byteLength,
    audioPath: `objects/${sha256}.mp3`,
  });

  const fetchMock = async (url) => {
    if (url === customSourceURL) return mockResponse(url, rawCustom);
    if (url === audioURL) return mockResponse(url, 'tampered-audio!!');
    return new Response('not found', { status: 404 });
  };

  const manager = createOnlineSoundtrackSourceManager({
    sources: [
      { url: ONLINE_SOUNDTRACK_CATALOGUE_URL, enabled: false },
      { url: customSourceURL, enabled: true },
    ],
    fetch: fetchMock,
  });
  t.after(() => manager.dispose());
  const snapshot = await manager.refresh();
  const store = createOfficialDownloads({ caches, origin, locks, fetch: fetchMock });

  await assert.rejects(
    downloadOnlineSource({
      store,
      sourceURL: customSourceURL,
      tracks: snapshot.tracks,
      fetch: fetchMock,
      caches,
    }),
    /hash and size/i,
  );
});
