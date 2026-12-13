import { readAssetStore } from './storage.mjs';
import { offlineAvailability, prepareOffline, checkOffline } from './offline.mjs';
import { createOfficialDownloads } from './official-downloads.mjs';
import { downloadFiles } from './download-catalogue.mjs';
import { loadDownloadMetadata } from './download-initialization.mjs';
import {
  readOfflineDestination,
  continueOfflineDestination,
  downloadOfflineDestination,
} from './offline-navigation-recovery.mjs';
import {
  downloadErrorMessage,
  gameplaySelection,
  offlineReadinessKey,
  offlineMessage,
  installedResultMessage,
  finishOfflineSelection,
  runApprovedDownload,
} from './offline-download-session.mjs';
import { captureInstallPrompt, installInstructions } from './ui/pwa-install.mjs';
import { attachDownloadsNavigation } from './ui/downloads-navigation.mjs';
import { attachOfflineReadiness } from './ui/offline-readiness.mjs';
import {
  attachOfflinePackageChoice,
  syncOfflinePackageChoices,
} from './ui/offline-package-choices.mjs';
import { createSoundtrackSource } from './soundtrack-source.mjs';
import { createManagedMediaStore } from './managed-media-store.mjs';
import { SOUNDTRACK_CATALOGUE, SOUNDTRACK_ARCHIVES } from './content/soundtrack-catalogue.mjs';
import {
  createOnlineSoundtrackSourceManager,
  DEFAULT_ONLINE_SOUNDTRACK_SOURCES,
} from './online-soundtrack-sources.mjs';
import { createOnlineSoundtrackSourceStore } from './online-soundtrack-source-store.mjs';
import {
  downloadOnlineSource,
  onlineSourceGroupId,
  onlineTrackDownloadFile,
  removeOnlineSourceDownload,
} from './online-soundtrack-downloads.mjs';
import {
  installedAppURL,
  validateInstalledEdition,
  readInstalledState,
  stageInstalledEdition,
  activateInstalledEdition,
  updateInstalledSelection,
  rememberInstalledPackages,
  prepareInstalledLauncher,
  checkInstalledLauncher,
  installedPresentation,
} from './installed-app.mjs';
import { formatNumber, localizedText, onLocaleChange, t } from './i18n/index.mjs';
import {
  gameUpdatesURL,
  readGameUpdateContext,
  restoredGameplaySelection,
  updateReturnURL,
} from './game-updates.mjs';

