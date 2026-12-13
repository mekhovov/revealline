import { musicCreatorLinks, renderMusicCreatorLinks } from './music-credits.mjs';
import { contentText } from '../i18n/content.mjs';
import { t, localizedText, localizedAttribute, localizedMessage } from '../i18n/index.mjs';
import { soundtrackDownloadVolumes } from '../soundtrack-download-volumes.mjs';
import {
  createOfficialDownloads,
  localOfficialRecordingIds,
  withOptionalMusicDownload,
} from '../official-downloads.mjs';
import { createOperationStatus } from './operation-status.mjs';
import { bindAudioMasterMedia } from './audio-master.mjs';
import {
  BUILTIN_SOUNDTRACK_PLAYLISTS,
  BUILTIN_SOUNDTRACK_TRACKS,
  SOUNDTRACK_LIMITS,
  SOUNDTRACK_GENRES,
  emptySoundtrackLibrary,
  resolveSoundtrackLibrary,
  resolveSoundtrackCatalogue,
  upgradeSoundtrackLibrary,
  setCatalogueTracks,
  soundtrackTracks,
  soundtrackPlaylists,
  soundtrackAlbumPlaylists,
  soundtrackStoredTracks,
  soundtrackOffloadedBonusTrackIds,
  soundtrackRights,
} from '../soundtrack.mjs';
import { soundtrackPortableRecoveryPlan } from '../soundtrack-portable.mjs';
import { inspectMP3, prepareMP3Import, probeMP3Media, throwIfSoundtrackAborted } from '../mp3.mjs';
import { preparePrivateSoundtrackCollection } from '../soundtrack-private-intake.mjs';
import {
  exportSoundtrackBundle,
  importSoundtrackBundle,
  prepareSoundtrackLibrary,
} from '../soundtrack-bundle.mjs';
import {
  mergeSoundtrackAlbum,
  offloadSoundtrackAlbum,
  restoreSoundtrackAlbum,
} from '../soundtrack-albums.mjs';
import { mergeSoundtrackShare, soundtrackPlaylistShare } from '../soundtrack-share.mjs';
import {
  fetchSoundtrackAlbum,
  fetchSoundtrackAlbumCatalog,
} from '../soundtrack-album-download.mjs';
import {
  fetchVerifiedOnlineSoundtrack,
  onlineSoundtrackRecordingAllowed,
  onlineSoundtrackOfflineAllowed,
} from '../online-soundtrack-catalogue.mjs';
import {
  createOnlineSoundtrackSourceManager,
  normalizeOnlineSoundtrackSourceURL,
  resolveOnlineSoundtrackSources,
} from '../online-soundtrack-sources.mjs';
import {
  downloadOnlineSource,
  onlineTrackDownloadFile,
  removeOnlineSourceDownload,
} from '../online-soundtrack-downloads.mjs';
import { createOnlineSoundtrackSourceStore } from '../online-soundtrack-source-store.mjs';
import { soundtrackErrorText } from './soundtrack-error-copy.mjs';
import {
  sameSoundtrackListening,
  publicSoundtrackSelection,
} from '../soundtrack-style-selection.mjs';
import {
  DEFAULT_PUBLIC_SOUNDTRACK_STYLE_IDS,
  PUBLIC_SOUNDTRACK_STYLE_IDS,
  localGenresForPublicStyles,
  matchesPublicSoundtrackStyle,
  publicSoundtrackStylesForLocalGenres,
} from '../soundtrack-style-taxonomy.mjs';
import {
  canPrepareDiscoveryRecording,
  prepareDiscoveryRecording,
} from '../rewards/audio-original.mjs';

const copy = (value) => structuredClone(value);
const message = soundtrackErrorText;
const seconds = (value = 0) =>
  `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`;
const bytes = (value) => `${(value / 1024 / 1024).toFixed(1)} MiB`;
const ONLINE_STYLE_CHOICES = Object.freeze([
  ['synth', localizedMessage('interface:synthMusic')],
  ['metal', localizedMessage('interface:metal')],
  ['electronic', localizedMessage('interface:electronicMusic')],
  ['chiptune', localizedMessage('interface:chiptune8Bit')],
  ['rock', localizedMessage('interface:rock')],
  ['ambient', localizedMessage('interface:ambient')],
  ['fusion', localizedMessage('interface:fusion')],
  ['other', localizedMessage('interface:otherStyles')],
  ['ukrainian', localizedMessage('interface:ukrainianUaMusic')],
  ['fpv', localizedMessage('interface:fpvMusic')],
]);

