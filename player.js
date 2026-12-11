import {
    MAX_WAVEFORM_WIDTH,
    MAX_SAFE_WAVEFORM_DURATION,
    cancelWaveformGeneration,
    clearAllWaveforms,
    clearSongWaveform,
    createLightweightWaveform,
    generateWaveformLazy,
    updateProgressBarGradient,
    updateWaveformProgress
} from './mixing/waveform.js';
import {
    activeFadeTargets,
    criarFades,
    redirectFadeTarget,
    updateVolumeSlider
} from './mixing/fades.js';
import { criarMenuMarcador } from './mixing/menu-marcador.js';
import { criarZoom } from './mixing/faixa/zoom.js';
import { criarRegioes } from './mixing/faixa/regioes.js';
import { criarEventosMarcador } from './mixing/faixa/eventos-marcador.js';
import { criarFadeSelecao } from './mixing/faixa/fade-selecao.js';
import { criarLoop } from './mixing/faixa/loop.js';
import { setupAudioEffects } from './mixing/index.js';
import {
    MARKER_EVENT_TYPES,
    MARKER_JUMP_EVENT_TYPES,
    MARKER_EVENT_LABELS,
    MAX_MARKER_SNAP_TOLERANCE,
    MARKER_HIT_RADIUS_PX,
    REGION_MARKER_SNAP_RADIUS_PX,
    MARKER_TIME_EPSILON,
    DEFAULT_MARKER_COLOR,
    getMarkerTolerance,
    findClosestMarker,
    snapToMarker,
    addMarker,
    removeMarker,
    getMarkers,
    setMarkers,
    markerLabelKey,
    normalizeMarkerEvent,
    getMarkerEvent,
    setMarkerEvent,
    findMarkerAtTime,
    wouldCreateMarkerEventCycle,
    getMarkerDisplayName,
    isValidMarkerColor,
    lightenMarkerColor,
    darkenRegionColor,
    hexToHsl,
    hslToHex
} from './mixing/marcadores.mjs';
import { loadDecodedAudioBuffer } from './mixing/effects/playback-effects.js';
import {
    performSmoothSkip,
    clearStaleLoopRegionsForTarget,
    selectTriggeredMarkerEvent,
    getNextScheduledMarkerEvent
} from './mixing/smooth-skip.js';
import { promptExtendedLoopExport, exportExtendedLoopViaServer } from './mixing/loop-export-ui.js';
import { findBestLoopSeam } from './mixing/loop-seam.mjs';
import { computeSfxVariation, hasPlaybackRateEffect, isSfxTrackElement } from './mixing/sfx-variation.mjs';
import {
    setMasterVolume,
    getMasterVolume,
    setTrackVolume,
    getTrackVolume,
    decodeAudioDataSafe,
    createRecordingTap,
    initializeAudioContext,
    releaseAudioContext,
    getAudioContext,
    resumeAudioContextIfSuspended,
    muteTrackForPause,
    unmuteTrackForPlay
} from './mixing/audio-context.js';
import { clampSeekTime, computeProgressRatio, computeTimeFromRatio, computeWheelZoomFactor, createZoomModifierTracker, formatTime as formatSafeTime, hasValidDuration, snapRegionBoundary } from './playback-guards.mjs';
import { getFadeDuration, isSfxMicroVariationEnabled } from './settings.js';
import { setAccurateTimeout, setAccurateInterval, clearAccurateTimeout, clearAccurateInterval } from './background-timer.js';
import {
    DEFAULT_REGION_COLOR,
    addSelectedRegion,
    clearSelectedRegions,
    findSelectedRegionAtTime,
    getActiveSelectedRegion,
    getAllRegionEffectKeys,
    getEffectivePlaybackTime,
    getRegionEffectKeys,
    getRegionEffectSettings,
    getRegionsAtTime,
    getSelectedRegions,
    initializeSelectedRegions,
    normalizeSelectedRegions,
    removeSelectedRegion,
    serializeSelectedRegions,
    setActiveSelectedRegion,
    setRegionEffectKeys,
    setRegionEffectSettings,
    toggleRegionEffect,
    updateSelectedRegion,
    setRegionColor
} from './mixing/selection-regions.js';
import {
    MAX_AUDIO_POOL,
    pendingHotkeyEffectsView as pendingHotkeyEffects,
    getAllSongStates,
    getPlayingSongStates,
    getSongState,
    getVisiblePlayerSongStates,
    registerSongState,
    removeSongState,
    selectEvictableAudioIds,
    shouldSkipWaveformDecode,
    songActiveEffectsView as songActiveEffects,
    songMarkerEventsView as songMarkerEvents,
    songMarkerColorsView as songMarkerColors,
    songMarkerLabelsView as songMarkerLabels,
    songMarkersView as songMarkers,
    songRegionsView as songRegions,
    songSelectionFadeEffectsView as songSelectionFadeEffects,
    songSelectionStopEffectsView as songSelectionStopEffects
} from './song-state.mjs';
let sharedAudioContext;

// Avisa a publicação do mix (mesa.js) de que algo audível mudou. Só avisa: não muda o comportamento do player.
const mixMudou = (motivo, songId) => document.dispatchEvent(new CustomEvent('jukeboxMixMudou', { detail: { motivo, songId } }));
const playerContainer = document.getElementById('player-container');
const showPlayerBtn = document.getElementById('show-player-button');
const masterVolumeSlider = document.getElementById('master-volume-slider');
const duckBtn = document.getElementById('duck-button');
const fadeAllBtn = document.getElementById('fade-all-button');
const stopAllBtn = document.getElementById('stop-all-button');
const doubleClickDelay = 300;
let lastRightClickTime = 0;
let isDragging = false;

function getSongElement(songId) {
    return getSongState(songId)?.element || null;
}

const LONG_AUDIO_SERVER_EDIT_DURATION = 10 * 60;
const AUDIO_EDIT_API_URL = 'http://localhost:3000';

const REGION_HANDLE_HIT_RADIUS_PX = 8;

const {
    toggleDucking,
    handleMasterVolumeInput,
    fadeOut,
    stopSong,
    stopAllWithFade,
    fadeTo,
    fadeIn,
    cutTo
} = criarFades({
    duckBtn,
    masterVolumeSlider,
    mixMudou,
    getSongElement,
    pauseAudioImmediately,
    updatePlayerUI,
    ensureSongAudio,
    applyAudioSeek,
    playAudioSafely
});

export { fadeOut, fadeIn, fadeTo, cutTo, stopSong, stopAllWithFade };

if (masterVolumeSlider) {
    masterVolumeSlider.addEventListener('input', handleMasterVolumeInput);
}

if (duckBtn) {
    duckBtn.addEventListener('click', toggleDucking);
}

if (fadeAllBtn) {
    // smooth global fade out using the configured fade duration
    fadeAllBtn.addEventListener('click', () => {
        const durationMs = Math.max(0, getFadeDuration() * 1000);
        getVisiblePlayerSongStates().forEach(state => {
            if (state.status === 'player-paused') state.status = 'stopped';
        });
        stopAllWithFade(durationMs);
    });
}

if (stopAllBtn) {
    // an instant, full stop for every playing song at once — separate from
    // the per-song "Fade Out", meant for when you need silence immediately
    stopAllBtn.addEventListener('click', () => {
        getPlayingSongStates().forEach(state => {
            const { id, audio } = state;
            if (audio) {
                pauseAudioImmediately(audio);
                setTrackVolume(audio, state.volume ?? getTrackVolume(audio));
            }
            const item = getSongElement(id);
            item?.classList.remove('playing');
            state.status = 'stopped';
        });
        getVisiblePlayerSongStates().forEach(state => {
            if (state.status === 'player-paused') state.status = 'stopped';
        });
        renderedTracks.forEach(track => track.cancelEffectTail());
        updatePlayerUI();
    });
}

const pendingSeekTimes = new WeakMap();
const pendingSeekListeners = new WeakSet();

function applyAudioSeek(audio, targetTime) {
    if (!audio) return;
    const safeTarget = clampSeekTime(targetTime, audio.duration);
    if (audio.readyState === 0) {
        if (safeTarget === 0) {
            pendingSeekTimes.delete(audio);
            return;
        }
        pendingSeekTimes.set(audio, safeTarget);
        if (!pendingSeekListeners.has(audio)) {
            pendingSeekListeners.add(audio);
            const flushPendingSeek = () => {
                pendingSeekListeners.delete(audio);
                const pending = pendingSeekTimes.get(audio);
                if (pending === undefined) return;
                pendingSeekTimes.delete(audio);
                if (audio.readyState > 0) {
                    audio.currentTime = clampSeekTime(pending, audio.duration);
                }
            };
            audio.addEventListener('loadedmetadata', flushPendingSeek, { once: true });
            audio.addEventListener('canplay', flushPendingSeek, { once: true });
        }
        return;
    }

    pendingSeekTimes.delete(audio);
    audio.currentTime = safeTarget;
}

function playAudioSafely(audio) {
    // Attach the Web Audio graph before audio.play() starts streaming so every
    // playing track uses the same pipeline from the first sample. Deferring
    // attachment until the first Smooth Skip or Smooth Loop toggle rewires
    // WebKitGTK/GStreamer mid-playback and causes an audible volume drop.
    initializeAudioContext(audio);
    // Resume AudioContext without awaiting so audio.play() stays synchronous
    // inside the user gesture and never stalls in WebKitGTK.
    void resumeAudioContextIfSuspended();
    unmuteTrackForPlay(audio);
    return audio.play();
}

function pauseAudioImmediately(audio) {
    if (!audio) return;
    muteTrackForPause(audio);
    audio.pause();
}

