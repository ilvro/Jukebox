// @ts-check
import { getTrackVolume, setTrackVolume } from '../audio-context.js';
import { getRegionsAtTime, getSelectedRegions } from '../selection-regions.js';
import { clearAccurateInterval, setAccurateInterval } from '../../background-timer.js';
import { getFadeDuration } from '../../settings.js';
import {
    getSongState,
    songSelectionFadeEffectsView as songSelectionFadeEffects,
    songSelectionStopEffectsView as songSelectionStopEffects
} from '../../song-state.mjs';

/**
 * @typedef {{ id: string, start: number, end: number, playAndFadeOut?: boolean, playAndStop?: boolean }} SelectionRegion
 * @typedef {HTMLInputElement & { activeRegionId?: string | null }} SelectionProgressBar
 * @typedef {{
 *   startTime?: number,
 *   startVolume?: number,
 *   regionId: string,
 *   regionStart: number,
 *   regionEnd: number
 * }} TrackedSelectionState
 *
 * @typedef {{
 *   songId: string,
 *   audio: HTMLAudioElement,
 *   progressBar: SelectionProgressBar,
 *   songElement: HTMLElement | null,
 *   savedRegions: SelectionRegion[],
 *   pauseAudioImmediately: (audio: HTMLAudioElement) => void,
 *   updatePlayerUI: () => void
 * }} FadeSelecaoContext
 */

/**
 * @param {FadeSelecaoContext} ctx
 */
export function criarFadeSelecao(ctx) {
    const {
        songId,
        audio,
        progressBar,
        songElement,
        savedRegions,
        pauseAudioImmediately,
        updatePlayerUI
    } = ctx;

    // Optional selection effect. It never seeks or starts playback. The fade
    // only begins when the playhead enters the final Settings-defined fade
    // window of the region (6.5 seconds by default).
    let selectionFadeEnabled = savedRegions.some(region => region.playAndFadeOut);
    let selectionStopEnabled = savedRegions.some(region => region.playAndStop);
    const refreshSelectionActionFlags = () => {
        const regions = /** @type {SelectionRegion[]} */ (getSelectedRegions(progressBar));
        selectionFadeEnabled = regions.some(region => region.playAndFadeOut);
        selectionStopEnabled = regions.some(region => region.playAndStop);
    };
    let selectionStopArmed = false;
    /** @type {TrackedSelectionState | null} */
    let selectionFadeState = null;
    /** @type {TrackedSelectionState | null} */
    let selectionStopRegion = null;
    /** @type {number | null} */
    let selectionFadeTimerId = null;

    const stopSelectionFadeMonitor = () => {
        if (selectionFadeTimerId !== null) {
            clearAccurateInterval(selectionFadeTimerId);
            selectionFadeTimerId = null;
        }
    };

    const restoreSelectionFadeVolume = () => {
        if (selectionFadeState && selectionFadeState.startVolume !== undefined) {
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

        /** @param {'playAndStop' | 'playAndFadeOut'} property */
        const chooseActionRegion = property => {
            const matches = /** @type {SelectionRegion[]} */ (getRegionsAtTime(progressBar, currentTime))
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

                const remainingDuration = currentFadeRegion.end - (selectionFadeState.startTime ?? currentTime);
                const progress = remainingDuration > 0
                    ? Math.min(1, Math.max(0, (currentTime - (selectionFadeState.startTime ?? currentTime)) / remainingDuration))
                    : 1;
                setTrackVolume(audio, (selectionFadeState.startVolume ?? 1) * Math.pow(1 - progress, 2));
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

    const resetSelectionFadeForEdit = () => {
        selectionFadeEnabled = false;
        selectionStopEnabled = false;
        selectionStopArmed = false;
        selectionStopRegion = null;
        delete songSelectionFadeEffects[songId];
        delete songSelectionStopEffects[songId];
        stopSelectionFadeMonitor();
        restoreSelectionFadeVolume();
    };

    /**
     * @param {string} regionId
     * @param {boolean} hasRemainingRegions
     */
    const clearRemovedRegionFade = (regionId, hasRemainingRegions) => {
        if (selectionFadeState?.regionId === regionId) restoreSelectionFadeVolume();
        if (selectionStopRegion?.regionId === regionId) {
            selectionStopArmed = false;
            selectionStopRegion = null;
        }
        if (!hasRemainingRegions) {
            selectionStopArmed = false;
            selectionStopRegion = null;
            delete songSelectionFadeEffects[songId];
            delete songSelectionStopEffects[songId];
            restoreSelectionFadeVolume();
        }
    };

    const limpar = () => {
        audio.removeEventListener('play', handleSelectionFadePlay);
        audio.removeEventListener('pause', stopSelectionFadeMonitor);
        stopSelectionFadeMonitor();
        restoreSelectionFadeVolume();
    };

    return {
        getFlags: () => ({ selectionFadeEnabled, selectionStopEnabled }),
        refreshSelectionActionFlags,
        startSelectionFadeMonitor,
        stopSelectionFadeMonitor,
        restoreSelectionFadeVolume,
        resetSelectionFadeForEdit,
        clearRemovedRegionFade,
        isEmFade: () => Boolean(selectionFadeState),
        limpar
    };
}