const $ = (id) => document.getElementById(id);
localizedText($('game-title'), () => t('interface:downloads.gameHeading'));
localizedText($('game-status'), () => t('interface:downloads.checkingEdition'));
localizedText($('cancel'), () => t('interface:downloads.cancel'));
localizedText($('retention-status'), () => t('interface:downloads.storageWarning'));
localizedText($('music-status'), () => t('interface:downloads.checkingSoundtracks'));
localizedText($('all-music'), () => t('interface:downloads.downloadAllMusic'));
const size = (bytes) =>
  t('interface:downloads.sizeMiB', {
    size: formatNumber(bytes / 1048576, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
  });
const groupTitle = (group) => (group.titleKey ? t(group.titleKey) : group.title);
const localError = (key, values) =>
  Object.assign(new Error(t(key, values)), { localization: { key, values } });
const errorText = (error) => downloadErrorMessage(error, t);
const available = offlineAvailability();
const updateContext = readGameUpdateContext();
const store = createOfficialDownloads();
const experienceStatuses = new Map();
const groupInputs = () => document.querySelectorAll('input[data-group]');
function syncGroupInputs() {
  if (!catalogue) return;
  syncOfflinePackageChoices({
    catalogue,
    selected,
    allInput: $('all-game'),
    inputs: groupInputs(),
  });
}
let controller,
  catalogue,
  core,
  runtimeHealth,
  launcherHealth = { status: 'missing' },
  ready = false,
  initialized = false,
  estimateSequence = 0,
  healthSequence = 0,
  musicJob = false,
  requestedPackage = null,
  lastEstimate = null,
  savedDownload = false,
  resumeApprovedGame = null,
  yieldedToPlay = false,
  activationResult = null,
  updateSourceActive = null,
  navigationRequest = null,
  panelController = new AbortController();
const embedded = new URL(location.href).searchParams.has('embedded') && window.parent !== window;
document.body.dataset.embedded = String(embedded);
const panelProtocol = 'revealline.offline-panel.v1';
const notifyHost = (action, fields = {}) => {
  if (embedded)
    window.parent.postMessage({ format: panelProtocol, action, ...fields }, location.origin);
};
onLocaleChange(() =>
  queueMicrotask(() => notifyHost('status', { text: $('game-status').textContent })),
);
const navigation = attachDownloadsNavigation({
  onBack: () => (embedded ? notifyHost('close') : leaveDownloads()),
});
function leaveDownloads() {
  panelController.abort();
  pauseGameDownload();
  location.assign(
    updateContext ? updateReturnURL(location, baseURL, readInstalledState().active).href : './',
  );
}
const activity = globalThis.BroadcastChannel
  ? new BroadcastChannel('revealline.game-activity.v1')
  : null;
const playing = new Set();
if (activity)
  activity.onmessage = (event) => {
    if (event.data?.owner) {
      if (event.data.active) playing.add(event.data.owner);
      else playing.delete(event.data.owner);
    }
    if ((event.data?.active || event.data?.gameplayDownload) && musicJob) controller?.abort();
    if (event.data?.active && controller && !musicJob && resumeApprovedGame) {
      yieldedToPlay = true;
      controller.abort();
    }
    if (
      event.data?.active === false &&
      !playing.size &&
      yieldedToPlay &&
      !controller &&
      resumeApprovedGame &&
      !document.hidden
    ) {
      yieldedToPlay = false;
      void resumeApprovedGame();
    }
  };
const selected = new Set();
const albums = new Map();
const albumDownloads = new Map();
const downloadedAlbums = new Set();
const onlineAlbumFiles = new Map();
let onlineSourceManager = null;
let onlineMusicGroups = [];
const baseURL = new URL('../', import.meta.url).href;
const edition = baseURL;
const appURL = installedAppURL(location);
let panelVisible = true;
const readiness = attachOfflineReadiness({
  root: $('offline-readiness'),
  onRecheck: () => $('verify-game').onclick(),
});
readiness.update({ available: available.available });
function selectedEditionState() {
  try {
    const active = readInstalledState().active;
    if (active?.scope === baseURL && active.buildId === available.buildId) return 'selected';
    return active ? 'other' : 'pending';
  } catch {
    return 'unknown';
  }
}
$('install-app').href = appURL;
$('check-updates').href = gameUpdatesURL(location).href;
if (updateContext) {
  $('check-updates').hidden = true;
  localizedText(document.querySelector('h1'), () => t('interface:updates.title'));
}
if (embedded) $('back-to-game').hidden = true;
else
  $('back-to-game').onclick = (event) => {
    event.preventDefault();
    leaveDownloads();
  };
const install = captureInstallPrompt();
function refreshInstall() {
  const installed = installedPresentation();
  readiness.update({ installed });
  localizedText($('installation-status'), () =>
    t(
      installed
        ? 'interface:downloads.installationInstalled'
        : 'interface:downloads.installationBrowser',
    ),
  );
  $('install-native').hidden = embedded || !install?.available() || installed;
  $('install-guide').hidden = installed;
}
install?.subscribe(refreshInstall);
$('install-native').onclick = () => {
  void install
    .request()
    .then(refreshInstall)
    .catch((error) => {
      localizedText($('installation-status'), () => errorText(error));
    });
};
const instructions = installInstructions();
const instructionKeys = {
  'apple-mobile': [
    'interface:downloads.install.appleMobileStep1',
    'interface:downloads.install.appleMobileStep2',
    'interface:downloads.install.appleMobileStep3',
  ],
  'safari-desktop': [
    'interface:downloads.install.safariDesktopStep1',
    'interface:downloads.install.safariDesktopStep2',
  ],
  browser: [
    'interface:downloads.install.browserInstallStep1',
    'interface:downloads.install.browserInstallStep2',
  ],
};
for (const key of instructionKeys[instructions.platform]) {
  const item = document.createElement('li');
  localizedText(item, () => t(key));
  $('install-steps').append(item);
}
const instructionNotes = {
  'apple-mobile': 'interface:downloads.install.appleMobileNote',
  'safari-desktop': 'interface:downloads.install.safariDesktopNote',
  browser: 'interface:downloads.install.browserNote',
};
localizedText($('install-help'), () => t(instructionNotes[instructions.platform]));
refreshInstall();
const source = createSoundtrackSource({
  catalogue: SOUNDTRACK_CATALOGUE,
  archives: SOUNDTRACK_ARCHIVES,
});
const operation = (message) => {
  localizedText($(musicJob ? 'music-operation-status' : 'operation-status'), message);
};
const gameIDs = () =>
  navigationRequest?.groups ||
  gameplaySelection(catalogue, { all: $('all-game').checked, selected: [...selected] });
const gameFiles = () => downloadFiles(catalogue, gameIDs());
function readyMessage() {
  if (navigationRequest) return () => t('interface:downloads.requestedReady');
  const key = offlineReadinessKey(catalogue, gameIDs());
  return () => {
    const label = t(key);
    if (!activationResult || activationResult.activated) return label;
    let active;
    try {
      active = readInstalledState().active;
    } catch {}
    return t(
      active?.scope === baseURL
        ? 'interface:downloads.readyLabel'
        : active
          ? 'interface:downloads.readyPreviousEdition'
          : 'interface:downloads.readyFinishSetup',
      { label },
    );
  };
}
function busy(value) {
  if (value) readiness.invalidate();
  readiness.update({ busy: value || !initialized });
  for (const id of [
    'download-game',
    'verify-game',
    'remove-chapters',
    'all-music',
    'all-game',
    'select-communities',
    'select-everything',
  ])
    $(id).disabled = value || !initialized;
  for (const button of document.querySelectorAll('#albums button, input[data-group]'))
    button.disabled = value || !initialized;
  for (const [id, button] of albumDownloads)
    button.disabled = value || !initialized || downloadedAlbums.has(id);
  $('download-game').disabled = value || !initialized || !lastEstimate || setupComplete();
  $('pause').disabled = $('cancel').disabled = !value || musicJob;
  $('pause-music').disabled = $('cancel-music').disabled = !value || !musicJob;
  $('progress').hidden = !value || musicJob;
  $('music-progress').hidden = !value || !musicJob;
}
function setupComplete() {
  return (
    !navigationRequest &&
    ready &&
    activationResult?.paused !== true &&
    (!updateContext || activationResult?.activated)
  );
}
async function estimates({ signal } = {}) {
  signal?.throwIfAborted();
  const sequence = ++estimateSequence;
  lastEstimate = null;
  $('download-game').disabled = true;
  const files = gameFiles();
  const report = await store.estimate(files, await store.inspect(files, { verify: true, signal }));
  signal?.throwIfAborted();
  if (sequence !== estimateSequence) return;
  const coreBytes = core.files.reduce((sum, file) => sum + file.bytes, 0);
  const launcherBytes = navigationRequest
    ? 0
    : core.files
        .filter((file) => file.path.startsWith('app/'))
        .reduce((sum, file) => sum + file.bytes, 0);
  // The edition worker caches URL entries, while official content deduplicates by
  // hash. The stable launcher is a separate scope. Count each actual transfer owner.
  const totalDownloadBytes = coreBytes + report.totalBytes;
  const coreMissing = new Set([
    ...(runtimeHealth?.missing || []),
    ...(runtimeHealth?.corrupt || []),
  ]);
  const coreRemaining = ['ready', 'waiting'].includes(runtimeHealth?.status)
    ? 0
    : coreMissing.size
      ? core.files
          .filter((file) => coreMissing.has(file.path))
          .reduce((sum, file) => sum + file.bytes, 0)
      : coreBytes;
  const remaining =
    report.remainingBytes + coreRemaining + (launcherHealth.status === 'ready' ? 0 : launcherBytes);
  lastEstimate = { ...report, remainingBytes: remaining };
  localizedText($('game-size'), () =>
    t(
      navigationRequest
        ? 'interface:downloads.gameSize'
        : 'interface:downloads.gameSizeWithLauncher',
      {
        total: size(totalDownloadBytes + launcherBytes),
        remaining: size(remaining),
        required: size(report.requiredBytes + coreRemaining + launcherBytes),
        free:
          report.availableBytes === null
            ? t('interface:downloads.freeUnavailableSentence')
            : t('interface:downloads.freeEstimateSentence', { size: size(report.availableBytes) }),
      },
    ),
  );
  localizedText($('download-game'), () =>
    navigationRequest
      ? ready
        ? t('interface:downloads.openRequestedMode')
        : t(
            savedDownload
              ? 'interface:downloads.resumeAndOpen'
              : 'interface:downloads.downloadAndOpen',
            { size: size(remaining) },
          )
      : setupComplete()
        ? t('interface:downloads.offlineSetupComplete')
        : updateContext
          ? t('interface:updates.download', { size: size(remaining) })
          : t(
              savedDownload
                ? 'interface:downloads.resumeWithSize'
                : 'interface:downloads.downloadSelectedWithSize',
              { size: size(remaining) },
            ),
  );
  $('download-game').disabled = !initialized || Boolean(controller) || setupComplete();
}
async function health(options = {}) {
  const token = readiness.begin();
  try {
    const observation = await inspectHealth(options);
    if (observation && !document.hidden && panelVisible) readiness.complete(token, observation);
    else readiness.fail(token);
  } catch (error) {
    readiness.fail(token);
    throw error;
  }
}
async function inspectHealth({ verify = true, signal } = {}) {
  signal?.throwIfAborted();
  const sequence = ++healthSequence;
  const ids = gameIDs();
  const gameplay = await store.inspect(downloadFiles(catalogue, ids), { verify, signal });
  const runtime = await checkOffline({ signal });
  signal?.throwIfAborted();
  if (sequence !== healthSequence || JSON.stringify(ids) !== JSON.stringify(gameIDs())) return;
  runtimeHealth = runtime;
  const sim = { count: 0, total: 0 };
  for (const [id, element] of experienceStatuses) {
    const report = await store.inspect(downloadFiles(catalogue, [id]), { verify, signal });
    if (sequence !== healthSequence) return;
    if (
      catalogue.groups
        .find((group) => group.id === id)
        ?.launchPath?.startsWith('optional-practice/')
    ) {
      sim.total++;
      if (report.ready) sim.count++;
    }
    localizedText(element, () =>
      t('interface:downloads.experienceStatus', {
        size: size(report.totalBytes + core.files.reduce((sum, file) => sum + file.bytes, 0)),
        status:
          report.ready && runtime.status === 'ready'
            ? t('interface:downloads.readyOffline')
            : t('interface:downloads.notPrepared'),
      }),
    );
  }
  ready =
    gameplay.ready &&
    runtime.status === 'ready' &&
    (Boolean(navigationRequest) || launcherHealth.status === 'ready');
  localizedText(
    $('game-status'),
    ready
      ? readyMessage()
      : gameplay.ready && runtime.status === 'ready'
        ? () => t('interface:downloads.launcherPending')
        : () => t('interface:downloads.chooseDownload'),
  );
  notifyHost('status', { text: $('game-status').textContent });
  $('details').textContent = JSON.stringify(
    { runtime, gameplay, launcher: launcherHealth },
    null,
    2,
  );
  const allSoundtrackFiles = () => {
    const byHash = new Map();
    for (const file of catalogue.files.filter((file) => file.kind === 'soundtrack'))
      byHash.set(file.sha256, file);
    for (const files of onlineAlbumFiles.values())
      for (const file of files) if (!byHash.has(file.sha256)) byHash.set(file.sha256, file);
    return [...byHash.values()];
  };
  const soundtrackFiles = allSoundtrackFiles();
  const musicEstimate = await store.estimate(soundtrackFiles);
  signal?.throwIfAborted();
  localizedText($('music-size'), () =>
    t('interface:downloads.musicSize', {
      total: size(musicEstimate.totalBytes),
      remaining: size(musicEstimate.remainingBytes),
      required: size(musicEstimate.requiredBytes),
      free:
        musicEstimate.availableBytes === null
          ? ''
          : t('interface:downloads.freeEstimate', { size: size(musicEstimate.availableBytes) }),
    }),
  );
  localizedText($('all-music'), () =>
    t('interface:downloads.downloadAllMusicSize', {
      size: size(musicEstimate.remainingBytes),
    }),
  );
  let count = 0;
  for (const file of soundtrackFiles)
    if ((await store.inspect([file], { verify, signal })).ready) count++;
  signal?.throwIfAborted();
  localizedText($('music-status'), () =>
    t('interface:downloads.soundtracksDownloaded', {
      count,
      total: soundtrackFiles.length,
    }),
  );
  for (const [id, element] of albums) {
    const report = await store.estimate(onlineAlbumFiles.get(id) ?? downloadFiles(catalogue, [id]));
    signal?.throwIfAborted();
    localizedText(element, () =>
      t('interface:downloads.albumSize', {
        total: size(report.totalBytes),
        state: report.ready
          ? t('interface:downloads.readyOffline')
          : t('interface:downloads.remaining', { size: size(report.remainingBytes) }),
        required: size(report.requiredBytes),
      }),
    );
    localizedText(albumDownloads.get(id), () =>
      t(
        report.ready
          ? 'interface:downloads.albumDownloaded'
          : 'interface:downloads.albumDownloadResume',
        { size: size(report.remainingBytes) },
      ),
    );
    if (report.ready) downloadedAlbums.add(id);
    else downloadedAlbums.delete(id);
    albumDownloads.get(id).disabled = !initialized || Boolean(controller) || report.ready;
  }
  if (sequence !== healthSequence) return;
  await estimates({ signal });
  let retained = null;
  try {
    const value = await navigator.storage?.persisted?.();
    if (typeof value === 'boolean') retained = value;
  } catch {
    /* Unavailable retention information does not invalidate verified files. */
  }
  signal?.throwIfAborted();
  if (sequence !== healthSequence) return;
  return {
    runtime: runtime.status,
    content: gameplay.ready,
    launcher: launcherHealth.status,
    bookmark: Boolean(navigationRequest),
    selection: selectedEditionState(),
    retained,
    sim,
    music: { count, total: catalogue.files.filter((file) => file.kind === 'soundtrack').length },
  };
}
async function run(task, { music = false } = {}) {
  if (!initialized || controller) return;
  controller = new AbortController();
  musicJob = music;
  busy(true);
  try {
    const message = await runApprovedDownload(task, {
      signal: controller.signal,
      onRetry: ({ attempt }) =>
        operation(() => t('interface:downloads.retrying', { attempt, total: 3 })),
    });
    operation(message ?? (() => t('interface:downloads.complete')));
  } catch (error) {
    if (error.name === 'AbortError' && !musicJob) {
      activationResult = { activated: false, paused: true };
      $('activate').hidden = true;
    }
    operation(
      error.name === 'AbortError'
        ? yieldedToPlay
          ? () => t('interface:downloads.pausedDuringGameplay')
          : () => t('interface:downloads.pausedMessage')
        : error.name === 'QuotaExceededError'
          ? () => t('interface:downloads.storageFull')
          : () => errorText(error),
    );
  } finally {
    controller = null;
    musicJob = false;
    busy(false);
    await health().catch((error) => operation(() => errorText(error)));
    if (requestedPackage && !gameIDs().includes(requestedPackage))
      await selectRequestedPackage(requestedPackage).catch((error) =>
        operation(() => errorText(error)),
      );
    if (yieldedToPlay && !playing.size && resumeApprovedGame && !document.hidden) {
      yieldedToPlay = false;
      void resumeApprovedGame();
    }
  }
}
function progress(report) {
  const bar = $(musicJob ? 'music-progress' : 'progress');
  bar.max = report.totalBytes || 1;
  bar.value = report.readyBytes + (report.currentBytes || 0);
  operation(() =>
    t('interface:downloads.progress', {
      remaining: size(report.remainingBytes),
      ready: size(report.readyBytes),
    }),
  );
}
async function downloadAlbum(group, signal) {
  musicJob = true;
  playing.clear();
  activity?.postMessage({ probe: true });
  if (activity) await new Promise((resolve) => setTimeout(resolve, 100));
  signal.throwIfAborted();
  if (playing.size) throw localError('interface:downloads.musicPausedForGame');
  const imported = createManagedMediaStore({ soundtrackCatalogue: true });
  try {
    await store.download({
      edition: 'soundtracks',
      group: group.id,
      files: downloadFiles(catalogue, [group.id]),
      baseURL,
      signal,
      acquire: (file, options) => source.readAsset(file.sha256, { ...options, download: true }),
      readExisting: (file) => imported.readSelectedBlob(file.sha256, { signal }),
      onProgress: progress,
    });
  } finally {
    imported.close();
  }
}
async function downloadOnlineGroup(group, signal) {
  musicJob = true;
  playing.clear();
  activity?.postMessage({ probe: true });
  if (activity) await new Promise((resolve) => setTimeout(resolve, 100));
  signal.throwIfAborted();
  if (playing.size) throw localError('interface:downloads.musicPausedForGame');
  await downloadOnlineSource({
    store,
    sourceURL: group.url,
    tracks: group.tracks,
    rawCatalogue: onlineSourceManager?.rawCatalogue(group.url) ?? null,
    soundtrackSource: source,
    signal,
    onProgress: progress,
  });
}
function pauseGameDownload() {
  resumeApprovedGame = null;
  yieldedToPlay = false;
  controller?.abort();
}
$('pause').onclick = pauseGameDownload;
$('cancel').onclick = () => (navigationRequest ? leaveDownloads() : pauseGameDownload());
$('pause-music').onclick = $('cancel-music').onclick = () => controller?.abort();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    readiness.invalidate();
    panelController.abort();
    pauseGameDownload();
  } else if (panelController.signal.aborted) panelController = new AbortController();
});
window.addEventListener('pagehide', (event) => {
  readiness.invalidate();
  panelController.abort();
  pauseGameDownload();
  if (!event.persisted) {
    activity?.close();
    navigation.dispose();
  }
});
window.addEventListener('storage', (event) => {
  if (event.key === null || event.key?.startsWith('revealline.installed-app.'))
    readiness.invalidate();
});
function selectionChanged() {
  if (!initialized || controller) return;
  syncGroupInputs();
  resumeApprovedGame = null;
  yieldedToPlay = false;
  ready = false;
  lastEstimate = null;
  $('download-game').disabled = true;
  $('activate').hidden = true;
  void health().catch((error) => operation(() => errorText(error)));
}
$('all-game').onchange = selectionChanged;
$('select-communities').onclick = () => {
  if (!initialized || controller) return;
  catalogue.groups
    .filter((group) => group.category === 'community')
    .forEach((group) => selected.add(group.id));
  syncGroupInputs();
  selectionChanged();
};
$('select-everything').onclick = () => {
  if (!initialized || controller) return;
  selected.clear();
  catalogue.groups
    .filter(
      (group) =>
        group.kind === 'gameplay' &&
        !group.hidden &&
        !['archive', 'tooling', 'destination'].includes(group.category),
    )
    .forEach((group) => selected.add(group.id));
  $('all-game').checked = true;
  syncGroupInputs();
  selectionChanged();
};
$('download-game').onclick = () => {
  if (!initialized || !lastEstimate || controller) return;
  const approval = { ids: [...gameIDs()], files: gameFiles(), all: $('all-game').checked };
  // This click approves exactly the displayed selection for this page session.
  savedDownload = true;
  void navigator.storage?.persist?.().catch(() => false);
  resumeApprovedGame = () => downloadApprovedGame(approval);
  return resumeApprovedGame();
};
async function prepareRuntime(signal) {
  operation(() => t('interface:downloads.preparingRuntime'));
  const report = await prepareOffline({
    signal,
    cancelPreparation: true,
    onStatus: (state) => operation(() => offlineMessage(state, t)),
  });
  if (report.status !== 'ready')
    throw report.message
      ? Object.assign(new Error(report.message), { offlineCode: report.messageCode })
      : localError('interface:downloads.closeOtherWindows');
}
async function prepareUpdatedRuntime(signal) {
  signal.throwIfAborted();
  await prepareRuntime(signal);
  launcherHealth = await checkInstalledLauncher({ signal });
  await health({ verify: true, signal });
  signal.throwIfAborted();
  if (!ready) throw localError('interface:downloads.preparationIncomplete');
}
function downloadApprovedGame(approval) {
  return run(async (signal) => {
    // Reject an unusable installation before transferring bytes, not after a
    // completed download. Activation still repeats validation under its locks.
    installationCandidate(approval.ids, approval.all);
    playing.clear();
    activity?.postMessage({ probe: true });
    if (activity) await new Promise((resolve) => setTimeout(resolve, 100));
    if (playing.size) {
      yieldedToPlay = true;
      throw new DOMException('Download yielded to gameplay.', 'AbortError');
    }
    signal.throwIfAborted();
    activity?.postMessage({ gameplayDownload: true });
    const download = {
      edition,
      group: 'gameplay',
      selection: approval.ids,
      allGameplay: approval.all,
      files: approval.files,
      baseURL,
      signal,
      onProgress: progress,
    };
    if (updateContext) {
      // Verified content can be retained before activation. Replacement core
      // preparation must wait for migration checks and hold both profile locks.
      await store.download(download);
      const result = await selectEdition({
        ids: approval.ids,
        all: approval.all,
        signal,
        prepare: () => prepareUpdatedRuntime(signal),
      });
      resumeApprovedGame = null;
      yieldedToPlay = false;
      return () => installedResultMessage(result, t);
    }
    await prepareRuntime(signal);
    if (navigationRequest)
      await downloadOfflineDestination(store, { request: navigationRequest, ...download });
    else await store.download(download);
    if (navigationRequest) {
      operation(() => t('interface:downloads.verifyingDestination'));
      await continueOfflineDestination({
        request: navigationRequest,
        signal,
        verify: async (groups, options) => {
          const gameplay = await store.inspect(downloadFiles(catalogue, groups), {
            verify: true,
            ...options,
          });
          const runtime = await checkOffline(options);
          return { ready: gameplay.ready && runtime.status === 'ready' };
        },
        remember: (groups, options) => rememberInstalledPackages(baseURL, groups, options),
        navigate: (href) => location.assign(href),
      });
      resumeApprovedGame = null;
      yieldedToPlay = false;
      return () => t('interface:downloads.destinationVerified');
    }
    operation(() => t('interface:downloads.preparingLauncher'));
    launcherHealth = await prepareInstalledLauncher({ signal });
    signal.throwIfAborted();
    await health({ verify: true, signal });
    signal.throwIfAborted();
    if (!ready) throw localError('interface:downloads.preparationIncomplete');
    await selectEdition({ ids: approval.ids, all: approval.all, signal });
    resumeApprovedGame = null;
    yieldedToPlay = false;
    return () => t('interface:downloads.selectionReady');
  });
}
$('verify-game').onclick = () =>
  run(async (signal) => {
    launcherHealth = await checkInstalledLauncher({ timeout: 3000, signal });
    await health({ verify: true, signal });
    if (!ready) throw localError('interface:downloads.missingFiles');
  });