function createAudioElement(audioUrl, songId, songItem) {
    const audio = new Audio(audioUrl);
    // Load metadata on demand when the audio element is lazily created so
    // GStreamer/WebKitGTK can resolve duration and seek ranges cleanly.
    audio.preload = 'metadata';
    audio.volume = 1;

    audio.addEventListener('loadedmetadata', () => {
        renderedTracks.get(songId)?.refresh();
    });

    audio.addEventListener('error', () => {
        const mediaError = audio.error;
        console.error('Audio playback/media error:', {
            songId,
            src: audio.currentSrc || audio.src,
            code: mediaError?.code ?? null,
            message: mediaError?.message || 'Erro de mídia desconhecido'
        });
        const state = getSongState(songId);
        if (state) {
            state.status = 'stopped';
        }
        songItem?.classList.remove('playing');
        updatePlayerUI();
    });
    
    audio.addEventListener('pause', () => {
        const state = getSongState(songId);
        if (state?.status === 'playing') {
            state.status = 'stopped';
            state.currentTime = audio.currentTime;
        }
        const reachedNaturalEnd = !audio.loop && Number.isFinite(audio.duration) &&
            audio.duration > 0 && audio.currentTime >= audio.duration - 0.05;
        if (reachedNaturalEnd) {
            songItem?.classList.remove('playing');
            renderedTracks.get(songId)?.beginEffectTail();
        }
        updatePlayerUI();
    });
    
    audio.addEventListener('ended', () => {
        // A natural finish must behave like a real stop. Merely refreshing
        // the player left the grid item green because its state class and
        // active-audio entry were never cleared.
        const state = getSongState(songId);
        if (state) {
            state.status = 'stopped';
            state.currentTime = 0;
        }
        songItem?.classList.remove('playing');
        renderedTracks.get(songId)?.beginEffectTail();
        updatePlayerUI();
    });
    
    audio.addEventListener('play', () => {
        const state = getSongState(songId);
        if (state) state.status = 'playing';
        updatePlayerUI();
    });

    // o mix publicado (mesa.js) acompanha o que o elemento faz: tocar, pausar, buscar, mudar a taxa e o volume
    ['play', 'pause', 'ended', 'seeked', 'ratechange', 'volumechange'].forEach(nome => {
        audio.addEventListener(nome, () => mixMudou(nome === 'volumechange' ? 'volume' : nome, songId));
    });
    
    return audio;
}

const sfxVariedAudios = new WeakSet();

export function applySfxMicroVariation(audio, songItem, state) {
    if (!audio || !state) return false;
    const baseVolume = state.volume ?? 1;
    const activeEffects = state.activeEffects || [];
    const rateControlled = hasPlaybackRateEffect(activeEffects);

    if (!isSfxMicroVariationEnabled() || !isSfxTrackElement(songItem)) {
        if (sfxVariedAudios.has(audio)) {
            sfxVariedAudios.delete(audio);
            if (!rateControlled) {
                audio.playbackRate = 1;
                audio.preservesPitch = true;
            }
            setTrackVolume(audio, baseVolume);
        }
        return false;
    }

    const { playbackRate, preservesPitch, volume } = computeSfxVariation(baseVolume);
    if (!rateControlled) {
        audio.preservesPitch = preservesPitch;
        audio.playbackRate = playbackRate;
    }
    setTrackVolume(audio, volume);
    sfxVariedAudios.add(audio);
    return true;
}

function toggleAudio(audioElement, songItem) {
    const songId = songItem.dataset.songId;
    const state = getSongState(songId);
    if (!state) return;

    if (audioElement.paused) {
        // restore saved time when resuming
        applyAudioSeek(audioElement, state.currentTime);
        // restore saved volume (or apply subtle SFX micro-variation)
        if (!applySfxMicroVariation(audioElement, songItem, state)) {
            setTrackVolume(audioElement, state.volume ?? 1);
        }
        songItem.classList.add('playing');
        state.status = 'playing';
        playAudioSafely(audioElement).catch(error => {
            state.status = 'stopped';
            songItem.classList.remove('playing');
            console.error('Error playing audio:', error);
            updatePlayerUI();
        });
    } else {
        // save time and volume when pausing
        state.currentTime = audioElement.currentTime;
        renderedTracks.get(songId)?.restoreTransientVolume();
        if (!sfxVariedAudios.has(audioElement)) {
            state.volume = getTrackVolume(audioElement);
        } else {
            setTrackVolume(audioElement, state.volume ?? 1);
        }
        state.status = 'stopped';
        pauseAudioImmediately(audioElement);
        songItem.classList.remove('playing');
    }
}

function evictSongAudio(songId) {
    const state = getSongState(songId);
    if (!state || !state.audio) return false;
    if (state.status === 'playing' || state.status === 'player-paused') return false;

    cancelWaveformGeneration(songId);
    const audio = state.audio;
    activeFadeTargets.delete(audio);
    releaseAudioContext(audio);
    pauseAudioImmediately(audio);
    audio.removeAttribute('src');
    audio.load();

    if (state.audioBlobUrl) {
        URL.revokeObjectURL(state.audioBlobUrl);
        state.audioBlobUrl = null;
    }
    if (state.element?.dataset?.audioUrl?.startsWith('blob:')) {
        delete state.element.dataset.audioUrl;
    }
    state.audio = null;
    return true;
}

export function ensureSongAudio(songId) {
    const state = getSongState(songId);
    if (!state) return null;

    state.lastUsedAt = Date.now();
    if (state.audio) return state.audio;

    let audioUrl = state.audioStaticUrl || null;
    if (!audioUrl) {
        const fileOrBlob = state.audioFile || state.audioSource;
        if (fileOrBlob) {
            if (!state.audioBlobUrl) {
                state.audioBlobUrl = URL.createObjectURL(fileOrBlob);
            }
            audioUrl = state.audioBlobUrl;
        } else if (state.element?.dataset?.audioUrl) {
            audioUrl = state.element.dataset.audioUrl;
        }
    }

    if (!audioUrl) return null;

    if (state.element) {
        state.element.dataset.audioUrl = audioUrl;
    }

    const audio = createAudioElement(audioUrl, songId, state.element);
    state.audio = audio;

    const evictIds = selectEvictableAudioIds(getAllSongStates(), MAX_AUDIO_POOL, songId);
    evictIds.forEach(evictSongAudio);

    return audio;
}

function addClickListenerToSongItem(songItem) {
    songItem.addEventListener('click', (event) => {
        if (event.target.classList.contains('title-input')) {
            return;
        }
        const songId = songItem.dataset.songId;
        const state = getSongState(songId);
        if (state?.status === 'player-paused') {
            state.status = 'stopped';
            updatePlayerUI();
            return;
        }
        const audio = ensureSongAudio(songId);
        if (!audio) return;
        toggleAudio(audio, songItem);
        updatePlayerUI();
    });
}

function addSongToPlayer(songElement, audioFile, imageFile = null, options = {}) {
    const songId = `song-${Date.now()}-${Math.random()}`;
    songElement.dataset.songId = songId;

    registerSongState(songId, {
        audio: null,
        audioSource: audioFile || null,
        audioFile: audioFile || null,
        audioFileHandle: options.audioFileHandle || null,
        audioStaticUrl: options.audioStaticUrl || null,
        audioBlobUrl: null,
        imageSource: imageFile || null,
        thumbnailFile: imageFile || null,
        thumbnailStaticUrl: options.thumbnailStaticUrl || null,
        thumbnailBlobUrl: null,
        lastUsedAt: 0,
        element: songElement,
        volume: 1,
        currentTime: 0
    });
    addClickListenerToSongItem(songElement);
}

function createAudioEditIndicator(message) {
    const indicator = document.createElement('div');
    indicator.className = 'audio-edit-indicator';
    indicator.textContent = message;
    document.body.appendChild(indicator);
    return indicator;
}

function ensureSharedAudioContext() {
    if (!sharedAudioContext) {
        sharedAudioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    return sharedAudioContext;
}

function waitForAudioMetadata(audio) {
    return new Promise((resolve, reject) => {
        const cleanup = () => {
            audio.removeEventListener('loadedmetadata', handleLoaded);
            audio.removeEventListener('error', handleError);
        };
        const handleLoaded = () => {
            cleanup();
            resolve();
        };
        const handleError = () => {
            cleanup();
            reject(new Error('Não foi possível carregar o áudio editado.'));
        };
        audio.addEventListener('loadedmetadata', handleLoaded);
        audio.addEventListener('error', handleError);
        audio.load();
    });
}

const activeSmoothSkips = new WeakSet();
// Avanço suave em andamento: elemento principal -> a segunda faixa do crossfade (o mesmo arquivo, no destino do marcador).
const smoothSkipSecundarios = new Map();

const {
    confirmRegionDeletion,
    encodeAudioWithoutRegion,
    smoothSkipToMarker,
    createMarkerContextMenu
} = criarMenuMarcador({
    audioEditApiUrl: AUDIO_EDIT_API_URL,
    longAudioServerEditDuration: LONG_AUDIO_SERVER_EDIT_DURATION,
    ensureSharedAudioContext,
    encodeMp3,
    activeSmoothSkips,
    smoothSkipSecundarios,
    mixMudou
});

export { addSongToPlayer, getMarkers, setMarkers };

document.addEventListener('genresUpdated', () => {
    updatePlayerUI();
});

function updateShowPlayerButtonLabel(activeCount = renderedTracks.size) {
    if (!showPlayerBtn || !playerContainer) return;
    const isOpen = playerContainer.classList.contains('active');
    showPlayerBtn.setAttribute('aria-expanded', String(isOpen));
    if (isOpen) {
        showPlayerBtn.textContent = activeCount > 0 ? `Ocultar player (${activeCount})` : 'Ocultar player';
    } else {
        showPlayerBtn.textContent = activeCount > 0 ? `Player (${activeCount})` : 'Mostrar player';
    }
}

function showPlayer() {
    const isOpen = playerContainer.classList.toggle('active');
    playerContainer.classList.toggle('showBtn', isOpen);
    updateShowPlayerButtonLabel();
}
window.showPlayer = showPlayer;


playerContainer.addEventListener('contextmenu', (event) => {
    event.preventDefault();
})

const renderedTracks = new Map(); // songId -> { trackDiv, refresh, cleanup, zoomByWheel }

const zoomModifier = createZoomModifierTracker();
{
    const keyTargets = new Set([window]);
    let blurTarget = window;
    try {
        if (window.parent && window.parent !== window) keyTargets.add(window.parent);
        if (window.top && window.top !== window) {
            keyTargets.add(window.top);
            blurTarget = window.top;
        }
    } catch {
        // Cross-origin host frame: stay scoped to our own window.
    }

    keyTargets.forEach(target => {
        target.addEventListener('keydown', zoomModifier.onKeyDown, { capture: true });
        target.addEventListener('keyup', zoomModifier.onKeyUp, { capture: true });
    });
    window.addEventListener('pointermove', zoomModifier.onPointer, { capture: true, passive: true });
    window.addEventListener('mousemove', zoomModifier.onPointer, { capture: true, passive: true });
    window.addEventListener('pointerdown', zoomModifier.onPointer, { capture: true, passive: true });
    blurTarget.addEventListener('blur', zoomModifier.reset);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) zoomModifier.reset();
    });
}

