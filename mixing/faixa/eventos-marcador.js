// @ts-check
import {
    MARKER_TIME_EPSILON,
    findMarkerAtTime,
    getMarkerEvent,
    markerLabelKey
} from '../marcadores.mjs';
import { loadDecodedAudioBuffer } from '../effects/playback-effects.js';
import { getEffectivePlaybackTime } from '../selection-regions.js';
import {
    clearStaleLoopRegionsForTarget,
    getNextScheduledMarkerEvent,
    selectTriggeredMarkerEvent
} from '../smooth-skip.js';
import { clearAccurateTimeout, setAccurateTimeout } from '../../background-timer.js';
import { getFadeDuration } from '../../settings.js';
import { songMarkersView as songMarkers } from '../../song-state.mjs';

/**
 * @typedef {HTMLInputElement & {
 *   _syncRegionAudioEffects?: (force?: boolean) => void,
 *   _reversePlaybackTime?: number,
 *   _onReverseTick?: (reverseTime: number) => void
 * }} MarkerProgressBar
 *
 * @typedef {{
 *   songId: string,
 *   audio: HTMLAudioElement,
 *   progressBar: MarkerProgressBar,
 *   audioEffects: unknown,
 *   activeSmoothSkips: WeakSet<HTMLAudioElement>,
 *   fadeOut: (songId: string) => void,
 *   stopSong: (songId: string) => void,
 *   smoothSkipToMarker: (audio: HTMLAudioElement, targetTime: number, progressBar: MarkerProgressBar, audioEffects: unknown, options?: { duration?: number, completeAtSourceTime?: number }) => Promise<void>,
 *   updateTimeDisplay: (time?: number) => void,
 *   refreshWaveformOverlay: () => void
 * }} EventosMarcadorContext
 */

/**
 * @param {EventosMarcadorContext} ctx
 */