$('all-music').onclick = () =>
  run(
    async (signal) => {
      for (const group of catalogue.groups.filter((item) => item.kind === 'soundtrack'))
        await downloadAlbum(group, signal);
      for (const group of onlineMusicGroups)
        if (group.files.length > 0) await downloadOnlineGroup(group, signal);
    },
    { music: true },
  );
$('remove-chapters').onclick = () =>
  run(async () => {
    if ($('all-game').checked || !selected.size)
      throw localError('interface:downloads.chooseRemoval');
    const saved = (await store.states()).find(
      (state) => state.edition === edition && state.group === 'gameplay',
    );
    if (!saved) return () => t('interface:downloads.nothingToRemove');
    const selection = (saved.selection || []).filter(
      (id) => id === 'base' || id === 'shared' || !selected.has(id),
    );
    await store.retain({
      edition,
      group: 'gameplay',
      selection,
      files: downloadFiles(catalogue, selection),
    });
    await updateInstalledSelection(baseURL, selection);
    selected.clear();
    selection.forEach((id) => selected.add(id));
    for (const input of groupInputs()) input.checked = selected.has(input.dataset.group);
    return () => t('interface:downloads.removalUpdated');
  });
$('retain').onclick = async () => {
  try {
    const granted = await navigator.storage?.persist?.();
    readiness.update({ retained: typeof granted === 'boolean' ? granted : null });
    localizedText($('retention-status'), () =>
      t(
        granted
          ? 'interface:downloads.persistenceGranted'
          : 'interface:downloads.persistenceDenied',
      ),
    );
  } catch (error) {
    readiness.update({ retained: null });
    localizedText($('retention-status'), () => errorText(error));
  }
};
function installationCandidate(ids, all) {
  return validateInstalledEdition({
    version: catalogue.version,
    buildId: available.buildId,
    scope: baseURL,
    selection: ids,
    allGameplay: all,
  });
}
async function selectEdition({
  ids = gameIDs(),
  all = $('all-game').checked,
  signal = panelController.signal,
  prepare,
} = {}) {
  return finishOfflineSelection({
    signal,
    activate: async () => {
      const candidate = installationCandidate(ids, all);
      await stageInstalledEdition(candidate);
      signal.throwIfAborted();
      const result = embedded
        ? await new Promise((resolve, reject) => {
            const channel = new MessageChannel();
            const cleanup = () => {
              clearTimeout(timer);
              signal.removeEventListener('abort', abort);
              channel.port1.close();
            };
            const abort = () => {
              channel.port1.postMessage({ format: panelProtocol, action: 'cancel' });
              cleanup();
              reject(signal.reason || new DOMException('App selection paused.', 'AbortError'));
            };
            const timer = setTimeout(() => {
              channel.port1.postMessage({ format: panelProtocol, action: 'cancel' });
              cleanup();
              resolve({
                activated: false,
                message: t('interface:downloads.activationDeferred'),
              });
            }, 10000);
            channel.port1.onmessage = (event) => {
              cleanup();
              resolve(event.data);
            };
            signal.addEventListener('abort', abort, { once: true });
            window.parent.postMessage(
              { format: panelProtocol, action: 'activate', candidate },
              location.origin,
              [channel.port2],
            );
          })
        : await activateInstalledEdition(candidate, {
            readAsset: readAssetStore,
            prepare,
            signal,
            restorePrevious: new URL(location.href).searchParams.has('rollback'),
          });
      return result;
    },
    onReady(result) {
      activationResult = result;
      readiness.update({ selection: selectedEditionState() });
      localizedText($('activation-status'), () => installedResultMessage(result, t));
      $('activate').hidden = result.activated;
      $('transfer-progress').hidden = result.activated || result.deferred === true;
      if (updateContext && result.activated) {
        $('play-updated').href = updateReturnURL(location, baseURL, readInstalledState().active, {
          sourceActive: updateSourceActive,
          remap: true,
        }).href;
        $('play-updated').hidden = false;
        localizedText($('update-status'), () => t('interface:updates.ready'));
      }
      if (ready) {
        localizedText($('game-status'), readyMessage());
        notifyHost('status', { text: $('game-status').textContent });
      }
      if (ready && requestedPackage && ids.includes(requestedPackage)) {
        requestedPackage = null;
        notifyHost('packages-ready', { groups: ids });
      }
    },
  });
}
$('activate').onclick = () =>
  run(async (signal) => {
    if (updateContext) {
      const ids = gameIDs(),
        all = $('all-game').checked;
      const gameplay = await store.inspect(downloadFiles(catalogue, ids), {
        verify: true,
        signal,
      });
      signal.throwIfAborted();
      if (!gameplay.ready) throw localError('interface:downloads.repairBeforeSelecting');
      // Progress review intentionally precedes replacement runtime preparation.
      // Resume that preparation under the same migration/profile locks as the
      // original update action, without approving any missing chapter downloads.
      const result = await selectEdition({
        ids,
        all,
        signal,
        prepare: () => prepareUpdatedRuntime(signal),
      });
      return () => installedResultMessage(result, t);
    }
    await health({ verify: true, signal });
    signal.throwIfAborted();
    if (!ready) throw localError('interface:downloads.repairBeforeSelecting');
    const result = await selectEdition({ signal });
    return () => installedResultMessage(result, t);
  });
