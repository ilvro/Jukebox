import { setupAudioEffects } from './mixing/index.js';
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

const waveformCache = new Map();
const waveformGenerationQueue = new Map();
const waveformGenerationControllers = new Map();
const MAX_WAVEFORM_WIDTH = 500;
const MARKER_EVENT_TYPES = new Set(['fadeOut', 'stop', 'jump', 'smoothJump']);
const MARKER_JUMP_EVENT_TYPES = new Set(['jump', 'smoothJump']);
const MARKER_EVENT_LABELS = { fadeOut: 'Fade Out', stop: 'Stop', jump: 'Skip To', smoothJump: 'Fade To' };

const MAX_WAVEFORM_WIDTH_LONG = 150;
const MAX_CONCURRENT_GENERATIONS = 1;
const MAX_SAFE_WAVEFORM_DURATION = 20 * 60;
const LONG_AUDIO_SERVER_EDIT_DURATION = 10 * 60;
const AUDIO_EDIT_API_URL = 'http://localhost:3000';
let currentGenerations = 0;

const MAX_MARKER_SNAP_TOLERANCE = 2.5;
const MARKER_HIT_RADIUS_PX = 7;
const REGION_MARKER_SNAP_RADIUS_PX = 12;
const REGION_HANDLE_HIT_RADIUS_PX = 8;
const MARKER_TIME_EPSILON = 0.001;
const DEFAULT_MARKER_COLOR = '#ffaa00';

const DUCK_TARGET_RATIO = 0.25;
const DUCK_TRANSITION_MS = 600;
let isDucked = false;
let preDuckMasterVolume = null;
let duckAnimationToken = 0;

function updateDuckButtonUI() {
    if (!duckBtn) return;
    duckBtn.classList.toggle('is-ducked', isDucked);
    duckBtn.setAttribute('aria-pressed', String(isDucked));
    duckBtn.textContent = isDucked ? 'Ducked' : 'Duck';
}

function animateMasterVolumeTo(targetVolume, durationMs = DUCK_TRANSITION_MS) {
    const token = ++duckAnimationToken;
    const startVolume = getMasterVolume();
    const clampedTarget = Math.max(0, Math.min(1, Number(targetVolume) || 0));
    if (durationMs <= 0 || Math.abs(clampedTarget - startVolume) < 0.002) {
        setMasterVolume(clampedTarget);
        if (masterVolumeSlider) masterVolumeSlider.value = String(clampedTarget);
        mixMudou('mestre');
        return;
    }

    const startTime = performance.now();
    const step = now => {
        if (token !== duckAnimationToken) return;
        const progress = Math.min(1, (now - startTime) / durationMs);
        // Smooth ease-in-out curve for gentle narration transitions
        const eased = progress < 0.5
            ? 2 * progress * progress
            : 1 - Math.pow(-2 * progress + 2, 2) / 2;
        const current = startVolume + (clampedTarget - startVolume) * eased;
        setMasterVolume(current);
        if (masterVolumeSlider) masterVolumeSlider.value = String(Math.round(current * 100) / 100);
        mixMudou('mestre');
        if (progress < 1) {
            requestAnimationFrame(step);
        }
    };
    requestAnimationFrame(step);
}

function toggleDucking() {
    if (!isDucked) {
        const currentMaster = getMasterVolume();
        preDuckMasterVolume = currentMaster;
        isDucked = true;
        updateDuckButtonUI();
        const duckTarget = currentMaster > 0 ? Math.max(0.05, currentMaster * DUCK_TARGET_RATIO) : 0;
        animateMasterVolumeTo(duckTarget, DUCK_TRANSITION_MS);
    } else {
        const restoreTarget = Number.isFinite(preDuckMasterVolume) ? preDuckMasterVolume : 1;
        isDucked = false;
        preDuckMasterVolume = null;
        updateDuckButtonUI();
        animateMasterVolumeTo(restoreTarget, DUCK_TRANSITION_MS);
    }
}