const playerPanel = document.getElementById('player-container');
if (playerPanel) {
    const isPointerOverPlayerPanel = (event) => {
        if (playerPanel.contains(event.target)) return true;
        const rect = playerPanel.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        return (
            event.clientX >= rect.left &&
            event.clientX <= rect.right &&
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom
        );
    };

    // Capture Ctrl/Cmd+wheel at window level whenever the pointer is over the
    // player panel so neither the browser nor WebKitGTK hijacks it for page
    // zoom, even when WebKitGTK omits ctrlKey on WheelEvent or when the pointer
    // is over a floating tooltip/padding around a track.
    window.addEventListener('wheel', event => {
        if (!zoomModifier.isActive(event)) return;
        if (renderedTracks.size === 0) return;
        if (!isPointerOverPlayerPanel(event)) return;

        event.preventDefault();
        event.stopPropagation();

        let targetTrack = null;
        const hitTrackEl = event.target?.closest?.('.track-item');
        if (hitTrackEl?.dataset?.songId) {
            targetTrack = renderedTracks.get(hitTrackEl.dataset.songId) || null;
        }
        if (!targetTrack) {
            let closestDistance = Infinity;
            renderedTracks.forEach(track => {
                const rect = track.trackDiv?.getBoundingClientRect?.();
                if (!rect || rect.height <= 0) return;
                const centerY = rect.top + rect.height / 2;
                const dist = Math.abs(event.clientY - centerY);
                if (dist < closestDistance) {
                    closestDistance = dist;
                    targetTrack = track;
                }
            });
        }
        targetTrack?.zoomByWheel?.(event);
    }, { capture: true, passive: false });
}

function updatePlayerUI() {
    const playerContainer = document.getElementById('track-list');

    // The grid is a projection of SongState, never a second source of truth.
    getAllSongStates().forEach(state => {
        const isActuallyPlaying = state.status === 'playing' && !state.audio?.paused;
        state.element?.classList.toggle('playing', isActuallyPlaying);
    });

    const currentVisibleIds = new Set(
        getVisiblePlayerSongStates()
            .filter(state => state.status === 'player-paused' || !state.audio?.paused)
            .map(state => state.id)
    );

    // tear down tracks that are no longer playing: remove the listener we
    // attached to the (long-lived) audio element and deactivate its effects,
    // otherwise both keep piling up in memory every time this runs
    renderedTracks.forEach((track, songId) => {
        if (!currentVisibleIds.has(songId) && !track.isEffectTailActive()) {
            track.cleanup();
            renderedTracks.delete(songId);
        }
    });

    // create tracks that just started playing, lightly refresh ones already rendered
    currentVisibleIds.forEach(songId => {
        const audio = getSongState(songId)?.audio;
        if (!audio) return;
        if (renderedTracks.has(songId)) {
            renderedTracks.get(songId).refresh();
        } else {
            const track = createTrackUI(songId, audio, playerContainer);
            renderedTracks.set(songId, track);
        }
    });

    updateShowPlayerButtonLabel(renderedTracks.size);
    document.dispatchEvent(new Event('playbackUpdated'));
}