export function criarEventosMarcador(ctx) {
    const {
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
    } = ctx;

    // Marker events are detected by crossing a marker during normal playback.
    // Explicit seeks reset the scan origin, so clicking or dragging the
    // timeline never fires an automation accidentally.
    /** @type {Set<string>} */
    const firedMarkerEvents = new Set();
    /** @type {number[]} */
    const recentMarkerActions = [];
    // Track creation can lag playback by a few milliseconds. Starting the
    // first scan at zero prevents an early Fade To window from being missed.
    let previousMarkerScanTime = audio.currentTime <= 0.5 ? 0 : audio.currentTime;
    let markerEventRunning = false;
    let suppressMarkerScanUntil = 0;
    /** @type {number | null} */
    let markerEventTimer = null;

    const handleMarkerSeeking = () => {
        if (markerEventTimer !== null) clearAccurateTimeout(markerEventTimer);
        markerEventTimer = null;
        previousMarkerScanTime = audio.currentTime;
        suppressMarkerScanUntil = performance.now() + 180;
    };

    const clearMarkerEventTimer = () => {
        if (markerEventTimer !== null) clearAccurateTimeout(markerEventTimer);
        markerEventTimer = null;
    };

    const prewarmSmoothJumpBuffer = () => {
        if (!audio?.src) return;
        const hasSmoothJump = /** @type {number[]} */ (songMarkers[songId] || []).some(markerTime => {
            const ev = getMarkerEvent(songId, markerTime);
            return ev?.enabled && ev.type === 'smoothJump';
        });
        if (hasSmoothJump) {
            void loadDecodedAudioBuffer(audio.src);
        }
    };

    // timeupdate is deliberately throttled by browsers and can be hundreds of
    // milliseconds late. Keep one cheap timer aimed at the next marker trigger;
    // scanMarkerEvents remains the source of truth when that timer wakes up.
    const scheduleNextMarkerEvent = () => {
        clearMarkerEventTimer();
        if (audio.paused || markerEventRunning || activeSmoothSkips.has(audio)) return;

        const currentTime = audio.currentTime;
        const playbackRate = Math.max(0.01, Math.abs(audio.playbackRate) || 1);
        const nextTrigger = getNextScheduledMarkerEvent({
            markers: songMarkers[songId] || [],
            getEvent: (/** @type {number} */ markerTime) => getMarkerEvent(songId, markerTime),
            firedEvents: firedMarkerEvents,
            markerKey: markerLabelKey,
            currentTime,
            fadeDuration: getFadeDuration(),
            playbackRate
        });
        if (!nextTrigger) return;

        const mediaDelay = ((nextTrigger.wakeAtTime - currentTime) / playbackRate) * 1000;
        const suppressDelay = Math.max(0, suppressMarkerScanUntil - performance.now());
        const delay = Math.max(0, mediaDelay, suppressDelay);
        markerEventTimer = setAccurateTimeout(() => {
            markerEventTimer = null;
            scanMarkerEvents();
            scheduleNextMarkerEvent();
        }, delay);
    };

    /**
     * @param {number} markerTime
     * @param {{ type: string, once?: boolean, targetTime?: number }} markerEvent
     */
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
                const target = findMarkerAtTime(songId, markerEvent.targetTime ?? NaN);
                if (target !== null) {
                    clearStaleLoopRegionsForTarget(progressBar, target);
                    audio.currentTime = target;
                    progressBar?._syncRegionAudioEffects?.(true);
                }
            } else if (markerEvent.type === 'smoothJump') {
                const target = findMarkerAtTime(songId, markerEvent.targetTime ?? NaN);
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
        if (markerEventRunning || activeSmoothSkips.has(audio) || audio.paused || performance.now() < suppressMarkerScanUntil) {
            previousMarkerScanTime = currentTime;
            return;
        }
        if (currentTime < previousMarkerScanTime - MARKER_TIME_EPSILON) {
            previousMarkerScanTime = currentTime;
            return;
        }

        const playbackRate = Math.max(0.01, Math.abs(audio.playbackRate) || 1);
        const crossedEvent = selectTriggeredMarkerEvent({
            markers: songMarkers[songId] || [],
            getEvent: (/** @type {number} */ markerTime) => getMarkerEvent(songId, markerTime),
            firedEvents: firedMarkerEvents,
            markerKey: markerLabelKey,
            previousTime: previousMarkerScanTime,
            currentTime,
            fadeDuration: getFadeDuration(),
            playbackRate
        });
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
        prewarmSmoothJumpBuffer();
        scheduleNextMarkerEvent();
    };

    // stored so we can remove it in cleanup() instead of stacking a new one every render
    const handleTimeUpdate = () => {
        const effectiveTime = getEffectivePlaybackTime(progressBar, audio);
        progressBar.value = String(effectiveTime);
        updateTimeDisplay(effectiveTime);
        if (!Number.isFinite(progressBar._reversePlaybackTime)) {
            scanMarkerEvents();
            scheduleNextMarkerEvent();
        }
        requestAnimationFrame(() => {
            refreshWaveformOverlay();
        });
    };

    const handleSeeked = () => {
        const effectiveTime = getEffectivePlaybackTime(progressBar, audio);
        progressBar.value = String(effectiveTime);
        updateTimeDisplay(effectiveTime);
        requestAnimationFrame(() => {
            refreshWaveformOverlay();
        });
    };

    progressBar._onReverseTick = (reverseTime) => {
        updateTimeDisplay(reverseTime);
        requestAnimationFrame(() => {
            refreshWaveformOverlay();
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

    const limpar = () => {
        audio.removeEventListener('timeupdate', handleTimeUpdate);
        audio.removeEventListener('seeking', handleMarkerSeeking);
        audio.removeEventListener('seeked', handleSeeked);
        audio.removeEventListener('play', handleMarkerPlaybackStart);
        audio.removeEventListener('pause', clearMarkerEventTimer);
        audio.removeEventListener('ratechange', scheduleNextMarkerEvent);
        clearMarkerEventTimer();
    };

    return { limpar };
}