/** Local music authoring. Draft changes become authoritative only after one verified store commit. */
export function attachSoundtrackPanel({
  document: doc = globalThis.document,
  store,
  player,
  onLibrary = () => {},
  adoptLibrary = null,
  musicSession = null,
  onError = () => {},
  getContext = () => ({}),
  otherManagedBytes = () => 0,
  probeMedia = probeMP3Media,
  URLImpl = globalThis.URL,
  makeId = (kind) => `${kind}.${globalThis.crypto.randomUUID()}`,
  download,
  onOpen = () => {},
  onClose = () => {},
  onPresentationChange = () => {},
  canRestoreFocus = () => true,
  onVolume = () => {},
  onPlayback = () => {},
  onAudioEnabled = () => {},
  audioMaster = null,
  onMasterMuted = null,
  onMasterVolume = null,
  beforeAudio = async () => {},
  settingsRoot = null,
  settingsOwner = settingsRoot,
  albumDownload = {},
  onlineCatalogueDownload = {},
  onlineSourceManager = null,
  onlineSourceStore = null,
  catalogue = null,
  availableStyles = PUBLIC_SOUNDTRACK_STYLE_IDS,
  readAsset,
  loadAuthoringView = () => import('./soundtrack-authoring-view.mjs'),
} = {}) {
  if (!doc?.body || !store?.read || !store?.commit || !player?.snapshot)
    throw new Error(t('interface:soundtrackPanelRequiresADocumentStoreAndPlayer'));
  if (adoptLibrary !== null && typeof adoptLibrary !== 'function')
    throw new TypeError(t('errors:soundtrack.adoptLibraryFunction'));
  if (
    !Array.isArray(availableStyles) ||
    !availableStyles.length ||
    new Set(availableStyles).size !== availableStyles.length ||
    availableStyles.some((style) => !PUBLIC_SOUNDTRACK_STYLE_IDS.includes(style))
  )
    throw new TypeError('Available public soundtrack styles are invalid.');
  const availableStyleSet = new Set(availableStyles);
  const availableStyleIds = PUBLIC_SOUNDTRACK_STYLE_IDS.filter((style) =>
    availableStyleSet.has(style),
  );
  const defaultStyleIds = DEFAULT_PUBLIC_SOUNDTRACK_STYLE_IDS.filter((style) =>
    availableStyleSet.has(style),
  );
  const ownsSourceManager = !onlineSourceManager;
  const ownsSourceStore = !onlineSourceStore;
  const sourceStore =
    onlineSourceStore ?? (globalThis.indexedDB ? createOnlineSoundtrackSourceStore() : null);
  const sourceManager =
    onlineSourceManager ??
    createOnlineSoundtrackSourceManager({
      ...onlineCatalogueDownload,
    });
  if (ownsSourceManager && sourceStore)
    sourceManager.setSources(
      sourceManager.snapshot().sources.map(({ url }) => ({ url, enabled: false })),
    );
  player.setOnlineSourceManager?.(sourceManager);
  if (
    musicSession &&
    (typeof musicSession.play !== 'function' || typeof musicSession.pause !== 'function')
  )
    throw new TypeError(t('interface:soundtrackMusicSessionRequiresPlayAndPauseControls'));
  catalogue = catalogue ? resolveSoundtrackCatalogue(catalogue) : null;
  const bindings = [];
  const adopt = (library) =>
    catalogue ? setCatalogueTracks(upgradeSoundtrackLibrary(library), catalogue.tracks) : library;
  let disposed = false,
    busy = false,
    controller = null,
    saved = null,
    preparedBackup = null;
  const publicationLifetime = new AbortController();
  const publish = (
    work,
    { signal = publicationLifetime.signal, eligible = () => !disposed } = {},
  ) =>
    onlineCatalogueDownload.preparation
      ? onlineCatalogueDownload.preparation.run('main', work, { signal, eligible })
      : Promise.resolve(work());
  let draftPublicStyles;
  let draft = adopt(emptySoundtrackLibrary()),
    assets = [],
    dirty = false,
    returnFocus = null;
  let privateCollectionPlaylistId = null;
  let auditionURL = null,
    auditionTrack = null,
    auditionToken = 0,
    auditionController = null,
    restoreMusic = false;
  let albumCatalog = null,
    albumEditors = null,
    albumGeneration = 0;
  let onlineCatalogue = null,
    onlineCatalogueController = null,
    onlineCataloguePromise = null,
    onlineCatalogueGeneration = 0;
  let settingsLibraryPromise = null;
  let sourcePreferences = null,
    sourcePreferencesPromise = null,
    sourceSaving = false,
    sourceFocus = null,
    renderingSources = false;
  const sourceControlOwners = new WeakMap();
  const visibleStyleIds = new Set(defaultStyleIds);
  const albumControls = new Map();
  const node = (tag, id, text, attrs = {}) => {
    const element = doc.createElement(tag);
    if (id) {
      element.id = `soundtrack-${id}`;
    }
    if (text !== undefined && text !== null) localizedText(element, () => text);
    for (const [key, value] of Object.entries(attrs)) {
      if (['aria-label', 'title', 'placeholder', 'alt'].includes(key))
        localizedAttribute(element, key, value);
      else element.setAttribute(key, value);
    }
    return element;
  };
  const listen = (element, type, handler) => {
    element.addEventListener(type, handler);
    bindings.push(() => element.removeEventListener(type, handler));
  };
  const button = (id, label, handler) => {
    const element = node('button', id, label, { type: 'button', class: 'button secondary' });
    element.onclick = handler;
    return element;
  };
  const input = (id, label, { tag = 'input', ...attrs } = {}) => {
    const field = node('label', null, null, { class: 'soundtrack-field' });
    const element = node(tag, id, null, attrs);
    field.append(node('span', null, label), element);
    return { field, element };
  };
  const options = (select, entries, preferred = select.value) => {
    select.replaceChildren(
      ...entries.map(([value, label]) => {
        const option = node('option', null, label);
        option.value = value;
        return option;
      }),
    );
    select.value = entries.some(([value]) => value === preferred)
      ? preferred
      : (entries[0]?.[0] ?? '');
  };
  const row = (...children) => {
    const element = node('div', null, null, { class: 'soundtrack-actions' });
    element.append(...children);
    return element;
  };
  const section = (title, ...children) => {
    const element = node('section', null, null, { class: 'soundtrack-section' });
    element.append(node('h3', null, title), ...children);
    return element;
  };
  const advancedSection = (id, title, description, ...children) => {
    const element = node('section', `advanced-${id}`, null, { class: 'soundtrack-advanced' });
    const toggle = node('button', `advanced-${id}-toggle`, null, {
      type: 'button',
      class: 'soundtrack-advanced-summary',
      'aria-expanded': 'false',
      'aria-controls': `soundtrack-advanced-${id}-body`,
    });
    toggle.append(
      node('span', null, title, { class: 'soundtrack-advanced-title' }),
      node('span', null, description, { class: 'soundtrack-advanced-description' }),
    );
    const body = node('div', `advanced-${id}-body`, null, { class: 'soundtrack-advanced-body' });
    body.hidden = true;
    body.append(...children);
    toggle.onclick = () => {
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(open));
      body.hidden = !open;
      if (open) element.setAttribute('data-open', 'true');
      else element.removeAttribute('data-open');
    };
    element.append(toggle, body);
    return element;
  };
  const dialog = node('dialog', 'dialog', null, {
    class: 'soundtrack-dialog',
    'aria-labelledby': 'soundtrack-title',
  });
  const heading = node('h2', 'title', localizedMessage('interface:musicPlayer'));
  const initialStatus = localizedMessage('interface:openTheStudioToLoadYourLocalMusic');
  // The operation presenter owns the changing caption. Seed plain text so an
  // older binding on the replaced host cannot overwrite its live status node.
  const status = node('p', 'status', null, {
    role: 'status',
    'aria-live': 'polite',
  });
  status.textContent = t('interface:openTheStudioToLoadYourLocalMusic');

  const feedback = createOperationStatus(status);
  let activity = null,
    currentStatus = initialStatus;
  function setStatus(message, state = 'ready') {
    currentStatus = message;
    if (activity) activity.update({ message, progress: null });
    else feedback.begin({ message }).finish({ message, state });
  }
  setStatus(initialStatus);
  const availability = node(
    'p',
    'availability',
    localizedMessage('interface:customMusicStaysInThisBrowserExportARlsoundFile'),
    { class: 'micro-note' },
  );
  const closeButton = button('close', localizedMessage('interface:closeStudio'), () => close());
  const cancelButton = button('cancel', localizedMessage('interface:cancelOperation'), () => {
    controller?.abort();
    setStatus(t('interface:cancellationRequested'));
  });
  cancelButton.hidden = true;
  const saveButton = button('save', localizedMessage('interface:saveAllChanges'), () =>
    task(t('interface:verifyingAndSavingTheMusicLibrary'), (signal) => commitDraft(signal)),
  );
  const undoButton = button('undo', localizedMessage('interface:undoUnsavedChanges'), () => {
    if (!saved || busy) return;
    invalidateBackup();
    draft = adopt(saved.library);
    draftPublicStyles = undefined;
    assets = [...saved.assets];
    dirty = false;
    privateCollectionPlaylistId = null;
    if (authoringView.collectionSummary) localizedText(authoringView.collectionSummary, () => '');
    render();
    setStatus(t('interface:restoredTheSavedLibraryPlaybackIsUnchanged'));
  });
  const reloadButton = button('reload', localizedMessage('interface:reloadLatestSaved'), () =>
    reload(),
  );
  const stateLine = node('p', 'draft-state', '', { class: 'micro-note' });
  const now = node('p', 'now', localizedMessage('interface:musicIsReady'), {
    role: 'status',
    'aria-live': 'off',
  });
  const nowSources = node('div', 'now-sources');
  const transportStatus = node('p', 'loading');
  const transportFeedback = createOperationStatus(transportStatus);
  let transportActivity = null,
    auditionActivity = null;
  const seek = input('seek', localizedMessage('interface:trackPosition'), {
    type: 'range',
    min: '0',
    max: '0',
    step: '0.1',
  });
  const volume = input('volume', localizedMessage('interface:musicVolume'), {
    type: 'range',
    min: '0',
    max: '1',
    step: '0.01',
  });
  const selection = input('selection', localizedMessage('interface:playbackPlaylist'), {
    tag: 'select',
  });
  const masterStatus = node('p', 'master-status', '', { role: 'status', 'aria-live': 'polite' });
  const masterToggle = button('master-mute', localizedMessage('interface:unmuteMasterSound'), () =>
    changeMaster('muted', !audioMaster.snapshot().muted),
  );
  const masterVolume = input('master-volume', localizedMessage('common:audio.masterVolume'), {
    type: 'range',
    min: '0',
    max: '1',
    step: '0.01',
  });
  const masterControls = advancedSection(
    'sound',
    t('interface:soundControls'),
    t('interface:masterVolumeAndMute'),
    row(masterToggle),
    masterVolume.field,
    masterStatus,
  );
  masterControls.hidden = !audioMaster;
  function updateMaster() {
    if (!audioMaster || disposed) return;
    const state = audioMaster.snapshot();
    localizedText(masterToggle, () =>
      state.muted ? t('interface:unmuteMasterSound') : t('interface:muteMasterSound'),
    );
    masterVolume.element.value = String(state.volume);
    localizedText(masterStatus, () =>
      state.muted || state.volume === 0
        ? t('interface:masterSoundIsMutedPlayAndAuditionKeepTheirOwn')
        : t('interface:masterSoundAppliesToMusicEffectsAndAuditionsPlaybackControls'),
    );
  }
  function changeMaster(kind, value) {
    if (!audioMaster || disposed) return;
    try {
      const callback = kind === 'muted' ? onMasterMuted : onMasterVolume;
      const result = callback
        ? callback(value)
        : kind === 'muted'
          ? audioMaster.setMuted(value)
          : audioMaster.setVolume(value);
      updateMaster();
      if (result?.ok === false)
        masterStatus.textContent += ` ${result.warning || t('interface:theSettingIsActiveForThisSessionButCouldNot')}`;
    } catch (error) {
      updateMaster();
      report(error);
    }
  }
  // Native/assistive range controls may publish only their committed change.
  masterVolume.element.oninput = masterVolume.element.onchange = () =>
    changeMaster('volume', Number(masterVolume.element.value));
  if (audioMaster) bindings.push(audioMaster.subscribe(updateMaster));
  const savedPlaylistPlaybackHint = () =>
    `${t('interface:savedOnThisDevice')} ${t('interface:playlistSelectedChoosePlayMusicIfItIsPaused')}`;
  function usePlaylist(chosen, { start = false, onPlaybackResult = null } = {}) {
    return task(t('interface:savingYourPlaylistChoice'), async (signal) => {
      draftPublicStyles = null;
      edit((value) => {
        value.selection.playlistId = chosen;
      });
      const committed = await commitDraft(signal, { publicStyles: null });
      if (!committed.adopted || disposed) return;
      await stopAudition(false);
      wakeAudio();
      await player.selectPlaylist(draft.selection.playlistId);
      if (start) await (musicSession ? musicSession.play() : player.play());
      if (disposed) return;
      await notifyPlayback();
      if (disposed) return;
      // A durable save does not imply playback: browsers can require a fresh
      // gesture, and session transports may settle without starting the player.
      const playing = player.snapshot().playing;
      if (start) onPlaybackResult?.(playing);
      setStatus(
        committed.warning ||
          (start
            ? playing
              ? t('interface:playlistSelectedAndPlaying')
              : savedPlaylistPlaybackHint()
            : t('interface:playlistSelectedPlaybackIsUnchanged')),
      );
    });
  }
  const useSelection = button('use-selection', localizedMessage('interface:playThisPlaylist'), () =>
    usePlaylist(selection.element.value || null, { start: true }),
  );
  const genreNames = SOUNDTRACK_GENRES.map((id) => [
    id,
    localizedMessage(`interface:soundtrack.genre.${id}`),
  ]);
  const listeningMode = input('listening-mode', localizedMessage('interface:musicSelection'), {
    tag: 'select',
  });
  options(listeningMode.element, [
    ['auto', t('interface:automaticMatchThisWorld')],
    ...genreNames,
    ['fusion', t('interface:fusion')],
    ['mix', t('interface:myMix')],
  ]);
  const mixGenres = genreNames.map(([id, label]) => ({
    id,
    ...input(`mix-${id}`, label, { type: 'checkbox' }),
  }));
  const installedOnly = input(
    'installed-only',
    localizedMessage('interface:installedOnlyUseDownloadedMusic'),
    {
      type: 'checkbox',
    },
  );
  const recordingMode = input(
    'recording-mode',
    localizedMessage('interface:recordingModeVerifiedGameplayVideoPermissions'),
    { type: 'checkbox' },
  );
  const recordingStatus = node('p', 'recording-status', '', { class: 'micro-note' });
  const useListening = (chosen, { start = false } = {}) => {
    return task(t('interface:savingYourMusicSelection'), async (signal) => {
      draftPublicStyles = null;
      edit((value) => {
        value.selection.playlistId = null;
        value.listening = chosen;
      });
      const committed = await commitDraft(signal, { publicStyles: null });
      if (!committed.adopted || disposed) return;
      await stopAudition(false);
      wakeAudio();
      await player.selectListening(draft.listening);
      if (start) await (musicSession ? musicSession.play() : player.play());
      if (onlineCatalogue) renderOnlineCatalogue();
      await notifyPlayback();
      setStatus(
        committed.warning ||
          (start
            ? t('interface:musicSelectionSavedAndPlayingUnavailableStylesRemainSilent')
            : t('interface:musicSelectionSavedPlaybackIsUnchangedUnavailableStylesRemainSilent')),
      );
    });
  };
  const applyListening = button(
    'apply-listening',
    localizedMessage('interface:saveListeningPreferences'),
    () => {
      const chosen = {
        mode: listeningMode.element.value,
        genres: mixGenres.filter(({ element }) => element.checked).map(({ id }) => id),
        installedOnly: installedOnly.element.checked,
        recordingMode: recordingMode.element.checked,
      };
      return useListening(chosen);
    },
  );
  const listeningSection = advancedSection(
    'listening',
    t('interface:filtersCustomMix'),
    t('interface:installedMusicRecordingModeAndGenreCombinations'),
    listeningMode.field,
    row(...mixGenres.map(({ field }) => field)),
    installedOnly.field,
    recordingMode.field,
    recordingStatus,
    applyListening,
  );
  listeningSection.hidden = !catalogue;
  const quickStyle = input('quick-style', localizedMessage('interface:musicStyle'), {
    tag: 'select',
  });
  options(quickStyle.element, [
    ...genreNames,
    ['fusion', t('interface:fusion')],
    ['auto', t('interface:automaticMatchThisWorld')],
    ['mix', t('interface:myMix')],
  ]);
  const quickStatus = node('p', 'quick-status', '', {
    class: 'soundtrack-quick-status',
    role: 'status',
    'aria-live': 'polite',
  });
  const playAll = button('play-all', localizedMessage('interface:shuffleAllMusic'), () =>
    useListening(
      {
        ...draft.listening,
        mode: 'mix',
        genres: [...SOUNDTRACK_GENRES],
      },
      { start: true },
    ),
  );
  playAll.classList.add('soundtrack-primary-action');
  const playStyle = button('play-style', localizedMessage('interface:playThisStyle'), () =>
    useListening(
      {
        ...draft.listening,
        mode: quickStyle.element.value,
      },
      { start: true },
    ),
  );
  const quickGrid = node('div', 'quick-grid', null, { class: 'soundtrack-quick-grid' });
  const quickListen = section(
    t('interface:pickTheMusic'),
    node('p', null, localizedMessage('interface:startEverySongOnShuffleChooseAStyleOrJump'), {
      class: 'soundtrack-lede',
    }),
    quickStatus,
    quickGrid,
  );
  quickListen.classList.add('soundtrack-listen-card');
  quickListen.hidden = !catalogue;
  const allCard = node('div', null, null, { class: 'soundtrack-choice soundtrack-choice-all' });
  allCard.append(
    node('span', null, localizedMessage('interface:allTracks'), {
      class: 'soundtrack-choice-kicker',
    }),
    node('strong', null, localizedMessage('interface:everythingShuffled')),
    node('p', null, localizedMessage('interface:aNoRepeatMixAcrossEveryAvailableStyle')),
    playAll,
  );
  const styleCard = node('div', null, null, { class: 'soundtrack-choice' });
  styleCard.append(
    node('span', null, localizedMessage('interface:style'), { class: 'soundtrack-choice-kicker' }),
    quickStyle.field,
    playStyle,
  );
  const playlistCard = node('div', null, null, { class: 'soundtrack-choice' });
  playlistCard.append(
    node('span', null, localizedMessage('interface:playlist'), {
      class: 'soundtrack-choice-kicker',
    }),
    selection.field,
    useSelection,
  );
  quickGrid.append(allCard, styleCard, playlistCard);
  const onlineSearch = input(
    'online-search',
    localizedMessage('interface:searchThePublicArchive'),
    {
      type: 'search',
      placeholder: t('interface:titleArtistCollectionOrStyle'),
      autocomplete: 'off',
    },
  );
  const onlineStyles = node('fieldset', 'online-styles', null, {
    class: 'soundtrack-online-styles',
  });
  onlineStyles.append(node('legend', null, localizedMessage('interface:musicStylesChooseAnyMix')));
  const onlineStyleInputs = new Map();
  for (const [value, label] of ONLINE_STYLE_CHOICES.filter(([value]) =>
    availableStyleSet.has(value),
  )) {
    const checkbox = node('input', `online-style-${value}`, null, {
      type: 'checkbox',
      value,
    });
    checkbox.checked = defaultStyleIds.includes(value);
    const choice = node('label', null, null, { class: 'soundtrack-online-style' });
    choice.append(checkbox, node('span', null, label));
    onlineStyles.append(choice);
    onlineStyleInputs.set(value, checkbox);
  }
  const selectAllOnlineStyles = button(
    'online-styles-all',
    localizedMessage('interface:allStyles'),
    () => {
      for (const [style, checkbox] of onlineStyleInputs)
        if (visibleStyleIds.has(style)) checkbox.checked = true;
      renderOnlineCatalogue();
    },
  );
  const clearOnlineStyles = button(
    'online-styles-none',
    localizedMessage('interface:clear'),
    () => {
      for (const [style, checkbox] of onlineStyleInputs)
        if (visibleStyleIds.has(style)) checkbox.checked = false;
      renderOnlineCatalogue();
    },
  );
  onlineStyles.append(row(selectAllOnlineStyles, clearOnlineStyles));
  const settingsStyleInputs = new Map();
  let settingsStyleStatus = null;
  let settingsStylesSection = null;
  if (settingsRoot) {
    const labels = new Map(ONLINE_STYLE_CHOICES);
    const picker = node('fieldset', 'settings-styles', null, {
      class: 'soundtrack-settings-styles',
    });
    picker.append(node('legend', null, localizedMessage('interface:musicStylesChooseAnyMix')));
    for (const value of availableStyleIds) {
      const checkbox = node('input', `settings-style-${value}`, null, {
        type: 'checkbox',
        value,
      });
      checkbox.checked = defaultStyleIds.includes(value);
      const choice = node('label', null, null, { class: 'soundtrack-online-style' });
      choice.append(checkbox, node('span', null, labels.get(value) ?? value));
      picker.append(choice);
      settingsStyleInputs.set(value, checkbox);
      checkbox.onchange = () => {
        onlineStyleInputs.get(value).checked = checkbox.checked;
        renderSettingsStyleStatus();
      };
    }
    const all = button('settings-styles-all', localizedMessage('interface:allStyles'), () => {
      for (const [value, checkbox] of settingsStyleInputs) {
        if (!visibleStyleIds.has(value)) continue;
        checkbox.checked = true;
        onlineStyleInputs.get(value).checked = true;
      }
      renderSettingsStyleStatus();
    });
    const clear = button('settings-styles-none', localizedMessage('interface:clear'), () => {
      for (const [value, checkbox] of settingsStyleInputs) {
        if (!visibleStyleIds.has(value)) continue;
        checkbox.checked = false;
        onlineStyleInputs.get(value).checked = false;
      }
      renderSettingsStyleStatus();
    });
    const play = button(
      'settings-play-styles',
      localizedMessage('interface:playSelectedStyles'),
      () => playSettingsStyles(),
    );
    play.classList.add('soundtrack-primary-action');
    settingsStyleStatus = node('p', 'settings-style-status', null, {
      class: 'micro-note',
      role: 'status',
      'aria-live': 'polite',
    });
    settingsStylesSection = section(
      localizedMessage('interface:musicStyles'),
      node(
        'p',
        null,
        localizedMessage('interface:chooseStylesPublicArchiveIncludedAutomatically'),
        { class: 'soundtrack-lede' },
      ),
      picker,
      node('p', null, localizedMessage('interface:chiptuneStyleExplanation'), {
        class: 'micro-note',
      }),
      row(all, clear, play),
      settingsStyleStatus,
      button('settings-music-sources', localizedMessage('interface:musicSources'), async () => {
        await open();
        if (!dialog.open || disposed) return;
        sourceDisclosure.querySelector('button').setAttribute('aria-expanded', 'true');
        sourceDisclosure.setAttribute('data-open', 'true');
        sourceDisclosure.lastElementChild.hidden = false;
        sourceURL.element.focus();
      }),
    );
    settingsStylesSection.classList.add('soundtrack-settings-style-card');
    const anchor =
      settingsRoot.querySelector('.quick-music-settings-transport') ??
      settingsRoot.querySelector('.micro-note');
    if (anchor) anchor.after(settingsStylesSection);
    else settingsRoot.append(settingsStylesSection);
  }
  const onlineOrder = input('online-order', localizedMessage('interface:order'), { tag: 'select' });
  options(onlineOrder.element, [
    ['shuffle', t('interface:shuffle')],
    ['ordered', t('interface:oneAfterAnother')],
  ]);
  const onlineRepeat = input('online-repeat', localizedMessage('interface:repeat'), {
    tag: 'select',
  });
  options(onlineRepeat.element, [
    ['all', t('interface:allSelectedSongs')],
    ['one', t('interface:currentSong')],
    ['off', t('interface:stopAtTheEnd')],
  ]);
  const onlineCollection = input('online-collection', localizedMessage('interface:collection'), {
    tag: 'select',
  });
  options(onlineCollection.element, [['', t('interface:allCollections')]]);
  const onlineMixLibrary = node('input', 'online-mix-library', null, { type: 'checkbox' });
  onlineMixLibrary.checked = true;
  const onlineMixLibraryChoice = node('label', null, null, {
    class: 'soundtrack-online-style',
  });
  onlineMixLibraryChoice.append(
    onlineMixLibrary,
    node('span', null, localizedMessage('interface:mixWithCurrentGameAndUploadedMusicSelection')),
  );
  const onlineStatus = node(
    'p',
    'online-status',
    localizedMessage('interface:thePublicCatalogueLoadsWhenTheMusicPlayerOpens'),
    { class: 'soundtrack-online-status', role: 'status', 'aria-live': 'polite' },
  );
  const onlineResults = node('div', 'online-results', null, {
    class: 'soundtrack-online-results',
  });
  const onlinePlaybackOptions = (startTrackId = null) => ({
    order: onlineOrder.element.value,
    repeat: onlineRepeat.element.value,
    startTrackId,
    mixWithLibrary: onlineMixLibrary.checked,
  });
  const onlinePlaybackWindow = (matches, startTrackId = null) => {
    const limit = SOUNDTRACK_LIMITS.onlineTracks;
    if (matches.length <= limit) return matches;
    if (startTrackId === null) return matches.slice(0, limit);
    const selected = matches.findIndex((track) => track.id === startTrackId);
    if (selected < 0) return matches.slice(0, limit);
    return [...matches.slice(selected), ...matches.slice(0, selected)].slice(0, limit);
  };
  function selectedSettingsStyles(includeUnresolved = false) {
    return [...settingsStyleInputs]
      .filter(
        ([style, checkbox]) =>
          (includeUnresolved || visibleStyleIds.has(style)) && checkbox.checked,
      )
      .map(([style]) => style);
  }
  function savedSettingsStyles() {
    if (
      draftPublicStyles !== null &&
      saved?.publicStyles &&
      sameSoundtrackListening(draft, adopt(saved.library))
    )
      return saved.publicStyles.filter((style) => availableStyleSet.has(style));
    if (saved?.generation === 0) return defaultStyleIds;
    if (!draft.listening || draft.listening.mode === 'auto') return defaultStyleIds;
    if (draft.listening.mode === 'fusion') return ['fusion'];
    return publicSoundtrackStylesForLocalGenres(
      draft.listening.mode === 'mix' ? draft.listening.genres : [draft.listening.mode],
    ).filter((style) => availableStyleSet.has(style));
  }
  function renderSettingsStyleStatus(message = null) {
    if (!settingsStyleStatus) return;
    if (message) {
      localizedText(settingsStyleStatus, () => message);
      return;
    }
    const selected = selectedSettingsStyles();
    localizedText(settingsStyleStatus, () =>
      selected.length
        ? t('interface:soundtrack.stylesSelected', { count: selected.length })
        : t('interface:soundtrack.chooseAtLeastOneStyle'),
    );
  }
  async function playSettingsStyles() {
    // Preserve a checked saved style while its optional feed has not been requested yet.
    const selected = selectedSettingsStyles(true);
    if (!selected.length) {
      renderSettingsStyleStatus(t('interface:soundtrack.chooseAtLeastOneStyle'));
      return false;
    }
    const launchIntentGeneration = player.intentRevision?.() ?? 0;
    for (const [style, checkbox] of onlineStyleInputs) checkbox.checked = selected.includes(style);
    wakeAudio();
    const completed = await task(
      t('interface:loadingThePublicSoundtrackCatalogue'),
      async (signal) => {
        await loadSettingsLibrary();
        throwIfSoundtrackAborted(signal);
        const loaded = await loadOnlineCatalogue();
        throwIfSoundtrackAborted(signal);
        const available = selected.filter((style) => visibleStyleIds.has(style));
        const localGenres = localGenresForPublicStyles(available);
        const selection = publicSoundtrackSelection(loaded ?? { tracks: [] }, available, {
          recordingMode: Boolean(draft.listening?.recordingMode),
        });
        if (!selection.tracks.length && !localGenres.length)
          throw new Error(t('interface:soundtrack.chooseAtLeastOneStyle'));
        const retainedStyles = new Set([
          ...available,
          ...(saved?.publicStyles ?? []).filter((style) => !visibleStyleIds.has(style)),
        ]);
        const committed = await commitSettingsListening(
          localGenres,
          signal,
          PUBLIC_SOUNDTRACK_STYLE_IDS.filter((style) => retainedStyles.has(style)),
        );
        if (!committed.adopted || disposed) return;
        await stopAudition(false);
        throwIfSoundtrackAborted(signal);
        if ((player.intentRevision?.() ?? 0) !== launchIntentGeneration) return;
        if (selection.tracks.length)
          await player.playRemotePlaylist(selection.tracks, {
            order: onlineOrder.element.value,
            repeat: onlineRepeat.element.value,
            mixWithLibrary: selection.mixWithLibrary,
            allowLibraryFallback: false,
          });
        else await (musicSession ? musicSession.play() : player.play());
        await notifyPlayback();
        renderSettingsStyleStatus(
          selection.tracks.length
            ? t('interface:soundtrack.playingSelectedStyles', { count: selection.count })
            : t('interface:musicSourcesLocalPlayback'),
        );
      },
    );
    // task() renders from the last durable preference while it owns the UI. If
    // validation or the atomic save fails, restore the player's attempted
    // selection so a transient failure does not silently replace it with the
    // previous preference before they can retry.
    if (!completed && !disposed) {
      const attempted = new Set(selected);
      for (const [style, checkbox] of settingsStyleInputs) checkbox.checked = attempted.has(style);
      renderSettingsStyleStatus();
    }
    return completed;
  }
  const playOnlineResults = button(
    'online-play-all',
    localizedMessage('interface:playSelectedSongs'),
    () => {
      const matches = onlineMatches();
      if (matches.length)
        return controlMusic(
          () => player.playRemotePlaylist(onlinePlaybackWindow(matches), onlinePlaybackOptions()),
          true,
        );
    },
  );
  playOnlineResults.classList.add('soundtrack-primary-action');
  playOnlineResults.disabled = true;
  const reloadOnline = button('online-reload', localizedMessage('interface:refreshCatalogue'), () =>
    loadOnlineCatalogue(true),
  );
  const sourceURL = input('source-url', localizedMessage('interface:musicSourceURL'), {
    type: 'url',
    autocomplete: 'off',
    placeholder: 'https://example.com/music/',
  });
  const sourceList = node('div', 'source-list', null, { class: 'soundtrack-source-list' });
  const sourceStatus = node('p', 'source-status', null, {
    class: 'micro-note',
    role: 'status',
    'aria-live': 'polite',
  });
  const sourceAdd = button('source-add', localizedMessage('interface:musicSourceAdd'), async () => {
    try {
      const url = normalizeOnlineSoundtrackSourceURL(sourceURL.element.value);
      const current = sourceManager
        .snapshot()
        .sources.map(({ url, enabled }) => ({ url, enabled }));
      const existing = current.find((source) => source.url === url);
      if (existing) existing.enabled = true;
      else current.push({ url, enabled: true });
      if (await changeSources(current)) sourceURL.element.value = '';
    } catch (error) {
      showSourceError(error);
    }
  });
  const sourceDisclosure = advancedSection(
    'music-sources',
    localizedMessage('interface:musicSources'),
    localizedMessage('interface:musicSourcesDescription'),
    sourceList,
    row(sourceURL.field, sourceAdd),
    sourceStatus,
    node('p', null, localizedMessage('interface:musicSourcesPrivacy'), { class: 'micro-note' }),
  );
  const releaseSourceFocus = (event) => {
    if (sourceFocus && !renderingSources && event.target !== sourceFocus.node) sourceFocus = null;
  };
  listen(doc, 'focusin', releaseSourceFocus);
  listen(doc, 'pointerdown', releaseSourceFocus);
  listen(doc, 'keydown', releaseSourceFocus);
  const onlineArchive = section(
    t('interface:playThePublicSoundtrackArchive'),
    node(
      'p',
      null,
      localizedMessage('interface:searchEveryPublishedRecordingAndPlayItHereSongsStream'),
      { class: 'soundtrack-lede' },
    ),
    sourceDisclosure,
    row(onlineSearch.field, onlineCollection.field),
    onlineStyles,
    onlineMixLibraryChoice,
    row(onlineOrder.field, onlineRepeat.field),
    row(playOnlineResults, reloadOnline),
    onlineStatus,
    onlineResults,
    node(
      'p',
      null,
      localizedMessage('interface:archiveAvailabilityAndAPublishedLicenceDoNotMeanA'),
      { class: 'micro-note' },
    ),
  );
  onlineArchive.classList.add('soundtrack-online-card');
  const playButton = button('play', localizedMessage('interface:playMusic2'), () =>
    controlMusic(() => (musicSession ? musicSession.play() : player.play()), true),
  );
  const transport = section(
    localizedMessage('interface:nowPlaying'),
    now,
    nowSources,
    transportStatus,
    row(
      button('previous', localizedMessage('common:actions.previous'), () =>
        controlMusic(() => player.previous()),
      ),
      playButton,
      button('pause', localizedMessage('interface:pauseMusic'), () =>
        controlMusic(() => (musicSession ? musicSession.pause() : player.pause())),
      ),
      button('next', localizedMessage('common:actions.next'), () =>
        controlMusic(() => player.next()),
      ),
    ),
    seek.field,
    volume.field,
  );
  transport.classList.add('soundtrack-now-card');
  // Playback recovery owns its own caption: library/save feedback must not
  // replace a failure before the player resolves or dismisses it.
  let playbackFailure = null,
    observedFailure = null,
    retryingPlayback = false;
  const recoveryViews = [];
  function recoveryView(id, parent, returnTarget) {
    const root = node('section', id, null, {
      class: 'soundtrack-recovery',
      'aria-labelledby': `soundtrack-${id}-title`,
    });
    root.hidden = true;
    const title = node('h3', `${id}-title`, localizedMessage('interface:musicRecovery.title'));
    const detail = node('p', `${id}-detail`, null, { role: 'status', 'aria-live': 'polite' });
    const retry = button(
      `${id}-retry`,
      localizedMessage('interface:musicRecovery.retry'),
      async () => {
        if (disposed || retryingPlayback || !playbackFailure) return;
        retryingPlayback = true;
        renderRecovery();
        // controlMusic invokes play before awaiting so Retry retains browser activation.
        try {
          await controlMusic(() => (musicSession ? musicSession.play() : player.play()), true);
        } finally {
          retryingPlayback = false;
          if (!disposed) {
            update();
            renderRecovery();
          }
        }
      },
    );
    const quiet = button(
      `${id}-quiet`,
      localizedMessage('interface:musicRecovery.quiet'),
      async () => {
        await controlMusic(() => (musicSession ? musicSession.pause() : player.pause()));
        if (!disposed && !player.snapshot().desired) clearPlaybackFailure();
      },
    );
    const dismiss = button(
      `${id}-dismiss`,
      localizedMessage('interface:musicRecovery.dismiss'),
      () => clearPlaybackFailure(),
    );
    root.append(title, detail, row(retry, quiet, dismiss));
    parent.append(root);
    recoveryViews.push({ root, detail, retry, returnTarget });
  }
  function clearPlaybackFailure() {
    playbackFailure = null;
    renderRecovery();
  }
  function renderRecovery() {
    for (const view of recoveryViews) {
      // Capture before hiding: a native browser can immediately blur the button.
      const focused = doc.activeElement;
      const ownedFocus = view.root.contains(focused);
      view.root.hidden = !playbackFailure;
      const failure = playbackFailure;
      localizedText(view.detail, () =>
        failure
          ? t('interface:musicRecovery.detail', {
              error: message(failure.error),
            })
          : '',
      );
      // Keep Retry focused while pending; duplicate activation is guarded above.
      view.retry.setAttribute('aria-disabled', String(retryingPlayback));
      localizedText(view.retry, () =>
        t(retryingPlayback ? 'interface:musicRecovery.retrying' : 'interface:musicRecovery.retry'),
      );
      if (
        !playbackFailure &&
        ownedFocus &&
        !doc.hidden &&
        doc.hasFocus?.() !== false &&
        (doc.activeElement === focused || doc.activeElement === doc.body)
      ) {
        const target = view.returnTarget();
        if (target && !target.disabled && !target.closest?.('[hidden],[inert]'))
          target.focus({ preventScroll: true });
      }
    }
  }
  function updateRecovery(snapshot) {
    const previous = playbackFailure;
    const failure =
      snapshot.status === 'error'
        ? {
            error: snapshot.error || t('interface:thisTrackCouldNotBePlayed'),
            track: snapshot.track?.id,
          }
        : null;
    if (
      failure &&
      (!observedFailure ||
        failure.error !== observedFailure.error ||
        failure.track !== observedFailure.track)
    )
      playbackFailure = failure;
    observedFailure = failure;
    if (snapshot.playing && snapshot.status === 'playing') playbackFailure = null;
    if (playbackFailure !== previous) renderRecovery();
  }
  recoveryView('playback-recovery', transport, () => (dialog.open ? playButton : null));
  if (settingsRoot)
    recoveryView('settings-playback-recovery', settingsRoot, () =>
      dialog.open
        ? null
        : [...settingsRoot.querySelectorAll('button')].find(
            (control) =>
              !control.disabled &&
              !control.hidden &&
              !control.closest?.('[hidden],[inert]') &&
              (typeof control.getClientRects !== 'function' ||
                control.getClientRects().length > 0) &&
              !recoveryViews.some(({ root }) => root.contains(control)),
          ),
    );
  // Hosts without the catalogue still expose built-in and imported playlists.
  if (!catalogue) transport.append(selection.field, useSelection);
  let authoringMounted = false,
    authoringVisit = 0,
    authoringLoad = null,
    authoringModulePromise = null;
  let authoringView = {};
  let auditionLocalVolume = 1,
    auditionMaster = null,
    auditionFeedback = null;
  const moveEntry = (delta) =>
    attempt(() => {
      const at = Number(authoringView.entries.element.value);
      changePlaylist((item) => {
        if (!Number.isInteger(at) || at < 0 || at + delta < 0 || at + delta >= item.trackIds.length)
          throw new Error(t('interface:chooseAnEntryThatCanMoveInThatDirection'));
        [item.trackIds[at], item.trackIds[at + delta]] = [
          item.trackIds[at + delta],
          item.trackIds[at],
        ];
      });
      renderPlaylist(String(at + delta));
      dirtyState();
    });
  function mountAuthoringView(createView) {
    const actions = {
      importButton: () => importMP3Files(),
      reviewCollection: () => importPrivateCollection(),
      savePlayCollection: () => {
        const playlist = draft.playlists.find((item) => item.id === privateCollectionPlaylistId);
        if (!playlist) return;
        return usePlaylist(playlist.id, {
          start: true,
          onPlaybackResult: (playing) =>
            localizedText(authoringView.collectionSummary, () =>
              playing
                ? t('interface:soundtrack.privateCollectionSaved', { title: playlist.title })
                : savedPlaylistPlaybackHint(),
            ),
        });
      },
      downloadTrack: () =>
        task(t('interface:verifyingOriginalMp3ForDownload'), async (signal) => {
          const track = tracks().find(
            (item) => item.id === authoringView.tracksSelect.element.value,
          );
          if (
            track?.kind !== 'mp3' ||
            soundtrackRights(track, { catalogue: catalogue ?? undefined }).redistribute !==
              'allowed'
          )
            throw new Error(t('interface:thisRecordingIsAvailableForInGamePlaybackOnlyStandalone'));
          const blob =
            assets.find((asset) => asset.sha256 === track.asset.sha256)?.blob ??
            (await readAsset?.(track.asset.sha256, { signal, purpose: 'export' }));
          if (!blob)
            throw new Error(t('interface:theOriginalRecordingIsUnavailableRestoreItOrGoOnline'));
          const actual = await inspectMP3(blob, { signal });
          if (actual.sha256 !== track.asset.sha256 || actual.bytes !== track.asset.bytes)
            throw new Error(t('interface:theRecordingDiffersFromItsCatalogue'));
          throwIfSoundtrackAborted(signal);
          invalidateBackup();
          preparedBackup = {
            blob,
            recording: true,
            filename:
              track.fileName ??
              `${track.title.replace(/[^a-z0-9 -]/gi, '').trim() || 'soundtrack'}.mp3`,
            url: typeof download === 'function' ? null : URLImpl.createObjectURL(blob),
          };
          setStatus(t('interface:originalMp3VerifiedChooseDownloadPreparedMp3BelowToSave'));
        }),
      discoveryRecording: () =>
        task(t('interface:soundtrack.discoveryChecking'), async (signal) => {
          const track = tracks().find(
            (item) => item.id === authoringView.tracksSelect.element.value,
          );
          if (!canPrepareDiscoveryRecording(track, { catalogue: catalogue ?? undefined }))
            throw new Error(t('interface:soundtrack.discoveryHelp'));
          const blob =
            track?.kind === 'mp3' &&
            (assets.find((asset) => asset.sha256 === track.asset.sha256)?.blob ??
              (await readAsset?.(track.asset.sha256, { signal, purpose: 'export' })));
          const prepared = await prepareDiscoveryRecording(track, blob, {
            catalogue: catalogue ?? undefined,
            signal,
          });
          throwIfSoundtrackAborted(signal);
          if (disposed) return;
          invalidateBackup();
          preparedBackup = {
            ...prepared,
            recording: true,
            url: typeof download === 'function' ? null : URLImpl.createObjectURL(prepared.blob),
          };
          setStatus(t('interface:soundtrack.discoveryPrepared'));
        }),
      applyTrack: () =>
        attempt(() => {
          const id = authoringView.tracksSelect.element.value;
          edit((value) => {
            const track = value.tracks.find((item) => item.id === id);
            if (!track) throw new Error(t('interface:builtInTracksCannotBeEdited'));
            Object.assign(track, {
              title: authoringView.trackTitle.element.value,
              artist: authoringView.trackArtist.element.value,
              rights: {
                kind: authoringView.rightsKind.element.value,
                credit: authoringView.rightsCredit.element.value,
                license: authoringView.rightsLicense.element.value,
                source: authoringView.rightsSource.element.value,
              },
            });
            if (catalogue) {
              const genres = [
                ...new Set(
                  [
                    authoringView.trackGenre.element.value,
                    authoringView.trackFusion.element.value,
                  ].filter(Boolean),
                ),
              ];
              value.tags[id] = {
                genres,
                role: authoringView.trackRole.element.value,
                energy: Number(authoringView.trackEnergy.element.value),
                themes: [
                  ...new Set(
                    authoringView.trackThemes.element.value
                      .split(',')
                      .map((part) => part.trim())
                      .filter(Boolean),
                  ),
                ],
              };
            }
          });
          render();
          setStatus(t('interface:trackDetailsAddedToTheDraftSaveAllChangesTo'));
        }),
      deleteTrack: () =>
        attempt(() => {
          const id = authoringView.tracksSelect.element.value;
          edit((value) => {
            if (!value.tracks.some((item) => item.id === id))
              throw new Error(t('interface:builtInTracksAreRetained'));
            const references = value.playlists.filter((item) => item.trackIds.includes(id));
            if (references.length)
              throw new Error(
                t('gameplay:removeThisTrackFromItsPlaylistsFirst', {
                  value1: references.map((item) => contentText(item, 'title')).join(', '),
                }),
              );
            value.tracks = value.tracks.filter((item) => item.id !== id);
            if (value.tags) delete value.tags[id];
            if (value.bonusAlbums)
              value.bonusAlbums = value.bonusAlbums
                .map((album) => ({
                  ...album,
                  trackIds: album.trackIds.filter((trackId) => trackId !== id),
                }))
                .filter((album) => album.trackIds.length);
          });
          pruneAssets();
          render();
          setStatus(t('interface:trackRemovedFromTheDraftTheSavedLibraryIsUnchanged'));
        }),
      auditionButton: () => playback(() => startAudition()),
      stopAuditionButton: () => playback(() => stopAudition(true)),
      toggleAudition: () =>
        playback(async () => {
          if (!auditionURL || disposed || busy) return;
          const token = auditionToken;
          if (!authoringView.audition.paused) {
            auditionActivity?.clear();
            auditionActivity = null;
            authoringView.audition.pause();
            auditionMaster?.setLocal({ muted: true });
          } else {
            wakeAudio();
            if (disposed || token !== auditionToken || !auditionURL) return;
            const lease = auditionFeedback.begin({
              message: t('interface:resumingAudition'),
              stage: 'playing',
              isCurrent: () => !disposed && dialog.open && token === auditionToken,
            });
            auditionActivity = lease;
            try {
              auditionMaster?.setLocal({ muted: false });
              await authoringView.audition.play();
              lease.finish({ message: t('interface:auditionPlaying') });
            } catch (error) {
              lease.finish({ message: () => message(error), state: 'error' });
              if (token === auditionToken) throw error;
            }
          }
        }),
      createPlaylist: () =>
        attempt(() => {
          const id = makeId('playlist');
          edit((value) =>
            value.playlists.push({
              id,
              title: t('interface:newPlaylist'),
              trackIds: [authoringView.tracksSelect.element.value],
              order: 'ordered',
              repeat: 'all',
            }),
          );
          render({ playlistId: id });
          setStatus(t('interface:newPlaylistAddedToTheDraftEditItsTitleOrder'));
        }),
      clonePlaylist: () =>
        attempt(() => {
          const source = playlists().find(
            (item) => item.id === authoringView.playlistsSelect.element.value,
          );
          const id = makeId('playlist');
          edit((value) =>
            value.playlists.push({
              ...copy(source),
              id,
              title: t('gameplay:copy', { value1: contentText(source, 'title').slice(0, 113) }),
            }),
          );
          render({ playlistId: id });
          setStatus(t('interface:playlistClonedTheDraftCopyIsEditable'));
        }),
      applyPlaylist: () =>
        attempt(() => {
          changePlaylist((item) =>
            Object.assign(item, {
              title: authoringView.playlistTitle.element.value,
              order: authoringView.order.element.value,
              repeat: authoringView.repeat.element.value,
            }),
          );
          render();
          setStatus(t('interface:playlistDetailsAddedToTheDraftTheCurrentSongWill'));
        }),
      appendEntry: () =>
        attempt(() => {
          changePlaylist((item) => item.trackIds.push(authoringView.addTrack.element.value));
          renderPlaylist();
          dirtyState();
        }),
      up: () => moveEntry(-1),
      down: () => moveEntry(1),
      removeEntry: () =>
        attempt(() => {
          const at = Number(authoringView.entries.element.value);
          changePlaylist((item) => {
            if (item.trackIds.length === 1)
              throw new Error(t('interface:aPlaylistNeedsAtLeastOneTrackRemoveThePlaylist'));
            if (!Number.isInteger(at) || at < 0 || at >= item.trackIds.length)
              throw new Error(t('interface:selectAPlaylistEntry'));
            item.trackIds.splice(at, 1);
          });
          renderPlaylist();
          dirtyState();
        }),
      deletePlaylist: () =>
        attempt(() => {
          const id = authoringView.playlistsSelect.element.value;
          edit((value) => {
            if (!value.playlists.some((item) => item.id === id))
              throw new Error(t('interface:cloneBuiltInPlaylistsToEditThem'));
            if (
              value.selection.playlistId === id ||
              value.assignments.some((item) => item.playlistId === id)
            )
              throw new Error(
                t('interface:chooseAnotherPlaybackPlaylistAndRemoveAssignmentsBeforeDeletingThis'),
              );
            value.playlists = value.playlists.filter((item) => item.id !== id);
          });
          render();
          setStatus(t('interface:playlistRemovedFromTheDraft'));
        }),
      assign: () =>
        attempt(() => {
          const current = assignmentContext();
          edit((value) => {
            value.assignments = value.assignments.filter(
              (item) => item.scope !== current.scope || item.key !== current.key,
            );
            value.assignments.push({
              ...current,
              playlistId: authoringView.playlistsSelect.element.value,
            });
          });
          renderAssignments();
          dirtyState();
          setStatus(t('interface:assignmentAddedToTheDraftAutomaticPlaybackUsesMapCampaign'));
        }),
      unassign: () =>
        attempt(() => {
          const at = Number(authoringView.assignments.element.value);
          edit((value) => {
            if (!Number.isInteger(at) || at < 0 || at >= value.assignments.length)
              throw new Error(t('interface:selectAnAssignmentToRemove'));
            value.assignments.splice(at, 1);
          });
          renderAssignments();
          dirtyState();
        }),
      bundleImport: () =>
        task(t('interface:checkingSoundtrackBackupAndOriginalAudio'), async (signal) => {
          const source = authoringView.bundleInput.element.files?.[0];
          if (!source) throw new Error(t('interface:chooseARlsoundBackupFirst'));
          const prepared = await importSoundtrackBundle(source, {
            signal,
            probeMedia,
            catalogue: catalogue ?? undefined,
          });
          throwIfSoundtrackAborted(signal);
          invalidateBackup();
          draft = adopt(prepared.library);
          // A replacement backup carries its own legacy listening intent. The
          // device-only public-style sidecar is deliberately not part of .rlsound.
          draftPublicStyles = null;
          assets = [...prepared.assets];
          dirty = true;
          render();
          setStatus(() =>
            t('interface:soundtrack.backupVerified', {
              tracks: draft.tracks.length,
              playlists: draft.playlists.length,
              notice: recoveryNotice(draft),
            }),
          );
          authoringView.bundleInput.element.value = '';
        }),
      bundleExport: async () => {
        const complete = await task(
          t('interface:verifyingSoundtrackRecoveryDataAndPermittedOriginals'),
          async (signal) => {
            if (!saved) throw new Error(t('interface:loadTheSavedMusicLibraryFirst'));
            invalidateBackup();
            activity?.update({
              message: t('interface:verifyingAndPackingSoundtrackOriginals'),
              stage: 'exporting',
            });
            const completeAssets = await originalsFor(saved.library, saved.assets, signal);
            const blob = await exportSoundtrackBundle(saved.library, completeAssets, {
              signal,
              catalogue: catalogue ?? undefined,
            });
            throwIfSoundtrackAborted(signal);
            if (disposed) return;
            preparedBackup = {
              blob,
              filename: 'RevealLine-soundtrack.rlsound',
              generation: saved.generation,
              recoveryLibrary: saved.library,
              url: typeof download === 'function' ? null : URLImpl.createObjectURL(blob),
            };
            setStatus(() =>
              t('interface:soundtrack.backupPrepared', {
                notice: recoveryNotice(preparedBackup.recoveryLibrary),
              }),
            );
          },
        );
        if (complete && preparedBackup && dialog.open && !disposed)
          authoringView.bundleDownload.focus();
        return complete;
      },
      shareImport: () =>
        task(t('interface:checkingAndAddingTheSharedAlbum'), async (signal) => {
          const source = authoringView.bundleInput.element.files?.[0];
          if (!source) throw new Error(t('interface:chooseAnAlbumRlsoundFileFirst'));
          const incoming = await importSoundtrackBundle(source, {
            signal,
            probeMedia,
            catalogue: catalogue ?? undefined,
          });
          const merged = mergeSoundtrackShare(draft, assets, incoming);
          throwIfSoundtrackAborted(signal);
          invalidateBackup();
          draft = adopt(merged.library);
          assets = merged.assets;
          dirty = true;
          setStatus(t('interface:albumAddedToTheDraftYourSelectedMusicAndAssignments'));
        }),
      shareExport: () =>
        task(t('interface:preparingAShareableAlbum'), async (signal) => {
          const playlist = draft.playlists.find(
            (item) => item.id === authoringView.playlistsSelect.element.value,
          );
          const library = soundtrackPlaylistShare(draft, playlist, {
            catalogue: catalogue ?? undefined,
          });
          const completeAssets = await originalsFor(
            library,
            assets,
            signal,
            SOUNDTRACK_LIMITS.optionalBundleTargetBytes,
          );
          const blob = await exportSoundtrackBundle(library, completeAssets, {
            signal,
            catalogue: catalogue ?? undefined,
          });
          if (blob.size > SOUNDTRACK_LIMITS.optionalBundleTargetBytes)
            throw new Error(t('interface:thisAlbumExceeds64MibSplitItsPlaylistIntoSmaller'));
          throwIfSoundtrackAborted(signal);
          invalidateBackup();
          preparedBackup = {
            blob,
            filename: 'RevealLine-album.rlsound',
            generation: saved.generation,
            share: true,
            recoveryLibrary: library,
            url: typeof download === 'function' ? null : URLImpl.createObjectURL(blob),
          };
          setStatus(() =>
            t('interface:soundtrack.albumPrepared', {
              notice: recoveryNotice(preparedBackup.recoveryLibrary),
            }),
          );
        }),
      bundleDownload: (event) => {
        const prepared = preparedBackup;
        if (!prepared || busy || disposed || !dialog.open) {
          event?.preventDefault();
          return false;
        }
        if (typeof download === 'function') {
          event?.preventDefault();
          return task(
            t('interface:requestingThePreparedBackupFromTheDownloadAdapter'),
            async (signal) => {
              await download(prepared.blob, prepared.filename, { signal });
              if (!disposed && preparedBackup === prepared)
                setStatus(t('interface:downloadRequestHandedToTheHostConfirmTheDestinationThere'));
            },
          );
        }
        setStatus(t('interface:downloadRequestedConfirmItInYourBrowserIfNoFile'));
        // No async work, synthetic click or automatic navigation here. The visible
        // anchor's default action uses the already prepared, retained Blob URL.
        return true;
      },
      discardBackup: () => {
        if (busy || disposed) return;
        invalidateBackup();
        setStatus(t('interface:preparedCopyDiscardedSavedMusicIsUnchangedTheBrowserControls'));
      },
    };
    const bindingStart = bindings.length;
    try {
      authoringView = createView({
        node,
        input,
        button,
        options,
        row,
        section,
        advancedSection,
        genreNames,
        catalogue,
        download,
        actions,
      });
      auditionMaster = audioMaster
        ? bindAudioMasterMedia({
            audioMaster,
            element: authoringView.audition,
            volume: auditionLocalVolume,
            muted: true,
          })
        : null;
      auditionFeedback = createOperationStatus(authoringView.auditionStatus);
      authoringView.tracksSelect.element.onchange = () => renderTrack();
      authoringView.playlistsSelect.element.onchange = () => renderPlaylist();
      authoringView.scope.element.onchange = () => renderAssignments();
      authoringView.auditionSeek.element.onchange = () =>
        playback(() => {
          const value = Number(authoringView.auditionSeek.element.value),
            duration = authoringView.audition.duration;
          if (
            !auditionURL ||
            busy ||
            !Number.isFinite(duration) ||
            duration <= 0 ||
            !Number.isFinite(value)
          )
            return;
          authoringView.audition.currentTime = Math.max(0, Math.min(duration, value));
        });
      authoringView.auditionVolume.element.oninput = () => {
        const value = Number(authoringView.auditionVolume.element.value);
        if (auditionURL && !busy && Number.isFinite(value)) {
          const local = Math.max(0, Math.min(1, value));
          if (auditionMaster) {
            auditionLocalVolume = local;
            auditionMaster.setLocal({ volume: local });
          } else authoringView.audition.volume = local;
        }
      };
      if (auditionMaster)
        listen(authoringView.audition, 'play', () => {
          const active = !disposed && dialog.open && auditionURL !== null;
          auditionMaster.setLocal({ muted: !active });
          if (!active) authoringView.audition.pause();
        });
      for (const type of [
        'loadedmetadata',
        'durationchange',
        'timeupdate',
        'play',
        'pause',
        'volumechange',
      ])
        listen(authoringView.audition, type, updateAudition);
      listen(authoringView.audition, 'ended', () => {
        void playback(() => stopAudition(true));
      });
      listen(authoringView.audition, 'error', () => {
        if (!auditionURL) return;
        void playback(async () => {
          await stopAudition(true);
          throw new Error(t('interface:theAuditionCouldNotDecodeThisTrackRestoreOrReplace'));
        });
      });

      authoringMounted = true;
      originalSection.after(
        authoringView.tracksSection,
        authoringView.playlistSection,
        authoringView.assignmentSection,
        authoringView.transferSection,
      );
      const restoreRetryFocus = doc.activeElement === authoringRetry;
      render();
      authoringPlaceholder.remove();
      if (restoreRetryFocus && !doc.hidden && dialog.open) closeButton.focus();
    } catch (error) {
      authoringMounted = false;
      auditionMaster?.dispose();
      auditionMaster = null;
      auditionFeedback?.dispose();
      auditionFeedback = null;
      for (const unbind of bindings.splice(bindingStart)) unbind();
      for (const section of [
        authoringView.tracksSection,
        authoringView.playlistSection,
        authoringView.assignmentSection,
        authoringView.transferSection,
      ])
        section?.remove();
      authoringView = {};
      throw error;
    }
  }
  function retireAuthoringLoad() {
    authoringVisit++;
    authoringLoad?.controller.abort();
    authoringLoad = null;
  }
  function ensureAuthoringView() {
    if (authoringMounted || disposed || !dialog.open || doc.hidden)
      return Promise.resolve(authoringMounted);
    if (authoringLoad?.visit === authoringVisit) return authoringLoad.promise;
    const visit = authoringVisit,
      request = { visit, controller: new AbortController(), promise: null };
    const current = () =>
      !disposed &&
      dialog.open &&
      dialog.isConnected &&
      (doc.getElementById?.(dialog.id) ?? dialog) === dialog &&
      !doc.hidden &&
      authoringVisit === visit &&
      authoringLoad === request;
    authoringLoad = request;
    authoringRetry.hidden = true;
    localizedText(authoringStatus, localizedMessage('interface:loadingMusicLibrary'));
    request.promise = (async () => {
      try {
        if (!authoringModulePromise) {
          const loading = Promise.resolve().then(() => loadAuthoringView());
          authoringModulePromise = loading;
          void loading.catch(() => {
            if (authoringModulePromise === loading) authoringModulePromise = null;
          });
        }
        const module = await authoringModulePromise;
        if (!current()) return false;
        await publish(
          () => {
            if (!current()) return false;
            if (typeof module?.createSoundtrackAuthoringView !== 'function')
              throw new TypeError('Soundtrack authoring view is unavailable.');
            mountAuthoringView(module.createSoundtrackAuthoringView);
            return true;
          },
          { signal: request.controller.signal, eligible: current },
        );
        return authoringMounted;
      } catch (error) {
        if (current()) {
          localizedText(authoringStatus, () =>
            t('interface:soundtrack.refreshFailed', { error: message(error) }),
          );
          authoringRetry.hidden = false;
          try {
            onError(error);
          } catch {}
        }
        return false;
      } finally {
        if (authoringLoad === request) {
          authoringLoad = null;
          authoringRetry.disabled = false;
        }
      }
    })();
    return request.promise;
  }

  const albumList = node('div', 'album-list');
  const albumBrowse = button(
    'browse-albums',
    localizedMessage('interface:browseOptionalAlbums'),
    () =>
      albumTask(albumBrowse, t('interface:loadingAlbumDescriptions'), async (signal) => {
        const catalog = await fetchSoundtrackAlbumCatalog({ ...albumDownload, signal });
        throwIfSoundtrackAborted(signal);
        albumCatalog = catalog;
        renderAlbums();
        setStatus(
          catalog.albums.length
            ? localizedMessage('interface:soundtrack.optionalAlbums', {
                count: catalog.albums.length,
              })
            : localizedMessage(
                'interface:noOptionalAlbumsArePublishedForInstallationInThisEdition',
              ),
        );
      }),
  );
  const albumSection = advancedSection(
    'community',
    t('interface:communityDownloads'),
    t('interface:creatorAlbumsCreditsAndOptionalOfflineCopies'),
    node('p', null, localizedMessage('interface:browseAlbumsAndCreditsThenAddToDraftToDownload'), {
      class: 'micro-note',
    }),
    node('a', 'licensed-previews', localizedMessage('interface:openThePublicArchiveWebsite'), {
      href: 'https://mekhovov.github.io/revealline-soundtracks/',
      target: '_blank',
      rel: 'noopener noreferrer',
      class: 'button secondary',
    }),
    node(
      'p',
      'licensed-previews-info',
      catalogue?.tracks.some((track) => track.archiveId)
        ? t('interface:theArchiveWebsiteProvidesCreditsLicenceEvidenceAndMp3Downloads')
        : t('interface:theArchiveWebsiteProvidesCreditsLicenceEvidenceAndMp3Downloads2'),
      { class: 'micro-note' },
    ),
    albumBrowse,
    albumList,
  );
  const originalAlbums = node('div', 'original-albums');
  const originalSection = advancedSection(
    'offline',
    t('interface:offlineAlbumDownloads'),
    t('interface:installOrRemoveVerifiedRecordingsForOfflinePlay'),
    node(
      'p',
      'original-status',
      catalogue?.tracks.length
        ? localizedMessage('interface:soundtrack.recordingsAvailable', {
            count: catalogue.tracks.length,
          })
        : localizedMessage('interface:noOnlineRecordingsArePublishedInThisEditionImportMp3s'),
      { class: 'micro-note' },
    ),
    originalAlbums,
  );
  originalSection.hidden = !catalogue;
  const builtInAlbums = catalogue ? soundtrackAlbumPlaylists(draft) : [];
  const catalogueControls = [];
  const officialDownloads =
    globalThis.caches && globalThis.navigator?.locks ? createOfficialDownloads() : null;
  let officialPresent = new Set();
  let onlineOfficialPresent = new Set();
  async function refreshOnlineOfficialDownloads() {
    if (!officialDownloads || !onlineCatalogue?.tracks?.length) {
      onlineOfficialPresent = new Set();
      return;
    }
    const files = [
      ...new Map(
        onlineCatalogue.tracks.map((track) => [track.sha256, onlineTrackDownloadFile(track)]),
      ).values(),
    ];
    const report = await officialDownloads.inspect(files, {
      verify: false,
      signal: publicationLifetime.signal,
    });
    publicationLifetime.signal.throwIfAborted();
    const missing = new Set([
      ...report.missing.map((file) => file.sha256),
      ...report.corrupt.map((file) => file.sha256),
    ]);
    const next = new Set();
    for (const file of files) {
      if (!missing.has(file.sha256)) next.add(file.sha256);
    }
    onlineOfficialPresent = next;
  }
  async function refreshOfficialDownloads() {
    if (!officialDownloads) return;
    if (catalogue) {
      const ids = await localOfficialRecordingIds(catalogue, {
        signal: publicationLifetime.signal,
      });
      publicationLifetime.signal.throwIfAborted();
      officialPresent = new Set(
        catalogue.tracks.filter((track) => ids.includes(track.id)).map((track) => track.asset.sha256),
      );
      player?.setLocalRecordingIds?.(ids);
    }
    await refreshOnlineOfficialDownloads();
  }
  const volumes = soundtrackDownloadVolumes(catalogue, builtInAlbums);
  for (const volume of volumes) {
    const offlineTracks = volume.tracks.filter(
      (track) => soundtrackRights(track, { catalogue }).offlineCache === 'allowed',
    );
    const ids = new Set(offlineTracks.map((track) => track.id));
    const availability = node('p', `availability-${volume.id}`, '', { class: 'micro-note' });
    const select = volume.playlistId
      ? button(`select-${volume.id}`, localizedMessage('interface:saveUseAlbum'), () =>
          usePlaylist(volume.playlistId),
        )
      : null;
    const install = button(
      `download-${volume.id}`,
      localizedMessage('interface:downloadForOffline'),
      () =>
        task(t('interface:downloadingAndSavingRecordings'), async (signal) => {
          if (officialDownloads) {
            await withOptionalMusicDownload(signal, (downloadSignal) =>
              officialDownloads.download({
                edition: 'soundtracks',
                group: `music:${volume.playlistId || volume.id}`,
                files: offlineTracks.map((track) => ({ ...track.asset, path: track.path })),
                signal: downloadSignal,
                acquire: (file, options) =>
                  readAsset(file.sha256, { ...options, download: true, purpose: 'offline' }),
                onProgress: (report) =>
                  setStatus(
                    t('interface:recordingDownloadProgress', {
                      ready: bytes(report.readyBytes),
                      remaining: bytes(report.remainingBytes),
                    }),
                  ),
              }),
            );
            await refreshOfficialDownloads();
            refreshCatalogueControls();
            setStatus(t('interface:recordingsSavedOfflinePreferencesUnchanged'));
            return;
          }
          if (!readAsset) throw new Error(t('interface:recordingDownloadsAreUnavailable'));
          if (
            offlineTracks.reduce((sum, track) => sum + track.asset.bytes, 0) >
            SOUNDTRACK_LIMITS.optionalBundleTargetBytes
          )
            throw new Error(t('interface:thisVolumeExceedsThe64MibDownloadBudgetItsPublisher'));
          const additions = new Map(assets.map((asset) => [asset.sha256, asset]));
          const expected = new Map(assets.map((asset) => [asset.sha256, asset.blob.size]));
          for (const track of offlineTracks) expected.set(track.asset.sha256, track.asset.bytes);
          if (
            [...expected.values()].reduce((sum, size) => sum + size, 0) >
            SOUNDTRACK_LIMITS.managedBytes
          )
            throw new Error(t('interface:thisDownloadExceedsThe256MibAudioBudgetRemoveAn'));
          for (const track of offlineTracks) {
            if (!additions.has(track.asset.sha256))
              additions.set(track.asset.sha256, {
                sha256: track.asset.sha256,
                blob: await readAsset(track.asset.sha256, {
                  signal,
                  download: true,
                  purpose: 'offline',
                }),
              });
            throwIfSoundtrackAborted(signal);
          }
          const next = copy(draft);
          next.installedTrackIds = [...new Set([...next.installedTrackIds, ...ids])];
          // A recovery bundle omitted these recordings for redistribution only.
          // A separately permitted offline fetch now supplies actual owned bytes.
          next.referenceOnlyTrackIds = next.referenceOnlyTrackIds.filter((id) => !ids.has(id));
          const prepared = await prepareSoundtrackLibrary(next, [...additions.values()], {
            signal,
            probeMedia,
            catalogue: catalogue ?? undefined,
          });
          invalidateBackup();
          draft = prepared.library;
          assets = [...prepared.assets];
          dirty = true;
          setStatus(t('interface:volumeDownloadedAndCheckedSaveAllChangesToInstallIt'));
        }),
    );
    const remove = button(
      `offload-${volume.id}`,
      localizedMessage('interface:removeOfflineDownload'),
      () =>
        attempt(async () => {
          if (officialDownloads) {
            await officialDownloads.remove(
              'soundtracks',
              `music:${volume.playlistId || volume.id}`,
            );
            await refreshOfficialDownloads();
            refreshCatalogueControls();
            setStatus(t('interface:officialDownloadRemovedReferencedFilesKept'));
            return;
          }
          edit((value) => {
            value.installedTrackIds = value.installedTrackIds.filter((id) => !ids.has(id));
          });
          pruneAssets();
          render();
          setStatus(t('interface:offlineCopiesRemovedFromTheDraftPlaylistsAreRetainedSave'));
        }),
    );
    originalAlbums.append(
      section(
        volume.title,
        node(
          'p',
          null,
          localizedMessage('interface:soundtrack.trackSize', {
            count: volume.tracks.length,
            size: bytes(volume.tracks.reduce((sum, track) => sum + track.asset.bytes, 0)),
          }),
        ),
        availability,
        ...(select
          ? [
              node(
                'p',
                null,
                localizedMessage('interface:albumSelectionSavesYourDraftAndKeepsPausedMusicPaused'),
                { class: 'micro-note' },
              ),
            ]
          : []),
        row(...(select ? [select] : []), install, remove),
      ),
    );
    catalogueControls.push({ volume, offlineTracks, ids, availability, install, remove });
  }
  function refreshCatalogueControls() {
    const present = new Set([...assets.map((asset) => asset.sha256), ...officialPresent]);
    for (const { volume, offlineTracks, ids, availability, install, remove } of catalogueControls) {
      const local = volume.tracks.filter((track) => present.has(track.asset.sha256)).length;
      localizedText(availability, () => {
        const location = t(
          dirty
            ? 'interface:soundtrack.localAvailabilityDraft'
            : 'interface:soundtrack.localAvailability',
          { available: local, total: volume.tracks.length },
        );
        const state =
          local === volume.tracks.length
            ? t('interface:readyForOfflineListening')
            : draft.listening.installedOnly
              ? t('interface:installedOnlyIsOnOtherRecordingsStaySilentUntilDownloaded')
              : t('interface:downloadMissingRecordingsOrChoosePublicArchiveStream');
        const rights =
          offlineTracks.length !== volume.tracks.length
            ? ' ' + t('interface:someRecordingsDoNotAllowOfflineStorage')
            : '';
        return `${location} ${state}${rights}`;
      });
      install.disabled =
        busy ||
        !saved ||
        !readAsset ||
        !offlineTracks.length ||
        offlineTracks.every((track) => present.has(track.asset.sha256));
      remove.disabled =
        busy ||
        !saved ||
        (officialDownloads
          ? !offlineTracks.some((track) => officialPresent.has(track.asset.sha256))
          : !draft.installedTrackIds.some((id) => ids.has(id)));
    }
  }
  void refreshOfficialDownloads()
    .then(() => refreshCatalogueControls())
    .catch(() => {});
  originalAlbums.append(
    node('a', null, localizedMessage('interface:gameAndSoundtrackDownloads'), {
      href: new URL('../downloads.html', import.meta.url).href,
    }),
  );
  const authoringStatus = node('p', 'authoring-status', null, {
    role: 'status',
    'aria-live': 'polite',
  });
  const authoringRetry = button('authoring-retry', localizedMessage('interface:tryAgain2'), () =>
    ensureAuthoringView(),
  );
  authoringRetry.hidden = true;
  const authoringPlaceholder = node('section', 'authoring-placeholder', null, {
    class: 'soundtrack-section',
  });
  authoringPlaceholder.append(authoringStatus, authoringRetry);
  const columns = node('div', null, null, { class: 'soundtrack-columns' });
  columns.append(listeningSection, originalSection, authoringPlaceholder, albumSection);
  const operationRow = node('div', 'operation');
  operationRow.append(status, cancelButton);
  dialog.append(
    row(heading, closeButton),
    availability,
    operationRow,
    transport,
    quickListen,
    onlineArchive,
    masterControls,
    columns,
    node('div', null, null, { class: 'soundtrack-footer' }),
  );
  dialog.lastElementChild.append(stateLine, row(saveButton, undoButton, reloadButton));
  const style = doc.createElement('link');
  style.rel = 'stylesheet';
  style.href = new URL('./soundtrack-panel.css', import.meta.url).href;
  (doc.head || doc.body).append(style);
  doc.body.append(dialog);

  function tracks() {
    return soundtrackTracks(draft);
  }
  function matchesOnlineStyle(track, style) {
    return matchesPublicSoundtrackStyle(track, style);
  }
  function selectedOnlineStyles() {
    return new Set(
      [...onlineStyleInputs]
        .filter(([style, checkbox]) => visibleStyleIds.has(style) && checkbox.checked)
        .map(([style]) => style),
    );
  }
  function refreshAvailableStyles() {
    const next = new Set(defaultStyleIds);
    for (const style of publicSoundtrackStylesForLocalGenres(
      tracks()
        .flatMap((track) => [track.genre, ...(track.genres ?? [])])
        .filter(Boolean),
    ))
      if (availableStyleSet.has(style)) next.add(style);
    for (const style of availableStyleIds)
      if ((onlineCatalogue?.tracks ?? []).some((track) => matchesOnlineStyle(track, style)))
        next.add(style);
    visibleStyleIds.clear();
    for (const style of next) visibleStyleIds.add(style);
    for (const inputs of [onlineStyleInputs, settingsStyleInputs])
      for (const [style, checkbox] of inputs)
        checkbox.parentNode.hidden = !visibleStyleIds.has(style);
  }
  function showSourceError(error) {
    localizedText(sourceStatus, () =>
      t('interface:musicSourceSaveFailed', { error: message(error) }),
    );
  }
  function renderSources(snapshot = sourceManager.snapshot()) {
    if (disposed) return;
    const focused = doc.activeElement;
    const owner =
      focused === sourceAdd
        ? { role: 'add' }
        : focused === sourceURL.element
          ? { role: 'url' }
          : sourceControlOwners.get(focused);
    if (owner) sourceFocus = { ...owner, node: focused };
    else if (
      sourceFocus &&
      focused !== sourceFocus.node &&
      focused !== doc.body &&
      focused !== null
    )
      sourceFocus = null;
    const controls = new Map();
    const rememberControl = (element, source, index, role) => {
      sourceControlOwners.set(element, { url: source.url, index, role });
      controls.set(`${role}:${source.url}`, element);
    };
    renderingSources = true;
    sourceAdd.disabled = sourceSaving || !sourcePreferences;
    sourceURL.element.disabled = sourceSaving;
    sourceList.replaceChildren(
      ...snapshot.sources.map((source, index) => {
        const enabled = node('input', `source-enabled-${index}`, null, { type: 'checkbox' });
        rememberControl(enabled, source, index, 'enabled');
        enabled.checked = source.enabled;
        enabled.disabled = sourceSaving || !sourcePreferences;
        const label = node('label', null, null, { class: 'soundtrack-source-choice' });
        label.append(
          enabled,
          node(
            'span',
            null,
            source.isMain ? localizedMessage('interface:musicSourceMain') : source.url,
          ),
        );
        enabled.onchange = () =>
          changeSources(
            snapshot.sources.map((entry) => ({
              url: entry.url,
              enabled: entry.url === source.url ? enabled.checked : entry.enabled,
            })),
          );
        const status = node('small', null, null, { class: 'soundtrack-source-state' });
        localizedText(status, () =>
          !source.enabled
            ? t('interface:musicSourceDisabled')
            : source.status === 'loading'
              ? t('interface:loadingThePublicSoundtrackCatalogue')
              : source.status === 'error'
                ? t('interface:musicSourceLoadFailed', { error: message(source.error) })
                : source.status === 'ready'
                  ? t('interface:musicSourceReady', { total: source.trackCount })
                  : t('interface:musicSourceWaiting'),
        );
        const item = node('div', null, null, { class: 'soundtrack-source-row' });
        item.append(label, status);
        if (
          officialDownloads &&
          source.enabled &&
          source.status === 'ready' &&
          source.trackCount > 0
        ) {
          const sourceTracks = (onlineCatalogue?.tracks ?? []).filter((track) =>
            track.sourceURLs.includes(source.url),
          );
          const allDownloaded =
            sourceTracks.length > 0 &&
            sourceTracks.every(
              (track) => officialPresent.has(track.sha256) || onlineOfficialPresent.has(track.sha256),
            );
          const anyDownloaded = sourceTracks.some(
            (track) => officialPresent.has(track.sha256) || onlineOfficialPresent.has(track.sha256),
          );
          const downloadSourceBtn = button(
            `source-download-${index}`,
            localizedMessage(
              allDownloaded ? 'interface:readyForOfflineListening' : 'interface:downloadForOffline',
            ),
            () =>
              task(t('interface:downloadingAndSavingRecordings'), async (signal) => {
                await withOptionalMusicDownload(signal, (downloadSignal) =>
                  downloadOnlineSource({
                    store: officialDownloads,
                    sourceURL: source.url,
                    tracks: sourceTracks,
                    rawCatalogue: sourceManager.rawCatalogue?.(source.url) ?? null,
                    soundtrackSource:
                      catalogue && readAsset
                        ? {
                            catalogue,
                            readAsset: (hash, opts) =>
                              readAsset(hash, { ...opts, purpose: 'offline' }),
                          }
                        : null,
                    fetch: onlineCatalogueDownload.fetch,
                    signal: downloadSignal,
                    onProgress: (report) =>
                      setStatus(
                        t('interface:recordingDownloadProgress', {
                          ready: bytes(report.readyBytes),
                          remaining: bytes(report.remainingBytes),
                        }),
                      ),
                  }),
                );
                await refreshOfficialDownloads();
                renderSources();
                renderOnlineCatalogue();
                setStatus(t('interface:recordingsSavedOfflinePreferencesUnchanged'));
              }),
          );
          downloadSourceBtn.disabled =
            busy || sourceSaving || allDownloaded || !sourceTracks.length;
          rememberControl(downloadSourceBtn, source, index, 'download');
          const removeOfflineBtn = button(
            `source-remove-offline-${index}`,
            localizedMessage('interface:removeOfflineDownload'),
            () =>
              attempt(async () => {
                await removeOnlineSourceDownload({
                  store: officialDownloads,
                  sourceURL: source.url,
                });
                await refreshOfficialDownloads();
                renderSources();
                renderOnlineCatalogue();
                setStatus(t('interface:officialDownloadRemovedReferencedFilesKept'));
              }),
          );
          removeOfflineBtn.disabled = busy || sourceSaving || !anyDownloaded;
          rememberControl(removeOfflineBtn, source, index, 'remove-offline');
          item.append(downloadSourceBtn, removeOfflineBtn);
        }
        if (!source.isMain) {
          const remove = button(
            `source-remove-${index}`,
            localizedMessage('interface:musicSourceRemove'),
            () =>
              changeSources(
                snapshot.sources
                  .filter((entry) => entry.url !== source.url)
                  .map(({ url, enabled }) => ({ url, enabled })),
              ),
          );
          remove.disabled = sourceSaving || !sourcePreferences;
          rememberControl(remove, source, index, 'remove');
          item.append(remove);
        }
        return item;
      }),
    );
    renderingSources = false;
    if (sourceFocus && !sourceSaving && sourcePreferences && dialog.open && !doc.hidden) {
      const adjacent =
        snapshot.sources[sourceFocus.index] ?? snapshot.sources[sourceFocus.index - 1];
      const target =
        sourceFocus.role === 'add'
          ? sourceAdd
          : sourceFocus.role === 'url'
            ? sourceURL.element
            : (controls.get(`${sourceFocus.role}:${sourceFocus.url}`) ??
              (adjacent && controls.get(`enabled:${adjacent.url}`)) ??
              sourceAdd);
      sourceFocus = null;
      if (target?.isConnected && !target.disabled && doc.activeElement !== target) target.focus();
    }
  }
  function receiveSources(snapshot) {
    if (disposed) return;
    const enabled = snapshot.sources.filter((source) => source.enabled);
    if (
      snapshot.tracks.length ||
      !enabled.length ||
      enabled.some((source) => source.status === 'ready')
    )
      onlineCatalogue = {
        tracks: snapshot.tracks,
        limited: snapshot.limited,
        conflicts: snapshot.conflicts,
        unavailable: enabled
          .filter((source) => source.status === 'error')
          .map((source) => ({ id: source.url, error: source.error })),
      };
    else onlineCatalogue = null;
    options(onlineCollection.element, [
      ['', t('interface:allCollections')],
      ...[...new Set(snapshot.tracks.flatMap((track) => track.collections ?? [track.collection]))]
        .sort((a, b) => a.localeCompare(b))
        .map((collection) => [collection, collection]),
    ]);
    refreshAvailableStyles();
    renderSources(snapshot);
    renderOnlineCatalogue();
    renderSettingsStyleStatus();
    void refreshOnlineOfficialDownloads()
      .then(() => {
        if (!disposed) {
          renderSources();
          renderOnlineCatalogue();
        }
      })
      .catch(() => {});
  }
  function loadSourcePreferences(force = false) {
    if (sourcePreferences && !force) return Promise.resolve(sourcePreferences);
    if (sourcePreferencesPromise) return sourcePreferencesPromise;
    sourcePreferencesPromise = (async () => {
      try {
        const value = sourceStore
          ? await sourceStore.read()
          : {
              generation: 0,
              sources: sourceManager
                .snapshot()
                .sources.map(({ url, enabled }) => ({ url, enabled })),
            };
        return await publish(() => {
          if (disposed) return null;
          sourcePreferences = value;
          sourceManager.setSources(value.sources);
          if (!onlineCatalogueDownload.preparation) renderSources();
          return value;
        });
      } catch (error) {
        if (!disposed) showSourceError(error);
        return null;
      } finally {
        sourcePreferencesPromise = null;
      }
    })();
    return sourcePreferencesPromise;
  }
  async function changeSources(sources) {
    if (sourceSaving || disposed) return false;
    sourceSaving = true;
    let ownsSave = true;
    renderSources();
    try {
      const next = resolveOnlineSoundtrackSources(sources);
      const previous = await loadSourcePreferences();
      if (!previous || !sourceStore) throw new Error(t('interface:musicSourceStorageUnavailable'));
      const committed = await sourceStore.commit(next, { expectedGeneration: previous.generation });
      if (disposed) return false;
      await publish(() => {
        sourcePreferences = committed;
        sourceManager.setSources(committed.sources);
        localizedText(sourceStatus, () => t('interface:musicSourcesSaved'));
        sourceSaving = false;
        ownsSave = false;
        renderSources();
      });
      if (disposed) return false;
      await loadOnlineCatalogue(true);
      return true;
    } catch (error) {
      if (!disposed) showSourceError(error);
      return false;
    } finally {
      if (ownsSave) sourceSaving = false;
      if (!disposed) renderSources();
    }
  }
  function onlineMatches() {
    const query = onlineSearch.element.value.trim().toLowerCase(),
      collection = onlineCollection.element.value,
      styles = selectedOnlineStyles();
    return (onlineCatalogue?.tracks ?? []).filter((track) => {
      const searchable = [
        track.title,
        track.artist,
        ...(track.sourceCredits ?? []).flatMap((credit) => [
          credit.title,
          credit.artist,
          credit.credit,
        ]),
        ...(track.collections ?? [track.collection]),
        track.fileName,
        ...track.tags,
      ]
        .join(' ')
        .toLowerCase();
      return (
        (!draft.listening?.recordingMode || onlineSoundtrackRecordingAllowed(track)) &&
        (!query || searchable.includes(query)) &&
        (!collection || (track.collections ?? [track.collection]).includes(collection)) &&
        [...styles].some((style) => matchesOnlineStyle(track, style))
      );
    });
  }
  function renderOnlineCatalogue() {
    const matches = onlineMatches(),
      excluded = draft.listening?.recordingMode
        ? (onlineCatalogue?.tracks ?? []).filter(
            (track) => !onlineSoundtrackRecordingAllowed(track),
          ).length
        : 0;
    playOnlineResults.disabled = !matches.length;
    onlineResults.replaceChildren(
      ...matches.map((track) => {
        const play = button(
          `online-play-${track.sha256}`,
          localizedMessage('common:actions.playback'),
          () => {
            return controlMusic(
              () =>
                player.playRemotePlaylist(
                  onlinePlaybackWindow(matches, track.id),
                  onlinePlaybackOptions(track.id),
                ),
              true,
            );
          },
        );
        localizedAttribute(play, 'aria-label', () =>
          t('interface:soundtrack.playRecording', {
            title: track.title,
            artist: track.artist,
          }),
        );
        const details = node('div', null, null, { class: 'soundtrack-online-details' });
        details.append(
          node('strong', null, track.title),
          node('span', null, track.artist),
          node(
            'small',
            null,
            `${(track.collections ?? [track.collection]).join(' · ')} · ${track.tags.join(' · ')}`,
          ),
        );
        if (track.rights?.kind === 'unknown')
          details.append(
            node('small', null, localizedMessage('interface:musicSourceUnknownLicense')),
          );
        if (track.sourceCredits?.length > 1) {
          const provenance = node('div');
          sourceLinks(provenance, track);
          details.append(provenance);
        }
        const source = node('a', null, localizedMessage('interface:source'), {
          href: track.websites[0].url,
          target: '_blank',
          rel: 'noopener noreferrer',
          class: 'soundtrack-online-source',
        });
        const install =
          track.delivery?.type === 'external-url' && onlineSoundtrackOfflineAllowed(track)
            ? button(
                `online-install-${track.sha256}`,
                localizedMessage('interface:downloadForOffline'),
                () => installOnlineRecording(track),
              )
            : officialDownloads
              ? (() => {
                  const downloaded =
                    officialPresent.has(track.sha256) || onlineOfficialPresent.has(track.sha256);
                  const btn = button(
                    `online-offline-${track.sha256}`,
                    localizedMessage(
                      downloaded
                        ? 'interface:readyForOfflineListening'
                        : 'interface:downloadForOffline',
                    ),
                    () =>
                      task(t('interface:downloadingAndSavingRecordings'), async (signal) => {
                        await withOptionalMusicDownload(signal, (downloadSignal) =>
                          downloadOnlineSource({
                            store: officialDownloads,
                            sourceURL: track.sourceURLs[0],
                            group: `online-track:${track.sha256}`,
                            tracks: [track],
                            rawCatalogue: sourceManager.rawCatalogue?.(track.sourceURLs[0]) ?? null,
                            soundtrackSource:
                              catalogue && readAsset
                                ? {
                                    catalogue,
                                    readAsset: (hash, opts) =>
                                      readAsset(hash, { ...opts, purpose: 'offline' }),
                                  }
                                : null,
                            fetch: onlineCatalogueDownload.fetch,
                            signal: downloadSignal,
                          }),
                        );
                        await refreshOfficialDownloads();
                        renderSources();
                        renderOnlineCatalogue();
                        setStatus(t('interface:recordingsSavedOfflinePreferencesUnchanged'));
                      }),
                  );
                  btn.disabled = busy || downloaded;
                  return btn;
                })()
              : null;
        const item = node('article', null, null, { class: 'soundtrack-online-track' });
        item.append(play, details, source, ...(install ? [install] : []));
        return item;
      }),
    );
    if (onlineCatalogue)
      localizedText(onlineStatus, () => {
        const shown = t('interface:soundtrack.publishedShown', {
          count: matches.length,
          total: onlineCatalogue.tracks.length,
        });
        const recording = excluded
            ? ' ' + t('interface:soundtrack.recordingModeExcluded', { count: excluded })
            : '',
          unavailable = onlineCatalogue.unavailable?.length
            ? ' ' +
              t('interface:soundtrack.publicPartial', {
                archives: onlineCatalogue.unavailable
                  .map(
                    ({ id, error }) =>
                      `${id === 'archive-directory' ? t('interface:soundtrack.archiveDirectory') : id}: ${message(error)}`,
                  )
                  .join('; '),
              })
            : '',
          limited =
            matches.length > SOUNDTRACK_LIMITS.onlineTracks
              ? ' ' +
                t('interface:soundtrack.queueLimited', {
                  limit: SOUNDTRACK_LIMITS.onlineTracks,
                  count: matches.length,
                })
              : '';
        const sourceLimit = onlineCatalogue.limited
          ? ' ' + t('interface:musicSourceResultLimit', { limit: SOUNDTRACK_LIMITS.onlineTracks })
          : '';
        const conflicts = onlineCatalogue.conflicts
          ? ' ' + t('interface:musicSourceIdentityConflicts', { total: onlineCatalogue.conflicts })
          : '';
        return `${shown}${recording}${unavailable}${limited}${sourceLimit}${conflicts} ${t('interface:soundtrack.publicPlaybackHint')}`;
      });
  }
  async function installOnlineRecording(track) {
    return task(t('interface:verifyingTheAudioOriginal'), async (signal) => {
      if (!saved) throw new Error(t('interface:loadTheLocalLibraryBeforeImporting'));
      if (assets.some((asset) => asset.sha256 === track.sha256)) {
        setStatus(
          saved.assets.some((asset) => asset.sha256 === track.sha256)
            ? localizedMessage('interface:recordingsSavedOfflinePreferencesUnchanged')
            : localizedMessage('interface:soundtrack.filesImported', { count: 1 }),
        );
        return;
      }
      if (draft.tracks.length + BUILTIN_SOUNDTRACK_TRACKS.length >= SOUNDTRACK_LIMITS.tracks)
        throw new Error(t('interface:thisBatchWouldExceedThe128TrackLibraryLimitIncluding'));
      const blob = await fetchVerifiedOnlineSoundtrack(track, {
        ...onlineCatalogueDownload,
        signal,
      });
      const imported = await prepareMP3Import(
        blob,
        {
          id: makeId('track'),
          fileName: track.fileName,
          title: track.title,
          artist: track.artist,
          rights: {
            kind: track.rights.kind,
            credit: track.rights.credit,
            license: track.rights.license,
            source: track.rights.source,
          },
        },
        { signal, probeMedia, catalogue: catalogue ?? undefined },
      );
      // Source membership or rights can change while media decoding is pending.
      if (!onlineSoundtrackOfflineAllowed(track))
        throw new Error(t('interface:recordingDownloadsAreUnavailable'));
      const next = copy(draft);
      next.tracks.push(imported.track);
      const nextAssets = [...assets, { sha256: imported.track.asset.sha256, blob: imported.blob }];
      if (
        nextAssets.reduce((total, asset) => total + asset.blob.size, 0) >
        SOUNDTRACK_LIMITS.managedBytes
      )
        throw new Error(t('interface:thisDraftExceedsThe256MibAudioBudgetImportFewer'));
      draft = resolveSoundtrackLibrary(next);
      assets = nextAssets;
      dirty = true;
      invalidateBackup();
      render({ trackId: imported.track.id });
      setStatus(localizedMessage('interface:soundtrack.filesImported', { count: 1 }));
    });
  }
  async function loadOnlineCatalogue(force = false) {
    if (disposed) return null;
    if (onlineCatalogue && !force) return onlineCatalogue;
    if (onlineCataloguePromise && !force) return onlineCataloguePromise;
    onlineCatalogueController?.abort();
    const generation = ++onlineCatalogueGeneration,
      current = new AbortController();
    onlineCatalogueController = current;
    reloadOnline.disabled = true;
    localizedText(onlineStatus, () => t('interface:loadingThePublicSoundtrackCatalogue'));
    let pending;
    pending = (async () => {
      try {
        if (!(await loadSourcePreferences(force))) return null;
        throwIfSoundtrackAborted(current.signal);
        const snapshot = await sourceManager.refresh({ signal: current.signal });
        if (disposed || generation !== onlineCatalogueGeneration) return null;
        // Admitted source publication already updated the subscribed view. Do
        // not rebuild the same catalogue again after an asynchronous boundary.
        if (!onlineCatalogueDownload.preparation) receiveSources(snapshot);
        if (!onlineCatalogue) {
          const error = snapshot.sources.find((source) => source.enabled && source.error)?.error;
          throw new Error(error || t('interface:thePublicSoundtrackCatalogueIsUnavailable'));
        }
        return onlineCatalogue;
      } catch (error) {
        if (error?.name !== 'AbortError' && !disposed && generation === onlineCatalogueGeneration) {
          localizedText(onlineStatus, () =>
            t('interface:soundtrack.publicUnavailable', { error: message(error) }),
          );
          onlineResults.replaceChildren();
          playOnlineResults.disabled = true;
          renderSettingsStyleStatus(
            t('interface:soundtrack.publicUnavailable', { error: message(error) }),
          );
        }
        return null;
      } finally {
        if (onlineCatalogueController === current) onlineCatalogueController = null;
        if (onlineCataloguePromise === pending) onlineCataloguePromise = null;
        if (!disposed && onlineCatalogueController === null) reloadOnline.disabled = false;
      }
    })();
    onlineCataloguePromise = pending;
    return pending;
  }
  function renderAlbums() {
    if (!albumCatalog) return;
    albumControls.clear();
    albumList.replaceChildren(
      ...albumCatalog.albums.map((album) => {
        const add = button(`album-add-${album.id}`, localizedMessage('interface:addToDraft'), () =>
          albumTask(
            add,
            localizedMessage('interface:soundtrack.downloadingAlbum', { album: album.title }),
            async (signal) => {
              // Applied draft edits and its generation are captured before download.
              const currentDraft = draft,
                currentAssets = [...assets],
                generation = saved.generation;
              const imported = await fetchSoundtrackAlbum(album, {
                ...albumDownload,
                signal,
                probeMedia,
                catalogue: catalogue ?? undefined,
              });
              throwIfSoundtrackAborted(signal);
              const restoring = albumState(album).known;
              const merged = restoring
                ? restoreSoundtrackAlbum(currentDraft, currentAssets, imported, album)
                : mergeSoundtrackAlbum(currentDraft, currentAssets, imported, album);
              const prepared = await prepareSoundtrackLibrary(merged.library, merged.assets, {
                signal,
                probeMedia,
                catalogue: catalogue ?? undefined,
              });
              throwIfSoundtrackAborted(signal);
              if (
                disposed ||
                !dialog.open ||
                saved.generation !== generation ||
                draft !== currentDraft
              )
                throw new Error(t('interface:theMusicDraftChangedWhileCheckingThisAlbumReviewIt'));
              invalidateBackup();
              draft = prepared.library;
              assets = [...prepared.assets];
              dirty = true;
              setStatus(
                restoring
                  ? localizedMessage('interface:soundtrack.albumRestored', {
                      album: album.title,
                    })
                  : localizedMessage('interface:soundtrack.albumVerified', {
                      album: album.title,
                      tracks: merged.addedTracks,
                      playlists: merged.addedPlaylists,
                    }),
              );
            },
            () => saveButton,
          ),
        );
        const remove = button(
          `album-offload-${album.id}`,
          localizedMessage('interface:removeOfflineDownload'),
          () =>
            albumTask(
              remove,
              localizedMessage('interface:soundtrack.removingAlbum', { album: album.title }),
              async (signal) => {
                const removed = offloadSoundtrackAlbum(draft, assets, album);
                const prepared = await prepareSoundtrackLibrary(removed.library, removed.assets, {
                  signal,
                  probeMedia,
                  catalogue: catalogue ?? undefined,
                });
                throwIfSoundtrackAborted(signal);
                invalidateBackup();
                draft = prepared.library;
                assets = [...prepared.assets];
                dirty = true;
                setStatus(() =>
                  t('interface:soundtrack.albumRemovedFromDraft', {
                    album: album.title,
                    size: bytes(removed.removedBytes),
                    retained: removed.retainedSharedBytes
                      ? ' ' +
                        t('interface:soundtrack.sharedAudioRetained', {
                          size: bytes(removed.retainedSharedBytes),
                        })
                      : '',
                  }),
                );
              },
              () => saveButton,
            ),
        );
        const availability = node('p', `album-status-${album.id}`, '', { class: 'micro-note' });
        albumControls.set(album.id, { album, add, remove, availability });
        const list = node('ol');
        for (const track of album.library.tracks)
          list.append(
            node(
              'li',
              null,
              `${track.title} · ${track.artist} · ${seconds(track.asset.durationSeconds)}`,
            ),
          );
        const source = node('a', null, localizedMessage('interface:creatorAndLicenseSource'), {
          href: album.source,
          target: '_blank',
          rel: 'noopener noreferrer',
        });
        return section(
          album.title,
          node(
            'p',
            null,
            localizedMessage('interface:soundtrack.albumSummary', {
              genre: album.genre,
              count: album.library.tracks.length,
              size: bytes(album.bytes),
            }),
          ),
          node('p', null, album.description),
          node('p', null, album.credit),
          source,
          list,
          availability,
          row(add, remove),
        );
      }),
    );
    refreshAlbumControls();
  }
  function albumState(album) {
    const pin = draft.bonusAlbums?.find((item) => item.id === album.id);
    const retained = album.library.tracks.flatMap((declared) =>
      draft.tracks.filter(
        (track) => track.id === declared.id && track.asset.sha256 === declared.asset.sha256,
      ),
    );
    const known = !!pin || retained.length === album.library.tracks.length;
    const localCount = retained.filter((track) =>
      assets.some((asset) => asset.sha256 === track.asset.sha256),
    ).length;
    return {
      known,
      localCount,
      retainedCount: retained.length,
      downloaded: known && localCount === retained.length,
      // A partial creator-share import restores its track as ordinary local ownership.
      // A false pin covering only the missing siblings must not hide that restored audio.
      offloaded:
        pin?.downloaded === false && retained.every((track) => pin.trackIds.includes(track.id)),
    };
  }
  function refreshAlbumControls() {
    for (const { album, add, remove, availability } of albumControls.values()) {
      const state = albumState(album);
      localizedText(add, () =>
        state.known ? t('interface:downloadAgain') : t('interface:addToDraft'),
      );
      add.disabled = busy || !saved;
      remove.disabled = busy || !saved || !state.known || state.offloaded;
      localizedText(availability, () =>
        !state.known
          ? t('interface:notAddedToThisLibrary')
          : state.offloaded
            ? `${t(
                dirty
                  ? 'interface:soundtrack.offlineAlbumRemovedDraft'
                  : 'interface:soundtrack.offlineAlbumRemoved',
              )}${state.localCount ? ' ' + t('interface:sharedAudioRequiredByOtherInstalledTracksIsStillAvailable') : ''}`
            : state.downloaded
              ? t(
                  dirty
                    ? 'interface:soundtrack.audioOfflineDraft'
                    : 'interface:soundtrack.audioOffline',
                )
              : state.localCount
                ? t(
                    dirty
                      ? 'interface:soundtrack.partialOfflineDraft'
                      : 'interface:soundtrack.partialOffline',
                    { available: state.localCount, total: state.retainedCount },
                  )
                : t('interface:localAudioIsUnavailableChooseDownloadAgainToRestoreThis'),
      );
    }
  }
  async function albumTask(opener, label, work, destination = () => opener) {
    if (busy || !saved || disposed || !dialog.open) return false;
    const token = ++albumGeneration,
      focused = doc.activeElement === opener;
    let moved = false;
    const followFocus = (event) => {
      if (![opener, cancelButton, doc.body].includes(event.target)) moved = true;
    };
    // Preserve unapplied editor values too: task's full render normally refreshes them.
    const controls = [
      authoringView.tracksSelect,
      authoringView.trackTitle,
      authoringView.trackArtist,
      authoringView.rightsKind,
      authoringView.rightsCredit,
      authoringView.rightsLicense,
      authoringView.rightsSource,
      authoringView.trackGenre,
      authoringView.trackFusion,
      authoringView.trackRole,
      authoringView.trackEnergy,
      authoringView.trackThemes,
      authoringView.collectionTitle,
      authoringView.collectionGenre,
      listeningMode,
      installedOnly,
      recordingMode,
      ...mixGenres,
      authoringView.playlistsSelect,
      authoringView.playlistTitle,
      authoringView.order,
      authoringView.repeat,
      authoringView.entries,
      authoringView.addTrack,
      authoringView.scope,
      authoringView.assignments,
      selection,
    ];
    albumEditors = controls
      .filter(Boolean)
      .map(({ element }) => [element, element.value, element.checked]);
    doc.addEventListener('focusin', followFocus);
    let complete = false;
    try {
      complete = await task(label, work);
      return complete;
    } finally {
      doc.removeEventListener('focusin', followFocus);
      albumEditors = null;
      if (
        !disposed &&
        dialog.open &&
        albumGeneration === token &&
        focused &&
        !moved &&
        [opener, cancelButton, doc.body].includes(doc.activeElement)
      ) {
        const target = complete ? destination() : opener;
        if (target?.isConnected && !target.disabled) target.focus();
      }
    }
  }
  function playlists() {
    return soundtrackPlaylists(draft);
  }
  function report(error) {
    setStatus(() =>
      error?.name === 'AbortError'
        ? t('interface:operationCancelledTheSavedLibraryWasNotChangedByThis')
        : message(error),
    );
    if (error?.name !== 'AbortError') {
      try {
        onError(error);
      } catch {}
    }
  }
  function attempt(work) {
    if (busy || !saved || disposed) return;
    try {
      return work();
    } catch (error) {
      report(error);
    }
  }
  function edit(work) {
    const value = copy(draft);
    work(value);
    draft = resolveSoundtrackLibrary(value);
    invalidateBackup();
    dirty = true;
  }
  function changePlaylist(work) {
    edit((value) => {
      const item = value.playlists.find(
        (entry) => entry.id === authoringView.playlistsSelect.element.value,
      );
      if (!item) throw new Error(t('interface:cloneThisBuiltInPlaylistBeforeEditingIt'));
      work(item);
    });
  }
  function pruneAssets() {
    const needed = new Set(soundtrackStoredTracks(draft).map((track) => track.asset.sha256));
    assets = assets.filter((asset) => needed.has(asset.sha256));
  }
  async function originalsFor(library, available, signal, limit = SOUNDTRACK_LIMITS.bundleBytes) {
    const { requiredTracks: tracks } = soundtrackPortableRecoveryPlan(library, {
      catalogue: catalogue ?? undefined,
    });
    const declared = new Map(tracks.map((track) => [track.asset.sha256, track.asset.bytes]));
    if ([...declared.values()].reduce((total, size) => total + size, 0) > limit)
      throw new Error(t('errors:soundtrack.completeFileTooLarge', { size: bytes(limit) }));
    const originals = new Map(available.map((asset) => [asset.sha256, asset.blob]));
    const offloaded = new Set(soundtrackOffloadedBonusTrackIds(library));
    if (tracks.some((track) => offloaded.has(track.id) && !originals.has(track.asset.sha256)))
      throw new Error(t('interface:anAlbumWasRemovedFromOfflineStorageChooseDownloadAgain'));
    const result = new Map();
    let total = 0;
    for (const track of tracks) {
      const hash = track.asset.sha256;
      if (result.has(hash)) continue;
      let blob = originals.get(hash);
      if (!blob && readAsset) blob = await readAsset(hash, { signal, purpose: 'export' });
      if (!blob)
        throw new Error(t('errors:soundtrack.originalUnavailable', { track: track.title }));
      throwIfSoundtrackAborted(signal);
      total += blob.size;
      if (blob.size !== track.asset.bytes || total > limit)
        throw new Error(t('interface:theRecordingSizeDiffersFromItsCatalogueOrExceedsThe'));
      result.set(hash, { sha256: hash, blob });
    }
    return [...result.values()];
  }
  function dirtyState() {
    localizedText(stateLine, () =>
      saved
        ? t('gameplay:generationCustomTracksCustomPlaylistsOriginalAudio', {
            value1: dirty ? t('interface:unsavedDraft') : t('interface:saved'),
            value2: saved.generation,
            value3: draft.tracks.length,
            value4: draft.playlists.length,
            value5: bytes(assets.reduce((total, asset) => total + asset.blob.size, 0)),
          })
        : t('interface:localLibraryIsUnavailableBuiltInPlaybackRemainsSeparate'),
    );
    saveButton.disabled = busy || !saved || !dirty;
    undoButton.disabled = busy || !saved || !dirty;
  }
  function invalidateBackup() {
    if (
      !disposed &&
      authoringMounted &&
      (doc.activeElement === authoringView.bundleDownload ||
        doc.activeElement === authoringView.discardBackup)
    )
      authoringView.bundleExport.focus();
    if (preparedBackup?.url) URLImpl.revokeObjectURL(preparedBackup.url);
    preparedBackup = null;
    authoringView.bundleDownload?.removeAttribute('href');
    authoringView.bundleDownload?.removeAttribute('download');
    if (authoringView.backupReady) authoringView.backupReady.hidden = true;
  }
  function recoveryNotice(library) {
    const plan = soundtrackPortableRecoveryPlan(library, { catalogue: catalogue ?? undefined });
    const notices = [];
    if (!plan.referenceOnlyTrackIds.length)
      notices.push(
        t('interface:containsEveryPermittedPersonalInstalledAndExplicitlyReferencedRecording'),
      );
    const names = new Map(soundtrackTracks(library).map((track) => [track.id, track.title]));
    if (plan.referenceOnlyTrackIds.length)
      notices.push(
        t('interface:soundtrack.requiresOnlineRestoration', {
          tracks: plan.referenceOnlyTrackIds.map((id) => names.get(id) ?? id).join(', '),
        }),
        t('interface:soundtrack.referenceOnlyNotice', {
          count: plan.referenceOnlyTrackIds.length,
        }),
      );
    if (plan.omittedCatalogueTrackIds.length)
      notices.push(
        t('interface:soundtrack.omittedCatalogueNotice', {
          count: plan.omittedCatalogueTrackIds.length,
        }),
      );
    return notices.join(' ');
  }
  function renderBackup() {
    if (!authoringMounted) return;
    authoringView.backupReady.hidden = preparedBackup === null;
    authoringView.bundleDownload.disabled = busy || !preparedBackup;
    authoringView.bundleDownload.setAttribute(
      'aria-disabled',
      String(authoringView.bundleDownload.disabled),
    );
    authoringView.discardBackup.disabled = busy || !preparedBackup;
    if (!preparedBackup) return;
    localizedText(authoringView.backupInfo, () => {
      const backup = preparedBackup;
      if (!backup) return '';
      return backup.recording
        ? t('interface:soundtrack.preparedRecordingInfo', {
            size: bytes(backup.blob.size),
          })
        : backup.share
          ? t('interface:soundtrack.preparedAlbumInfo', {
              size: bytes(backup.blob.size),
              notice: recoveryNotice(backup.recoveryLibrary),
            })
          : t('interface:soundtrack.preparedBackupInfo', {
              size: bytes(backup.blob.size),
              generation: backup.generation,
              notice: recoveryNotice(backup.recoveryLibrary),
            });
    });
    localizedText(authoringView.bundleDownload, () =>
      preparedBackup?.recording
        ? t('interface:downloadPreparedMp3')
        : preparedBackup?.share
          ? t('interface:downloadPreparedFile')
          : t('interface:downloadPreparedBackup'),
    );
    if (preparedBackup.url) {
      if (busy) authoringView.bundleDownload.removeAttribute('href');
      else authoringView.bundleDownload.setAttribute('href', preparedBackup.url);
      authoringView.bundleDownload.setAttribute('download', preparedBackup.filename);
    }
  }
  function recordingAllowed(track) {
    const policy = soundtrackRights(track, { catalogue: catalogue ?? undefined });
    return policy.gameplayVideo === 'allowed' && policy.contentId === 'not-registered';
  }
  function renderTrack() {
    if (!authoringMounted) return;
    const track = tracks().find((item) => item.id === authoringView.tracksSelect.element.value);
    const custom = track?.kind === 'mp3' && !track.id.startsWith('builtin.');
    authoringView.trackTitle.element.value = track?.title ?? '';
    authoringView.trackArtist.element.value = track?.artist ?? '';
    authoringView.rightsKind.element.value = track?.rights?.kind ?? 'original';
    authoringView.rightsCredit.element.value = track?.rights?.credit ?? 'RevealLine';
    authoringView.rightsLicense.element.value = track?.rights?.license ?? '';
    authoringView.rightsSource.element.value = track?.rights?.source ?? '';
    const tags = track?.tags ?? draft.tags?.[track?.id];
    authoringView.trackGenre.element.value = tags?.genres[0] ?? '';
    authoringView.trackFusion.element.value = tags?.genres[1] ?? '';
    authoringView.trackRole.element.value = tags?.role ?? 'any';
    authoringView.trackEnergy.element.value = String(tags?.energy ?? 3);
    authoringView.trackThemes.element.value = tags?.themes.join(', ') ?? '';
    for (const control of [
      authoringView.trackTitle.element,
      authoringView.trackArtist.element,
      authoringView.rightsKind.element,
      authoringView.rightsCredit.element,
      authoringView.rightsLicense.element,
      authoringView.rightsSource.element,
      authoringView.applyTrack,
      authoringView.deleteTrack,
      authoringView.trackGenre.element,
      authoringView.trackFusion.element,
      authoringView.trackRole.element,
      authoringView.trackEnergy.element,
      authoringView.trackThemes.element,
    ])
      control.disabled = busy || !saved || !custom;
    authoringView.auditionButton.disabled =
      busy ||
      !saved ||
      track?.kind !== 'mp3' ||
      soundtrackRights(track, { catalogue: catalogue ?? undefined }).webPlayback !== 'allowed' ||
      (draft.listening?.recordingMode && !recordingAllowed(track));
    const policy =
      track?.kind === 'mp3' ? soundtrackRights(track, { catalogue: catalogue ?? undefined }) : null;
    authoringView.downloadTrack.disabled = busy || !saved || policy?.redistribute !== 'allowed';
    authoringView.discoveryRecording.disabled =
      busy || !saved || !canPrepareDiscoveryRecording(track, { catalogue: catalogue ?? undefined });
    sourceLinks(authoringView.trackSources, track);
    const online = catalogue?.tracks.some((item) => item.id === track?.id);
    const offloaded = soundtrackOffloadedBonusTrackIds(draft).includes(track?.id);
    localizedText(authoringView.trackInfo, () => {
      if (track?.kind !== 'mp3')
        return t('interface:builtInProceduralSynthRecipeUseThePlaybackPlaylistTo');
      const availability = assets.some((asset) => asset.sha256 === track.asset.sha256)
        ? t('interface:soundtrack.presentLocally')
        : offloaded
          ? t('interface:removedOfflineChooseDownloadAgainInCommunitySoundtracks')
          : online
            ? t('interface:soundtrack.availableOnline')
            : t('interface:missingRestoreACompleteBackup');
      const file = track.fileName
        ? ' ' + t('interface:soundtrack.fileName', { file: track.fileName })
        : '';
      const download =
        policy?.redistribute !== 'allowed'
          ? ' ' + t('interface:standaloneDownloadIsNotPermitted')
          : '';
      const offline =
        policy?.offlineCache !== 'allowed'
          ? ' ' + t('interface:offlineInstallationIsNotPermitted')
          : '';
      const recording =
        policy && draft.listening?.recordingMode && !recordingAllowed(track)
          ? ' ' + t('interface:recordingModeExcludesThisAuditionGameplayVideoPermissionOrContent')
          : '';
      return t('interface:soundtrack.trackInfo', {
        duration: seconds(track.asset.durationSeconds),
        size: bytes(track.asset.bytes),
        rate: track.asset.sampleRate,
        availability,
        file,
        download,
        offline,
        recording,
      });
    });
  }
  function renderPlaylist(entryIndex) {
    if (!authoringMounted) return;
    const item = playlists().find(
      (entry) => entry.id === authoringView.playlistsSelect.element.value,
    );
    const custom = !!item && !item.id.startsWith('builtin.');
    authoringView.playlistTitle.element.value = item?.title ?? '';
    authoringView.order.element.value = item?.order ?? 'ordered';
    authoringView.repeat.element.value = item?.repeat ?? 'all';
    const names = new Map(tracks().map((track) => [track.id, track.title]));
    options(
      authoringView.entries.element,
      (item?.trackIds ?? []).map((id, index) => [
        String(index),
        `${index + 1}. ${names.get(id) ?? id}`,
      ]),
      entryIndex ?? authoringView.entries.element.value,
    );
    for (const control of [
      authoringView.playlistTitle.element,
      authoringView.order.element,
      authoringView.repeat.element,
      authoringView.applyPlaylist,
      authoringView.appendEntry,
      authoringView.up,
      authoringView.down,
      authoringView.removeEntry,
      authoringView.deletePlaylist,
    ])
      control.disabled = busy || !saved || !custom;
  }
  function assignmentContext() {
    const selectedScope = authoringView.scope.element.value,
      context = getContext();
    const contextKey =
      selectedScope === 'global'
        ? null
        : context[{ theme: 'themeId', campaign: 'campaignKey', map: 'mapKey' }[selectedScope]];
    if (contextKey === undefined || (selectedScope !== 'global' && !contextKey))
      throw new Error(t('gameplay:chooseAGameBeforeAssigningItsMusic', { value1: selectedScope }));
    return { scope: selectedScope, key: contextKey };
  }
  function renderAssignments() {
    if (!authoringMounted) return;
    const names = new Map(playlists().map((item) => [item.id, item.title]));
    options(
      authoringView.assignments.element,
      draft.assignments.map((item, index) => [
        String(index),
        `${item.scope}: ${item.key ?? 'whole game'} → ${names.get(item.playlistId)}`,
      ]),
    );
    try {
      const context = assignmentContext();
      localizedText(
        authoringView.key,
        () => context.key ?? t('interface:globalFallbackForTheWholeGame'),
      );
      authoringView.assign.disabled = busy || !saved;
    } catch (error) {
      localizedText(authoringView.key, () => message(error));
      authoringView.assign.disabled = true;
    }
    authoringView.unassign.disabled = busy || !saved || !draft.assignments.length;
  }
  function render({ playlistId, trackId } = {}) {
    refreshAvailableStyles();
    if (authoringMounted) {
      options(
        authoringView.tracksSelect.element,
        tracks().map((item) => [
          item.id,
          `${item.kind === 'synth' ? '' + t('interface:builtIn') + ' ' : ''}${contentText(item, 'title')}`,
        ]),
        trackId ?? authoringView.tracksSelect.element.value,
      );
      options(
        authoringView.addTrack.element,
        tracks().map((item) => [item.id, item.title]),
      );
      options(
        authoringView.playlistsSelect.element,
        playlists().map((item) => [
          item.id,
          `${item.id.startsWith('builtin.') ? '' + t('interface:builtIn') + ' ' : ''}${contentText(item, 'title')}`,
        ]),
        playlistId ?? authoringView.playlistsSelect.element.value,
      );
    }
    options(
      selection.element,
      [
        [
          '',
          catalogue
            ? t('interface:useSelectedStyle')
            : t('interface:automaticFollowMapCampaignTheme'),
        ],
        ...playlists().map((item) => [item.id, item.title]),
      ],
      draft.selection.playlistId ?? '',
    );
    for (const control of columns.querySelectorAll('button,input,select'))
      control.disabled = busy || !saved;
    const hasPrivateCollection =
      privateCollectionPlaylistId &&
      draft.playlists.some((playlist) => playlist.id === privateCollectionPlaylistId);
    if (authoringMounted)
      authoringView.savePlayCollection.disabled = busy || !saved || !dirty || !hasPrivateCollection;
    useSelection.disabled = busy || !saved;
    if (catalogue) {
      listeningMode.element.value = draft.listening.mode;
      quickStyle.element.value = draft.listening.mode;
      installedOnly.element.checked = draft.listening.installedOnly;
      recordingMode.element.checked = draft.listening.recordingMode;
      const excluded = (catalogue.tracks ?? []).filter((track) => !recordingAllowed(track)).length;
      localizedText(recordingStatus, () =>
        draft.listening.recordingMode
          ? t('interface:soundtrack.recordingModeStatus', { count: excluded })
          : t('interface:recordingModeAlsoFiltersAuditionsUnknownGameplayVideoOrContent'),
      );
      for (const { id, element } of mixGenres)
        element.checked = draft.listening.genres.includes(id);
      const selectedSettings = new Set(savedSettingsStyles());
      for (const [style, checkbox] of settingsStyleInputs)
        checkbox.checked = selectedSettings.has(style);
      for (const control of listeningSection.querySelectorAll('button,input,select'))
        control.disabled = busy || !saved;
      for (const control of quickListen.querySelectorAll('button,input,select'))
        control.disabled = busy || !saved;
      if (settingsStylesSection)
        for (const control of settingsStylesSection.querySelectorAll('button,input,select'))
          control.disabled = busy || !saved;
      const explicitPlaylist = playlists().find((item) => item.id === draft.selection.playlistId);
      const modeLabel =
        [
          ['fusion', t('interface:fusion')],
          ['mix', t('interface:allStyles')],
          ['auto', t('interface:automatic')],
          ...genreNames,
        ].find(([id]) => id === draft.listening.mode)?.[1] ?? t('interface:music');
      localizedText(quickStatus, () =>
        explicitPlaylist
          ? t('interface:soundtrack.selectedPlaylist', {
              playlist: contentText(explicitPlaylist, 'title'),
            })
          : t('interface:soundtrack.selectedStyle', { style: modeLabel }),
      );
    }
    authoringRetry.disabled = !!authoringLoad;
    cancelButton.hidden = !busy;
    closeButton.disabled = busy;
    reloadButton.disabled = busy;
    renderTrack();
    renderPlaylist();
    renderAssignments();
    refreshAlbumControls();
    refreshCatalogueControls();
    if (onlineCatalogue) renderOnlineCatalogue();
    renderBackup();
    dirtyState();
    update();
    if (albumEditors)
      for (const [element, value, checked] of albumEditors) {
        element.value = value;
        if (checked !== undefined) element.checked = checked;
      }
  }
  async function task(label, work) {
    if (busy || disposed) return false;
    const opener = saved && dialog.contains(doc.activeElement) ? doc.activeElement : null;
    const foregroundVisit = () =>
      !disposed &&
      dialog.open &&
      !doc.hidden &&
      doc.hasFocus?.() !== false &&
      canRestoreFocus(returnFocus);
    busy = true;
    controller = new AbortController();
    const signal = controller.signal;
    currentStatus = label;
    const lease = feedback.begin({
      message: label,
      isCurrent: () => !disposed && controller?.signal === signal,
    });
    activity = lease;
    render();
    // Disabling the active action otherwise strands native focus on BODY.
    // The cancel button is an explicit temporary owner, never a live-status focus target.
    if (
      opener?.disabled &&
      foregroundVisit() &&
      (doc.activeElement === opener || doc.activeElement === doc.body)
    )
      cancelButton.focus({ preventScroll: true });
    try {
      await work(signal, lease);
      lease.finish({ message: currentStatus });
      return true;
    } catch (error) {
      if (!disposed) {
        report(error);
        lease.finish({
          message: currentStatus,
          state: error?.name === 'AbortError' ? 'cancelled' : 'error',
        });
      }
      return false;
    } finally {
      if (activity === lease) activity = null;
      const ownsFocus = doc.activeElement === cancelButton;
      busy = false;
      controller = null;
      if (!disposed) render();
      if (
        ownsFocus &&
        foregroundVisit() &&
        (doc.activeElement === cancelButton || doc.activeElement === doc.body)
      ) {
        const target =
          opener?.isConnected && !opener.disabled && !opener.closest?.('[hidden],[inert]')
            ? opener
            : closeButton;
        target.focus({ preventScroll: true });
      }
    }
  }
  async function adoptSavedLibrary(value) {
    // A Couch owner installs verified bytes and metadata together. The default
    // remains compatible with Solo; onLibrary is still a later notification.
    if (adoptLibrary) await adoptLibrary(value);
    else player.setLibrary(adopt(value.library), { publicStyles: value.publicStyles });
  }
  function refreshWarning(error) {
    try {
      onError(error);
    } catch {}
    return () => t('interface:soundtrack.refreshFailed', { error: message(error) });
  }
  async function reload() {
    return task(t('interface:loadingSavedMusicAndLocalAudio'), async (signal) => {
      invalidateBackup();
      const value = await store.read({ signal });
      throwIfSoundtrackAborted(signal);
      await adoptSavedLibrary(value);
      throwIfSoundtrackAborted(signal);
      saved = value;
      draft = adopt(value.library);
      draftPublicStyles = undefined;
      assets = [...value.assets];
      dirty = false;
      privateCollectionPlaylistId = null;
      if (authoringView.collectionSummary) localizedText(authoringView.collectionSummary, () => '');
      const warning = await notifyLibrary(value);
      setStatus(warning || t('interface:savedLibraryLoadedImportsAndEditsRemainDraftsUntilSave'));
    });
  }
  async function notifyLibrary(value) {
    try {
      await onLibrary(adopt(value.library), value);
      return null;
    } catch (error) {
      return refreshWarning(error);
    }
  }
  function loadSettingsLibrary() {
    if (saved) return Promise.resolve(saved);
    if (settingsLibraryPromise) return settingsLibraryPromise;
    settingsLibraryPromise = store
      .read()
      .then((value) =>
        publish(() => {
          if (disposed) return null;
          saved = value;
          draft = adopt(value.library);
          draftPublicStyles = undefined;
          assets = [...value.assets];
          dirty = false;
          render();
          renderSettingsStyleStatus();
          return value;
        }),
      )
      .catch((error) => {
        if (!disposed) {
          onError(error);
          renderSettingsStyleStatus(
            t('interface:soundtrack.refreshFailed', { error: message(error) }),
          );
        }
        return null;
      })
      .finally(() => {
        settingsLibraryPromise = null;
      });
    return settingsLibraryPromise;
  }
  async function commitSettingsListening(localGenres, signal, publicStyles) {
    if (!saved) throw new Error(t('interface:loadTheLocalLibraryBeforeSaving'));
    const updateListening = (value) => {
      value.selection.playlistId = null;
      if (localGenres.length)
        value.listening = {
          ...value.listening,
          mode: 'mix',
          genres: localGenres,
        };
      return value;
    };
    const nextSavedLibrary = resolveSoundtrackLibrary(updateListening(copy(adopt(saved.library))));
    invalidateBackup();
    const prepared = await prepareSoundtrackLibrary(nextSavedLibrary, saved.assets, {
      signal,
      probeMedia,
      catalogue: catalogue ?? undefined,
    });
    const usage =
      typeof otherManagedBytes === 'function' ? await otherManagedBytes() : otherManagedBytes;
    const result = await store.commit(prepared, {
      signal,
      expectedGeneration: saved.generation,
      otherManagedBytes: usage,
      publicStyles,
    });
    // This operation owns only listening preferences. Keep every unrelated
    // authoring edit and its draft assets available for the explicit Save action.
    const retainedDirty = dirty;
    saved = { ...result, assets: [...prepared.assets] };
    draft = resolveSoundtrackLibrary({
      ...copy(draft),
      selection: copy(nextSavedLibrary.selection),
      listening: copy(nextSavedLibrary.listening),
    });
    draftPublicStyles = undefined;
    dirty = retainedDirty;
    if (disposed)
      return {
        ...saved,
        adopted: false,
        warning: t('interface:librarySavedThePanelClosedBeforeRefresh'),
      };
    let adopted = false,
      warning;
    try {
      await adoptSavedLibrary(saved);
      adopted = true;
    } catch (error) {
      warning = refreshWarning(error);
    }
    if (adopted && !disposed) warning = await notifyLibrary(saved);
    return { ...saved, warning, adopted };
  }
  async function commitDraft(signal, { publicStyles = draftPublicStyles } = {}) {
    if (!saved) throw new Error(t('interface:loadTheLocalLibraryBeforeSaving'));
    invalidateBackup();
    pruneAssets();
    activity?.update({
      message: t('interface:decodingAndVerifyingTheMusicLibrary'),
      stage: 'verifying',
    });
    const prepared = await prepareSoundtrackLibrary(draft, assets, {
      signal,
      probeMedia,
      catalogue: catalogue ?? undefined,
    });
    const usage =
      typeof otherManagedBytes === 'function' ? await otherManagedBytes() : otherManagedBytes;
    activity?.update({ message: t('interface:savingTheVerifiedMusicLibrary'), stage: 'saving' });
    const result = await store.commit(prepared, {
      signal,
      expectedGeneration: saved.generation,
      otherManagedBytes: usage,
      publicStyles,
    });
    // Store completion is authoritative even if a cancellation arrived too late.
    saved = { ...result, assets: [...prepared.assets] };
    draft = result.library;
    draftPublicStyles = undefined;
    assets = [...prepared.assets];
    dirty = false;
    if (disposed)
      return {
        ...saved,
        adopted: false,
        warning: t('interface:librarySavedThePanelClosedBeforeRefresh'),
      };
    let adopted = false,
      warning;
    try {
      await adoptSavedLibrary(saved);
      adopted = true;
    } catch (error) {
      warning = refreshWarning(error);
    }
    if (adopted && !disposed) warning = await notifyLibrary(saved);
    setStatus(
      warning || t('interface:musicLibrarySavedAtomicallyTheCurrentSongContinuesEditedQueues'),
    );
    return { ...saved, warning, adopted };
  }
  async function importMP3Files() {
    return task(t('interface:inspectingSelectedMp3Files'), async (signal, progress) => {
      if (!saved) throw new Error(t('interface:loadTheLocalLibraryBeforeImporting'));
      const files = [...(authoringView.fileInput.element.files ?? [])];
      if (!files.length) throw new Error(t('interface:chooseOneOrMoreMp3FilesFirst'));
      if (
        files.length + draft.tracks.length + BUILTIN_SOUNDTRACK_TRACKS.length >
        SOUNDTRACK_LIMITS.tracks
      )
        throw new Error(t('interface:thisBatchWouldExceedThe128TrackLibraryLimitIncluding'));
      const next = copy(draft),
        added = new Map(assets.map((asset) => [asset.sha256, asset.blob]));
      let latest;
      for (let index = 0; index < files.length; index++) {
        const file = files[index];
        progress.update({
          message: localizedMessage('interface:soundtrack.inspectingFile', {
            file: file.name || t('interface:mp3Audio'),
          }),
          stage: 'verifying',
          progress: { completed: index, total: files.length, unit: 'tracks' },
        });
        const imported = await prepareMP3Import(
          file,
          {
            id: makeId('track'),
            ...(next.format === 'revealline-soundtrack.v3' ? { fileName: file.name } : {}),
            title:
              (file.name || t('interface:importedMp3')).replace(/\.mp3$/i, '').slice(0, 120) ||
              t('interface:importedMp3'),
            artist: '',
            rights: {
              kind: 'personal',
              credit: t('interface:personalLocalUpload'),
              license: '',
              source: (file.name || '').slice(0, 1024),
            },
          },
          { signal, probeMedia, catalogue: catalogue ?? undefined },
        );
        next.tracks.push(imported.track);
        added.set(imported.track.asset.sha256, imported.blob);
        if (
          [...added.values()].reduce((total, blob) => total + blob.size, 0) >
          SOUNDTRACK_LIMITS.managedBytes
        )
          throw new Error(t('interface:thisDraftExceedsThe256MibAudioBudgetImportFewer'));
        latest = imported.track.id;
        resolveSoundtrackLibrary(next);
        throwIfSoundtrackAborted(signal);
      }
      const verified = resolveSoundtrackLibrary(next);
      throwIfSoundtrackAborted(signal);
      invalidateBackup();
      draft = verified;
      assets = [...added].map(([sha256, blob]) => ({ sha256, blob }));
      dirty = true;
      render({ trackId: latest });
      authoringView.fileInput.element.value = '';
      setStatus(localizedMessage('interface:soundtrack.filesImported', { count: files.length }));
    });
  }
  function privateCollectionFiles() {
    const picked = [...(authoringView.collectionFiles.element.files ?? [])];
    const folder = [...(authoringView.collectionFolder.element.files ?? [])];
    if (picked.length && folder.length) throw new Error(t('interface:chooseFilesOrAFolderNotBoth'));
    return folder.length ? folder : picked;
  }
  function suggestedCollectionTitle(files) {
    const relative = files[0]?.webkitRelativePath;
    if (relative?.includes('/')) return relative.split('/')[0].slice(0, 120);
    return (files[0]?.name || t('interface:myMusic')).replace(/\.mp3$/i, '').slice(0, 120);
  }
  async function importPrivateCollection() {
    return task(t('interface:inspectingSelectedMp3Files'), async (signal, progress) => {
      if (!saved) throw new Error(t('interface:loadTheLocalLibraryBeforeImporting'));
      const files = privateCollectionFiles();
      const title =
        authoringView.collectionTitle.element.value.trim() || suggestedCollectionTitle(files);
      const prepared = await preparePrivateSoundtrackCollection(draft, assets, files, {
        title,
        genre: authoringView.collectionGenre.element.value,
        signal,
        probeMedia,
        catalogue: catalogue ?? undefined,
        makeId,
        credit: t('interface:personalLocalUpload'),
        onProgress: ({ file, completed, total }) =>
          progress.update({
            message: localizedMessage('interface:soundtrack.inspectingFile', {
              file: file.name || t('interface:mp3Audio'),
            }),
            stage: 'verifying',
            progress: { completed, total, unit: 'tracks' },
          }),
      });
      invalidateBackup();
      draft = prepared.library;
      assets = prepared.assets;
      dirty = true;
      privateCollectionPlaylistId = prepared.playlistId;
      authoringView.collectionTitle.element.value = title;
      authoringView.collectionFiles.element.value = '';
      authoringView.collectionFolder.element.value = '';
      render({
        playlistId: prepared.playlistId,
        trackId: prepared.trackIds.at(-1),
      });
      localizedText(authoringView.collectionSummary, () =>
        t('interface:soundtrack.privateCollectionReviewed', {
          tracks: prepared.trackIds.length,
          recordings: prepared.uniqueRecordings,
          title,
        }),
      );
      setStatus(
        t('interface:soundtrack.privateCollectionReviewed', {
          tracks: prepared.trackIds.length,
          recordings: prepared.uniqueRecordings,
          title,
        }),
      );
    });
  }
  async function stopAudition(restore = false) {
    auditionActivity?.clear();
    auditionActivity = null;
    auditionToken++;
    auditionMaster?.setLocal({ muted: true });
    auditionController?.abort();
    auditionController = null;
    auditionTrack = null;
    authoringView.audition?.pause();
    authoringView.audition?.removeAttribute('src');
    try {
      authoringView.audition?.load();
    } catch {}
    if (auditionURL) {
      URLImpl.revokeObjectURL(auditionURL);
      auditionURL = null;
    }
    if (authoringView.audition) authoringView.audition.hidden = true;
    const shouldResume = restore && restoreMusic;
    restoreMusic = false;
    if (shouldResume && !disposed) await player.play();
    update();
  }
  async function startAudition() {
    const track = tracks().find((item) => item.id === authoringView.tracksSelect.element.value);
    if (track?.kind !== 'mp3') throw new Error(t('interface:chooseAnMp3ToAudition'));
    if (draft.listening?.recordingMode && !recordingAllowed(track))
      throw new Error(
        t('interface:recordingModeExcludesThisAuditionUntilGameplayVideoPermissionAnd'),
      );
    if (soundtrackRights(track, { catalogue: catalogue ?? undefined }).webPlayback !== 'allowed')
      throw new Error(t('interface:thisRecordingIsNotApprovedForPlaybackInThisEdition'));
    if (soundtrackOffloadedBonusTrackIds(draft).includes(track.id))
      throw new Error(t('interface:chooseDownloadAgainInCommunitySoundtracksToAuditionThisAlbum'));
    const state = player.snapshot();
    const previous = restoreMusic || (state.desired ?? state.playing);
    const stopping = stopAudition(false);
    wakeAudio();
    restoreMusic = previous;
    player.pause();
    const token = ++auditionToken;
    const lease = auditionFeedback.begin({
      message: () => t('interface:soundtrack.startingAudition', { track: track.title }),
      stage: 'playing',
      isCurrent: () => !disposed && dialog.open && token === auditionToken,
    });
    auditionActivity = lease;
    auditionTrack = track;
    auditionController = new AbortController();
    const signal = auditionController.signal;
    update();
    try {
      const blob =
        assets.find((item) => item.sha256 === track.asset.sha256)?.blob ??
        (await readAsset?.(track.asset.sha256, { signal }));
      throwIfSoundtrackAborted(signal);
      if (disposed || token !== auditionToken) return;
      if (!blob) throw new Error(t('interface:thisMp3IsUnavailableDownloadItsAlbumOrRestoreA'));
      auditionURL = URLImpl.createObjectURL(blob);
      authoringView.audition.src = auditionURL;
      authoringView.audition.hidden = false;
      authoringView.audition.load();
      auditionMaster?.setLocal({ muted: false });
      const playing = authoringView.audition.play();
      // Keep playback in the activation turn, but expose its status and Finish
      // before waiting; media events may not arrive while playback is pending.
      update();
      await playing;
      await stopping;
      if (token === auditionToken) {
        if (!audioMaster) await onAudioEnabled();
        lease.finish({
          message: () => t('interface:soundtrack.auditioning', { track: track.title }),
        });
      }
    } catch (error) {
      if (token !== auditionToken || disposed) return false;
      await stopAudition(true);
      throw error;
    }
  }
  async function playback(work) {
    try {
      await work();
      update();
    } catch (error) {
      report(error);
      update();
    }
  }
  async function controlMusic(work, enable = false) {
    return playback(async () => {
      // Invoke play in the same task as the button activation. In particular,
      // iOS Safari can reject media.play() after an await, even when the await
      // was only a local pause or audio-context resume.
      const stopping = stopAudition(false);
      if (enable) wakeAudio();
      const playing = work();
      await stopping;
      await playing;
      await notifyPlayback();
    });
  }
  function wakeAudio() {
    try {
      const pending = beforeAudio();
      if (pending?.catch) void pending.catch(report);
    } catch (error) {
      report(error);
    }
  }
  async function notifyPlayback() {
    const state = player.snapshot();
    await onPlayback({ playing: state.playing, desired: state.desired ?? state.playing });
    if (state.playing && !audioMaster) await onAudioEnabled();
  }
  function updateAudition() {
    if (!authoringMounted || disposed || !dialog.open || doc.hidden) return;
    renderMusicCreatorLinks(authoringView.auditionSources, auditionTrack, { document: doc });
    const available = auditionURL !== null && !disposed;
    authoringView.auditionControls.hidden = !available;
    authoringView.toggleAudition.disabled = !available || busy;
    localizedText(authoringView.toggleAudition, () =>
      authoringView.audition.paused ? t('interface:resumeAudition') : t('interface:pauseAudition'),
    );
    const duration =
      Number.isFinite(authoringView.audition.duration) && authoringView.audition.duration > 0
        ? authoringView.audition.duration
        : 0;
    authoringView.auditionSeek.element.max = String(duration);
    authoringView.auditionSeek.element.disabled = !available || busy || !duration;
    authoringView.auditionVolume.element.disabled = !available || busy;
    if (doc.activeElement !== authoringView.auditionSeek.element)
      authoringView.auditionSeek.element.value = String(
        Number.isFinite(authoringView.audition.currentTime)
          ? authoringView.audition.currentTime
          : 0,
      );
    if (doc.activeElement !== authoringView.auditionVolume.element)
      authoringView.auditionVolume.element.value = String(
        auditionMaster
          ? auditionLocalVolume
          : Number.isFinite(authoringView.audition.volume)
            ? authoringView.audition.volume
            : 1,
      );
  }
  const sourceSignatures = new WeakMap();
  function sourceLinks(container, track) {
    container.classList.add('music-creator-links');
    if (track?.sourceCredits?.length > 1) container.classList.add('soundtrack-source-provenance');
    const sites = [
      ...(track?.sourceCredits?.length > 1
        ? track.sourceCredits.map((credit) => ({
            label: `${credit.title} · ${credit.artist} · ${credit.credit} · ${credit.license}`,
            url: credit.rightsEvidenceURL,
          }))
        : []),
      ...(track?.websites ?? []),
    ];
    for (const site of musicCreatorLinks(track))
      if (!sites.some((existing) => existing.url === site.url))
        sites.push({ label: t('common:music.creatorSource'), url: site.url });
    const signature = JSON.stringify(sites);
    if (sourceSignatures.get(container) === signature) return;
    sourceSignatures.set(container, signature);
    container.replaceChildren();
    const creators = new Map(musicCreatorLinks(track).map((site) => [site.url, site.label]));
    const displayed = new Set();
    for (const site of sites) {
      let url;
      try {
        url = new URL(site.url);
      } catch {
        continue;
      }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
      if (displayed.has(url.href)) continue;
      displayed.add(url.href);
      const link = doc.createElement('a');
      localizedText(link, () => site.label || t('common:music.creatorSource'));
      localizedAttribute(link, 'aria-label', () =>
        creators.has(url.href)
          ? t('common:music.creatorSourceNewTab', { artist: creators.get(url.href) })
          : t('common:music.resourceNewTab', { resource: site.label || url.hostname }),
      );
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      container.append(link);
    }
  }
  const playbackStatusKeys = Object.freeze({
    idle: 'interface:soundtrack.playback.idle',
    loading: 'interface:soundtrack.playback.loading',
    playing: 'interface:soundtrack.playback.playing',
    blocked: 'interface:soundtrack.playback.blocked',
    paused: 'interface:soundtrack.playback.paused',
    error: 'interface:soundtrack.playback.error',
    ended: 'interface:soundtrack.playback.ended',
    suspended: 'interface:soundtrack.playback.suspended',
    disposed: 'interface:soundtrack.playback.disposed',
  });
  function clearTransportPresentation() {
    transportActivity?.clear();
    transportActivity = null;
  }
  function update(snapshot) {
    if (disposed) return;
    if (snapshot === undefined) snapshot = player.snapshot();
    updateRecovery(snapshot);
    if (!dialog.open || doc.hidden) {
      clearTransportPresentation();
      return;
    }
    localizedText(now, () =>
      t('interface:soundtrack.nowPlaying', {
        track: snapshot.track?.title ?? t('interface:noTrackSelected'),
        artist: snapshot.track?.artist ? ` · ${snapshot.track.artist}` : '',
        status: playbackStatusKeys[snapshot.status]
          ? t(playbackStatusKeys[snapshot.status])
          : snapshot.status,
        position: seconds(snapshot.positionSeconds),
        duration: seconds(snapshot.durationSeconds),
        queued: snapshot.pendingPlaylistId
          ? ` · ${t('interface:soundtrack.playlistUpdateQueued')}`
          : '',
        notice: snapshot.notice ? ` · ${message(snapshot.notice)}` : '',
        error: snapshot.error ? ` · ${message(snapshot.error)}` : '',
        file: snapshot.track?.fileName
          ? ` · ${t('interface:soundtrack.fileName', { file: snapshot.track.fileName })}`
          : '',
      }),
    );
    sourceLinks(nowSources, snapshot.track);
    if (snapshot.preparation) {
      transportActivity ??= transportFeedback.begin(snapshot.preparation);
      transportActivity.update(snapshot.preparation);
    } else {
      transportActivity?.finish();
      transportActivity = null;
    }
    seek.element.max = String(snapshot.durationSeconds || 0);
    if (doc.activeElement !== seek.element)
      seek.element.value = String(snapshot.positionSeconds || 0);
    seek.element.disabled = !snapshot.track || !(snapshot.durationSeconds > 0);
    if (doc.activeElement !== volume.element) volume.element.value = String(snapshot.volume ?? 0.5);
    if (authoringView.stopAuditionButton)
      authoringView.stopAuditionButton.disabled =
        auditionURL === null && auditionController === null;
    updateAudition();
  }
  async function open() {
    if (disposed || dialog.open) return;
    retireAuthoringLoad();
    onOpen();
    returnFocus = doc.activeElement;
    const opening = !dialog.open;
    if (opening) dialog.showModal();
    update();
    if (!onlineCatalogue && !onlineCatalogueController) void loadOnlineCatalogue();
    closeButton.focus();
    if (opening) onPresentationChange();
    if (disposed || !dialog.open) return;
    const authoring = ensureAuthoringView();
    if (!saved) {
      const focusIsEmpty = () => doc.activeElement === doc.body || doc.activeElement === dialog;
      // Remember the initial target; native blur may arrive later during the read.
      let restoreOpeningFocus = doc.activeElement === closeButton;
      const relinquish = () => {
        restoreOpeningFocus = false;
      };
      const focusChanged = (event) => {
        if (event.target !== doc.body && event.target !== dialog) relinquish();
      };
      const stopObserving = () => {
        doc.removeEventListener('focusin', focusChanged);
        dialog.removeEventListener('close', relinquish);
      };
      doc.addEventListener('focusin', focusChanged);
      dialog.addEventListener('close', relinquish);
      bindings.push(stopObserving);
      try {
        const loading = reload();
        restoreOpeningFocus = restoreOpeningFocus && closeButton.disabled;
        await loading;
      } finally {
        stopObserving();
        const bindingIndex = bindings.indexOf(stopObserving);
        if (bindingIndex >= 0) bindings.splice(bindingIndex, 1);
        if (
          restoreOpeningFocus &&
          !disposed &&
          !doc.hidden &&
          dialog.isConnected &&
          dialog.open &&
          !closeButton.disabled &&
          focusIsEmpty()
        )
          closeButton.focus({ preventScroll: true });
      }
    } else {
      render();
      setStatus(
        preparedBackup
          ? t('interface:yourPreparedSavedLibraryBackupIsStillAvailableToDownload')
          : dirty
            ? t('interface:yourUnsavedDraftIsStillHere')
            : t('interface:musicLibraryReady'),
      );
    }
    await authoring;
  }
  function close({ restoreFocus = true, restoreMusic = true } = {}) {
    if (busy || disposed || !dialog.open) return false;
    retireAuthoringLoad();
    player.cancelPendingPlay?.();
    const catalogueController = onlineCatalogueController;
    onlineCatalogueController = null;
    onlineCataloguePromise = null;
    onlineCatalogueGeneration++;
    catalogueController?.abort();
    reloadOnline.disabled = disposed;
    void playback(() => stopAudition(restoreMusic));
    dialog.close();
    clearTransportPresentation();
    if (
      restoreFocus &&
      !doc.hidden &&
      returnFocus?.isConnected &&
      !returnFocus.disabled &&
      !returnFocus.closest?.('[hidden],[inert]') &&
      canRestoreFocus(returnFocus)
    )
      returnFocus.focus({ preventScroll: true });
    onClose();
    return true;
  }
  listen(dialog, 'close', (event) => {
    // A previous close event can arrive after this dialog has already reopened.
    if (event.target === dialog && !dialog.open) retireAuthoringLoad();
  });
  listen(dialog, 'cancel', (event) => {
    if (event.target !== dialog) return;
    event.preventDefault();
    if (busy) {
      controller?.abort();
      setStatus(t('interface:cancellationRequestedWaitForTheOperationToFinishBeforeLeaving'));
    } else close();
  });
  listen(dialog, 'keydown', (event) => {
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key) ||
      !['button', 'a'].includes(event.target?.tagName?.toLowerCase())
    )
      return;
    const controls = [...dialog.querySelectorAll('button,input,select,audio,a')].filter(
      (element) =>
        !element.disabled &&
        !element.hidden &&
        !element.closest?.('[hidden],[inert]') &&
        (typeof element.getClientRects !== 'function' || element.getClientRects().length > 0),
    );
    const at = controls.indexOf(doc.activeElement);
    const delta = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1;
    controls[(at + delta + controls.length) % controls.length]?.focus();
    event.preventDefault();
  });
  onlineSearch.element.oninput = () => renderOnlineCatalogue();
  for (const checkbox of onlineStyleInputs.values())
    checkbox.onchange = () => renderOnlineCatalogue();
  onlineCollection.element.onchange = () => renderOnlineCatalogue();
  seek.element.onchange = () => playback(() => player.seek(Number(seek.element.value)));
  volume.element.oninput = () =>
    playback(async () => {
      const value = Number(volume.element.value);
      player.setVolume(value);
      await onVolume(value);
    });
  listen(doc, 'visibilitychange', () => {
    if (doc.hidden) {
      retireAuthoringLoad();
      clearTransportPresentation();
      const intended = restoreMusic;
      void playback(async () => {
        await stopAudition(false);
        // Restore only remembered intent. The host's focus/lifecycle handler
        // decides when actual listening may resume; never play a hidden page.
        if (intended && !disposed) player.setIntent(true);
      });
    } else if (dialog.open) {
      update();
      void ensureAuthoringView();
    }
  });
  function dispose() {
    if (disposed) return;
    retireAuthoringLoad();
    player.cancelPendingPlay?.();
    controller?.abort();
    onlineCatalogueController?.abort();
    onlineCatalogueController = null;
    onlineCatalogueGeneration++;
    disposed = true;
    publicationLifetime.abort();
    if (ownsSourceManager) sourceManager.dispose();
    if (ownsSourceStore) sourceStore?.close();
    feedback.dispose();
    transportFeedback.dispose();
    auditionFeedback?.dispose();
    void stopAudition(false);
    auditionMaster?.dispose();
    for (const unbind of bindings) unbind();
    invalidateBackup();
    dialog.remove();
    for (const { root } of recoveryViews) root.remove();
    settingsStylesSection?.remove();
    style.remove();
  }
  render();
  bindings.push(sourceManager.subscribe(receiveSources));
  renderSources();
  renderSettingsStyleStatus();
  void loadSourcePreferences();
  const settingsTab = doc.getElementById?.(settingsOwner?.getAttribute('aria-labelledby'));
  let settingsBrowseQueued = false;
  const requestSettingsCatalogue = () => {
    if (disposed || settingsBrowseQueued) return;
    settingsBrowseQueued = true;
    // Native mouse/controller activation may focus before the tab owner selects it.
    queueMicrotask(() => {
      settingsBrowseQueued = false;
      if (
        disposed ||
        doc.hidden ||
        doc.visibilityState === 'hidden' ||
        !settingsRoot?.isConnected ||
        !settingsOwner?.isConnected ||
        !settingsOwner.contains(settingsRoot) ||
        doc.getElementById?.(settingsOwner.id) !== settingsOwner ||
        !settingsTab?.isConnected ||
        settingsTab.disabled ||
        settingsTab.getAttribute('aria-disabled') === 'true' ||
        doc.getElementById?.(settingsTab.id) !== settingsTab ||
        settingsTab.getAttribute('aria-controls') !== settingsOwner.id ||
        settingsTab.getAttribute('aria-selected') !== 'true' ||
        settingsOwner.hidden ||
        settingsOwner.inert ||
        settingsOwner.closest('[hidden],[inert],[aria-hidden="true"]') ||
        !settingsOwner.getClientRects?.().length ||
        settingsRoot.hidden ||
        settingsRoot.inert ||
        settingsRoot.closest('[hidden],[inert],[aria-hidden="true"]') ||
        !settingsRoot.getClientRects?.().length
      )
        return;
      void loadOnlineCatalogue();
    });
  };
  if (settingsTab) {
    listen(settingsTab, 'click', requestSettingsCatalogue);
    listen(settingsTab, 'focusin', requestSettingsCatalogue);
  }
  // Local choices hydrate immediately. A visible selected Audio tab is an explicit browse demand.
  if (settingsRoot) {
    void loadSettingsLibrary();
    requestSettingsCatalogue();
  }
  return Object.freeze({
    open,
    close,
    update,
    dispose,
    element: dialog,
    isOpen: () => !disposed && dialog.open,
  });
}