function createTrackUI(songId, audio, playerContainer) {
    const getExactTime = (event, element) => {
        const rect = element.getBoundingClientRect();
        if (!hasValidDuration(audio.duration) || rect.width <= 0) return 0;
        const mouseX = event.clientX - rect.left;
        return computeTimeFromRatio(mouseX / rect.width, audio.duration) ?? 0;
    };

    const formatPlaybackTime = (timeInSeconds) => formatSafeTime(timeInSeconds, {
        includeHours: true,
        fallback: '00:00'
    });

    const trackDiv = document.createElement('div');
    trackDiv.className = 'track-item';
    trackDiv.dataset.songId = songId;
    let effectTailTimer = null;
    let effectTailActive = false;

    const cancelEffectTail = () => {
        if (effectTailTimer !== null) clearAccurateTimeout(effectTailTimer);
        effectTailTimer = null;
        effectTailActive = false;
    };

    const songElement = getSongElement(songId);
    
    const titleContainer = document.createElement('div');
    titleContainer.className = 'track-title-container';
    titleContainer.style.display = 'flex';
    titleContainer.style.flexDirection = 'column';
    titleContainer.style.gap = '2px';
    
    const getSongTitle = () => {
        let songTitle = songElement.querySelector('input').value;
        if (songTitle.length > 15) {
            songTitle = songTitle.substring(0, 15) + "...";
        }
        return songTitle;
    };

    const titleSpan = document.createElement('span');
    titleSpan.textContent = getSongTitle();
    titleContainer.appendChild(titleSpan);

    const timeDisplay = document.createElement('span');
    timeDisplay.className = 'track-time-display';
    const updateTimeDisplay = (explicitTime) => {
        const displayedTime = Number.isFinite(explicitTime) ? explicitTime : audio.currentTime;
        const currentTime = formatPlaybackTime(displayedTime);
        const totalTime = Number.isFinite(audio.duration) && audio.duration > 0
            ? formatPlaybackTime(audio.duration)
            : '--:--';
        timeDisplay.textContent = `${currentTime} / ${totalTime}`;
        timeDisplay.setAttribute('aria-label', `${currentTime} de ${totalTime}`);
    };
    updateTimeDisplay();
    titleContainer.appendChild(timeDisplay);
    
    const tags = songElement.getAttribute('data-tags');
    if (tags && tags.trim() !== '') {
        const tagsSpan = document.createElement('span');
        tagsSpan.textContent = tags.split(',').join(' + ');
        tagsSpan.style.fontSize = '0.7em';
        tagsSpan.style.color = 'var(--apagado)';
        titleContainer.appendChild(tagsSpan);
    }
    
    trackDiv.appendChild(titleContainer);

    const pauseButton = document.createElement('button');
    pauseButton.type = 'button';
    pauseButton.className = 'track-pause-button';
    pauseButton.textContent = '⏸';
    pauseButton.title = 'Pausar';
    pauseButton.setAttribute('aria-label', `Pausar ${getSongTitle()}`);
    pauseButton.addEventListener('click', event => {
        event.stopPropagation();
        const state = getSongState(songId);
        if (!state) return;
        if (audio.paused) {
            state.status = 'playing';
            songElement?.classList.add('playing');
            playAudioSafely(audio).then(() => {
                updatePlayerUI();
            }).catch(error => {
                state.status = 'player-paused';
                songElement?.classList.remove('playing');
                console.error('Error resuming audio:', error);
                updatePlayerUI();
            });
        } else {
            state.currentTime = audio.currentTime;
            state.status = 'player-paused';
            songElement?.classList.remove('playing');
            pauseAudioImmediately(audio);
            updatePlayerUI();
        }
    });
    const updatePauseButton = () => {
        const paused = audio.paused;
        pauseButton.textContent = paused ? '▶' : '⏸';
        pauseButton.title = paused ? 'Retomar' : 'Pausar';
        pauseButton.setAttribute('aria-label', `${paused ? 'Retomar' : 'Pausar'} ${getSongTitle()}`);
        pauseButton.classList.toggle('paused', paused);
    };
    updatePauseButton();
    trackDiv.appendChild(pauseButton);

    const pinButton = document.createElement('button');
    pinButton.type = 'button';
    pinButton.className = 'track-pin-button';
    pinButton.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6a1 1 0 0 1 1-1h1V3H7v2h1a1 1 0 0 1 1 1z"/></svg>`;
    const updatePinButton = () => {
        const pinned = Boolean(getSongState(songId)?.pinnedAcrossScenes);
        pinButton.classList.toggle('pinned', pinned);
        pinButton.setAttribute('aria-pressed', String(pinned));
        pinButton.title = pinned
            ? 'Camada fixada: continua tocando ao trocar de cena (clique para soltar)'
            : 'Fixar camada: continua tocando ao trocar de cena';
        pinButton.setAttribute('aria-label', `${pinned ? 'Soltar' : 'Fixar'} ${getSongTitle()} entre cenas`);
    };
    pinButton.addEventListener('click', event => {
        event.stopPropagation();
        const state = getSongState(songId);
        if (!state) return;
        state.pinnedAcrossScenes = !state.pinnedAcrossScenes;
        updatePinButton();
    });
    updatePinButton();
    trackDiv.appendChild(pinButton);

    const progressContainer = document.createElement('div');
    progressContainer.className = 'progress-container';

    const timeTooltip = document.createElement('div');
    timeTooltip.className = 'time-tooltip';
    timeTooltip.style.display = 'none';
    progressContainer.appendChild(timeTooltip);

    const waveformCanvas = document.createElement('canvas');
    waveformCanvas.className = 'waveform-canvas';
    waveformCanvas.width = MAX_WAVEFORM_WIDTH;
    waveformCanvas.height = 30;
    progressContainer.appendChild(waveformCanvas);

    const progressBar = document.createElement('input');
    progressBar.type = 'range';
    progressBar.min = 0;
    progressBar.max = hasValidDuration(audio.duration) ? audio.duration : 100;
    progressBar.step = 0.001;
    progressBar.value = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    progressBar.className = 'progress-bar';
    progressBar.audio = audio;
    progressContainer.appendChild(progressBar);

    const zoomIndicator = document.createElement('button');
    zoomIndicator.type = 'button';
    zoomIndicator.className = 'timeline-zoom-indicator';
    zoomIndicator.title = 'Clique para redefinir o zoom (1×)';
    zoomIndicator.hidden = true;
    progressContainer.appendChild(zoomIndicator);

    const {
        getTimelineZoom,
        syncWaveformResolution,
        updateZoomIndicator,
        zoomByWheel,
        limpar: limparZoom
    } = criarZoom({
        audio,
        progressContainer,
        waveformCanvas,
        progressBar,
        zoomIndicator,
        zoomModifier,
        getExactTime: (event, canvas) => getExactTime(event, canvas),
        getHoverState: () => getHoverState()
    });

    const {
        getHoverState,
        setHoveredMarker,
        getCurrentMarkerTolerance,
        snapRegionTime,
        findMarkerIndexAtTime,
        getRegionHandleAtClientX,
        updateRegionHandleCursor,
        refreshWaveformOverlay,
        limpar: limparRegioes
    } = criarRegioes({
        songId,
        audio,
        progressContainer,
        progressBar,
        waveformCanvas,
        timeTooltip,
        regionHandleHitRadiusPx: REGION_HANDLE_HIT_RADIUS_PX,
        formatTime,
        getExactTime: (event, canvas) => getExactTime(event, canvas),
        updateTimeDisplay: () => updateTimeDisplay(),
        applyAudioSeek
    });

    // Older presets stored one { start, end } object. Initialization accepts
    // that shape and transparently migrates it to the multi-region list.
    const savedRegions = initializeSelectedRegions(progressBar, songRegions[songId]);
    // Migrate the previous song-wide effect model only when the saved
    // regions do not already carry their own configuration.
    const legacyEffectKeys = Array.isArray(songActiveEffects[songId])
        ? songActiveEffects[songId]
        : [];
    const legacyEffectSettings = getSongState(songId)?.effectSettings || {};
    if (savedRegions.length > 0 && savedRegions.every(region => region.effects.length === 0) &&
        legacyEffectKeys.length > 0) {
        savedRegions.forEach(region => {
            region.effects = [...legacyEffectKeys];
            region.effectSettings = structuredClone(legacyEffectSettings);
        });
    }
    if (savedRegions.length > 0 &&
        !savedRegions.some(region => region.playAndFadeOut || region.playAndStop)) {
        const legacyFade = Boolean(songSelectionFadeEffects[songId]);
        const legacyStop = Boolean(songSelectionStopEffects[songId]) && !legacyFade;
        if (legacyFade || legacyStop) {
            savedRegions.forEach(region => {
                region.playAndFadeOut = legacyFade;
                region.playAndStop = legacyStop;
            });
        }
    }

    trackDiv.appendChild(progressContainer);

    const volumeControl = document.createElement('input');
    volumeControl.type = 'range';
    volumeControl.min = 0;
    volumeControl.max = 1;
    volumeControl.step = 0.01;
    const initialVolume = getSongState(songId)?.volume ?? getTrackVolume(audio);
    volumeControl.value = initialVolume;
    volumeControl.className = 'volume-slider';
    trackDiv.appendChild(volumeControl);
    
    updateVolumeSlider(volumeControl);
    setTrackVolume(audio, initialVolume);

    const formatTime = (timeInSeconds) => formatSafeTime(timeInSeconds, {
        showMilliseconds: getTimelineZoom() >= 4,
        fallback: '--:--'
    });

    progressBar.addEventListener('input', () => {
        const nextTime = Number(progressBar.value);
        if (Number.isFinite(nextTime)) {
            applyAudioSeek(audio, nextTime);
        }
        updateTimeDisplay();
    });

    volumeControl.addEventListener('input', () => {
        const newVolume = parseFloat(volumeControl.value);
        // if a fade is running on this audio, aim it at the new value instead
        // of setting volume directly, otherwise the fade overwrites this on
        // its very next animation frame
        const redirected = redirectFadeTarget(audio, newVolume);
        if (!redirected) {
            setTrackVolume(audio, newVolume);
        }
        if (songId) {
            const state = getSongState(songId);
            if (state) state.volume = newVolume;
        }
        updateVolumeSlider(volumeControl);
    });
    
    const { limpar: limparEventosMarcador } = criarEventosMarcador({
        songId,
        audio,
        progressBar,
        audioEffects,
        activeSmoothSkips,
        fadeOut,
        stopSong,
        smoothSkipToMarker,
        updateTimeDisplay,
        refreshWaveformOverlay
    });

    progressBar.addEventListener('contextmenu', (event) => {
        event.preventDefault();
    });
    
    const fadeSelecao = criarFadeSelecao({
        songId,
        audio,
        progressBar,
        songElement,
        savedRegions,
        pauseAudioImmediately,
        updatePlayerUI
    });
    const {
        refreshSelectionActionFlags,
        startSelectionFadeMonitor,
        restoreSelectionFadeVolume,
        isEmFade,
        limpar: limparFadeSelecao
    } = fadeSelecao;

    const {
        deleteSelectedRegion,
        previewLoopSeam,
        refineLoopSeam,
        exportExtendedLoop,
        removeCurrentSelectedRegion
    } = criarLoop({
        songId,
        audio,
        progressBar,
        songElement,
        audioEditApiUrl: AUDIO_EDIT_API_URL,
        confirmRegionDeletion,
        encodeAudioWithoutRegion,
        createAudioEditIndicator,
        waitForAudioMetadata,
        pauseAudioImmediately,
        updatePlayerUI,
        applyAudioSeek,
        playAudioSafely,
        refreshWaveformOverlay,
        fadeSelecao,
        persistRegionConfiguration: () => persistRegionConfiguration(),
        syncRegionAudioEffects: force => syncRegionAudioEffects(force),
        toggleActiveRegionEffect: key => toggleActiveRegionEffect(key)
    });

    let syncRegionAudioEffects = () => {};
    let defaultEffectSettings = {};

    const persistRegionConfiguration = () => {
        refreshSelectionActionFlags();
        const { selectionFadeEnabled, selectionStopEnabled } = fadeSelecao.getFlags();
        songSelectionFadeEffects[songId] = selectionFadeEnabled;
        songSelectionStopEffects[songId] = selectionStopEnabled;
        songRegions[songId] = serializeSelectedRegions(progressBar);
        songActiveEffects[songId] = getAllRegionEffectKeys(progressBar);
        mixMudou('regiao', songId);
    };

    const isActiveRegionEffectEnabled = key =>
        getRegionEffectKeys(progressBar).includes(key);

    const toggleActiveRegionEffect = key => {
        const region = getActiveSelectedRegion(progressBar);
        if (!region) return false;

        const conflicts = {
            loop: ['smoothLoop'],
            smoothLoop: ['loop'],
            speed: ['nightcore'],
            nightcore: ['speed', 'hell'],
            hell: ['nightcore']
        };
        const willEnable = !region.effects.includes(key);
        if (willEnable) {
            region.effects = region.effects.filter(candidate => !conflicts[key]?.includes(candidate));
            if (region.effectSettings[key] === undefined && defaultEffectSettings[key] !== undefined) {
                region.effectSettings[key] = structuredClone(defaultEffectSettings[key]);
            }
        }

        const enabled = toggleRegionEffect(progressBar, region, key);
        persistRegionConfiguration();
        syncRegionAudioEffects(true);
        return enabled;
    };

    const audioEffects = setupAudioEffects(audio, progressBar, {
        initialVolume,
        isPlayAndFadeOutActive: () => Boolean(getActiveSelectedRegion(progressBar)?.playAndFadeOut),
        togglePlayAndFadeOut: () => {
            const region = getActiveSelectedRegion(progressBar);
            if (!region) return false;
            region.playAndFadeOut = !region.playAndFadeOut;
            if (region.playAndFadeOut) {
                region.playAndStop = false;
                selectionStopArmed = false;
                selectionStopRegion = null;
                startSelectionFadeMonitor();
            } else {
                restoreSelectionFadeVolume();
            }
            refreshSelectionActionFlags();
            songSelectionFadeEffects[songId] = selectionFadeEnabled;
            songSelectionStopEffects[songId] = selectionStopEnabled;
            persistRegionConfiguration();
            return region.playAndFadeOut;
        },
        isPlayAndStopActive: () => Boolean(getActiveSelectedRegion(progressBar)?.playAndStop),
        togglePlayAndStop: () => {
            const region = getActiveSelectedRegion(progressBar);
            if (!region) return false;
            region.playAndStop = !region.playAndStop;
            if (region.playAndStop) {
                region.playAndFadeOut = false;
                restoreSelectionFadeVolume();
            }

            const currentRegion = findSelectedRegionAtTime(progressBar, audio.currentTime);
            selectionStopArmed = region.playAndStop && currentRegion?.id === region.id;
            selectionStopRegion = selectionStopArmed ? {
                regionId: region.id,
                regionStart: region.start,
                regionEnd: region.end
            } : null;
            refreshSelectionActionFlags();
            songSelectionFadeEffects[songId] = selectionFadeEnabled;
            songSelectionStopEffects[songId] = selectionStopEnabled;
            persistRegionConfiguration();
            if (region.playAndStop) startSelectionFadeMonitor();
            return region.playAndStop;
        },
        isRegionEffectActive: isActiveRegionEffectEnabled,
        toggleRegionEffect: toggleActiveRegionEffect,
        loadRegionEffectSettings: (key, effect) => {
            const settings = getRegionEffectSettings(progressBar)[key] ?? defaultEffectSettings[key];
            if (settings !== undefined) effect.applySettings?.(settings);
        },
        getRegionEffectSettings: key => getRegionEffectSettings(progressBar)[key] ?? defaultEffectSettings[key],
        saveRegionEffectSettings: (key, settings) => {
            const region = getActiveSelectedRegion(progressBar);
            if (!region) return;
            setRegionEffectSettings(progressBar, region, key, settings);
            persistRegionConfiguration();
            syncRegionAudioEffects(true);
        },
        getRegionColor: () => getActiveSelectedRegion(progressBar)?.color || DEFAULT_REGION_COLOR,
        setRegionColor: color => {
            const region = getActiveSelectedRegion(progressBar);
            if (!region) return DEFAULT_REGION_COLOR;
            const updatedColor = setRegionColor(progressBar, region, color);
            persistRegionConfiguration();
            updateProgressBarGradient(progressBar, audio);
            requestAnimationFrame(() => {
                refreshWaveformOverlay();
            });
            return updatedColor;
        },
        defaultRegionColor: DEFAULT_REGION_COLOR,
        previewLoopSeam,
        refineLoopSeam,
        exportExtendedLoop,
        deleteSelectedRegion,
        removeSelectedRegion: removeCurrentSelectedRegion
    });
    defaultEffectSettings = structuredClone(audioEffects.getEffectSettings());

    const effectConflicts = {
        loop: new Set(['smoothLoop']),
        smoothLoop: new Set(['loop']),
        speed: new Set(['nightcore']),
        nightcore: new Set(['speed', 'hell']),
        hell: new Set(['nightcore'])
    };
    const legacySpeedFactors = {
        speed075: 0.75,
        speed090: 0.9,
        speed110: 1.1,
        speed125: 1.25
    };
    let runtimeEffectSignature = '';
    let regionEffectTimerId = null;

    syncRegionAudioEffects = (force = false) => {
        const effectiveTime = getEffectivePlaybackTime(progressBar, audio);
        const regions = getRegionsAtTime(progressBar, effectiveTime)
            .sort((left, right) => {
                if (left.id === progressBar.activeRegionId) return -1;
                if (right.id === progressBar.activeRegionId) return 1;
                return (left.end - left.start) - (right.end - right.start);
            });
        const assignments = new Map();

        regions.forEach(region => {
            region.effects.forEach(storedKey => {
                const key = legacySpeedFactors[storedKey] !== undefined ? 'speed' : storedKey;
                if (!audioEffects.hasEffect(key) || assignments.has(key)) return;
                const conflicts = effectConflicts[key];
                if ([...assignments.keys()].some(activeKey => conflicts?.has(activeKey))) return;
                assignments.set(key, region);
            });
        });
        if (!assignments.has('reverse') && audioEffects.isReversePlaying?.()) {
            const previousRegionId = progressBar.runtimeEffectRegionIds?.reverse;
            const previousRegion = getSelectedRegions(progressBar)
                .find(region => region.id === previousRegionId && region.effects.includes('reverse'));
            if (previousRegion) {
                assignments.set('reverse', previousRegion);
            }
        }
        ['loop', 'smoothLoop'].forEach(key => {
            if (assignments.has(key)) return;
            const previousRegionId = progressBar.runtimeEffectRegionIds?.[key];
            const previousRegion = getSelectedRegions(progressBar)
                .find(region => region.id === previousRegionId && region.effects.includes(key));
            if (!previousRegion) return;

            const isCrossfading = key === 'smoothLoop' && audioEffects.hasEffect('smoothLoop') &&
                audioEffects.isCrossfading?.();

            if (isCrossfading) {
                assignments.set(key, previousRegion);
                return;
            }

            if (audio.currentTime >= previousRegion.start) {
                if (audio.currentTime <= previousRegion.end + 0.5) {
                    assignments.set(key, previousRegion);
                } else if (!audio.seeking && !audio.paused && !activeSmoothSkips.has(audio) && audio.currentTime > previousRegion.end) {
                    assignments.set(key, previousRegion);
                    audio.currentTime = previousRegion.start;
                }
            }
        });


        const keys = [...assignments.keys()];
        const settings = {};
        const runtimeRegionIds = {};
        assignments.forEach((region, key) => {
            runtimeRegionIds[key] = region.id;
            const configured = region.effectSettings[key];
            if (configured !== undefined) {
                settings[key] = configured;
            } else if (key === 'speed') {
                const legacyKey = region.effects.find(candidate => legacySpeedFactors[candidate] !== undefined);
                settings.speed = legacyKey
                    ? { speedFactor: legacySpeedFactors[legacyKey] }
                    : defaultEffectSettings.speed;
            } else if (defaultEffectSettings[key] !== undefined) {
                settings[key] = defaultEffectSettings[key];
            }
        });

        const signature = JSON.stringify([keys, runtimeRegionIds, settings]);
        if (!force && signature === runtimeEffectSignature) return;
        const efeitosMudaram = signature !== runtimeEffectSignature;
        runtimeEffectSignature = signature;
        progressBar.runtimeEffectRegionIds = runtimeRegionIds;
        audioEffects.setEffectSettings(settings);
        audioEffects.setActiveEffectKeys(keys);
        if (efeitosMudaram) mixMudou('efeitos', songId);
        if (force && !audio.paused) {
            const hasRegionEffects = getSelectedRegions(progressBar).some(region => region.effects.length > 0);
            if (hasRegionEffects && regionEffectTimerId === null) {
                regionEffectTimerId = setAccurateInterval(monitorRegionEffects, 25);
            } else if (!hasRegionEffects) {
                stopRegionEffectMonitor();
            }
        }
    };
    progressBar._syncRegionAudioEffects = syncRegionAudioEffects;

    const monitorRegionEffects = () => {
        if (audio.paused) {
            stopRegionEffectMonitor();
            return;
        }
        syncRegionAudioEffects();
    };
    const startRegionEffectMonitor = () => {
        syncRegionAudioEffects(true);
        const hasRegionEffects = getSelectedRegions(progressBar).some(region => region.effects.length > 0);
        if (hasRegionEffects && !audio.paused && regionEffectTimerId === null) {
            regionEffectTimerId = setAccurateInterval(monitorRegionEffects, 25);
        } else if (!hasRegionEffects) {
            stopRegionEffectMonitor();
        }
    };
    const stopRegionEffectMonitor = () => {
        if (regionEffectTimerId !== null) {
            clearAccurateInterval(regionEffectTimerId);
            regionEffectTimerId = null;
        }
    };
    audio.addEventListener('play', startRegionEffectMonitor);
    audio.addEventListener('timeupdate', syncRegionAudioEffects);
    audio.addEventListener('seeking', syncRegionAudioEffects);
    audio.addEventListener('pause', stopRegionEffectMonitor);
    syncRegionAudioEffects(true);

    let waitingForHotkeyMetadata = false;
    const handleHotkeyEffectsMetadata = () => {
        waitingForHotkeyMetadata = false;
        const requestedEffects = pendingHotkeyEffects.get(songId);
        if (requestedEffects) applyHotkeyEffectSelection(requestedEffects);
    };
    const applyHotkeyEffectSelection = (effectKeys = []) => {
        const requestedEffects = [...new Set(effectKeys.filter(key => typeof key === 'string'))];

        if (requestedEffects.length > 0 && (!Number.isFinite(audio.duration) || audio.duration <= 0)) {
            pendingHotkeyEffects.set(songId, requestedEffects);
            if (!waitingForHotkeyMetadata) {
                waitingForHotkeyMetadata = true;
                audio.addEventListener('loadedmetadata', handleHotkeyEffectsMetadata, { once: true });
            }
            return false;
        }

        pendingHotkeyEffects.delete(songId);
        selectionFadeEnabled = false;
        selectionStopEnabled = false;
        selectionStopArmed = false;
        selectionStopRegion = null;
        delete songSelectionFadeEffects[songId];
        delete songSelectionStopEffects[songId];

        if (requestedEffects.length === 0) {
            clearSelectedRegions(progressBar);
            delete songRegions[songId];
            delete songActiveEffects[songId];
            syncRegionAudioEffects(true);
            progressBar.style.background = '#333';
        } else {
            // Keep a small gap before the real media end. This prevents the
            // browser's natural ended event from racing a loop at the exact
            // same timestamp, while still selecting 98%+ of short sounds.
            const endPadding = Math.min(0.1, audio.duration * 0.02);
            clearSelectedRegions(progressBar);
            const hotkeyRegion = addSelectedRegion(progressBar, 0, Math.max(0.001, audio.duration - endPadding));
            setRegionEffectKeys(progressBar, hotkeyRegion, requestedEffects);
            hotkeyRegion.effectSettings = structuredClone(defaultEffectSettings);
            persistRegionConfiguration();
            syncRegionAudioEffects(true);
            updateProgressBarGradient(progressBar, audio);
        }

        requestAnimationFrame(() => {
            refreshWaveformOverlay();
        });
        return true;
    };
    startSelectionFadeMonitor();

    if (savedRegions.length > 0) {
        updateProgressBarGradient(progressBar, audio);
        requestAnimationFrame(() => {
            refreshWaveformOverlay();
        });
    }

    if (pendingHotkeyEffects.has(songId)) {
        applyHotkeyEffectSelection(pendingHotkeyEffects.get(songId));
    }
    
    let rightClickStartPos = null;
    let hasMovedMouse = false;
    let cancelRegionHandleDrag = null;

    const openSelectedRegionMenu = (pageX, pageY) => {
        audioEffects.createContextMenu(
            pageX,
            pageY,
            (progressBar, audio) => {
                updateProgressBarGradient(progressBar, audio);
            },
            () => {
                refreshWaveformOverlay();
            }
        );
    };
    
    progressBar.addEventListener('mousedown', (event) => {
        if (event.button === 2) {
            event.preventDefault();
            if (!hasValidDuration(audio.duration)) {
                return;
            }
            let selectedTime = getExactTime(event, waveformCanvas);
    
            if (isDragging) {
                return;
            }
            
            const markerAtPointer = findClosestMarker(
                songId,
                selectedTime,
                getCurrentMarkerTolerance()
            );
            // A marker and a region edge can occupy the exact same pixel.
            // In that case the marker owns the right-click; region resizing
            // remains available anywhere the handle is not covered by it.
            const selectedHandle = markerAtPointer === null
                ? getRegionHandleAtClientX(event.clientX)
                : null;
            if (selectedHandle) {
                isDragging = true;
                setActiveSelectedRegion(progressBar, selectedHandle.region);
                syncRegionAudioEffects(true);
                const resizedRegionId = selectedHandle.region.id;
                const fixedBoundary = selectedHandle.edge === 'start'
                    ? selectedHandle.region.end
                    : selectedHandle.region.start;
                const dragStartX = event.clientX;
                let handleMoved = false;
                const previousBodyCursor = document.body.style.cursor;

                const closeExistingMenu = () => {
                    const existingMenu = document.querySelector('.waveform-context-menu');
                    if (existingMenu) {
                        existingMenu._destroyWaveformMenu?.();
                        existingMenu.remove();
                    }
                };

                const onHandleMove = (moveEvent) => {
                    if (!handleMoved && Math.abs(moveEvent.clientX - dragStartX) < 3) return;
                    if (!handleMoved) {
                        handleMoved = true;
                        isDragging = true;
                        closeExistingMenu();
                        document.body.style.cursor = 'ew-resize';
                    }

                    let movedTime = getExactTime(moveEvent, waveformCanvas);
                    movedTime = snapRegionTime(movedTime, moveEvent.altKey);
                    setHoveredMarker(findMarkerIndexAtTime(movedTime));

                    updateSelectedRegion(
                        progressBar,
                        resizedRegionId,
                        fixedBoundary,
                        movedTime
                    );

                    updateProgressBarGradient(progressBar, audio);
                    requestAnimationFrame(() => {
                        refreshWaveformOverlay();
                    });
                };

                const finishHandleDrag = (upEvent, cancelled = false) => {
                    document.removeEventListener('mousemove', onHandleMove);
                    document.removeEventListener('mouseup', onHandleUp);
                    window.removeEventListener('blur', onHandleCancel);
                    document.body.style.cursor = previousBodyCursor;
                    isDragging = false;
                    cancelRegionHandleDrag = null;

                    if (handleMoved) {
                        persistRegionConfiguration();
                        syncRegionAudioEffects(true);
                        updateRegionHandleCursor(upEvent?.clientX ?? dragStartX);
                    } else if (!cancelled) {
                        openSelectedRegionMenu(upEvent.pageX, upEvent.pageY);
                    }
                };
                const onHandleUp = (upEvent) => finishHandleDrag(upEvent);
                const onHandleCancel = () => finishHandleDrag(null, true);
                cancelRegionHandleDrag = onHandleCancel;

                document.addEventListener('mousemove', onHandleMove);
                document.addEventListener('mouseup', onHandleUp);
                window.addEventListener('blur', onHandleCancel);
                return;
            }
            rightClickStartPos = { x: event.clientX, y: event.clientY, time: selectedTime };
            hasMovedMouse = false;
    
            const currentTime = Date.now();
            const isDoubleClick = (currentTime - lastRightClickTime) < doubleClickDelay;
            lastRightClickTime = currentTime;

            const isOverMarker = markerAtPointer !== null;
            const clickedRegion = findSelectedRegionAtTime(progressBar, selectedTime);
            // A highlighted marker still owns the click. Otherwise the region
            // under the pointer becomes active before its menu is opened.
            if (clickedRegion && !isOverMarker) {
                setActiveSelectedRegion(progressBar, clickedRegion);
                syncRegionAudioEffects(true);
                lastRightClickTime = 0;
                updateProgressBarGradient(progressBar, audio);
                requestAnimationFrame(() => {
                    refreshWaveformOverlay();
                });
                openSelectedRegionMenu(event.pageX, event.pageY);
            } else if (isDoubleClick && !isOverMarker) {
                selectionFadeEnabled = false;
                selectionStopEnabled = false;
                selectionStopArmed = false;
                selectionStopRegion = null;
                delete songSelectionFadeEffects[songId];
                delete songSelectionStopEffects[songId];
                stopSelectionFadeMonitor();
                restoreSelectionFadeVolume();
                audioEffects.cleanup();
                clearSelectedRegions(progressBar);
                delete songRegions[songId];
                delete songActiveEffects[songId];
                updateProgressBarGradient(progressBar, audio);
                setTimeout(() => {
                    progressBar.style.background = '#333';
                    const existingMenu = document.querySelector('.waveform-context-menu');
                    if (existingMenu) {
                        existingMenu._destroyWaveformMenu?.();
                        existingMenu.remove();
                    }
                    requestAnimationFrame(() => {
                        refreshWaveformOverlay();
                    });
                }, 50);
            } else {
                // A drag on empty space adds another selection. A plain
                // right-click on a marker still opens only the marker menu.
                const pendingStartTime = snapRegionTime(selectedTime, event.altKey);
                let pendingRegion = null;
                
                const onMouseMove = (moveEvent) => {
                    const moveDistance = Math.sqrt(
                        Math.pow(moveEvent.clientX - rightClickStartPos.x, 2) + 
                        Math.pow(moveEvent.clientY - rightClickStartPos.y, 2)
                    );
                    
                    if (moveDistance > 5) {
                        hasMovedMouse = true;
                    }
                    
                    if (!hasMovedMouse) return;
                    
                    let movedTime = getExactTime(moveEvent, waveformCanvas);
                    movedTime = snapRegionTime(movedTime, moveEvent.altKey);
                    setHoveredMarker(findMarkerIndexAtTime(movedTime));

                    if (!pendingRegion) {
                        isDragging = true;
                        pendingRegion = addSelectedRegion(progressBar, pendingStartTime, movedTime);
                    } else {
                        updateSelectedRegion(progressBar, pendingRegion.id, pendingStartTime, movedTime);
                    }
    
                    updateProgressBarGradient(progressBar, audio);
                    requestAnimationFrame(() => {
                        refreshWaveformOverlay();
                    });
                };
    
                const onMouseUp = (upEvent) => {
                    isDragging = false;
                    document.removeEventListener('mousemove', onMouseMove);
                    document.removeEventListener('mouseup', onMouseUp);
                    
                    if (pendingRegion) {
                        persistRegionConfiguration();
                        syncRegionAudioEffects(true);
                    } else if (!hasMovedMouse && rightClickStartPos) {
                        const clickedMarker = findClosestMarker(
                            songId,
                            rightClickStartPos.time,
                            getCurrentMarkerTolerance()
                        );
                        
                        if (clickedMarker !== null) {
                            createMarkerContextMenu(
                                upEvent.pageX,
                                upEvent.pageY,
                                songId,
                                clickedMarker,
                                audio,
                                progressBar,
                                audioEffects
                            );
                        }
                    }
                    
                    rightClickStartPos = null;
                    hasMovedMouse = false;
                };
    
                document.addEventListener('mousemove', onMouseMove);
                document.addEventListener('mouseup', onMouseUp);
            }
        }
    });

    playerContainer.appendChild(trackDiv);
    requestAnimationFrame(() => {
        syncWaveformResolution();
        updateZoomIndicator();
    });

    return {
        trackDiv,
        // called on every updatePlayerUI() while the track keeps playing;
        // deliberately does NOT touch listeners, effects, or the waveform
        refresh() {
            if (!audio.paused) cancelEffectTail();
            const currentVol = activeFadeTargets.has(audio)
                ? getTrackVolume(audio)
                : (getSongState(songId)?.volume ?? getTrackVolume(audio));
            volumeControl.value = String(currentVol);
            updateVolumeSlider(volumeControl);
            if (!activeFadeTargets.has(audio)) {
                setTrackVolume(audio, currentVol);
            }
            progressBar.max = hasValidDuration(audio.duration) ? audio.duration : 100;
            titleSpan.textContent = getSongTitle();
            updateTimeDisplay();
            updatePauseButton();
        },
        applyHotkeyEffects(effectKeys) {
            applyHotkeyEffectSelection(effectKeys);
        },
        applySceneState(sceneState = {}) {
            const sceneRegions = initializeSelectedRegions(
                progressBar,
                sceneState.regions || sceneState.region || []
            );
            const legacySceneEffects = Array.isArray(sceneState.activeEffects)
                ? sceneState.activeEffects
                : [];
            if (sceneRegions.every(region => region.effects.length === 0) && legacySceneEffects.length > 0) {
                sceneRegions.forEach(region => {
                    region.effects = [...legacySceneEffects];
                    region.effectSettings = structuredClone(sceneState.effectSettings || {});
                });
            }
            if (!sceneRegions.some(region => region.playAndFadeOut || region.playAndStop)) {
                const sceneFade = Boolean(sceneState.selectionFadeEnabled);
                const sceneStop = Boolean(sceneState.selectionStopEnabled) && !sceneFade;
                sceneRegions.forEach(region => {
                    region.playAndFadeOut = sceneFade;
                    region.playAndStop = sceneStop;
                });
            }

            refreshSelectionActionFlags();
            const currentRegion = findSelectedRegionAtTime(progressBar, audio.currentTime);
            selectionStopArmed = Boolean(currentRegion?.playAndStop);
            selectionStopRegion = selectionStopArmed ? {
                regionId: currentRegion.id,
                regionStart: currentRegion.start,
                regionEnd: currentRegion.end
            } : null;

            if (selectionFadeEnabled || selectionStopEnabled) {
                startSelectionFadeMonitor();
            } else {
                restoreSelectionFadeVolume();
                stopSelectionFadeMonitor();
            }
            persistRegionConfiguration();
            syncRegionAudioEffects(true);

            if (Number.isFinite(Number(sceneState.volume))) {
                const targetVol = Math.max(0, Math.min(1, Number(sceneState.volume)));
                if (volumeControl) {
                    volumeControl.value = String(targetVol);
                    updateVolumeSlider(volumeControl);
                }
                setTrackVolume(audio, targetVol);
            }

            updateProgressBarGradient(progressBar, audio);
            requestAnimationFrame(() => {
                refreshWaveformOverlay();
            });
        },
        getSceneState() {
            const regions = serializeSelectedRegions(progressBar);
            const activeRegion = getActiveSelectedRegion(progressBar);
            return {
                regions,
                // Kept for scenes created by older builds.
                region: activeRegion ? {
                    start: activeRegion.start,
                    end: activeRegion.end
                } : null,
                activeEffects: getAllRegionEffectKeys(progressBar),
                effectSettings: getRegionEffectSettings(progressBar),
                selectionFadeEnabled,
                selectionStopEnabled
            };
        },
        beginEffectTail() {
            if (effectTailActive) return true;
            const tailDuration = audioEffects.getActiveTailDuration();
            if (!(tailDuration > 0)) return false;
            cancelEffectTail();
            effectTailActive = true;
            effectTailTimer = setAccurateTimeout(() => {
                effectTailTimer = null;
                effectTailActive = false;
                updatePlayerUI();
            }, tailDuration * 1000);
            return true;
        },
        isEffectTailActive() {
            return effectTailActive;
        },
        cancelEffectTail,
        zoomByWheel,
        exportExtendedLoop,
        // called once, when the track actually stops playing
        cleanup() {
            limparZoom();
            cancelEffectTail();
            cancelRegionHandleDrag?.();
            const state = getSongState(songId);
            if (state) state.effectSettings = getRegionEffectSettings(progressBar);
            // remember the region and active effects so they come back if
            // this song starts playing again later, instead of resetting
            const regions = serializeSelectedRegions(progressBar);
            if (regions.length > 0) {
                songRegions[songId] = regions;
                songActiveEffects[songId] = getAllRegionEffectKeys(progressBar);
            } else {
                delete songRegions[songId];
                delete songActiveEffects[songId];
            }

            limparEventosMarcador();
            audio.removeEventListener('play', startRegionEffectMonitor);
            audio.removeEventListener('timeupdate', syncRegionAudioEffects);
            audio.removeEventListener('seeking', syncRegionAudioEffects);
            audio.removeEventListener('pause', stopRegionEffectMonitor);
            stopRegionEffectMonitor();
            limparFadeSelecao();
            limparRegioes();
            audio.removeEventListener('loadedmetadata', handleHotkeyEffectsMetadata);
            audioEffects.cleanup();
            trackDiv.remove();
        },
        restoreTransientVolume() {
            restoreSelectionFadeVolume();
        },
        // para o mix publicado: o objeto de efeitos, a barra com as regiões e se um fade de região está em curso
        getMixInfo() {
            return { audioEffects, progressBar, emFade: isEmFade() };
        }
    };
}