if (masterVolumeSlider) {
    masterVolumeSlider.addEventListener('input', () => {
        duckAnimationToken++;
        if (isDucked) {
            isDucked = false;
            preDuckMasterVolume = null;
            updateDuckButtonUI();
        }
        setMasterVolume(parseFloat(masterVolumeSlider.value));
        mixMudou('mestre');
    });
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
            message: mediaError?.message || 'Unknown media error'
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

function getMarkerTolerance(duration, element, radiusPx = MARKER_HIT_RADIUS_PX) {
    const width = element?.getBoundingClientRect().width || element?.clientWidth || 0;
    if (!Number.isFinite(duration) || duration <= 0 || width <= 0) {
        return MAX_MARKER_SNAP_TOLERANCE;
    }
    return Math.min(MAX_MARKER_SNAP_TOLERANCE, (duration / width) * radiusPx);
}

function findClosestMarker(songId, time, tolerance) {
    const markers = songMarkers[songId] || [];
    let closestMarker = null;
    let closestDistance = tolerance;

    for (const marker of markers) {
        const distance = Math.abs(marker - time);
        if (distance <= closestDistance) {
            closestMarker = marker;
            closestDistance = distance;
        }
    }
    return closestMarker;
}

function snapToMarker(songId, time, tolerance) {
    return findClosestMarker(songId, time, tolerance) ?? time;
}

function addMarker(songId, time) {
    if (!songMarkers[songId]) {
        songMarkers[songId] = [];
    }
    
    const exists = songMarkers[songId].some(marker => Math.abs(marker - time) <= MARKER_TIME_EPSILON);
    if (!exists) {
        songMarkers[songId].push(time);
        songMarkers[songId].sort((a, b) => a - b);
        return true;
    }
    return false;
}

function removeMarker(songId, time) {
    if (!songMarkers[songId]) return false;
    
    const index = songMarkers[songId].findIndex(marker => Math.abs(marker - time) <= MARKER_TIME_EPSILON);
    if (index !== -1) {
        const key = markerLabelKey(songMarkers[songId][index]);
        delete songMarkerLabels[songId]?.[key];
        delete songMarkerColors[songId]?.[key];
        delete songMarkerEvents[songId]?.[key];
        Object.entries(songMarkerEvents[songId] || {}).forEach(([eventKey, event]) => {
            if (MARKER_JUMP_EVENT_TYPES.has(event?.type) &&
                Math.abs(Number(event.targetTime) - time) <= MARKER_TIME_EPSILON) {
                delete songMarkerEvents[songId][eventKey];
            }
        });

        songMarkers[songId].splice(index, 1);
        return true;
    }
    return false;
}

function getMarkers(songId) {
    return (songMarkers[songId] || []).map(time => {
        const key = markerLabelKey(time);
        const text = songMarkerLabels[songId]?.[key] || '';
        const color = songMarkerColors[songId]?.[key] || '';
        const event = normalizeMarkerEvent(songMarkerEvents[songId]?.[key]);
        if (!text && !color && !event) return time;

        const marker = { time };
        if (text) marker.text = text;
        if (color) marker.color = color;
        if (event) marker.event = event;
        return marker;
    });
}

function setMarkers(songId, markers) {
    songMarkerLabels[songId] = {};
    songMarkerColors[songId] = {};
    songMarkerEvents[songId] = {};
    songMarkers[songId] = (markers || []).map(marker => {
        if (typeof marker === 'number') return marker;
        const time = Number(marker.time);
        if (marker.text) songMarkerLabels[songId][markerLabelKey(time)] = marker.text;
        if (isValidMarkerColor(marker.color)) {
            songMarkerColors[songId][markerLabelKey(time)] = marker.color.toLowerCase();
        }
        const event = normalizeMarkerEvent(marker.event);
        if (event) {
            songMarkerEvents[songId][markerLabelKey(time)] = event;
        }
        return time;
    }).filter(Number.isFinite).sort((a, b) => a - b);
}

function markerLabelKey(time) {
    return Number(time).toFixed(3);
}
function normalizeMarkerEvent(event) {
    if (!event || !MARKER_EVENT_TYPES.has(event.type)) return null;
    const normalized = {
        type: event.type,
        enabled: event.enabled !== false,
        once: event.once !== false
    };
    if (MARKER_JUMP_EVENT_TYPES.has(event.type)) {
        const targetTime = Number(event.targetTime);
        if (!Number.isFinite(targetTime)) return null;
        normalized.targetTime = targetTime;
    }
    return normalized;
}

function getMarkerEvent(songId, markerTime) {
    return normalizeMarkerEvent(songMarkerEvents[songId]?.[markerLabelKey(markerTime)]);
}

function setMarkerEvent(songId, markerTime, event) {
    songMarkerEvents[songId] ||= {};
    const key = markerLabelKey(markerTime);
    const normalized = normalizeMarkerEvent(event);
    if (normalized) songMarkerEvents[songId][key] = normalized;
    else delete songMarkerEvents[songId][key];
}

function findMarkerAtTime(songId, time) {
    if (!Number.isFinite(Number(time))) return null;
    return (songMarkers[songId] || []).find(marker =>
        Math.abs(marker - Number(time)) <= MARKER_TIME_EPSILON
    ) ?? null;
}

function wouldCreateMarkerEventCycle(songId, sourceTime, targetTime) {
    const sourceKey = markerLabelKey(sourceTime);
    let current = findMarkerAtTime(songId, targetTime);
    const visited = new Set();

    while (current !== null) {
        const key = markerLabelKey(current);
        if (key === sourceKey || visited.has(key)) return true;
        visited.add(key);
        const event = getMarkerEvent(songId, current);
        if (!event?.enabled || !MARKER_JUMP_EVENT_TYPES.has(event.type)) return false;
        current = findMarkerAtTime(songId, event.targetTime);
    }
    return false;
}

function getMarkerDisplayName(songId, markerTime) {
    const label = songMarkerLabels[songId]?.[markerLabelKey(markerTime)];
    const minutes = Math.floor(markerTime / 60);
    const seconds = Math.floor(markerTime % 60);
    const time = `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
    return label ? `${label} (${time})` : time;
}

function isValidMarkerColor(color) {
    return typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
}

function lightenMarkerColor(color, amount = 0.35) {
    const normalized = isValidMarkerColor(color) ? color : DEFAULT_MARKER_COLOR;
    const value = Number.parseInt(normalized.slice(1), 16);
    const channels = [value >> 16, (value >> 8) & 255, value & 255]
        .map(channel => Math.round(channel + (255 - channel) * amount));
    return `#${channels.map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
}
function darkenRegionColor(color, amount = 0.25) {
    const normalized = typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)
        ? color
        : DEFAULT_REGION_COLOR;
    const value = Number.parseInt(normalized.slice(1), 16);
    const channels = [value >> 16, (value >> 8) & 255, value & 255]
        .map(channel => Math.round(channel * (1 - amount)));
    return `#${channels.map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
}


function hexToHsl(color) {
    const value = Number.parseInt(color.slice(1), 16);
    const r = (value >> 16) / 255;
    const g = ((value >> 8) & 255) / 255;
    const b = (value & 255) / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const lightness = (max + min) / 2;
    const delta = max - min;
    let hue = 0;
    let saturation = 0;

    if (delta !== 0) {
        saturation = delta / (1 - Math.abs(2 * lightness - 1));
        if (max === r) hue = 60 * (((g - b) / delta) % 6);
        else if (max === g) hue = 60 * ((b - r) / delta + 2);
        else hue = 60 * ((r - g) / delta + 4);
    }

    return {
        h: Math.round((hue + 360) % 360),
        s: Math.round(saturation * 100),
        l: Math.round(lightness * 100)
    };
}

function hslToHex(hue, saturation, lightness) {
    const h = ((Number(hue) % 360) + 360) % 360;
    const s = Number(saturation) / 100;
    const l = Number(lightness) / 100;
    const chroma = (1 - Math.abs(2 * l - 1)) * s;
    const section = h / 60;
    const secondary = chroma * (1 - Math.abs((section % 2) - 1));
    let [r, g, b] = section < 1 ? [chroma, secondary, 0]
        : section < 2 ? [secondary, chroma, 0]
        : section < 3 ? [0, chroma, secondary]
        : section < 4 ? [0, secondary, chroma]
        : section < 5 ? [secondary, 0, chroma]
        : [chroma, 0, secondary];
    const offset = l - chroma / 2;
    return `#${[r, g, b]
        .map(channel => Math.round((channel + offset) * 255).toString(16).padStart(2, '0'))
        .join('')}`;
}

function createAudioEditIndicator(message) {
    const indicator = document.createElement('div');
    indicator.className = 'audio-edit-indicator';
    indicator.textContent = message;
    document.body.appendChild(indicator);
    return indicator;
}

function confirmRegionDeletion(selectedDuration, formatTime) {
    return new Promise(resolve => {
        const previousModal = document.querySelector('.jukebox-confirm-overlay');
        previousModal?.remove();

        const overlay = document.createElement('div');
        overlay.className = 'jukebox-confirm-overlay';
        overlay.setAttribute('role', 'presentation');

        const dialog = document.createElement('div');
        dialog.className = 'jukebox-confirm-dialog';
        dialog.setAttribute('role', 'alertdialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-labelledby', 'delete-region-title');
        dialog.setAttribute('aria-describedby', 'delete-region-description');

        const title = document.createElement('h2');
        title.id = 'delete-region-title';
        title.textContent = 'Delete selected region?';

        const description = document.createElement('p');
        description.id = 'delete-region-description';
        description.textContent =
            `This will remove ${formatTime(selectedDuration)} from the song and join the audio before and after it. ` +
            'This cannot be undone inside Jukebox, and long songs may take a while to process.';

        const actions = document.createElement('div');
        actions.className = 'jukebox-confirm-actions';

        const cancelButton = document.createElement('button');
        cancelButton.type = 'button';
        cancelButton.className = 'jukebox-confirm-cancel';
        cancelButton.textContent = 'Cancel';

        const deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.className = 'jukebox-confirm-delete';
        deleteButton.textContent = 'Delete region';

        let settled = false;
        const finish = confirmed => {
            if (settled) return;
            settled = true;
            document.removeEventListener('keydown', handleKeydown);
            overlay.classList.remove('visible');
            overlay.addEventListener('transitionend', () => overlay.remove(), { once: true });
            setTimeout(() => overlay.remove(), 250);
            resolve(confirmed);
        };
        const handleKeydown = event => {
            if (event.key === 'Escape') finish(false);
        };

        cancelButton.addEventListener('click', () => finish(false));
        deleteButton.addEventListener('click', () => finish(true));
        overlay.addEventListener('mousedown', event => {
            if (event.target === overlay) finish(false);
        });
        dialog.addEventListener('mousedown', event => event.stopPropagation());
        document.addEventListener('keydown', handleKeydown);

        actions.append(cancelButton, deleteButton);
        dialog.append(title, description, actions);
        overlay.appendChild(dialog);
        document.body.appendChild(overlay);
        requestAnimationFrame(() => {
            overlay.classList.add('visible');
            cancelButton.focus();
        });
    });
}

async function encodeAudioWithoutRegionViaServer(audioUrl, startTime, endTime, duration, onStatus, sourceFile) {
    onStatus?.('Checking local FFmpeg server…');
    try {
        const statusResponse = await fetch(`${AUDIO_EDIT_API_URL}/edit/audio/status`);
        if (!statusResponse.ok) throw new Error('Audio edit endpoint is unavailable');
        const status = await statusResponse.json();
        if (status.editVersion !== 3) throw new Error('Audio edit server is outdated');
    } catch (error) {
        throw new Error(
            'Long audio editing needs the updated local Jukebox server. Restart it with "node server.js" and try again.'
        );
    }

    const serverResultPrefix = `${AUDIO_EDIT_API_URL}/edit/audio/result/`;
    const isExistingServerResult = audioUrl.startsWith(serverResultPrefix);
    let sourceBlob = null;
    let sourceResult = '';
    if (isExistingServerResult) {
        sourceResult = decodeURIComponent(new URL(audioUrl).pathname.split('/').pop());
    } else {
        onStatus?.('Preparing long audio for FFmpeg…');
        if (!(sourceFile instanceof Blob)) {
            throw new Error('The original audio file is unavailable. Reload the preset and try again.');
        }
        // A File/Blob request body is streamed from its backing storage. Do
        // not fetch(blobUrl).blob() here: that can duplicate a multi-hour
        // file inside the renderer before the upload even begins.
        sourceBlob = sourceFile;
    }

    onStatus?.('Copying and editing long audio on disk with FFmpeg…');
    let response;
    try {
        response = await fetch(`${AUDIO_EDIT_API_URL}/edit/audio/delete-region`, {
            method: 'POST',
            headers: {
                'Content-Type': sourceBlob?.type || 'application/octet-stream',
                'X-Edit-Start': String(startTime),
                'X-Edit-End': String(endTime),
                'X-Audio-Duration': String(duration),
                ...(sourceResult ? { 'X-Source-Result': sourceResult } : {})
            },
            body: sourceBlob || new Blob([])
        });
    } catch (error) {
        throw new Error(
            'The local FFmpeg edit was interrupted. Make sure the Jukebox server is still running and try again.'
        );
    }

    if (!response.ok) {
        const message = await response.text();
        throw new Error(message || `FFmpeg edit failed (${response.status})`);
    }

    onStatus?.('Loading edited audio…');
    const result = await response.json();
    if (!result.url) throw new Error('FFmpeg did not return an edited audio URL.');

    const start = Math.max(0, Math.min(startTime, duration));
    const end = Math.max(start, Math.min(endTime, duration));
    return {
        audioUrl: result.url,
        duration: Number(result.duration) || Math.max(0, duration - (end - start)),
        removedDuration: end - start,
        start,
        end
    };
}

async function encodeAudioWithoutRegion(audioUrl, startTime, endTime, onStatus, sourceDuration, sourceFile) {
    if (Number.isFinite(sourceDuration) && sourceDuration > LONG_AUDIO_SERVER_EDIT_DURATION) {
        return encodeAudioWithoutRegionViaServer(
            audioUrl,
            startTime,
            endTime,
            sourceDuration,
            onStatus,
            sourceFile
        );
    }

    onStatus?.('Decoding audio…');
    if (!sharedAudioContext) {
        sharedAudioContext = new (window.AudioContext || window.webkitAudioContext)();
    }

    const response = await fetch(audioUrl);
    if (!response.ok) throw new Error(`Could not read audio (${response.status})`);
    const sourceBuffer = await sharedAudioContext.decodeAudioData(await response.arrayBuffer());

    const start = Math.max(0, Math.min(startTime, sourceBuffer.duration));
    const end = Math.max(start, Math.min(endTime, sourceBuffer.duration));
    const startFrame = Math.floor(start * sourceBuffer.sampleRate);
    const endFrame = Math.floor(end * sourceBuffer.sampleRate);
    const outputFrames = sourceBuffer.length - (endFrame - startFrame);
    if (outputFrames < sourceBuffer.sampleRate * 0.05) {
        throw new Error('The selection would delete the entire song. Leave at least a small part outside the selection.');
    }

    onStatus?.('Removing selected region…');
    const editedBuffer = sharedAudioContext.createBuffer(
        sourceBuffer.numberOfChannels,
        outputFrames,
        sourceBuffer.sampleRate
    );
    for (let channel = 0; channel < sourceBuffer.numberOfChannels; channel++) {
        const source = sourceBuffer.getChannelData(channel);
        const target = editedBuffer.getChannelData(channel);
        target.set(source.subarray(0, startFrame), 0);
        target.set(source.subarray(endFrame), startFrame);
    }

    if (!window.lamejs) {
        throw new Error('The MP3 encoder is unavailable. Reload the page while connected to the internet and try again.');
    }

    // Let the progress message paint before the synchronous MP3 encoder runs.
    onStatus?.('Encoding edited MP3…');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
        blob: encodeMp3(editedBuffer),
        duration: editedBuffer.duration,
        removedDuration: end - start,
        start,
        end
    };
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
            reject(new Error('The edited audio could not be loaded.'));
        };
        audio.addEventListener('loadedmetadata', handleLoaded);
        audio.addEventListener('error', handleError);
        audio.load();
    });
}

const activeSmoothSkips = new WeakSet();
// Avanço suave em andamento: elemento principal -> a segunda faixa do crossfade (o mesmo arquivo, no destino do marcador).
const smoothSkipSecundarios = new Map();

function waitForMediaState(audio, eventName, isReady, timeout = 1500) {
    if (isReady()) return Promise.resolve(true);
    return new Promise(resolve => {
        let timeoutId;
        const finish = (ready) => {
            clearAccurateTimeout(timeoutId);
            audio.removeEventListener(eventName, handleReady);
            audio.removeEventListener('error', handleError);
            resolve(ready);
        };
        const handleReady = () => finish(true);
        const handleError = () => finish(false);
        audio.addEventListener(eventName, handleReady, { once: true });
        audio.addEventListener('error', handleError, { once: true });
        timeoutId = setAccurateTimeout(() => finish(isReady()), timeout);
    });
}
const SMOOTH_SKIP_UNSAFE_EFFECTS = new Set(['loop', 'smoothLoop', 'reverse']);

function getSmoothSkipDestinationState(progressBar, targetTime) {
    const conflicts = {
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
    const regions = getRegionsAtTime(progressBar, targetTime)
        .sort((left, right) => {
            if (left.id === progressBar.activeRegionId) return -1;
            if (right.id === progressBar.activeRegionId) return 1;
            return (left.end - left.start) - (right.end - right.start);
        });
    const assignments = new Map();

    regions.forEach(region => {
        region.effects.forEach(storedKey => {
            const key = legacySpeedFactors[storedKey] !== undefined ? 'speed' : storedKey;
            if (SMOOTH_SKIP_UNSAFE_EFFECTS.has(key) || assignments.has(key)) return;
            if ([...assignments.keys()].some(activeKey => conflicts[key]?.has(activeKey))) return;
            assignments.set(key, { region, storedKey });
        });
    });

    const settings = {};
    assignments.forEach(({ region, storedKey }, key) => {
        if (region.effectSettings[key] !== undefined) {
            settings[key] = region.effectSettings[key];
        } else if (key === 'speed' && legacySpeedFactors[storedKey] !== undefined) {
            settings.speed = { speedFactor: legacySpeedFactors[storedKey] };
        }
    });
    return { keys: [...assignments.keys()], settings };
}

async function alignAudioForSmoothHandoff(mainAudio, secondaryAudio) {
    let predictedSeekDelay = 0;

    for (let attempt = 0; attempt < 2; attempt++) {
        const startedAt = performance.now();
        const duration = Number.isFinite(mainAudio.duration) ? mainAudio.duration : secondaryAudio.duration;
        const target = Math.max(0, Math.min(
            secondaryAudio.currentTime + predictedSeekDelay * secondaryAudio.playbackRate,
            duration - 0.01
        ));
        mainAudio.currentTime = target;

        const seekReady = await waitForMediaState(
            mainAudio,
            'seeked',
            () => !mainAudio.seeking,
            1200
        );
        if (!seekReady) return false;
        await waitForMediaState(
            mainAudio,
            'canplay',
            () => mainAudio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
            2500
        );

        const elapsed = (performance.now() - startedAt) / 1000;
        const drift = secondaryAudio.currentTime - mainAudio.currentTime;
        if (Math.abs(drift) <= 0.045) return true;
        predictedSeekDelay = Math.min(0.3, Math.max(0, elapsed + drift / secondaryAudio.playbackRate));
    }

    return Math.abs(secondaryAudio.currentTime - mainAudio.currentTime) <= 0.1;
}


async function smoothSkipToMarker(audio, targetTime, progressBar, audioEffects, options = {}) {
    if (activeSmoothSkips.has(audio)) return;
    if (audio.paused) {
        audio.currentTime = targetTime;
        return;
    }

    activeSmoothSkips.add(audio);
    const configuredDuration = Number(options.duration ?? getFadeDuration());
    const requestedDuration = Number.isFinite(configuredDuration)
        ? Math.max(0.04, configuredDuration)
        : Math.max(0.04, getFadeDuration());
    const completeAtSourceTime = Number(options.completeAtSourceTime);
    const hasCompletionDeadline = Number.isFinite(completeAtSourceTime);
    const crossfadeAudio = new Audio(audio.src);
    crossfadeAudio.preload = 'auto';
    crossfadeAudio.volume = getTrackVolume(audio);
    crossfadeAudio.playbackRate = audio.playbackRate;
    crossfadeAudio.preservesPitch = audio.preservesPitch;
    if (audio.crossOrigin) crossfadeAudio.crossOrigin = audio.crossOrigin;

    let tempEffects = null;
    let audioContext = null;
    let mainAudioGainNode = null;
    let crossfadeGainNode = null;
    let mainGainBeforeSkip = 1;
    let capturedMainGain = false;
    const mainMutedBeforeSkip = audio.muted;
    let mutedForHandoff = false;

    try {
        crossfadeAudio.load();
        const metadataReady = await waitForMediaState(
            crossfadeAudio,
            'loadedmetadata',
            () => crossfadeAudio.readyState >= 1
        );
        if (!metadataReady || !Number.isFinite(crossfadeAudio.duration)) {
            throw new Error('Smooth Skip could not load the destination audio.');
        }

        const safeTarget = Math.max(0, Math.min(targetTime, crossfadeAudio.duration - 0.01));
        const availableSeconds = (crossfadeAudio.duration - safeTarget) /
            Math.max(0.01, crossfadeAudio.playbackRate);
        if (availableSeconds < 0.12) {
            audio.currentTime = safeTarget;
            return;
        }

        crossfadeAudio.currentTime = safeTarget;
        const seekReady = await waitForMediaState(
            crossfadeAudio,
            'seeked',
            () => !crossfadeAudio.seeking,
            3000
        );
        if (!seekReady) {
            throw new Error('Smooth Skip could not prepare the destination position.');
        }
        const canPlayReady = await waitForMediaState(
            crossfadeAudio,
            'canplay',
            () => crossfadeAudio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
            5000
        );
        if (!canPlayReady) {
            throw new Error('Smooth Skip destination did not buffer in time.');
        }

        // Process the incoming audio with the effects configured at the
        // marker destination. Using the source region's effects here caused a
        // second audible timbre jump when the main player completed handoff.
        const destinationState = getSmoothSkipDestinationState(progressBar, safeTarget);
        tempEffects = setupAudioEffects(crossfadeAudio, progressBar);
        tempEffects.setEffectSettings(destinationState.settings);
        tempEffects.setActiveEffectKeys(
            destinationState.keys.filter(key => tempEffects.hasEffect(key))
        );

        const trackVolume = getTrackVolume(audio);
        initializeAudioContext(audio, trackVolume);
        initializeAudioContext(crossfadeAudio, trackVolume);
        await resumeAudioContextIfSuspended();

        const mainContext = getAudioContext(audio);
        const secondaryContext = getAudioContext(crossfadeAudio);
        audioContext = mainContext.audioContext;
        mainAudioGainNode = mainContext.sourceGainNode || mainContext.dryGainNode;
        crossfadeGainNode = secondaryContext.sourceGainNode || secondaryContext.dryGainNode;
        if (!audioContext || !mainAudioGainNode || !crossfadeGainNode) {
            throw new Error('Smooth Skip audio graph is unavailable.');
        }

        const preparationNow = audioContext.currentTime;
        mainGainBeforeSkip = mainAudioGainNode.gain.value;
        capturedMainGain = true;
        crossfadeGainNode.gain.cancelScheduledValues(preparationNow);
        crossfadeGainNode.gain.setValueAtTime(0, preparationNow);

        await crossfadeAudio.play();
        smoothSkipSecundarios.set(audio, { audio: crossfadeAudio, audioEffects: tempEffects, progressBar });
        mixMudou('crossfade', null);

        // play() may wait for decoding. Scheduling with the timestamp captured
        // before that await put part (or all) of the curve in the past.
        const fadeNow = audioContext.currentTime + 0.02;
        const destinationSeconds = (crossfadeAudio.duration - crossfadeAudio.currentTime) /
            Math.max(0.01, crossfadeAudio.playbackRate);
        const sourceRate = Math.max(0.01, Math.abs(audio.playbackRate) || 1);
        const secondsUntilDeadline = hasCompletionDeadline
            ? (completeAtSourceTime - audio.currentTime) / sourceRate
            : Number.POSITIVE_INFINITY;

        // Loading/seek preparation can consume part of the advance window.
        // Shorten only the remaining curve so its audible end still lands on
        // the source marker instead of drifting past it.
        if (hasCompletionDeadline && secondsUntilDeadline <= 0.04) {
            audio.currentTime = safeTarget;
            return;
        }
        const duration = Math.min(
            requestedDuration,
            Math.max(0.04, destinationSeconds - 0.05),
            Math.max(0.04, secondsUntilDeadline - 0.02)
        );
        const curveSteps = 128;
        const fadeOutCurve = new Float32Array(curveSteps);
        const fadeInCurve = new Float32Array(curveSteps);
        for (let index = 0; index < curveSteps; index++) {
            const ratio = index / (curveSteps - 1);
            fadeOutCurve[index] = mainGainBeforeSkip * Math.cos(ratio * Math.PI / 2);
            fadeInCurve[index] = mainGainBeforeSkip * Math.sin(ratio * Math.PI / 2);
        }

        mainAudioGainNode.gain.cancelScheduledValues(fadeNow);
        mainAudioGainNode.gain.setValueCurveAtTime(fadeOutCurve, fadeNow, duration);
        crossfadeGainNode.gain.setValueCurveAtTime(fadeInCurve, fadeNow, duration);
        await new Promise(resolve => setAccurateTimeout(resolve, (duration + 0.03) * 1000));

        // Keep the secondary path fully audible while the main element seeks,
        // buffers and compensates for time spent decoding. Only cross back
        // once both media clocks are close enough to hide the handoff.
        audio.muted = true;
        mutedForHandoff = true;
        const aligned = await alignAudioForSmoothHandoff(audio, crossfadeAudio);
        const remainingDrift = Math.abs(crossfadeAudio.currentTime - audio.currentTime);
        const handoffDuration = aligned
            ? Math.max(0.1, Math.min(0.18, 0.1 + remainingDrift))
            : 0.22;
        const handoffInCurve = new Float32Array(curveSteps);
        const handoffOutCurve = new Float32Array(curveSteps);
        for (let index = 0; index < curveSteps; index++) {
            const ratio = index / (curveSteps - 1);
            handoffInCurve[index] = mainGainBeforeSkip * Math.sin(ratio * Math.PI / 2);
            handoffOutCurve[index] = mainGainBeforeSkip * Math.cos(ratio * Math.PI / 2);
        }

        const silenceNow = audioContext.currentTime;
        mainAudioGainNode.gain.cancelScheduledValues(silenceNow);
        mainAudioGainNode.gain.setValueAtTime(0, silenceNow);
        const destinationUsesReverse = audioEffects?.getActiveEffectKeys().includes('reverse');
        audio.muted = mainMutedBeforeSkip || destinationUsesReverse;
        mutedForHandoff = false;

        const handoffNow = audioContext.currentTime + 0.015;
        mainAudioGainNode.gain.setValueCurveAtTime(handoffInCurve, handoffNow, handoffDuration);
        crossfadeGainNode.gain.cancelScheduledValues(handoffNow);
        crossfadeGainNode.gain.setValueCurveAtTime(handoffOutCurve, handoffNow, handoffDuration);
        await new Promise(resolve => setAccurateTimeout(resolve, (handoffDuration + 0.04) * 1000));
    } catch (error) {
        console.error('Smooth Skip error:', error);
        // If preparation fails, seeking is preferable to playing the wrong
        // part of the file or leaving either audio path partially faded.
        if (Number.isFinite(targetTime)) audio.currentTime = targetTime;
    } finally {
        if (capturedMainGain && audioContext && mainAudioGainNode) {
            const now = audioContext.currentTime;
            mainAudioGainNode.gain.cancelScheduledValues(now);
            mainAudioGainNode.gain.setValueAtTime(mainGainBeforeSkip, now);
        }
        if (audioContext && crossfadeGainNode) {
            const now = audioContext.currentTime;
            crossfadeGainNode.gain.cancelScheduledValues(now);
            crossfadeGainNode.gain.setValueAtTime(0, now);
        }
        if (mutedForHandoff) {
            const destinationUsesReverse = audioEffects?.getActiveEffectKeys().includes('reverse');
            audio.muted = mainMutedBeforeSkip || destinationUsesReverse;
        }
        crossfadeAudio.muted = true;
        crossfadeAudio.pause();
        tempEffects?.cleanup();
        releaseAudioContext(crossfadeAudio);
        activeSmoothSkips.delete(audio);
        smoothSkipSecundarios.delete(audio);
        mixMudou('crossfade', null);
    }
}

function createMarkerContextMenu(x, y, songId, markerTime, audio, progressBar, audioEffects) {
    const existingMenu = document.querySelector('.marker-context-menu');
    if (existingMenu) {
        existingMenu._destroyMarkerMenu?.();
        existingMenu.remove();
    }
    
    const menu = document.createElement('div');
    menu.className = 'marker-context-menu';
    Object.assign(menu.style, {
        position: 'fixed',
        backgroundColor: 'rgba(0, 0, 0, 0.3)',
        borderRadius: '5px',
        padding: '10px',
        zIndex: '1001',
        opacity: '0',
        visibility: 'hidden',
        transform: 'translateY(-10px)',
        transition: 'opacity 0.3s ease, transform 0.5s ease, visibility 0.3s',
        minWidth: '150px'
    });
    
    const formatTime = (timeInSeconds) => formatSafeTime(timeInSeconds, { fallback: '--:--' });
    
    const header = document.createElement('div');
    header.textContent = `Marker at ${formatTime(markerTime)}`;
    header.style.color = '#2bdba0';
    header.style.fontSize = '0.8em';
    header.style.textTransform = 'uppercase';
    header.style.padding = '5px';
    header.style.marginBottom = '5px';
    menu.appendChild(header);
    
    const smoothSkipItem = document.createElement('div');
    smoothSkipItem.className = 'context-menu-item';
    smoothSkipItem.textContent = 'Smooth Skip';
    Object.assign(smoothSkipItem.style, {
        cursor: 'default',
        padding: '5px 5px 5px 15px',
        transition: 'all 0.3s ease',
        borderLeft: '2px solid transparent',
        color: '#fff'
    });
    
    smoothSkipItem.addEventListener('mouseover', () => {
        smoothSkipItem.style.borderLeft = '2px solid #2bdba0';
        smoothSkipItem.style.backgroundColor = 'rgba(43, 219, 160, 0.1)';
    });
    
    smoothSkipItem.addEventListener('mouseout', () => {
        smoothSkipItem.style.borderLeft = '2px solid transparent';
        smoothSkipItem.style.backgroundColor = 'transparent';
    });
    
    smoothSkipItem.addEventListener('click', () => {
        smoothSkipToMarker(audio, markerTime, progressBar, audioEffects);
        menu.style.opacity = '0';
        menu.style.transform = 'translateY(-10px)';
        menu.style.visibility = 'hidden';
        setTimeout(() => destroyMenu(), 300);
    });
    
    menu.appendChild(smoothSkipItem);

    const cutToItem = document.createElement('div');
    cutToItem.className = 'context-menu-item';
    cutToItem.textContent = 'Cut To';
    Object.assign(cutToItem.style, {
        cursor: 'default',
        padding: '5px 5px 5px 15px',
        transition: 'all 0.3s ease',
        borderLeft: '2px solid transparent',
        color: '#fff'
    });
    
    cutToItem.addEventListener('mouseover', () => {
        cutToItem.style.borderLeft = '2px solid #2bdba0';
        cutToItem.style.backgroundColor = 'rgba(43, 219, 160, 0.1)';
    });
    
    cutToItem.addEventListener('mouseout', () => {
        cutToItem.style.borderLeft = '2px solid transparent';
        cutToItem.style.backgroundColor = 'transparent';
    });
    
    cutToItem.addEventListener('click', () => {
        audio.currentTime = markerTime;
        menu.style.opacity = '0';
        menu.style.transform = 'translateY(-10px)';
        menu.style.visibility = 'hidden';
        setTimeout(() => destroyMenu(), 300);
    });
    
    menu.appendChild(cutToItem);

    const labelHeader = document.createElement('div');
    labelHeader.textContent = 'Marker text';
    labelHeader.style.color = '#2bdba0';
    labelHeader.style.fontSize = '0.8em';
    labelHeader.style.textTransform = 'uppercase';
    labelHeader.style.padding = '10px 5px 5px';
    menu.appendChild(labelHeader);

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'marker-label-input';
    labelInput.placeholder = 'Add a note...';
    labelInput.maxLength = 80;
    labelInput.value = songMarkerLabels[songId]?.[markerLabelKey(markerTime)] || '';
    labelInput.addEventListener('input', () => {
        songMarkerLabels[songId] ||= {};
        const value = labelInput.value.trim();
        if (value) {
            songMarkerLabels[songId][markerLabelKey(markerTime)] = value;
        } else {
            delete songMarkerLabels[songId][markerLabelKey(markerTime)];
        }
        updateWaveformProgress(audio, progressBar.previousElementSibling, progressBar);
    });
    labelInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') labelInput.blur();
        event.stopPropagation();
    });
    menu.appendChild(labelInput);

    const colorHeader = document.createElement('div');
    colorHeader.textContent = 'Marker color';
    colorHeader.className = 'marker-option-header';
    menu.appendChild(colorHeader);

    const colorControl = document.createElement('div');
    colorControl.className = 'marker-color-control';

    const initialColor = songMarkerColors[songId]?.[markerLabelKey(markerTime)] || DEFAULT_MARKER_COLOR;
    const colorButton = document.createElement('button');
    colorButton.type = 'button';
    colorButton.className = 'marker-color-swatch';
    colorButton.title = 'Choose marker color';
    colorButton.setAttribute('aria-label', 'Choose marker color');
    colorButton.setAttribute('aria-expanded', 'false');
    colorButton.style.backgroundColor = initialColor;

    const colorValue = document.createElement('span');
    colorValue.className = 'marker-color-value';
    colorValue.textContent = initialColor.toUpperCase();

    const resetColorButton = document.createElement('button');
    resetColorButton.type = 'button';
    resetColorButton.className = 'marker-color-reset';
    resetColorButton.textContent = 'Default';

    const colorPicker = document.createElement('div');
    colorPicker.className = 'marker-color-picker';
    colorPicker.hidden = true;

    const createColorSlider = (labelText, min, max) => {
        const row = document.createElement('label');
        row.className = 'marker-color-slider-row';
        const label = document.createElement('span');
        label.textContent = labelText;
        const slider = document.createElement('input');
        slider.type = 'range';
        slider.className = 'marker-color-slider';
        slider.min = min;
        slider.max = max;
        slider.step = '1';
        row.append(label, slider);
        colorPicker.appendChild(row);
        return slider;
    };

    const hueSlider = createColorSlider('Hue', 0, 359);
    hueSlider.classList.add('marker-color-hue');
    const saturationSlider = createColorSlider('Saturation', 0, 100);
    const lightnessSlider = createColorSlider('Lightness', 0, 100);

    const hexRow = document.createElement('label');
    hexRow.className = 'marker-color-hex-row';
    const hexLabel = document.createElement('span');
    hexLabel.textContent = 'Hex';
    const hexInput = document.createElement('input');
    hexInput.type = 'text';
    hexInput.className = 'marker-color-hex';
    hexInput.maxLength = 7;
    hexInput.spellcheck = false;
    hexRow.append(hexLabel, hexInput);
    colorPicker.appendChild(hexRow);

    const updateSliderBackgrounds = () => {
        const h = hueSlider.value;
        const s = saturationSlider.value;
        const l = lightnessSlider.value;
        saturationSlider.style.background =
            `linear-gradient(to right, hsl(${h} 0% ${l}%), hsl(${h} 100% ${l}%))`;
        lightnessSlider.style.background =
            `linear-gradient(to right, #000, hsl(${h} ${s}% 50%), #fff)`;
    };

    const syncColorControls = color => {
        const hsl = hexToHsl(color);
        hueSlider.value = hsl.h;
        saturationSlider.value = hsl.s;
        lightnessSlider.value = hsl.l;
        hexInput.value = color.toUpperCase();
        updateSliderBackgrounds();
    };

    let currentMarkerColor = initialColor;
    const applyMarkerColor = (color, syncControls = true) => {
        songMarkerColors[songId] ||= {};
        const key = markerLabelKey(markerTime);
        const normalized = color.toLowerCase();
        if (normalized === DEFAULT_MARKER_COLOR) {
            delete songMarkerColors[songId][key];
        } else {
            songMarkerColors[songId][key] = normalized;
        }
        currentMarkerColor = normalized;
        colorButton.style.backgroundColor = normalized;
        colorValue.textContent = normalized.toUpperCase();
        if (syncControls) syncColorControls(normalized);
        else hexInput.value = normalized.toUpperCase();
        header.style.color = normalized;
        updateWaveformProgress(audio, progressBar.previousElementSibling, progressBar);
    };

    colorButton.addEventListener('click', event => {
        event.stopPropagation();
        colorPicker.hidden = !colorPicker.hidden;
        colorButton.setAttribute('aria-expanded', String(!colorPicker.hidden));
    });
    [hueSlider, saturationSlider, lightnessSlider].forEach(slider => {
        slider.addEventListener('input', () => {
            updateSliderBackgrounds();
            applyMarkerColor(
                hslToHex(hueSlider.value, saturationSlider.value, lightnessSlider.value),
                false
            );
        });
    });
    hexInput.addEventListener('input', () => {
        const value = hexInput.value.startsWith('#') ? hexInput.value : `#${hexInput.value}`;
        if (isValidMarkerColor(value)) applyMarkerColor(value);
    });
    hexInput.addEventListener('blur', () => {
        if (!isValidMarkerColor(hexInput.value)) {
            hexInput.value = currentMarkerColor.toUpperCase();
        }
    });
    hexInput.addEventListener('keydown', event => event.stopPropagation());
    resetColorButton.addEventListener('click', event => {
        event.stopPropagation();
        applyMarkerColor(DEFAULT_MARKER_COLOR);
    });

    syncColorControls(initialColor);
    colorControl.append(colorButton, colorValue, resetColorButton);
    menu.append(colorControl, colorPicker);
    const eventHeader = document.createElement('div');
    eventHeader.textContent = 'Marker event';
    eventHeader.className = 'marker-option-header';

    const eventPanel = document.createElement('div');
    eventPanel.className = 'marker-event-panel';
    const savedMarkerEvent = getMarkerEvent(songId, markerTime);

    const createMarkerEventDropdown = (choices, initialValue, ariaLabel) => {
        const dropdown = document.createElement('div');
        dropdown.className = 'marker-event-dropdown';

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'marker-event-dropdown-button';
        button.setAttribute('aria-label', ariaLabel);
        button.setAttribute('aria-haspopup', 'listbox');
        button.setAttribute('aria-expanded', 'false');

        const valueText = document.createElement('span');
        const arrow = document.createElement('span');
        arrow.className = 'marker-event-dropdown-arrow';
        arrow.textContent = '▼';
        button.append(valueText, arrow);

        const optionsMenu = document.createElement('div');
        optionsMenu.className = 'marker-event-dropdown-options';
        optionsMenu.setAttribute('role', 'listbox');
        optionsMenu.hidden = true;

        let currentValue = '';
        const optionButtons = new Map();
        const closeDropdown = () => {
            dropdown.classList.remove('open');
            optionsMenu.hidden = true;
            button.setAttribute('aria-expanded', 'false');
        };
        const setValue = (value, emit = false) => {
            const normalizedValue = String(value ?? '');
            if (!optionButtons.has(normalizedValue)) return false;
            currentValue = normalizedValue;
            optionButtons.forEach((optionButton, optionValue) => {
                const selected = optionValue === currentValue;
                optionButton.classList.toggle('selected', selected);
                optionButton.setAttribute('aria-selected', String(selected));
            });
            valueText.textContent = optionButtons.get(currentValue).textContent;
            if (emit) dropdown.dispatchEvent(new Event('change'));
            return true;
        };

        choices.forEach(([value, text]) => {
            const normalizedValue = String(value);
            const optionButton = document.createElement('button');
            optionButton.type = 'button';
            optionButton.className = 'marker-event-dropdown-option';
            optionButton.textContent = text;
            optionButton.setAttribute('role', 'option');
            optionButton.addEventListener('click', event => {
                event.stopPropagation();
                setValue(normalizedValue, true);
                closeDropdown();
                button.focus();
            });
            optionButtons.set(normalizedValue, optionButton);
            optionsMenu.appendChild(optionButton);
        });

        Object.defineProperty(dropdown, 'value', {
            get: () => currentValue,
            set: value => { setValue(value); }
        });
        dropdown.closeDropdown = closeDropdown;

        button.addEventListener('click', event => {
            event.stopPropagation();
            const willOpen = optionsMenu.hidden;
            eventPanel.querySelectorAll('.marker-event-dropdown.open').forEach(openDropdown => {
                if (openDropdown !== dropdown) openDropdown.closeDropdown?.();
            });
            dropdown.classList.toggle('open', willOpen);
            optionsMenu.hidden = !willOpen;
            button.setAttribute('aria-expanded', String(willOpen));
        });
        button.addEventListener('keydown', event => {
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                if (optionsMenu.hidden) button.click();
                (optionButtons.get(currentValue) || optionButtons.values().next().value)?.focus();
            }
        });
        optionsMenu.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                closeDropdown();
                button.focus();
            }
        });

        dropdown.append(button, optionsMenu);
        setValue(initialValue) || setValue(choices[0]?.[0] ?? '');
        return dropdown;
    };

    const eventTypeLabel = document.createElement('div');
    eventTypeLabel.className = 'marker-event-field';
    eventTypeLabel.append('When reached');
    const eventTypeSelect = createMarkerEventDropdown([
        ['', 'Do nothing'],
        ['fadeOut', 'Fade Out'],
        ['stop', 'Stop'],
        ['jump', 'Skip To'],
        ['smoothJump', 'Fade To']
    ], savedMarkerEvent?.type || '', 'Marker event');
    eventTypeLabel.appendChild(eventTypeSelect);

    const targetLabel = document.createElement('div');
    targetLabel.className = 'marker-event-field';
    targetLabel.append('Destination');
    const targetChoices = (songMarkers[songId] || [])
        .filter(time => Math.abs(time - markerTime) > MARKER_TIME_EPSILON)
        .map(time => [String(time), getMarkerDisplayName(songId, time)]);
    const savedTarget = savedMarkerEvent && MARKER_JUMP_EVENT_TYPES.has(savedMarkerEvent.type)
        ? String(findMarkerAtTime(songId, savedMarkerEvent.targetTime) ?? '')
        : '';
    const targetSelect = createMarkerEventDropdown(
        targetChoices.length ? targetChoices : [['', 'No other markers']],
        savedTarget,
        'Destination marker'
    );
    targetLabel.appendChild(targetSelect);

    const toggleRow = document.createElement('div');
    toggleRow.className = 'marker-event-toggles';
    const createEventCheckbox = (text, checked) => {
        const label = document.createElement('label');
        label.className = 'marker-event-checkbox';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = checked;
        label.append(input, document.createTextNode(text));
        return { label, input };
    };
    const enabledControl = createEventCheckbox('Enabled', savedMarkerEvent?.enabled !== false);
    const onceControl = createEventCheckbox('Once per play', savedMarkerEvent?.once !== false);
    toggleRow.append(enabledControl.label, onceControl.label);

    const eventWarning = document.createElement('div');
    eventWarning.className = 'marker-event-warning';
    eventWarning.hidden = true;

    let lastValidTarget = savedMarkerEvent?.targetTime;
    const syncMarkerEventControls = () => {
        const type = eventTypeSelect.value;
        const requiresTarget = MARKER_JUMP_EVENT_TYPES.has(type);
        targetLabel.hidden = !requiresTarget;
        eventWarning.hidden = true;

        if (!type) {
            setMarkerEvent(songId, markerTime, null);
        } else {
            const nextEvent = {
                type,
                enabled: enabledControl.input.checked,
                once: onceControl.input.checked
            };
            if (requiresTarget) {
                const targetTime = Number(targetSelect.value);
                if (targetSelect.value === '' || !Number.isFinite(targetTime)) {
                    setMarkerEvent(songId, markerTime, null);
                    eventWarning.textContent = 'Add another marker to use as the destination.';
                    eventWarning.hidden = false;
                    updateWaveformProgress(audio, progressBar.previousElementSibling, progressBar);
                    return;
                }
                if (wouldCreateMarkerEventCycle(songId, markerTime, targetTime)) {
                    eventWarning.textContent = 'This jump would create a marker cycle.';
                    eventWarning.hidden = false;
                    if (Number.isFinite(lastValidTarget)) targetSelect.value = String(lastValidTarget);
                    return;
                }
                nextEvent.targetTime = targetTime;
                lastValidTarget = targetTime;
            }
            setMarkerEvent(songId, markerTime, nextEvent);
        }
        updateWaveformProgress(audio, progressBar.previousElementSibling, progressBar);
    };

    eventTypeSelect.addEventListener('change', syncMarkerEventControls);
    targetSelect.addEventListener('change', syncMarkerEventControls);
    enabledControl.input.addEventListener('change', syncMarkerEventControls);
    onceControl.input.addEventListener('change', syncMarkerEventControls);
    eventPanel.append(eventTypeLabel, targetLabel, toggleRow, eventWarning);
    menu.append(eventHeader, eventPanel);
    syncMarkerEventControls();
    
    document.body.appendChild(menu);

    const openingRect = progressBar.getBoundingClientRect();
    const anchor = {
        offsetX: x - window.scrollX - openingRect.left,
        offsetY: y - window.scrollY - openingRect.top,
        adjustX: 0,
        adjustY: 0
    };
    const positionMenu = (setViewportAdjustment = false) => {
        if (!progressBar.isConnected || !menu.isConnected) return;
        const anchorRect = progressBar.getBoundingClientRect();
        const desiredLeft = anchorRect.left + anchor.offsetX;
        const desiredTop = anchorRect.top + anchor.offsetY;

        if (setViewportAdjustment) {
            const menuRect = menu.getBoundingClientRect();
            const margin = 8;
            const clampedLeft = Math.max(margin, Math.min(desiredLeft, window.innerWidth - menuRect.width - margin));
            const clampedTop = Math.max(margin, Math.min(desiredTop, window.innerHeight - menuRect.height - margin));
            anchor.adjustX = clampedLeft - desiredLeft;
            anchor.adjustY = clampedTop - desiredTop;
        }

        menu.style.left = `${desiredLeft + anchor.adjustX}px`;
        menu.style.top = `${desiredTop + anchor.adjustY}px`;
    };
    const handleAnchorScroll = () => positionMenu();
    const handleAnchorResize = () => positionMenu(true);
    window.addEventListener('scroll', handleAnchorScroll, { capture: true, passive: true });
    window.addEventListener('resize', handleAnchorResize);
    positionMenu(true);
    
    requestAnimationFrame(() => {
        menu.style.opacity = '1';
        menu.style.visibility = 'visible';
        menu.style.transform = 'translateY(0)';
    });
    
    let closeMenu = null;
    const destroyMenu = () => {
        window.removeEventListener('scroll', handleAnchorScroll, true);
        window.removeEventListener('resize', handleAnchorResize);
        if (closeMenu) document.removeEventListener('click', closeMenu);
        menu.remove();
    };
    menu._destroyMarkerMenu = destroyMenu;

    closeMenu = (event) => {
        if (!menu.contains(event.target)) {
            menu.style.opacity = '0';
            menu.style.transform = 'translateY(-10px)';
            menu.style.visibility = 'hidden';
            
            setTimeout(() => {
                destroyMenu();
            }, 300);
        }
    };
    
    setTimeout(() => {
        if (menu.isConnected) document.addEventListener('click', closeMenu);
    }, 0);
    
    menu.addEventListener('contextmenu', (event) => {
        event.preventDefault();
    });
    
    return menu;
}