async function selectRequestedPackage(groupId) {
  const signal = panelController.signal;
  signal.throwIfAborted();
  if (!initialized || controller) {
    requestedPackage = groupId;
    if (controller && musicJob) controller.abort();
    return;
  }
  const group = catalogue.groups.find((item) => item.id === groupId && item.kind === 'gameplay');
  if (!group) return;
  requestedPackage = groupId;
  selected.add(groupId);
  $('all-game').checked = false;
  for (const input of groupInputs()) input.checked = selected.has(input.dataset.group);
  ready = false;
  await health({ verify: true, signal });
  signal.throwIfAborted();
  if (ready) await selectEdition({ signal });
  else
    operation(() => t('interface:downloads.packageDownloadRequired', { title: groupTitle(group) }));
}
window.addEventListener('message', (event) => {
  if (
    !embedded ||
    event.origin !== location.origin ||
    event.source !== window.parent ||
    event.data?.format !== panelProtocol
  )
    return;
  if (event.data.action === 'select-package' && typeof event.data.groupId === 'string')
    void selectRequestedPackage(event.data.groupId).catch((error) => {
      if (error.name !== 'AbortError') operation(() => errorText(error));
    });
  if (event.data.action === 'host-ready') refreshInstall();
  if (event.data.action === 'panel-closed') {
    panelVisible = false;
    readiness.invalidate();
    navigation.setVisible(false);
    requestedPackage = null;
    panelController.abort();
    pauseGameDownload();
  }
  if (event.data.action === 'panel-opened') {
    panelVisible = true;
    navigation.setVisible(true);
    if (panelController.signal.aborted) panelController = new AbortController();
  }
  if (event.data.action === 'panel-opened' && ready && !controller)
    void selectEdition().catch((error) => {
      localizedText($('activation-status'), () => errorText(error));
    });
});
async function initialize() {
  if (!available.available)
    throw Object.assign(new Error(available.reason), { offlineCode: available.messageCode });
  if (new URL(location.href).searchParams.has('rollback'))
    localizedText($('activate'), () => t('interface:downloads.restorePrevious'));
  ({ catalogue, core } = await loadDownloadMetadata({
    baseURL,
    buildId: available.buildId,
    updating: Boolean(updateContext),
    signal: panelController.signal,
  }));
  navigationRequest = readOfflineDestination({
    pageURL: location.href,
    scope: baseURL,
    catalogue,
    version: available.version,
  });
  if (navigationRequest) {
    if (embedded || !available.packageConsent)
      throw localError('interface:downloads.destinationUnavailable');
    $('destination-recovery').hidden = false;
    $('destination-title').textContent = navigationRequest.title;
    localizedText($('game-title'), () => t('interface:downloads.prepareRequestedMode'));
    $('starter-choice').hidden = true;
    $('all-game').parentElement.hidden = true;
    $('chapter-choices').hidden = true;
    $('experience-choices').hidden = true;
    $('remove-chapters').hidden = true;
    localizedText($('cancel'), () => t('interface:downloads.cancelReturn'));
  }
  const saved = (await store.states()).find(
    (state) =>
      state.edition === edition && state.group === (navigationRequest?.checkpoint || 'gameplay'),
  );
  savedDownload = Boolean(saved);
  const active = navigationRequest ? null : readInstalledState().active;
  updateSourceActive = active;
  const retained = restoredGameplaySelection(catalogue, {
    saved,
    active,
    edition,
    updating: Boolean(updateContext),
  });
  retained.selected.forEach((id) => selected.add(id));
  $('all-game').checked = retained.all;
  if (updateContext)
    localizedText($('update-status'), () =>
      t(
        active?.buildId === available.buildId
          ? 'interface:updates.current'
          : 'interface:updates.available',
        { version: available.version, build: available.buildId.slice(0, 8) },
      ),
    );
  for (const group of catalogue.groups) {
    if (
      group.kind === 'gameplay' &&
      !group.hidden &&
      group.category !== 'destination' &&
      !['shared', 'base'].includes(group.id)
    ) {
      const label = document.createElement('label'),
        input = document.createElement('input');
      input.type = 'checkbox';
      input.disabled = true;
      input.dataset.group = group.id;
      input.checked = selected.has(group.id);
      attachOfflinePackageChoice(input, {
        group,
        catalogue,
        selected,
        allInput: $('all-game'),
        enabled: () => initialized && !controller,
        onChange: selectionChanged,
      });
      const caption = document.createElement('span');
      localizedText(caption, () =>
        group.category === 'archive'
          ? t('interface:downloads.archiveGroup', { title: groupTitle(group) })
          : group.category === 'tooling'
            ? t('interface:downloads.toolGroup', { title: groupTitle(group) })
            : groupTitle(group),
      );
      label.append(input, caption);
      if (['community', 'experience'].includes(group.category)) {
        const row = document.createElement('div'),
          status = document.createElement('p'),
          play = document.createElement('a');
        row.className = 'experience';
        const target = new URL(group.launchPath, baseURL);
        if (group.category === 'experience')
          target.searchParams.set('game-return', new URL('game/', baseURL).pathname);
        play.href = target.href;
        play.target = '_top';
        localizedText(play, () =>
          t('interface:downloads.playExperience', { title: groupTitle(group) }),
        );
        experienceStatuses.set(group.id, status);
        row.append(label, status, play);
        $(group.category === 'community' ? 'communities' : 'experiences').append(row);
      } else $('chapters').append(label);
    } else if (group.kind === 'soundtrack') {
      const row = document.createElement('div'),
        title = document.createElement('h3'),
        status = document.createElement('p'),
        actions = document.createElement('div');
      row.className = 'album';
      actions.className = 'actions';
      localizedText(title, () => groupTitle(group));
      const download = document.createElement('button'),
        remove = document.createElement('button');
      download.disabled = remove.disabled = true;
      localizedText(download, () => t('interface:downloads.downloadResume'));
      localizedText(remove, () => t('interface:downloads.removeDownload'));
      download.onclick = () => run((signal) => downloadAlbum(group, signal), { music: true });
      remove.onclick = () =>
        run(
          async () => {
            await store.remove('soundtracks', group.id);
            return () => t('interface:downloads.soundtrackRemoved');
          },
          { music: true },
        );
      albums.set(group.id, status);
      albumDownloads.set(group.id, download);
      actions.append(download, remove);
      row.append(title, status, actions);
      $('albums').append(row);
    }
  }
  syncGroupInputs();
  const community = new URL(location.href).searchParams.get('community');
  const requestedCommunity = catalogue.groups.find(
    (group) => group.category === 'community' && group.id === `community:${community}`,
  );
  if (requestedCommunity) {
    selected.add(requestedCommunity.id);
    syncGroupInputs();
  }
  if (!navigationRequest) launcherHealth = await checkInstalledLauncher({ timeout: 1500 });
  let configuredSources = DEFAULT_ONLINE_SOUNDTRACK_SOURCES;
  if (globalThis.indexedDB) {
    const sourceStore = createOnlineSoundtrackSourceStore();
    try {
      configuredSources = (await sourceStore.read({ signal: panelController.signal })).sources;
    } catch {
      configuredSources = DEFAULT_ONLINE_SOUNDTRACK_SOURCES;
    } finally {
      sourceStore.close();
    }
  }
  onlineSourceManager = createOnlineSoundtrackSourceManager({ sources: configuredSources });
  await onlineSourceManager.refresh({ signal: panelController.signal }).catch(() => {});
  const sourceSnapshot = onlineSourceManager.snapshot();
  onlineMusicGroups = sourceSnapshot.sources
    .filter((entry) => entry.enabled)
    .map((entry) => {
      const tracks = sourceSnapshot.tracks.filter((track) => track.sourceURLs.includes(entry.url));
      const files = [
        ...new Map(tracks.map((track) => [track.sha256, onlineTrackDownloadFile(track)])).values(),
      ];
      return {
        id: onlineSourceGroupId(entry.url),
        url: entry.url,
        isMain: entry.isMain,
        status: entry.status,
        error: entry.error,
        tracks,
        files,
      };
    });
  for (const group of onlineMusicGroups) {
    const row = document.createElement('div'),
      title = document.createElement('h3'),
      status = document.createElement('p'),
      actions = document.createElement('div');
    row.className = 'album';
    actions.className = 'actions';
    localizedText(title, () => (group.isMain ? t('interface:musicSourceMain') : group.url));
    if (group.status === 'ready' && group.files.length > 0) {
      const download = document.createElement('button'),
        remove = document.createElement('button');
      download.disabled = remove.disabled = true;
      localizedText(download, () => t('interface:downloads.downloadResume'));
      localizedText(remove, () => t('interface:downloads.removeDownload'));
      download.onclick = () => run((signal) => downloadOnlineGroup(group, signal), { music: true });
      remove.onclick = () =>
        run(
          async () => {
            await removeOnlineSourceDownload({ store, sourceURL: group.url });
            return () => t('interface:downloads.soundtrackRemoved');
          },
          { music: true },
        );
      albums.set(group.id, status);
      albumDownloads.set(group.id, download);
      onlineAlbumFiles.set(group.id, group.files);
      actions.append(download, remove);
      row.append(title, status, actions);
    } else {
      localizedText(status, () =>
        group.status === 'error'
          ? t('interface:musicSourceLoadFailed', { error: group.error || '' })
          : t('interface:musicSourceReady', { total: group.files.length }),
      );
      row.append(title, status);
    }
    $('albums').append(row);
  }
  await health({ signal: panelController.signal });
  initialized = true;
  busy(false);
  if (requestedPackage) await selectRequestedPackage(requestedPackage);
  if (savedDownload && !ready) operation(() => t('interface:downloads.previousIncomplete'));
  if (ready && !navigationRequest && (!updateContext || active?.buildId === available.buildId))
    await selectEdition();
}
$('retry-initialization').onclick = () => location.reload();
busy(false);
if (updateContext)
  localizedText($('update-status'), () => t('interface:downloads.checkingEdition'));
void initialize().catch((error) => {
  readiness.invalidate();
  readiness.update({ available: false });
  initialized = false;
  lastEstimate = null;
  ready = false;
  busy(false);
  $('activate').hidden = true;
  $('initialization-recovery').hidden = false;
  localizedText($('initialization-detail'), () => errorText(error));
  localizedText($('game-status'), () => t('interface:downloads.loadingFailed'));
  localizedText($('download-game'), () => t('interface:downloads.downloadUnavailable'));
  if (updateContext)
    localizedText($('update-status'), () => t('interface:downloads.loadingFailed'));
});