// Starts or resumes one song immediately while leaving every other active
// audio untouched. This is the hotkey "Insert" counterpart to Fade and Cut.
export function playSong(targetSongId) {
    const targetItem = getSongElement(targetSongId);
    const targetState = getSongState(targetSongId);
    const targetAudio = ensureSongAudio(targetSongId);

    if (!targetItem || !targetAudio) {
        console.error(`No audio found for song ${targetSongId}`);
        return;
    }

    const savedVolume = targetState.volume ?? 1;
    const savedTime = targetState.currentTime ?? targetAudio.currentTime ?? 0;

    if (!targetAudio.paused) {
        setTrackVolume(targetAudio, savedVolume);
        targetState.status = 'playing';
        targetItem.classList.add('playing');
        updatePlayerUI();
        return;
    }

    targetState.status = 'playing';
    targetAudio.muted = false;
    if (!applySfxMicroVariation(targetAudio, targetItem, targetState)) {
        setTrackVolume(targetAudio, savedVolume);
    }
    applyAudioSeek(targetAudio, savedTime);

    playAudioSafely(targetAudio).then(() => {
        targetState.status = 'playing';
        targetItem.classList.add('playing');
        updatePlayerUI();
    }).catch(error => {
        targetState.status = 'stopped';
        targetItem.classList.remove('playing');
        console.error('Error playing audio:', error);
        updatePlayerUI();
    });
}