export { addSongToPlayer, getMarkers, setMarkers };

document.addEventListener('genresUpdated', () => {
    updatePlayerUI();
});

function updateShowPlayerButtonLabel(activeCount = renderedTracks.size) {
    if (!showPlayerBtn || !playerContainer) return;
    const isOpen = playerContainer.classList.contains('active');
    showPlayerBtn.setAttribute('aria-expanded', String(isOpen));
    if (isOpen) {
        showPlayerBtn.textContent = activeCount > 0 ? `Hide Player (${activeCount})` : 'Hide Player';
    } else {
        showPlayerBtn.textContent = activeCount > 0 ? `Player (${activeCount})` : 'Show Player';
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
    const updateTimeDisplay = () => {
        const currentTime = formatPlaybackTime(audio.currentTime);
        const totalTime = Number.isFinite(audio.duration) && audio.duration > 0
            ? formatPlaybackTime(audio.duration)
            : '--:--';
        timeDisplay.textContent = `${currentTime} / ${totalTime}`;
        timeDisplay.setAttribute('aria-label', `${currentTime} of ${totalTime}`);
    };
    updateTimeDisplay();
    titleContainer.appendChild(timeDisplay);
    
    const tags = songElement.getAttribute('data-tags');
    if (tags && tags.trim() !== '') {
        const tagsSpan = document.createElement('span');
        tagsSpan.textContent = tags.split(',').join(' + ');
        tagsSpan.style.fontSize = '0.7em';
        tagsSpan.style.color = '#888';
        titleContainer.appendChild(tagsSpan);
    }
    
    trackDiv.appendChild(titleContainer);

    const pauseButton = document.createElement('button');
    pauseButton.type = 'button';
    pauseButton.className = 'track-pause-button';
    pauseButton.textContent = '⏸';
    pauseButton.title = 'Pause';
    pauseButton.setAttribute('aria-label', `Pause ${getSongTitle()}`);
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
        pauseButton.title = paused ? 'Resume' : 'Pause';
        pauseButton.setAttribute('aria-label', `${paused ? 'Resume' : 'Pause'} ${getSongTitle()}`);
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
            ? 'Pinned layer: stays playing across scene changes (click to unpin)'
            : 'Pin layer: keep playing when switching scenes';
        pinButton.setAttribute('aria-label', `${pinned ? 'Unpin' : 'Pin'} ${getSongTitle()} across scenes`);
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
    zoomIndicator.title = 'Click to reset zoom (1×)';
    zoomIndicator.hidden = true;
    progressContainer.appendChild(zoomIndicator);

    let timelineZoom = 1;
    let zoomRedrawRaf = null;
    const MAX_CANVAS_PIXEL_WIDTH = 8192;

    const positionZoomIndicator = () => {
        zoomIndicator.style.left = `${progressContainer.scrollLeft + progressContainer.clientWidth - zoomIndicator.offsetWidth - 5}px`;
    };

    const updateZoomIndicator = () => {
        const roundedZoom = Math.round(timelineZoom * 10) / 10;
        zoomIndicator.textContent = `${Number.isInteger(roundedZoom) ? roundedZoom : roundedZoom.toFixed(1)}×`;
        zoomIndicator.hidden = timelineZoom <= 1.01;
        if (!zoomIndicator.hidden) positionZoomIndicator();
    };

    const syncWaveformResolution = () => {
        if (!waveformCanvas.waveformData) return;
        const displayWidth = Math.min(
            MAX_CANVAS_PIXEL_WIDTH,
            Math.max(1, Math.round(waveformCanvas.getBoundingClientRect().width))
        );
        if (waveformCanvas.width !== displayWidth) waveformCanvas.width = displayWidth;
        if (waveformCanvas.height !== 30) waveformCanvas.height = 30;
        updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
    };

    const setTimelineZoom = (newZoom, focusTime = audio.currentTime, anchorOffsetPx = null) => {
        timelineZoom = newZoom <= 1.02 ? 1 : Math.min(32, newZoom);
        const zoomedWidth = `calc(${timelineZoom * 100}% - 6px)`;
        waveformCanvas.style.width = zoomedWidth;
        progressBar.style.width = zoomedWidth;

        // Update scrollLeft synchronously right after resizing so rapid
        // consecutive wheel ticks keep the exact cursor timestamp anchored.
        if (timelineZoom === 1) {
            progressContainer.scrollLeft = 0;
        } else if (Number.isFinite(audio.duration) && audio.duration > 0) {
            const focusRatio = Math.min(1, Math.max(0, focusTime / audio.duration));
            const canvasWidth = waveformCanvas.offsetWidth || waveformCanvas.getBoundingClientRect().width;
            const focusX = focusRatio * canvasWidth;
            const anchor = Number.isFinite(anchorOffsetPx)
                ? anchorOffsetPx
                : progressContainer.clientWidth / 2;
            progressContainer.scrollLeft = Math.max(0, focusX - anchor);
        }

        updateZoomIndicator();

        if (zoomRedrawRaf !== null) cancelAnimationFrame(zoomRedrawRaf);
        zoomRedrawRaf = requestAnimationFrame(() => {
            zoomRedrawRaf = null;
            syncWaveformResolution();
            positionZoomIndicator();
        });
    };

    zoomIndicator.addEventListener('mousedown', event => {
        event.stopPropagation();
    });
    zoomIndicator.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        setTimelineZoom(1);
    });

    progressContainer.addEventListener('scroll', positionZoomIndicator, { passive: true });

    const zoomByWheel = event => {
        const zoomFactor = computeWheelZoomFactor(event.deltaY, event.deltaX, event.deltaMode);
        if (zoomFactor === 1) return;
        const containerRect = progressContainer.getBoundingClientRect();
        const anchorOffsetPx = Math.max(0, Math.min(containerRect.width, event.clientX - containerRect.left));
        const focusTime = hasValidDuration(audio.duration)
            ? getExactTime(event, waveformCanvas)
            : audio.currentTime;
        setTimelineZoom(timelineZoom * zoomFactor, focusTime, anchorOffsetPx);
    };

    const handleTimelineWheel = event => {
        if (zoomModifier.isActive(event)) {
            event.preventDefault();
            event.stopPropagation();
            zoomByWheel(event);
            return;
        }
        // When zoomed in, allow vertical mouse wheel over the timeline to pan horizontally.
        if (timelineZoom > 1 && event.currentTarget === progressContainer && event.deltaY) {
            event.preventDefault();
            progressContainer.scrollLeft += event.deltaY;
            positionZoomIndicator();
        }
    };
    progressContainer.addEventListener('wheel', handleTimelineWheel, { passive: false });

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
        showMilliseconds: timelineZoom >= 4,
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

    let hoveredBar = -1;
    let hoveredTime = -1;
    let hoveredMarker = -1;
    let hoveredRegionHandle = null;
    const getCurrentMarkerTolerance = () => getMarkerTolerance(audio.duration, waveformCanvas);
    const getCurrentRegionSnapTolerance = () => getMarkerTolerance(audio.duration, waveformCanvas, REGION_MARKER_SNAP_RADIUS_PX);
    const snapRegionTime = (time, bypass = false) => snapRegionBoundary(time, {
        markers: songMarkers[songId] || [],
        duration: audio.duration,
        tolerance: getCurrentRegionSnapTolerance(),
        bypass
    });
    const findMarkerIndexAtTime = (time) => {
        const markers = songMarkers[songId] || [];
        return markers.findIndex(marker => Math.abs(marker - time) <= MARKER_TIME_EPSILON);
    };
    const getRegionHandleAtClientX = (clientX) => {
        if (!Number.isFinite(audio.duration) || audio.duration <= 0) return null;
        const rect = waveformCanvas.getBoundingClientRect();
        if (rect.width <= 0) return null;
        let closest = null;
        let closestDistance = REGION_HANDLE_HIT_RADIUS_PX;
        getSelectedRegions(progressBar).forEach(region => {
            ['start', 'end'].forEach(edge => {
                const edgeX = rect.left + (region[edge] / audio.duration) * rect.width;
                const distance = Math.abs(clientX - edgeX);
                if (distance < closestDistance ||
                    (!closest && distance <= closestDistance) ||
                    (distance === closestDistance && region.id === progressBar.activeRegionId)) {
                    closest = { region, edge };
                    closestDistance = distance;
                }
            });
        });
        return closest;
    };

    const updateRegionHandleCursor = (clientX) => {
        hoveredRegionHandle = getRegionHandleAtClientX(clientX);
        progressContainer.classList.toggle('region-handle-hover', hoveredRegionHandle !== null);
    };

    progressContainer.addEventListener('mousemove', (event) => {
        const rect = waveformCanvas.getBoundingClientRect();
        const mouseX = event.clientX - rect.left;
        const computedHoveredTime = rect.width > 0
            ? computeTimeFromRatio(mouseX / rect.width, audio.duration)
            : null;
        hoveredTime = computedHoveredTime ?? -1;
        
        const canvasX = (mouseX / rect.width) * waveformCanvas.width;
        updateRegionHandleCursor(event.clientX);
        const barWidth = 2;
        const gap = 1;
        const totalBarWidth = barWidth + gap;
        const newHoveredBar = Math.floor(canvasX / totalBarWidth);
        
        const markers = songMarkers[songId] || [];
        let newHoveredMarker = -1;
        let closestMarkerDistance = getCurrentMarkerTolerance();
        for (let i = 0; i < markers.length; i++) {
            const markerDistance = Math.abs(hoveredTime - markers[i]);
            if (markerDistance <= closestMarkerDistance) {
                newHoveredMarker = i;
                closestMarkerDistance = markerDistance;
            }
        }

        const hoveredMarkerTime = newHoveredMarker >= 0 ? markers[newHoveredMarker] : null;
        const markerLabel = hoveredMarkerTime !== null
            ? songMarkerLabels[songId]?.[markerLabelKey(hoveredMarkerTime)]
            : '';
        const markerEvent = hoveredMarkerTime !== null
            ? getMarkerEvent(songId, hoveredMarkerTime)
            : null;
        const eventLabel = markerEvent
            ? `${MARKER_EVENT_LABELS[markerEvent.type]}${markerEvent.enabled ? '' : ' (disabled)'}`
            : '';
        const tooltipBase = markerLabel || formatTime(hoveredMarkerTime ?? hoveredTime);
        timeTooltip.textContent = eventLabel ? `${tooltipBase} • ${eventLabel}` : tooltipBase;
        timeTooltip.classList.toggle('marker-label-tooltip', Boolean(markerLabel || markerEvent));
        timeTooltip.style.display = 'block';

        const tooltipWidth = timeTooltip.offsetWidth;
        const tooltipHeight = timeTooltip.offsetHeight;
        let tooltipLeft = event.clientX - (tooltipWidth / 2);
        tooltipLeft = Math.max(4, Math.min(tooltipLeft, window.innerWidth - tooltipWidth - 4));
        timeTooltip.style.left = `${tooltipLeft}px`;
        timeTooltip.style.top = `${Math.max(4, rect.top - tooltipHeight - 8)}px`;
        
        if (newHoveredBar !== hoveredBar || newHoveredMarker !== hoveredMarker) {
            const visibleBarCount = Math.ceil(waveformCanvas.width / 3);
            if (newHoveredBar >= 0 && newHoveredBar < visibleBarCount) {
                hoveredBar = newHoveredBar;
            }
            hoveredMarker = newHoveredMarker;
            requestAnimationFrame(() => {
                updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
            });
        }
    });

    let isScrubbingTimeline = false;
    const seekFromPointerEvent = (event) => {
        if (!hasValidDuration(audio.duration)) return;
        let clickTime = getExactTime(event, waveformCanvas);
        if (!Number.isFinite(clickTime) || clickTime < 0 || clickTime > audio.duration) return;
        clickTime = snapToMarker(songId, clickTime, getCurrentMarkerTolerance());
        applyAudioSeek(audio, clickTime);
        progressBar.value = clickTime;
        hoveredTime = clickTime;
        updateTimeDisplay();
        requestAnimationFrame(() => {
            updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
        });
    };

    progressBar.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return;
        // Bypass native <input type="range"> thumb-inset geometry so clicking
        // or scrubbing always lands on the exact waveform pixel under the mouse.
        event.preventDefault();
        isScrubbingTimeline = true;
        seekFromPointerEvent(event);

        const onScrubMove = (moveEvent) => {
            seekFromPointerEvent(moveEvent);
        };
        const onScrubUp = () => {
            document.removeEventListener('mousemove', onScrubMove);
            document.removeEventListener('mouseup', onScrubUp);
            window.removeEventListener('blur', onScrubUp);
            setTimeout(() => { isScrubbingTimeline = false; }, 0);
        };
        document.addEventListener('mousemove', onScrubMove);
        document.addEventListener('mouseup', onScrubUp);
        window.addEventListener('blur', onScrubUp);
    });

    progressContainer.addEventListener('click', (event) => {
        if (isScrubbingTimeline) return;
        seekFromPointerEvent(event);
    });

    progressContainer.addEventListener('mousedown', (event) => {
        if (event.button === 1) {
            event.preventDefault();
            let clickTime = getExactTime(event, waveformCanvas);
            
            const snappedTime = snapToMarker(songId, clickTime, getCurrentMarkerTolerance());
            
            const removed = removeMarker(songId, snappedTime);
            if (!removed) {
                const added = addMarker(songId, snappedTime);
                if (added) {
                    console.log(`Marker added at ${formatTime(snappedTime)}`);
                }
            } else {
                console.log(`Marker removed from ${formatTime(snappedTime)}`);
            }
            
            requestAnimationFrame(() => {
                updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime);
            });
        }
    });

    progressContainer.addEventListener('mouseleave', () => {
        hoveredBar = -1;
        hoveredTime = -1;
        hoveredMarker = -1;
        hoveredRegionHandle = null;
        progressContainer.classList.remove('region-handle-hover');
        timeTooltip.style.display = 'none';
        requestAnimationFrame(() => {
            updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
        });
    });
    
    let waveformSetupStarted = false;
    const refreshWaveformOverlay = () => {
        updateWaveformProgress(
            audio,
            waveformCanvas,
            progressBar,
            hoveredBar,
            hoveredTime,
            hoveredMarker
        );
    };
    const setupTrackWaveform = () => {
        if (waveformSetupStarted || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
        waveformSetupStarted = true;
        progressBar.max = audio.duration;
        updateTimeDisplay();

        if (audio.duration > MAX_SAFE_WAVEFORM_DURATION) {
            createLightweightWaveform(waveformCanvas);
            refreshWaveformOverlay();
        } else {
            // Every real waveform goes through one bounded queue. Rapidly
            // opening several songs can no longer start many full decoders.
            // A lightweight waveform makes regions and markers available
            // immediately; this redraws them when the real data is ready.
            generateWaveformLazy(audio, waveformCanvas, songId, refreshWaveformOverlay);
        }
    };
    const handleWaveformMetadata = () => {
        updateTimeDisplay();
        setupTrackWaveform();
    };
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setupTrackWaveform();
    } else {
        audio.addEventListener('loadedmetadata', handleWaveformMetadata, { once: true });
    }
    
    // Marker events are detected by crossing a marker during normal playback.
    // Explicit seeks reset the scan origin, so clicking or dragging the
    // timeline never fires an automation accidentally.
    const firedMarkerEvents = new Set();
    const recentMarkerActions = [];
    // Track creation can lag playback by a few milliseconds. Starting the
    // first scan at zero prevents an early Fade To window from being missed.
    let previousMarkerScanTime = audio.currentTime <= 0.5 ? 0 : audio.currentTime;
    let markerEventRunning = false;
    let suppressMarkerScanUntil = 0;
    let markerEventTimer = null;

    const handleMarkerSeeking = () => {
        if (markerEventTimer !== null) clearAccurateTimeout(markerEventTimer);
        markerEventTimer = null;
        previousMarkerScanTime = audio.currentTime;
        suppressMarkerScanUntil = performance.now() + 180;
    };

    const getMarkerEventTriggerTime = (markerTime, markerEvent) => {
        if (markerEvent.type !== 'smoothJump') return markerTime;

        // Fade duration is measured in real seconds, while markers use media
        // time. Account for playback speed so both clocks reach the marker together.
        const playbackRate = Math.max(0.01, Math.abs(audio.playbackRate) || 1);
        const leadTime = Math.max(0, getFadeDuration()) * playbackRate;
        return Math.max(MARKER_TIME_EPSILON * 2, markerTime - leadTime);
    };

    const clearMarkerEventTimer = () => {
        if (markerEventTimer !== null) clearAccurateTimeout(markerEventTimer);
        markerEventTimer = null;
    };

    // timeupdate is deliberately throttled by browsers and can be hundreds of
    // milliseconds late. Keep one cheap timer aimed at the next marker trigger;
    // scanMarkerEvents remains the source of truth when that timer wakes up.
    const scheduleNextMarkerEvent = () => {
        clearMarkerEventTimer();
        if (audio.paused || markerEventRunning) return;

        const currentTime = audio.currentTime;
        const nextTrigger = (songMarkers[songId] || [])
            .map(markerTime => {
                const markerEvent = getMarkerEvent(songId, markerTime);
                return {
                    markerTime,
                    markerEvent,
                    triggerTime: markerEvent?.enabled
                        ? getMarkerEventTriggerTime(markerTime, markerEvent)
                        : Number.POSITIVE_INFINITY
                };
            })
            .filter(({ markerTime, markerEvent, triggerTime }) =>
                triggerTime > currentTime + MARKER_TIME_EPSILON &&
                !(markerEvent?.once && firedMarkerEvents.has(markerLabelKey(markerTime)))
            )
            .sort((left, right) => left.triggerTime - right.triggerTime)[0];
        if (!nextTrigger) return;

        const playbackRate = Math.max(0.01, Math.abs(audio.playbackRate) || 1);
        const delay = ((nextTrigger.triggerTime - currentTime) / playbackRate) * 1000;
        markerEventTimer = setAccurateTimeout(() => {
            markerEventTimer = null;
            scanMarkerEvents();
            scheduleNextMarkerEvent();
        }, Math.max(0, delay));
    };

    const runMarkerEvent = async (markerTime, markerEvent) => {
        const markerKey = markerLabelKey(markerTime);
        if (markerEvent.once && firedMarkerEvents.has(markerKey)) return;

        const now = performance.now();
        while (recentMarkerActions.length && recentMarkerActions[0] < now - 4000) {
            recentMarkerActions.shift();
        }
        if (recentMarkerActions.length >= 8) {
            console.warn('Marker automation paused: too many actions in a short interval.');
            suppressMarkerScanUntil = now + 4000;
            return;
        }

        recentMarkerActions.push(now);
        if (markerEvent.once) firedMarkerEvents.add(markerKey);
        markerEventRunning = true;
        try {
            if (markerEvent.type === 'fadeOut') {
                fadeOut(songId);
            } else if (markerEvent.type === 'stop') {
                stopSong(songId);
            } else if (markerEvent.type === 'jump') {
                const target = findMarkerAtTime(songId, markerEvent.targetTime);
                if (target !== null) audio.currentTime = target;
            } else if (markerEvent.type === 'smoothJump') {
                const target = findMarkerAtTime(songId, markerEvent.targetTime);
                if (target !== null) {
                    const duration = Math.max(0, getFadeDuration());
                    await smoothSkipToMarker(audio, target, progressBar, audioEffects, {
                        duration,
                        completeAtSourceTime: markerTime
                    });
                }
            }
        } finally {
            previousMarkerScanTime = audio.currentTime;
            suppressMarkerScanUntil = performance.now() + 180;
            markerEventRunning = false;
            scheduleNextMarkerEvent();
        }
    };

    const scanMarkerEvents = () => {
        const currentTime = audio.currentTime;
        if (markerEventRunning || audio.paused || performance.now() < suppressMarkerScanUntil) {
            previousMarkerScanTime = currentTime;
            return;
        }
        if (currentTime < previousMarkerScanTime - MARKER_TIME_EPSILON) {
            previousMarkerScanTime = currentTime;
            return;
        }

        const crossedEvent = (songMarkers[songId] || [])
            .map(markerTime => {
                const markerEvent = getMarkerEvent(songId, markerTime);
                return {
                    markerTime,
                    markerEvent,
                    triggerTime: markerEvent?.enabled
                        ? getMarkerEventTriggerTime(markerTime, markerEvent)
                        : Number.POSITIVE_INFINITY
                };
            })
            .filter(({ markerEvent, triggerTime }) =>
                triggerTime > previousMarkerScanTime + MARKER_TIME_EPSILON &&
                triggerTime <= currentTime +
                    (markerEvent?.type === 'smoothJump' ? 0.003 : 0.03)
            )
            .sort((left, right) => left.triggerTime - right.triggerTime)[0];
        previousMarkerScanTime = currentTime;
        if (!crossedEvent) return;

        const { markerTime, markerEvent } = crossedEvent;
        if (!markerEvent || (markerEvent.once && firedMarkerEvents.has(markerLabelKey(markerTime)))) return;
        void runMarkerEvent(markerTime, markerEvent);
    };

    const handleMarkerPlaybackStart = () => {
        previousMarkerScanTime = audio.currentTime;
        if (audio.currentTime <= 0.05) {
            firedMarkerEvents.clear();
            recentMarkerActions.length = 0;
        }
        scheduleNextMarkerEvent();
    };

    // stored so we can remove it in cleanup() instead of stacking a new one every render
    const handleTimeUpdate = () => {
        progressBar.value = audio.currentTime;
        updateTimeDisplay();
        scanMarkerEvents();
        scheduleNextMarkerEvent();
        requestAnimationFrame(() => {
            updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
        });
    };
    const handleSeeked = () => {
        progressBar.value = audio.currentTime;
        updateTimeDisplay();
        requestAnimationFrame(() => {
            updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
        });
    };
    audio.addEventListener('seeking', handleMarkerSeeking);
    audio.addEventListener('seeked', handleSeeked);
    audio.addEventListener('play', handleMarkerPlaybackStart);
    audio.addEventListener('pause', clearMarkerEventTimer);
    audio.addEventListener('ratechange', scheduleNextMarkerEvent);
    audio.addEventListener('timeupdate', handleTimeUpdate);
    if (!audio.paused) {
        scanMarkerEvents();
        scheduleNextMarkerEvent();
    }

    progressBar.addEventListener('contextmenu', (event) => {
        event.preventDefault();
    });
    
    // Optional selection effect. It never seeks or starts playback. The fade
    // only begins when the playhead enters the final Settings-defined fade
    // window of the region (6.5 seconds by default).
    let selectionFadeEnabled = savedRegions.some(region => region.playAndFadeOut);
    let selectionStopEnabled = savedRegions.some(region => region.playAndStop);
    const refreshSelectionActionFlags = () => {
        selectionFadeEnabled = getSelectedRegions(progressBar).some(region => region.playAndFadeOut);
        selectionStopEnabled = getSelectedRegions(progressBar).some(region => region.playAndStop);
    };
    let selectionStopArmed = false;
    let selectionFadeState = null;
    let selectionStopRegion = null;
    let selectionFadeTimerId = null;

    const stopSelectionFadeMonitor = () => {
        if (selectionFadeTimerId !== null) {
            clearAccurateInterval(selectionFadeTimerId);
            selectionFadeTimerId = null;
        }
    };

    const restoreSelectionFadeVolume = () => {
        if (selectionFadeState) {
            setTrackVolume(audio, selectionFadeState.startVolume);
            selectionFadeState = null;
        }
    };

    const monitorSelectionFade = () => {
        if (audio.paused) {
            stopSelectionFadeMonitor();
            return;
        }

        refreshSelectionActionFlags();
        if (!selectionFadeEnabled && !selectionStopEnabled) {
            restoreSelectionFadeVolume();
            stopSelectionFadeMonitor();
            return;
        }

        if (getSelectedRegions(progressBar).length === 0) {
            restoreSelectionFadeVolume();
            selectionStopArmed = false;
            selectionStopRegion = null;
            stopSelectionFadeMonitor();
            return;
        }

        const currentTime = audio.currentTime;
        const trackedRegion = selectionFadeState || selectionStopRegion;
        if (trackedRegion && currentTime >= trackedRegion.regionEnd) {
            const restoredVolume = selectionFadeState?.startVolume ?? getTrackVolume(audio);
            const end = trackedRegion.regionEnd;
            selectionFadeState = null;
            selectionStopArmed = false;
            selectionStopRegion = null;
            const state = getSongState(songId);
            if (state) state.status = 'stopped';
            songElement?.classList.remove('playing');
            pauseAudioImmediately(audio);

            const duration = audio.duration;
            const resumeTime = Number.isFinite(duration) && end >= duration - 0.1
                ? 0
                : Math.min(end + 0.1, Number.isFinite(duration) ? duration : end + 0.1);
            audio.currentTime = resumeTime;
            if (state) state.currentTime = resumeTime;
            setTrackVolume(audio, restoredVolume);
            updatePlayerUI();
            stopSelectionFadeMonitor();
            return;
        }

        if (trackedRegion && currentTime < trackedRegion.regionStart) {
            restoreSelectionFadeVolume();
            selectionStopArmed = false;
            selectionStopRegion = null;
        }

        const chooseActionRegion = property => {
            const matches = getRegionsAtTime(progressBar, currentTime)
                .filter(region => region[property]);
            return matches.find(region => region.id === progressBar.activeRegionId) ||
                matches.sort((left, right) => (left.end - left.start) - (right.end - right.start))[0] ||
                null;
        };
        const currentStopRegion = chooseActionRegion('playAndStop');
        if (currentStopRegion && currentTime < currentStopRegion.end) {
            selectionStopArmed = true;
            selectionStopRegion = {
                regionId: currentStopRegion.id,
                regionStart: currentStopRegion.start,
                regionEnd: currentStopRegion.end
            };
        }

        const currentFadeRegion = chooseActionRegion('playAndFadeOut');
        if (!currentFadeRegion) {
            restoreSelectionFadeVolume();
        } else {
            const fadeStart = Math.max(
                currentFadeRegion.start,
                currentFadeRegion.end - Math.max(0, getFadeDuration())
            );
            if (selectionFadeState?.regionId !== currentFadeRegion.id) {
                restoreSelectionFadeVolume();
            }

            if (currentTime >= fadeStart && currentTime < currentFadeRegion.end) {
                if (!selectionFadeState) {
                    selectionFadeState = {
                        startTime: currentTime,
                        startVolume: getTrackVolume(audio),
                        regionId: currentFadeRegion.id,
                        regionStart: currentFadeRegion.start,
                        regionEnd: currentFadeRegion.end
                    };
                }

                const remainingDuration = currentFadeRegion.end - selectionFadeState.startTime;
                const progress = remainingDuration > 0
                    ? Math.min(1, Math.max(0, (currentTime - selectionFadeState.startTime) / remainingDuration))
                    : 1;
                setTrackVolume(audio, selectionFadeState.startVolume * Math.pow(1 - progress, 2));
            } else {
                restoreSelectionFadeVolume();
            }
        }
    };

    const startSelectionFadeMonitor = () => {
        refreshSelectionActionFlags();
        if ((selectionFadeEnabled || selectionStopEnabled) && !audio.paused && selectionFadeTimerId === null) {
            monitorSelectionFade();
            selectionFadeTimerId = setAccurateInterval(monitorSelectionFade, 25);
        }
    };

    const handleSelectionFadePlay = () => startSelectionFadeMonitor();
    audio.addEventListener('play', handleSelectionFadePlay);
    audio.addEventListener('pause', stopSelectionFadeMonitor);

    let isEditingAudio = false;
    const deleteSelectedRegion = async () => {
        if (isEditingAudio) return;

        const selectedStart = progressBar.selectedStartTime;
        const selectedEnd = progressBar.selectedEndTime;
        if (selectedStart === undefined || selectedEnd === undefined || selectedEnd <= selectedStart) return;
        const activeRegionBeforeEdit = getActiveSelectedRegion(progressBar);
        const regionsBeforeEdit = serializeSelectedRegions(progressBar);

        const selectedDuration = selectedEnd - selectedStart;
        const confirmed = await confirmRegionDeletion(selectedDuration, formatTime);
        if (!confirmed) return;

        isEditingAudio = true;
        const indicator = createAudioEditIndicator('Preparing audio edit…');
        const oldAudioUrl = audio.src;
        let replacementUrl = null;
        let oldUrlRevoked = false;

        try {
            const edit = await encodeAudioWithoutRegion(
                oldAudioUrl,
                selectedStart,
                selectedEnd,
                message => { indicator.textContent = message; },
                audio.duration,
                getSongState(songId)?.audioSource
            );

            const previousTime = audio.currentTime;
            const adjustedTime = previousTime <= edit.start
                ? previousTime
                : previousTime < edit.end
                    ? edit.start
                    : previousTime - edit.removedDuration;

            selectionFadeEnabled = false;
            selectionStopEnabled = false;
            selectionStopArmed = false;
            selectionStopRegion = null;
            delete songSelectionFadeEffects[songId];
            delete songSelectionStopEffects[songId];
            stopSelectionFadeMonitor();
            restoreSelectionFadeVolume();

            const state = getSongState(songId);
            if (state) state.status = 'stopped';
            songElement?.classList.remove('playing');
            pauseAudioImmediately(audio);
            updatePlayerUI();

            indicator.textContent = 'Loading edited audio…';
            replacementUrl = edit.audioUrl || URL.createObjectURL(edit.blob);
            if (edit.audioUrl) audio.crossOrigin = 'anonymous';
            audio.src = replacementUrl;
            songElement.dataset.audioUrl = replacementUrl;
            await waitForAudioMetadata(audio);

            audio.currentTime = Math.min(adjustedTime, edit.duration);
            if (state) state.currentTime = audio.currentTime;
            songElement.dataset.audioEdited = 'true';
            if (state) state.audioSource = edit.audioUrl ? null : edit.blob;

            const adjustedMarkers = [];
            const adjustedLabels = {};
            const adjustedColors = {};
            const adjustedEvents = {};
            (songMarkers[songId] || []).forEach(markerTime => {
                if (markerTime >= edit.start && markerTime < edit.end) return;
                const newTime = markerTime >= edit.end
                    ? markerTime - edit.removedDuration
                    : markerTime;
                adjustedMarkers.push(newTime);
                const label = songMarkerLabels[songId]?.[markerLabelKey(markerTime)];
                if (label) adjustedLabels[markerLabelKey(newTime)] = label;
                const color = songMarkerColors[songId]?.[markerLabelKey(markerTime)];
                if (color) adjustedColors[markerLabelKey(newTime)] = color;

                const markerEvent = getMarkerEvent(songId, markerTime);
                if (markerEvent) {
                    const adjustedEvent = { ...markerEvent };
                    if (MARKER_JUMP_EVENT_TYPES.has(adjustedEvent.type)) {
                        if (adjustedEvent.targetTime >= edit.start && adjustedEvent.targetTime < edit.end) {
                            return;
                        }
                        if (adjustedEvent.targetTime >= edit.end) {
                            adjustedEvent.targetTime -= edit.removedDuration;
                        }
                    }
                    adjustedEvents[markerLabelKey(newTime)] = adjustedEvent;
                }
            });
            songMarkers[songId] = adjustedMarkers;
            songMarkerLabels[songId] = adjustedLabels;
            songMarkerColors[songId] = adjustedColors;
            songMarkerEvents[songId] = adjustedEvents;

            cancelWaveformGeneration(songId);
            waveformCache.delete(songId);
            waveformGenerationQueue.delete(songId);
            const adjustedRegions = regionsBeforeEdit
                .filter(region => region.id !== activeRegionBeforeEdit?.id)
                .map(region => {
                    if (region.end <= edit.start) return region;
                    if (region.start >= edit.end) {
                        return {
                            ...region,
                            start: region.start - edit.removedDuration,
                            end: region.end - edit.removedDuration
                        };
                    }
                    return {
                        ...region,
                        start: Math.min(region.start, edit.start),
                        end: Math.max(edit.start, region.end - edit.removedDuration)
                    };
                })
                .filter(region => region.end - region.start > 0.001);
            initializeSelectedRegions(progressBar, adjustedRegions);
            if (adjustedRegions.length > 0) {
                persistRegionConfiguration();
            } else {
                delete songRegions[songId];
                delete songActiveEffects[songId];
            }
            refreshSelectionActionFlags();
            syncRegionAudioEffects(true);

            if (oldAudioUrl.startsWith('blob:')) {
                URL.revokeObjectURL(oldAudioUrl);
                oldUrlRevoked = true;
            }

            indicator.textContent = 'Selected region deleted ✓';
            setTimeout(() => indicator.remove(), 1800);
        } catch (error) {
            console.error('Could not delete selected audio region:', error);

            if (replacementUrl && !oldUrlRevoked) {
                audio.src = oldAudioUrl;
                songElement.dataset.audioUrl = oldAudioUrl;
                audio.load();
                URL.revokeObjectURL(replacementUrl);
            }

            indicator.classList.add('error');
            indicator.textContent = 'Audio edit failed';
            setTimeout(() => indicator.remove(), 3000);
            window.alert(error.message || 'Could not edit this audio.');
        } finally {
            isEditingAudio = false;
        }
    };

    const previewLoopSeam = (preferSmooth = null) => {
        const region = getActiveSelectedRegion(progressBar);
        if (!region || !Number.isFinite(region.start) || !Number.isFinite(region.end) || region.end <= region.start) {
            return;
        }
        const regionEffects = getRegionEffectKeys(progressBar, region);
        const hasLoop = regionEffects.includes('loop');
        const hasSmoothLoop = regionEffects.includes('smoothLoop');

        if (preferSmooth === true && !hasSmoothLoop) {
            toggleActiveRegionEffect('smoothLoop');
        } else if (preferSmooth === false && !hasLoop) {
            toggleActiveRegionEffect('loop');
        } else if (!hasLoop && !hasSmoothLoop) {
            toggleActiveRegionEffect('loop');
        }

        const regionLength = region.end - region.start;
        const configuredCrossfade = Number(region.effectSettings?.smoothLoop?.crossfadeDuration) || 2;
        const isSmooth = preferSmooth === true || (preferSmooth === null && (hasSmoothLoop || getRegionEffectKeys(progressBar, region).includes('smoothLoop')));
        const desiredLeadIn = isSmooth ? Math.max(2.2, configuredCrossfade + 1.2) : 2.5;
        const leadIn = Math.min(Math.max(0.5, regionLength * 0.85), Math.max(0.5, desiredLeadIn));
        const seekTarget = Math.max(region.start, region.end - leadIn);
        applyAudioSeek(audio, seekTarget);
        syncRegionAudioEffects(true);

        const state = getSongState(songId);
        if (audio.paused) {
            if (state) state.status = 'playing';
            songElement?.classList.add('playing');
            playAudioSafely(audio).catch(() => {});
            updatePlayerUI();
        }
    };

    const refineLoopSeam = async ({ preview = true } = {}) => {
        const region = getActiveSelectedRegion(progressBar);
        if (!region || !Number.isFinite(region.start) || !Number.isFinite(region.end) || region.end <= region.start) {
            return null;
        }
        try {
            const state = getSongState(songId);
            let arrayBuffer = null;
            if (state?.audioSource instanceof Blob) {
                arrayBuffer = await state.audioSource.arrayBuffer();
            } else if (audio.src) {
                const response = await fetch(audio.src);
                if (!response.ok) throw new Error('Could not read audio for seam refinement.');
                arrayBuffer = await response.arrayBuffer();
            }
            if (!arrayBuffer) return null;

            const audioBuffer = await decodeAudioDataSafe(arrayBuffer);
            const samples = audioBuffer.getChannelData(0);
            const result = findBestLoopSeam(samples, audioBuffer.sampleRate, region.start, region.end, {
                searchWindow: 1.5
            });
            if (!result || !Number.isFinite(result.end) || result.end <= result.start) return null;

            updateSelectedRegion(progressBar, region, result.start, result.end);
            persistRegionConfiguration();
            syncRegionAudioEffects(true);
            updateProgressBarGradient(progressBar, audio);
            requestAnimationFrame(() => {
                updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
            });
            if (preview) {
                previewLoopSeam();
            }
            return result;
        } catch (error) {
            console.warn('Could not refine loop seam:', error);
            return null;
        }
    };

    const exportExtendedLoop = async () => {
        if (isEditingAudio) return;
        const region = getActiveSelectedRegion(progressBar);
        if (!region || !Number.isFinite(region.start) || !Number.isFinite(region.end) || region.end <= region.start) {
            return;
        }
        const songTitle = songElement?.querySelector('.title-input')?.value?.trim() || 'Track';
        const regionEffects = getRegionEffectKeys(progressBar, region);
        const defaultCrossfade = regionEffects.includes('smoothLoop')
            ? (Number(region.effectSettings?.smoothLoop?.crossfadeDuration) || 2)
            : 0;

        const choice = await promptExtendedLoopExport({
            songTitle,
            audioDuration: audio.duration,
            region,
            markers: getMarkers(songId),
            defaultCrossfade,
            onPreviewSeam: useSmooth => previewLoopSeam(useSmooth)
        });
        if (!choice) return;

        isEditingAudio = true;
        const indicator = createAudioEditIndicator('Preparing extended loop export…');
        try {
            await exportExtendedLoopViaServer({
                apiUrl: AUDIO_EDIT_API_URL,
                audioUrl: audio.src,
                sourceFile: getSongState(songId)?.audioSource,
                songState: getSongState(songId),
                title: choice.title,
                options: choice.options,
                onStatus: message => { indicator.textContent = message; }
            });
        } catch (error) {
            console.error('Error exporting extended loop:', error);
            alert(error.message || 'Could not export the extended loop.');
        } finally {
            indicator.remove();
            isEditingAudio = false;
        }
    };

    const removeCurrentSelectedRegion = () => {
        const removed = removeSelectedRegion(progressBar);
        if (!removed) return false;
        if (selectionFadeState?.regionId === removed.id) restoreSelectionFadeVolume();
        if (selectionStopRegion?.regionId === removed.id) {
            selectionStopArmed = false;
            selectionStopRegion = null;
        }

        const remainingRegions = serializeSelectedRegions(progressBar);
        if (remainingRegions.length > 0) {
            persistRegionConfiguration();
        } else {
            delete songRegions[songId];
            delete songActiveEffects[songId];
            selectionStopArmed = false;
            selectionStopRegion = null;
            delete songSelectionFadeEffects[songId];
            delete songSelectionStopEffects[songId];
            restoreSelectionFadeVolume();
        }
        refreshSelectionActionFlags();
        syncRegionAudioEffects(true);

        updateProgressBarGradient(progressBar, audio);
        requestAnimationFrame(() => {
            updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
        });
        return true;
    };

    let syncRegionAudioEffects = () => {};
    let defaultEffectSettings = {};

    const persistRegionConfiguration = () => {
        refreshSelectionActionFlags();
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
                updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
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
        const regions = getRegionsAtTime(progressBar, audio.currentTime)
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
                } else if (!audio.seeking && !audio.paused && audio.currentTime > previousRegion.end) {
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
            updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
        });
        return true;
    };
    startSelectionFadeMonitor();

    if (savedRegions.length > 0) {
        updateProgressBarGradient(progressBar, audio);
        requestAnimationFrame(() => {
            updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime);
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
                updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime);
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
                    hoveredMarker = findMarkerIndexAtTime(movedTime);

                    updateSelectedRegion(
                        progressBar,
                        resizedRegionId,
                        fixedBoundary,
                        movedTime
                    );

                    updateProgressBarGradient(progressBar, audio);
                    requestAnimationFrame(() => {
                        updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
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
                    updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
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
                        updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime);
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
                    hoveredMarker = findMarkerIndexAtTime(movedTime);

                    if (!pendingRegion) {
                        isDragging = true;
                        pendingRegion = addSelectedRegion(progressBar, pendingStartTime, movedTime);
                    } else {
                        updateSelectedRegion(progressBar, pendingRegion.id, pendingStartTime, movedTime);
                    }
    
                    updateProgressBarGradient(progressBar, audio);
                    requestAnimationFrame(() => {
                        updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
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
                updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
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
            if (zoomRedrawRaf !== null) {
                cancelAnimationFrame(zoomRedrawRaf);
                zoomRedrawRaf = null;
            }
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

            audio.removeEventListener('timeupdate', handleTimeUpdate);
            audio.removeEventListener('seeking', handleMarkerSeeking);
            audio.removeEventListener('seeked', handleSeeked);
            audio.removeEventListener('play', handleMarkerPlaybackStart);
            audio.removeEventListener('pause', clearMarkerEventTimer);
            audio.removeEventListener('ratechange', scheduleNextMarkerEvent);
            clearMarkerEventTimer();
            audio.removeEventListener('play', startRegionEffectMonitor);
            audio.removeEventListener('timeupdate', syncRegionAudioEffects);
            audio.removeEventListener('seeking', syncRegionAudioEffects);
            audio.removeEventListener('pause', stopRegionEffectMonitor);
            stopRegionEffectMonitor();
            audio.removeEventListener('play', handleSelectionFadePlay);
            audio.removeEventListener('pause', stopSelectionFadeMonitor);
            audio.removeEventListener('loadedmetadata', handleWaveformMetadata);
            audio.removeEventListener('loadedmetadata', handleHotkeyEffectsMetadata);
            cancelWaveformGeneration(songId, waveformCanvas);
            stopSelectionFadeMonitor();
            restoreSelectionFadeVolume();
            audioEffects.cleanup();
            trackDiv.remove();
        },
        restoreTransientVolume() {
            restoreSelectionFadeVolume();
        },
        // para o mix publicado: o objeto de efeitos, a barra com as regiões e se um fade de região está em curso
        getMixInfo() {
            return { audioEffects, progressBar, emFade: Boolean(selectionFadeState) };
        }
    };
}

function updateProgressBarGradient(progressBar, audio) {
    const regions = getSelectedRegions(progressBar);
    if (regions.length === 0 || !Number.isFinite(audio.duration) || audio.duration <= 0) {
        progressBar.style.background = '#333';
        return;
    }

    const stops = ['#333 0%'];
    regions.forEach(region => {
        const startPercent = (region.start / audio.duration * 100).toFixed(4);
        const endPercent = (region.end / audio.duration * 100).toFixed(4);
        const baseColor = region.color || DEFAULT_REGION_COLOR;
        const color = region.id === progressBar.activeRegionId
            ? lightenMarkerColor(baseColor, 0.2)
            : baseColor;
        stops.push(
            `#333 ${startPercent}%`,
            `${color} ${startPercent}%`,
            `${color} ${endPercent}%`,
            `#333 ${endPercent}%`
        );
    });
    stops.push('#333 100%');
    progressBar.style.background = `linear-gradient(to right, ${stops.join(', ')})`;
}

async function generateWaveformDirect(audio, canvas, songId) {
    if (waveformCache.has(songId)) {
        const cachedData = waveformCache.get(songId);
        canvas.waveformData = cachedData;
        drawWaveform(canvas, cachedData);
        return;
    }
    
    try {
        const response = await fetch(audio.src);
        const arrayBuffer = await response.arrayBuffer();
        const audioBuffer = await decodeAudioDataSafe(arrayBuffer);
        
        canvas.width = MAX_WAVEFORM_WIDTH;
        
        const rawData = audioBuffer.getChannelData(0);
        const samplesPerPixel = Math.floor(rawData.length / MAX_WAVEFORM_WIDTH);
        const waveformData = new Array(MAX_WAVEFORM_WIDTH);
        
        const chunkSize = 2000;
        for (let i = 0; i < MAX_WAVEFORM_WIDTH; i += chunkSize) {
            await new Promise(resolve => setTimeout(resolve, 0));
            
            const endChunk = Math.min(i + chunkSize, MAX_WAVEFORM_WIDTH);
            for (let j = i; j < endChunk; j++) {
                const start = j * samplesPerPixel;
                const end = Math.min(start + samplesPerPixel, rawData.length);
                
                let sum = 0;
                let peakPositive = 0;
                let peakNegative = 0;
                
                for (let k = start; k < end; k++) {
                    const amplitude = rawData[k];
                    sum += Math.abs(amplitude);
                    if (amplitude > peakPositive) peakPositive = amplitude;
                    if (amplitude < peakNegative) peakNegative = amplitude;
                }
                
                waveformData[j] = {
                    average: sum / samplesPerPixel,
                    peak: Math.max(Math.abs(peakPositive), Math.abs(peakNegative))
                };
            }
        }

        let maxPeak = 0.001;
        let maxAverage = 0.001;
        waveformData.forEach(point => {
            maxPeak = Math.max(maxPeak, point.peak);
            maxAverage = Math.max(maxAverage, point.average);
        });

        waveformData.forEach(point => {
            point.peak /= maxPeak;
            point.average /= maxAverage;
        });

        waveformCache.set(songId, waveformData);
        canvas.waveformData = waveformData;
        drawWaveform(canvas, waveformData);

    } catch (error) {
        console.error("Direct waveform generation error:", error);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#333';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
}

function createLightweightWaveform(canvas, { permanent = true } = {}) {
    canvas.width = MAX_WAVEFORM_WIDTH_LONG;
    const waveformData = Array.from({ length: MAX_WAVEFORM_WIDTH_LONG }, (_, index) => ({
        average: 0.08 + (index % 5) * 0.006,
        peak: 0.14 + (index % 7) * 0.005
    }));
    canvas.waveformData = waveformData;
    if (permanent) {
        canvas.dataset.lightweightWaveform = 'true';
    } else {
        delete canvas.dataset.lightweightWaveform;
    }
    drawWaveform(canvas, waveformData);
}

function cancelWaveformGeneration(songId, canvas = null) {
    const queued = waveformGenerationQueue.get(songId);
    if (queued && (canvas === null || queued.canvas === canvas)) {
        waveformGenerationQueue.delete(songId);
    }

    const active = waveformGenerationControllers.get(songId);
    if (active && (canvas === null || active.canvas === canvas)) active.controller.abort();
}

function generateWaveformLazy(audio, canvas, songId, onWaveformChange) {
    if (waveformCache.has(songId)) {
        const cachedData = waveformCache.get(songId);
        canvas.waveformData = cachedData;
        drawWaveform(canvas, cachedData);
        onWaveformChange?.();
        return;
    }

    // Regions and markers do not depend on the expensive audio decoding.
    // Give them drawable data immediately instead of leaving an empty canvas.
    createLightweightWaveform(canvas, { permanent: false });
    canvas.dataset.waveformLoading = 'true';
    canvas.setAttribute('aria-busy', 'true');
    onWaveformChange?.();
    
    // Keep the newest canvas as a follow-up when this song is reopened while
    // an older, now-cancelled generation is still unwinding.
    waveformGenerationQueue.set(songId, { audio, canvas, onWaveformChange });
    processWaveformQueue();
}

async function processWaveformQueue() {
    if (currentGenerations >= MAX_CONCURRENT_GENERATIONS) {
        return;
    }
    
    const nextEntry = Array.from(waveformGenerationQueue.entries())[0];
    if (!nextEntry) {
        return;
    }
    
    const [songId, { audio, canvas, onWaveformChange }] = nextEntry;
    waveformGenerationQueue.delete(songId);
    currentGenerations++;
    const controller = new AbortController();
    waveformGenerationControllers.set(songId, { controller, canvas });
    
    try {
        await generateWaveformActual(audio, canvas, songId, controller.signal, onWaveformChange);
    } catch (error) {
        if (error.name !== 'AbortError') console.error('Waveform generation failed:', error);
    } finally {
        const active = waveformGenerationControllers.get(songId);
        if (active?.controller === controller) waveformGenerationControllers.delete(songId);
        currentGenerations--;
        if (waveformGenerationQueue.size > 0) {
            setTimeout(() => processWaveformQueue(), 100);
        }
    }
}

async function generateWaveformActual(audio, canvas, songId, signal, onWaveformChange) {
    try {
        if (waveformCache.has(songId)) {
            const cachedData = waveformCache.get(songId);
            if (!signal.aborted && canvas.isConnected) {
                canvas.waveformData = cachedData;
                drawWaveform(canvas, cachedData);
                delete canvas.dataset.waveformLoading;
                canvas.removeAttribute('aria-busy');
                onWaveformChange?.();
            }
            return;
        }
        const state = getSongState(songId);
        const sourceSize = state?.audioFile?.size ?? state?.audioSource?.size ?? null;
        if (shouldSkipWaveformDecode({ byteSize: sourceSize, durationSeconds: audio.duration })) {
            createLightweightWaveform(canvas, { permanent: true });
            delete canvas.dataset.waveformLoading;
            canvas.removeAttribute('aria-busy');
            onWaveformChange?.();
            return;
        }

        const response = await fetch(audio.src, { signal });
        const contentLength = Number(response.headers?.get?.('content-length'));
        if (shouldSkipWaveformDecode({ byteSize: Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null })) {
            createLightweightWaveform(canvas, { permanent: true });
            delete canvas.dataset.waveformLoading;
            canvas.removeAttribute('aria-busy');
            onWaveformChange?.();
            return;
        }
        let arrayBuffer = await response.arrayBuffer();
        if (signal.aborted) {
            arrayBuffer = null;
            return;
        }
        if (shouldSkipWaveformDecode({ byteSize: arrayBuffer.byteLength })) {
            arrayBuffer = null;
            createLightweightWaveform(canvas, { permanent: true });
            delete canvas.dataset.waveformLoading;
            canvas.removeAttribute('aria-busy');
            onWaveformChange?.();
            return;
        }
        const audioBuffer = await decodeAudioDataSafe(arrayBuffer);
        arrayBuffer = null;
        if (signal.aborted) return;
        
        const duration = audioBuffer.duration;
        const targetWidth = duration > 600 ? MAX_WAVEFORM_WIDTH_LONG : MAX_WAVEFORM_WIDTH;
        canvas.width = targetWidth;
        
        const rawData = audioBuffer.getChannelData(0);
        const samplesPerPixel = Math.floor(rawData.length / targetWidth);
        const waveformData = new Array(targetWidth);
        
        const chunkSize = Math.max(1, Math.floor(targetWidth / 10));
        for (let i = 0; i < targetWidth; i += chunkSize) {
            await new Promise(resolve => setTimeout(resolve, 50));
            if (signal.aborted) return;
            
            const endChunk = Math.min(i + chunkSize, targetWidth);
            for (let j = i; j < endChunk; j++) {
                const start = j * samplesPerPixel;
                const end = Math.min(start + samplesPerPixel, rawData.length);
                
                const sampleStep = samplesPerPixel > 50000 ? Math.floor(samplesPerPixel / 500) : Math.max(1, Math.floor(samplesPerPixel / 5000));
                
                let sum = 0;
                let peakPositive = 0;
                let peakNegative = 0;
                let sampleCount = 0;
                
                for (let k = start; k < end; k += sampleStep) {
                    const amplitude = rawData[k];
                    sum += Math.abs(amplitude);
                    if (amplitude > peakPositive) peakPositive = amplitude;
                    if (amplitude < peakNegative) peakNegative = amplitude;
                    sampleCount++;
                }
                
                waveformData[j] = {
                    average: sampleCount > 0 ? sum / sampleCount : 0,
                    peak: Math.max(Math.abs(peakPositive), Math.abs(peakNegative))
                };
            }
        }

        let maxPeak = 0.001;
        let maxAverage = 0.001;
        waveformData.forEach(point => {
            maxPeak = Math.max(maxPeak, point.peak);
            maxAverage = Math.max(maxAverage, point.average);
        });

        waveformData.forEach(point => {
            point.peak /= maxPeak;
            point.average /= maxAverage;
        });

        waveformCache.set(songId, waveformData);
        if (canvas.isConnected) {
            canvas.waveformData = waveformData;
            drawWaveform(canvas, waveformData);
            delete canvas.dataset.waveformLoading;
            canvas.removeAttribute('aria-busy');
            onWaveformChange?.();
        }

    } catch (error) {
        if (error.name === 'AbortError') return;
        console.error("Waveform generation error:", error);
        if (canvas.isConnected) {
            // Keep the usable lightweight timeline when decoding fails.
            delete canvas.dataset.waveformLoading;
            canvas.removeAttribute('aria-busy');
            onWaveformChange?.();
        }
    }
}

function drawWaveform(canvas, waveformData) {
    const displayWidth = Math.min(8192, Math.round(canvas.getBoundingClientRect().width));
    if (displayWidth > 0 && canvas.width !== displayWidth) canvas.width = displayWidth;
    if (canvas.height !== 30) canvas.height = 30;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const width = canvas.width;
    const height = canvas.height;
    canvas.waveformData = waveformData;
    ctx.clearRect(0, 0, width, height);
    
    const barWidth = 2;
    const gap = 1;
    const totalBarWidth = barWidth + gap;
    const renderBarCount = Math.ceil(width / totalBarWidth);
    const centerY = height / 2;
    
    for (let i = 0; i < renderBarCount; i++) {
        const sourceIndex = Math.min(
            waveformData.length - 1,
            Math.floor((i / Math.max(1, renderBarCount - 1)) * (waveformData.length - 1))
        );
        const point = waveformData[sourceIndex];
        const x = i * totalBarWidth;
        
        const avgHeight = point.average * height * 0.8;
        const avgY = centerY - (avgHeight / 2);
        ctx.fillStyle = '#333';
        ctx.fillRect(x, avgY, barWidth, avgHeight);
        
        const peakHeight = point.peak * height * 0.8;
        const peakTopY = centerY - (peakHeight / 2);
        const peakBottomY = centerY + (peakHeight / 2) - 1;
        
        ctx.fillStyle = '#444';
        ctx.fillRect(x, peakTopY, barWidth, 1);
        ctx.fillRect(x, peakBottomY, barWidth, 1);
    }
}

function updateWaveformProgress(audio, canvas, progressBar, hoveredBar = -1, hoveredTime = -1, hoveredMarker = -1) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const width = canvas.width;
    const height = canvas.height;
    const waveformData = canvas.waveformData;
    
    if (!waveformData) return;

    ctx.clearRect(0, 0, width, height);
    
    const barWidth = 2;
    const gap = 1;
    const totalBarWidth = barWidth + gap;
    const renderBarCount = Math.ceil(width / totalBarWidth);
    const centerY = height / 2;
    const duration = audio.duration;
    const validDuration = hasValidDuration(duration);
    const progress = computeProgressRatio(audio.currentTime, duration);
    const progressPixel = Math.floor(width * progress);
    const selectedRegionPixels = validDuration
        ? getSelectedRegions(progressBar).map(region => ({
            ...region,
            startPixel: Math.floor((region.start / duration) * width),
            endPixel: Math.floor((region.end / duration) * width)
        }))
        : [];

    if (validDuration && hoveredTime >= 0) {
        const hoverPixel = Math.floor((hoveredTime / duration) * width);
        ctx.fillStyle = 'rgba(74, 255, 219, 0.3)';
        ctx.fillRect(hoverPixel - 1, 0, 2, height);
    }

    const batchSize = 100;
    for (let i = 0; i < renderBarCount; i += batchSize) {
        const endIndex = Math.min(i + batchSize, renderBarCount);
        
        for (let j = i; j < endIndex; j++) {
            const sourceIndex = Math.min(
                waveformData.length - 1,
                Math.floor((j / Math.max(1, renderBarCount - 1)) * (waveformData.length - 1))
            );
            const point = waveformData[sourceIndex];
            const x = j * totalBarWidth;
            const barTime = validDuration ? (x / width) * duration : 0;
            
            let mainColor, peakColor;
            if (j === hoveredBar || 
                (validDuration && hoveredTime >= 0 && 
                 barTime <= hoveredTime && 
                 barTime + (totalBarWidth / width * duration) >= hoveredTime)) {
                mainColor = '#4affdb';
                peakColor = '#2affdb';
            } else if (x <= progressPixel) {
                mainColor = '#2bdbb0';
                peakColor = '#1a9977';
            } else {
                const matchingRegions = selectedRegionPixels.filter(region =>
                    x >= region.startPixel && x <= region.endPixel
                );
                const selectedRegion = matchingRegions.find(region =>
                    region.id === progressBar.activeRegionId
                ) || matchingRegions.at(-1);
                if (selectedRegion) {
                    const isActive = selectedRegion.id === progressBar.activeRegionId;
                    const baseColor = selectedRegion.color || DEFAULT_REGION_COLOR;
                    mainColor = isActive ? lightenMarkerColor(baseColor, 0.18) : baseColor;
                    peakColor = darkenRegionColor(mainColor, 0.25);
                } else {
                    mainColor = '#333';
                    peakColor = '#444';
                }
            }
            
            const avgHeight = point.average * height * 0.8;
            const avgY = centerY - (avgHeight / 2);
            ctx.fillStyle = mainColor;
            ctx.fillRect(x, avgY, barWidth, avgHeight);
            
            const peakHeight = point.peak * height * 0.8;
            const peakTopY = centerY - (peakHeight / 2);
            const peakBottomY = centerY + (peakHeight / 2) - 1;
            
            ctx.fillStyle = peakColor;
            ctx.fillRect(x, peakTopY, barWidth, 1);
            ctx.fillRect(x, peakBottomY, barWidth, 1);  
        }
    }

    selectedRegionPixels.forEach(region => {
        const isActive = region.id === progressBar.activeRegionId;
        const baseColor = region.color || DEFAULT_REGION_COLOR;
        ctx.fillStyle = isActive ? lightenMarkerColor(baseColor, 0.3) : baseColor;
        const lineWidth = isActive ? 3 : 2;
        ctx.fillRect(region.startPixel - lineWidth / 2, 0, lineWidth, height);
        ctx.fillRect(region.endPixel - lineWidth / 2, 0, lineWidth, height);
    });

    const trackDiv = canvas.closest('.track-item');
    const songId = trackDiv?.dataset.songId;
    if (validDuration && songId && songMarkers[songId]) {
        songMarkers[songId].forEach((markerTime, index) => {
            const markerX = (markerTime / duration) * width;
            const markerColor = songMarkerColors[songId]?.[markerLabelKey(markerTime)] || DEFAULT_MARKER_COLOR;
            const renderedMarkerColor = index === hoveredMarker
                ? lightenMarkerColor(markerColor)
                : markerColor;
            ctx.fillStyle = renderedMarkerColor;
            ctx.fillRect(markerX - 1.5, 0, 3, height);
            const markerEvent = getMarkerEvent(songId, markerTime);
            if (markerEvent) {
                const indicatorColor = markerEvent.enabled ? '#f4f7f6' : 'rgba(244, 247, 246, 0.45)';
                ctx.fillStyle = indicatorColor;
                ctx.beginPath();
                ctx.moveTo(markerX, 1);
                ctx.lineTo(markerX + 4, 5);
                ctx.lineTo(markerX, 9);
                ctx.lineTo(markerX - 4, 5);
                ctx.closePath();
                ctx.fill();
                ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
                ctx.lineWidth = 1;
                ctx.stroke();
            }

        });
    }
}

function updateVolumeSlider(slider) {
    const value = slider.value;
    const min = slider.min || 0;
    const max = slider.max || 100;
    const percentage = ((value - min) / (max - min)) * 100;
    
    slider.style.background = `linear-gradient(to right, 
        rgb(43, 219, 160) 0%, 
        rgb(43, 219, 160) ${percentage}%, 
        rgba(255, 255, 255, 0.2) ${percentage}%, 
        rgba(255, 255, 255, 0.2) 100%)`;
}

// smoothly animates volume using a curve that matches how we perceive loudness
// (loudness is logarithmic, not linear) instead of stepping volume in fixed linear increments.
// fading in eases in (starts slow, speeds up near the end) and fading out eases out
// (drops quickly at first, tapers off gently near silence) - this avoids the "sudden jump"
// feeling you get with a plain linear ramp.
const activeFadeTargets = new Map();

function animateVolume(audio, startVolume, endVolume, duration, onComplete) {
    const targetRef = {
        value: endVolume,
        startVolume,
        startedAt: performance.now(),
        duration: Math.max(0, duration)
    };
    activeFadeTargets.set(audio, targetRef);

    let intervalId = null;

    const step = () => {
        if (activeFadeTargets.get(audio) !== targetRef) {
            if (intervalId !== null) {
                clearAccurateInterval(intervalId);
                intervalId = null;
            }
            return;
        }

        const elapsed = performance.now() - targetRef.startedAt;
        const progress = targetRef.duration <= 0
            ? 1
            : Math.min(elapsed / targetRef.duration, 1);
        const isFadingIn = targetRef.value > targetRef.startVolume;
        const eased = isFadingIn
            ? progress * progress
            : 1 - Math.pow(1 - progress, 2);

        const currentVol = targetRef.startVolume +
            (targetRef.value - targetRef.startVolume) * eased;
        setTrackVolume(audio, currentVol);

        if (progress >= 1) {
            if (intervalId !== null) {
                clearAccurateInterval(intervalId);
                intervalId = null;
            }
            setTrackVolume(audio, targetRef.value);
            if (activeFadeTargets.get(audio) === targetRef) {
                activeFadeTargets.delete(audio);
            }
            onComplete?.();
        }
    };

    step();
    if (activeFadeTargets.get(audio) === targetRef && targetRef.duration > 0) {
        intervalId = setAccurateInterval(step, 20);
    }
}

// Redirect from the volume currently being heard and use only the time left
// in the original fade. This prevents a late slider change from jumping back
// onto the old 0 -> 100% curve on the next animation frame.
function redirectFadeTarget(audio, newVolume) {
    const targetRef = activeFadeTargets.get(audio);
    if (!targetRef) return false;

    const now = performance.now();
    const elapsed = now - targetRef.startedAt;
    targetRef.startVolume = getTrackVolume(audio);
    targetRef.startedAt = now;
    targetRef.duration = Math.max(0, targetRef.duration - elapsed);
    targetRef.value = newVolume;
    return true;
}

export function fadeOut(targetSongId) {
    const fadeDuration = getFadeDuration();
    const state = getSongState(targetSongId);
    const audio = state?.audio;
    if (!state || state.status !== 'playing' || !audio || audio.paused) return;
    
    const startVolume = getTrackVolume(audio);

    animateVolume(audio, startVolume, 0, fadeDuration * 1000, () => {
        // remember where playback stopped, so fadeTo/cutTo resume here later
        state.currentTime = audio.currentTime;

        pauseAudioImmediately(audio);
        setTrackVolume(audio, state.volume ?? startVolume);

        // mark the central state as stopped
        state.status = 'stopped';

        // remove playing class from grid (to remove the green color)
        const songElement = getSongElement(targetSongId);
        if (songElement) {
            songElement.classList.remove('playing');
        }

        updatePlayerUI();
    });
}

// instant stop for a single song, no fade — the "cut" counterpart to fadeOut
export function stopSong(targetSongId) {
    const state = getSongState(targetSongId);
    if (!state) return;
    const audio = state.audio;
    if (state.status !== 'playing' || !audio) {
        if (state.status === 'player-paused') {
            state.status = 'stopped';
            updatePlayerUI();
        }
        return;
    }

    // remember where playback stopped, so fadeTo/cutTo resume here later
    state.currentTime = audio.currentTime;

    pauseAudioImmediately(audio);
    setTrackVolume(audio, state.volume ?? getTrackVolume(audio));
    state.status = 'stopped';

    const songElement = getSongElement(targetSongId);
    if (songElement) {
        songElement.classList.remove('playing');
    }

    updatePlayerUI();
}

export function stopAllWithFade(ms = 1000) {
    const playing = getPlayingSongStates();
    if (!playing.length) {
        updatePlayerUI();
        return Promise.resolve();
    }

    if (ms <= 0) {
        playing.forEach(state => {
            const { id, audio } = state;
            if (audio) {
                pauseAudioImmediately(audio);
                setTrackVolume(audio, state.volume ?? getTrackVolume(audio));
            }
            const item = getSongElement(id);
            item?.classList.remove('playing');
            state.status = 'stopped';
        });
        updatePlayerUI();
        return Promise.resolve();
    }

    return new Promise(resolve => {
        let remaining = playing.length;
        const done = () => {
            remaining--;
            if (remaining <= 0) {
                updatePlayerUI();
                resolve();
            }
        };

        playing.forEach(state => {
            const { id, audio } = state;
            if (!audio || audio.paused) {
                state.status = 'stopped';
                done();
                return;
            }
            const startVolume = getTrackVolume(audio);
            animateVolume(audio, startVolume, 0, ms, () => {
                state.currentTime = audio.currentTime;
                pauseAudioImmediately(audio);
                setTrackVolume(audio, state.volume ?? startVolume);
                state.status = 'stopped';
                const item = getSongElement(id);
                item?.classList.remove('playing');
                done();
            });
        });
    });
}

export function fadeTo(targetSongId) {
    const fadeDuration = getFadeDuration() * 1000; // ms
    const targetItem = getSongElement(targetSongId);
    
    if (!targetItem) return;

    const targetState = getSongState(targetSongId);
    const targetAudio = ensureSongAudio(targetSongId);
    if (!targetAudio) {
        console.error(`No audio found for song ${targetSongId}`);
        return;
    }

    const savedVolume = targetState.volume ?? 1;
    const savedTime = targetState.currentTime ?? 0;

    // fade out and stop all other active audios
    getPlayingSongStates().forEach(state => {
        const id = state.id;
        if (id !== targetSongId) {
            const audio = state.audio;
            const item = getSongElement(id);
            
            const startVol = getTrackVolume(audio);
            state.volume = startVol;
            state.currentTime = audio.currentTime;
            animateVolume(audio, startVol, 0, fadeDuration, () => {
                pauseAudioImmediately(audio);
                setTrackVolume(audio, state.volume ?? 1);
                item?.classList.remove('playing');
                state.status = 'stopped';
                updatePlayerUI();
            });
        }
    });

    // if target audio is already playing, just fade volume smoothly
    if (!targetAudio.paused && targetState.status === 'playing') {
        const currentVol = getTrackVolume(targetAudio);
        animateVolume(targetAudio, currentVol, savedVolume, fadeDuration);
        updatePlayerUI();
        return;
    }

    if (targetAudio.paused) {
        setTrackVolume(targetAudio, 0);
        applyAudioSeek(targetAudio, savedTime);
        
        (async () => {
            try {
                await playAudioSafely(targetAudio);
                targetState.status = 'playing';
                targetItem.classList.add('playing');
                updatePlayerUI();
                
                animateVolume(targetAudio, 0, savedVolume, fadeDuration);
            } catch (error) {
                console.error("Error playing audio:", error);
                targetState.status = 'stopped';
                setTrackVolume(targetAudio, savedVolume);
                updatePlayerUI();
            }
        })();
    }
}

// starts a song from silence and fades it up to its saved volume, without
// touching whatever else is currently playing — unlike fadeTo, which fades
// everything else out first
export function fadeIn(targetSongId) {
    const fadeDuration = getFadeDuration() * 1000; // ms
    const targetItem = getSongElement(targetSongId);
    
    if (!targetItem) return;

    const targetState = getSongState(targetSongId);
    const targetAudio = ensureSongAudio(targetSongId);
    if (!targetAudio) {
        console.error(`No audio found for song ${targetSongId}`);
        return;
    }

    const savedVolume = targetState.volume ?? 1;
    const savedTime = targetState.currentTime ?? 0;

    // if it's already playing, just fade its volume up from where it is
    if (!targetAudio.paused && targetState.status === 'playing') {
        const currentVol = getTrackVolume(targetAudio);
        animateVolume(targetAudio, currentVol, savedVolume, fadeDuration);
        updatePlayerUI();
        return;
    }

    if (targetAudio.paused) {
        setTrackVolume(targetAudio, 0);
        applyAudioSeek(targetAudio, savedTime);
        
        (async () => {
            try {
                await playAudioSafely(targetAudio);
                targetState.status = 'playing';
                targetItem.classList.add('playing');
                updatePlayerUI();
                
                animateVolume(targetAudio, 0, savedVolume, fadeDuration);
            } catch (error) {
                console.error("Error playing audio:", error);
                targetState.status = 'stopped';
                setTrackVolume(targetAudio, savedVolume);
                updatePlayerUI();
            }
        })();
    } else {
        const currentVol = getTrackVolume(targetAudio);
        animateVolume(targetAudio, currentVol, savedVolume, fadeDuration);
    }
}

// instant transition to selected audio
export function cutTo(targetSongId) {
    const targetItem = getSongElement(targetSongId);
    
    if (!targetItem) return;

    const targetState = getSongState(targetSongId);
    const targetAudio = ensureSongAudio(targetSongId);
    if (!targetAudio) {
        console.error(`No audio found for song ${targetSongId}`);
        return;
    }
    const savedVolume = targetState.volume ?? 1;
    const savedTime = targetState.currentTime ?? 0;

    // stop everything else immediately
    getPlayingSongStates().forEach(state => {
        const id = state.id;
        if (id !== targetSongId) {
            const audio = state.audio;
            const item = getSongElement(id);
            
            state.volume = getTrackVolume(audio);
            state.currentTime = audio.currentTime;
            
            pauseAudioImmediately(audio);
            setTrackVolume(audio, state.volume ?? 1);
            item?.classList.remove('playing');
            state.status = 'stopped';
        }
    });

    // play target immediately
    if (targetAudio.paused) {
        applyAudioSeek(targetAudio, savedTime);
        setTrackVolume(targetAudio, savedVolume);
        
        playAudioSafely(targetAudio).then(() => {
            targetState.status = 'playing';
            targetItem.classList.add('playing');
            updatePlayerUI();
        }).catch(error => {
            targetState.status = 'stopped';
            console.error("Error playing audio:", error);
            updatePlayerUI();
        });
    } else {
        setTrackVolume(targetAudio, savedVolume);
        updatePlayerUI();
    }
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
    waveformCache.delete(songId);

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

    waveformGenerationControllers.forEach(({ controller }) => controller.abort());
    waveformGenerationControllers.clear();
    waveformGenerationQueue.clear();
    waveformCache.clear();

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
        throw new Error('No looped region is selected on this track.');
    }

    const state = getSongState(songId);
    const audio = ensureSongAudio(songId);
    if (!state || !audio) {
        throw new Error(`No audio found for song ${songId}`);
    }
    if (!Number.isFinite(audio.duration) || audio.duration <= 0) {
        await waitForAudioMetadata(audio);
    }

    const songItem = getSongElement(songId);
    const songTitle = songItem?.querySelector('.title-input')?.value?.trim() || 'Track';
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

    const indicator = createAudioEditIndicator('Preparing extended loop export…');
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
        throw new Error('Your browser doesn\'t support MediaRecorder, so recording a download isn\'t possible here. Try Chrome or Firefox.');
    }

    const state = getSongState(songId);
    const audio = ensureSongAudio(songId);
    if (!state || !audio) {
        throw new Error(`No audio found for song ${songId}`);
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