export function prepareHotkeyPlayback(targetSongId, effectKeys = []) {
    const normalizedEffects = [...new Set(effectKeys.filter(key => typeof key === 'string'))];
    pendingHotkeyEffects.set(targetSongId, normalizedEffects);
    renderedTracks.get(targetSongId)?.applyHotkeyEffects(normalizedEffects);
}

export function configureSongForScene(targetSongId, sceneState = {}) {
    const state = getSongState(targetSongId);
    const audio = ensureSongAudio(targetSongId);
    if (!state || !audio) return false;

    const volume = Number(sceneState.volume);
    if (Number.isFinite(volume)) {
        state.volume = Math.max(0, Math.min(1, volume));
        setTrackVolume(audio, state.volume);
    }

    const currentTime = Number(sceneState.currentTime);
    if (Number.isFinite(currentTime) && currentTime >= 0) {
        const boundedTime = clampSeekTime(currentTime, audio.duration);
        state.currentTime = boundedTime;
        applyAudioSeek(audio, boundedTime);
    }

    const regions = normalizeSelectedRegions(sceneState.regions || sceneState.region || []);
    const legacyEffects = Array.isArray(sceneState.activeEffects) ? sceneState.activeEffects : [];
    const legacySettings = sceneState.effectSettings && typeof sceneState.effectSettings === 'object'
        ? sceneState.effectSettings
        : {};
    if (regions.every(region => region.effects.length === 0) && legacyEffects.length > 0) {
        regions.forEach(region => {
            region.effects = [...legacyEffects];
            region.effectSettings = structuredClone(legacySettings);
        });
    }
    if (!regions.some(region => region.playAndFadeOut || region.playAndStop)) {
        const legacyFade = Boolean(sceneState.selectionFadeEnabled);
        const legacyStop = Boolean(sceneState.selectionStopEnabled) && !legacyFade;
        regions.forEach(region => {
            region.playAndFadeOut = legacyFade;
            region.playAndStop = legacyStop;
        });
    }

    state.region = regions;
    state.activeEffects = [...new Set(regions.flatMap(region => region.effects))];
    const activeRegion = regions.find(region => region.active) || regions.at(-1);
    state.effectSettings = structuredClone(activeRegion?.effectSettings || legacySettings);
    state.selectionFadeEnabled = regions.some(region => region.playAndFadeOut);
    state.selectionStopEnabled = regions.some(region => region.playAndStop);

    renderedTracks.get(targetSongId)?.applySceneState(state);
    return true;
}

export function getSongSceneSnapshot(songId) {
    const state = getSongState(songId);
    if (!state?.audio) return null;
    const liveTrackState = renderedTracks.get(songId)?.getSceneState();
    const storedRegions = normalizeSelectedRegions(state.region);
    const storedActiveRegion = storedRegions.find(region => region.active) || storedRegions.at(-1) || null;
    return {
        volume: state.volume ?? getTrackVolume(state.audio),
        currentTime: state.audio.currentTime || state.currentTime || 0,
        regions: liveTrackState?.regions ?? storedRegions,
        region: liveTrackState?.region ?? storedActiveRegion,
        activeEffects: [...(liveTrackState?.activeEffects ?? state.activeEffects ?? [])],
        effectSettings: structuredClone(liveTrackState?.effectSettings ?? state.effectSettings ?? {}),
        selectionFadeEnabled: liveTrackState?.selectionFadeEnabled ?? state.selectionFadeEnabled,
        selectionStopEnabled: liveTrackState?.selectionStopEnabled ?? state.selectionStopEnabled
    };
}

/**
 * Tudo o que o mix publicado precisa para ler as faixas que tocam (ou estão pausadas pelo player): o estado de cada uma, o objeto de
 * `setupAudioEffects` e a barra de progresso (para `estadoDaFaixa`), e, num avanço suave, a segunda faixa do crossfade.
 * `{ songId, state, audio, audioEffects, progressBar, emFade, crossfade }`. Faixa parada ou sem painel não entra.
 */
export function getMixSources() {
    const fontes = [];
    getAllSongStates().forEach(state => {
        const track = renderedTracks.get(state.id);
        const audio = state.audio;
        if (!track || !audio) return;
        if (state.status !== 'playing' && state.status !== 'player-paused') return;
        const { audioEffects, progressBar, emFade } = track.getMixInfo();
        const segundo = smoothSkipSecundarios.get(audio);
        fontes.push({ songId: state.id, state, audio, audioEffects, progressBar, crossfade: false,
            emFade: emFade || activeFadeTargets.has(audio) || Boolean(segundo) });
        if (segundo) fontes.push({ songId: state.id, state, crossfade: true, emFade: true, ...segundo });
    });
    return fontes;
}

export function getAudioEffectsFor(songId) {
    return renderedTracks.get(songId)?.getMixInfo().audioEffects ?? null;
}

export function removeSongAudio(songId) {
    const state = getSongState(songId);
    if (!state) return;

    cancelWaveformGeneration(songId);
    state.status = 'stopped';
    const audio = state.audio;
    if (audio) {
        activeFadeTargets.delete(audio);
        pauseAudioImmediately(audio);
        applyAudioSeek(audio, 0);
        // release the blob URL created on upload, otherwise it stays in
        // memory for the rest of the page's life even after the song is gone
        document.dispatchEvent(new CustomEvent('jukeboxFaixaSaiu', { detail: { src: audio.src } }));
        if (audio.src?.startsWith('blob:')) URL.revokeObjectURL(audio.src);
        audio.removeAttribute('src');
        audio.load();
    }
    if (state.audioBlobUrl) {
        URL.revokeObjectURL(state.audioBlobUrl);
        state.audioBlobUrl = null;
    }
    if (state.thumbnailBlobUrl) {
        URL.revokeObjectURL(state.thumbnailBlobUrl);
        state.thumbnailBlobUrl = null;
    }
    const imageUrl = state.element?.querySelector('img')?.src;
    if (imageUrl?.startsWith('blob:')) URL.revokeObjectURL(imageUrl);
    document.dispatchEvent(new CustomEvent('jukeboxSongRemoved', { detail: { songId } }));
    clearSongWaveform(songId);

    // in case the song was actively playing, make sure its track panel
    // (and the listener/effects tied to it) gets torn down right away
    updatePlayerUI();

    // Remove the single state object only after the track cleanup has run;
    // cleanup still needs its audio/effect references during updatePlayerUI().
    if (audio) releaseAudioContext(audio);
    removeSongState(songId);
}

export function clearAllSongs() {
    const states = getAllSongStates();
    states.forEach(state => { state.status = 'stopped'; });

    // Stop render-owned effects/listeners before removing their state.
    renderedTracks.forEach(track => track.cleanup());
    renderedTracks.clear();

    clearAllWaveforms();

    states.forEach(state => {
        activeFadeTargets.delete(state.audio);
        if (state.audio) {
            pauseAudioImmediately(state.audio);
            releaseAudioContext(state.audio);
            document.dispatchEvent(new CustomEvent('jukeboxFaixaSaiu', { detail: { src: state.audio.src } }));
            state.audio.removeAttribute('src');
            state.audio.load();
        }
        if (state.audioBlobUrl) {
            URL.revokeObjectURL(state.audioBlobUrl);
            state.audioBlobUrl = null;
        }
        if (state.thumbnailBlobUrl) {
            URL.revokeObjectURL(state.thumbnailBlobUrl);
            state.thumbnailBlobUrl = null;
        }
        const audioUrl = state.element?.dataset.audioUrl;
        if (audioUrl?.startsWith('blob:')) URL.revokeObjectURL(audioUrl);
        const imageUrl = state.element?.querySelector('img')?.src;
        if (imageUrl?.startsWith('blob:')) URL.revokeObjectURL(imageUrl);
        removeSongState(state.id);
    });

    document.dispatchEvent(new Event('jukeboxSongsCleared'));
    updatePlayerUI();
}

export function resetSong(songId) {
    const state = getSongState(songId);
    if (!state) return;
    const audio = state.audio;
    
    const item = getSongElement(songId);
    state.status = 'stopped';

    if (audio) {
        if (!audio.paused) {
            pauseAudioImmediately(audio);
            item?.classList.remove('playing');
        }
        applyAudioSeek(audio, 0);
        setTrackVolume(audio, 1);
    }
    state.currentTime = 0;
    state.volume = 1;
    
    updatePlayerUI();

    // updatePlayerUI() may have just re-persisted the old region/effects via
    // the track's own cleanup, so clear them after, not before
    state.region = null;
    state.activeEffects = [];
    state.selectionFadeEnabled = false;
    state.selectionStopEnabled = false;
    state.hotkey.pendingEffects = null;
}

function findActiveLoopRegionForSong(songId) {
    const regions = normalizeSelectedRegions(songRegions[songId]);
    if (regions.length === 0) return null;
    const isLooped = region => Array.isArray(region.effects) &&
        (region.effects.includes('loop') || region.effects.includes('smoothLoop'));
    return regions.find(region => region.active && isLooped(region)) ||
        regions.find(isLooped) ||
        null;
}

export function hasActiveLoopRegion(songId) {
    return Boolean(findActiveLoopRegionForSong(songId));
}

export async function exportSongLoopRegion(songId) {
    const rendered = renderedTracks.get(songId);
    if (rendered?.exportExtendedLoop) {
        await rendered.exportExtendedLoop();
        return;
    }

    const region = findActiveLoopRegionForSong(songId);
    if (!region) {
        throw new Error('Nenhuma região em loop está selecionada nesta faixa.');
    }

    const state = getSongState(songId);
    const audio = ensureSongAudio(songId);
    if (!state || !audio) {
        throw new Error(`Nenhum áudio encontrado para a música ${songId}`);
    }
    if (!Number.isFinite(audio.duration) || audio.duration <= 0) {
        await waitForAudioMetadata(audio);
    }

    const songItem = getSongElement(songId);
    const songTitle = songItem?.querySelector('.title-input')?.value?.trim() || 'Faixa';
    const defaultCrossfade = region.effects.includes('smoothLoop')
        ? (Number(region.effectSettings?.smoothLoop?.crossfadeDuration) || 2)
        : 0;

    const choice = await promptExtendedLoopExport({
        songTitle,
        audioDuration: audio.duration,
        region,
        markers: getMarkers(songId),
        defaultCrossfade
    });
    if (!choice) return;

    const indicator = createAudioEditIndicator('Preparando a exportação do loop estendido…');
    try {
        await exportExtendedLoopViaServer({
            apiUrl: AUDIO_EDIT_API_URL,
            audioUrl: audio.src,
            sourceFile: state.audioSource,
            songState: state,
            title: choice.title,
            options: choice.options,
            onStatus: message => { indicator.textContent = message; }
        });
    } finally {
        indicator.remove();
    }
}

// records the song playing through with whatever effects are currently set
// up on it, then downloads the result. this plays the song in real time
// (not an instant export) because several effects — speed, pitch shift,
// reverse — are driven by properties of the actual <audio> element, so the
// most reliable way to capture exactly what you hear is to actually play
// it and record the output, rather than trying to reconstruct every effect
// offline.
//
// onProgress(currentTime, duration) is called periodically during
// recording so the caller can show a progress indicator.
export async function downloadSong(songId, onProgress) {
    if (typeof MediaRecorder === 'undefined') {
        throw new Error('Seu navegador não tem MediaRecorder, então não dá para gravar o download aqui. Tente o Chrome ou o Firefox.');
    }

    const state = getSongState(songId);
    const audio = ensureSongAudio(songId);
    if (!state || !audio) {
        throw new Error(`Nenhum áudio encontrado para a música ${songId}`);
    }

    const songItem = getSongElement(songId);
    const title = songItem?.querySelector('.title-input')?.value || 'song';

    // solo this song — anything else playing would otherwise get captured
    // into the same recording, since they all share one output bus
    getPlayingSongStates().forEach(playingState => {
        if (playingState.id !== songId) {
            stopSong(playingState.id);
        }
    });

    const wasPaused = audio.paused;
    const volume = state.volume ?? 1;

    pauseAudioImmediately(audio);
    audio.currentTime = 0;
    setTrackVolume(audio, volume);
    unmuteTrackForPlay(audio);
    audio.muted = false;

    const { stream, release } = createRecordingTap();
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
    };

    const recordingStopped = new Promise(resolve => {
        recorder.onstop = resolve;
    });

    let progressInterval = null;
    let completionPoll = null;
    let handleEnded = null;

    const cleanupPlayback = () => {
        if (progressInterval) clearInterval(progressInterval);
        if (completionPoll) clearInterval(completionPoll);
        if (handleEnded) audio.removeEventListener('ended', handleEnded);
        state.status = 'stopped';
        songItem?.classList.remove('playing');
        updatePlayerUI();
    };

    if (onProgress) {
        progressInterval = setInterval(() => {
            onProgress(audio.currentTime, audio.duration || 0, 'recording');
        }, 200);
    }

    // waits for whichever comes first: the natural 'ended' event, or
    // audio.currentTime reaching the end of the track. currentTime always
    // reflects true progress through the ORIGINAL media regardless of the
    // current playback rate, so this works correctly even when Speed is
    // active — a fixed wall-clock timer based on the nominal duration would
    // fire too early whenever speed is below 1x (cutting the recording
    // short, as happened at 0.75x) and too late above 1x. the 'ended'
    // listener is kept as a fallback for the rare case duration is unknown,
    // and because a Loop/Smooth Loop effect would otherwise prevent
    // 'ended' from ever firing on its own.
    const playedThrough = new Promise((resolve, reject) => {
        let resolved = false;
        const finish = () => {
            if (resolved) return;
            resolved = true;
            resolve();
        };

        handleEnded = finish;
        audio.addEventListener('ended', handleEnded, { once: true });

        recorder.start();
        state.status = 'playing';
        songItem?.classList.add('playing');
        updatePlayerUI();

        playAudioSafely(audio).then(() => {
            const duration = audio.duration;
            if (isFinite(duration) && duration > 0) {
                completionPoll = setInterval(() => {
                    if (audio.currentTime >= duration - 0.15) {
                        finish();
                    }
                }, 100);
            }
        }).catch(reject);
    });

    try {
        await playedThrough;
    } finally {
        recorder.stop();
        await recordingStopped;
        release();
        cleanupPlayback();

        applyAudioSeek(audio, 0);
        if (wasPaused) {
            pauseAudioImmediately(audio);
        }
    }

    const recordedBlob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });

    // MediaRecorder can't produce mp3 directly, so convert the recording
    // afterward: decode it back to raw audio, then re-encode with lamejs.
    // falls back to the original recording if that library isn't available
    // or the conversion fails for any reason.
    let finalBlob = recordedBlob;
    let extension = recordedBlob.type.includes('mp4') ? 'm4a' : 'webm';

    if (window.lamejs) {
        try {
            if (onProgress) onProgress(0, 0, 'encoding');

            if (!sharedAudioContext) {
                sharedAudioContext = new (window.AudioContext || window.webkitAudioContext)();
            }
            const arrayBuffer = await recordedBlob.arrayBuffer();
            const audioBuffer = await sharedAudioContext.decodeAudioData(arrayBuffer);
            finalBlob = encodeMp3(audioBuffer);
            extension = 'mp3';
        } catch (error) {
            console.error('Error encoding mp3, downloading the original recording instead:', error);
        }
    }

    const url = URL.createObjectURL(finalBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${title} (remix).${extension}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function floatTo16BitPCM(floatArray) {
    const output = new Int16Array(floatArray.length);
    for (let i = 0; i < floatArray.length; i++) {
        const s = Math.max(-1, Math.min(1, floatArray[i]));
        output[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return output;
}

function encodeMp3(audioBuffer) {
    const channels = Math.min(audioBuffer.numberOfChannels, 2); // lamejs only supports mono/stereo
    const sampleRate = audioBuffer.sampleRate;
    const kbps = 192;
    const mp3Encoder = new window.lamejs.Mp3Encoder(channels, sampleRate, kbps);

    const left = floatTo16BitPCM(audioBuffer.getChannelData(0));
    const right = channels === 2 ? floatTo16BitPCM(audioBuffer.getChannelData(1)) : null;

    const mp3Data = [];
    const sampleBlockSize = 1152; // required block size for lamejs

    for (let i = 0; i < left.length; i += sampleBlockSize) {
        const leftChunk = left.subarray(i, i + sampleBlockSize);
        const mp3buf = right
            ? mp3Encoder.encodeBuffer(leftChunk, right.subarray(i, i + sampleBlockSize))
            : mp3Encoder.encodeBuffer(leftChunk);
        if (mp3buf.length > 0) mp3Data.push(mp3buf);
    }

    const finalBuf = mp3Encoder.flush();
    if (finalBuf.length > 0) mp3Data.push(finalBuf);

    return new Blob(mp3Data, { type: 'audio/mp3' });
}
