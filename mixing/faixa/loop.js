// @ts-check
import { decodeAudioDataSafe } from '../audio-context.js';
import { exportExtendedLoopViaServer, promptExtendedLoopExport } from '../loop-export-ui.js';
import { findBestLoopSeam } from '../loop-seam.mjs';
import { MARKER_JUMP_EVENT_TYPES, getMarkerEvent, getMarkers, markerLabelKey } from '../marcadores.mjs';
import {
    getActiveSelectedRegion,
    getRegionEffectKeys,
    initializeSelectedRegions,
    removeSelectedRegion,
    serializeSelectedRegions,
    updateSelectedRegion
} from '../selection-regions.js';
import { cancelWaveformGeneration, clearSongWaveform, updateProgressBarGradient } from '../waveform.js';
import { formatTime as formatSafeTime } from '../../playback-guards.mjs';
import {
    getSongState,
    songActiveEffectsView as songActiveEffects,
    songMarkerColorsView as songMarkerColors,
    songMarkerEventsView as songMarkerEvents,
    songMarkerLabelsView as songMarkerLabels,
    songMarkersView as songMarkers,
    songRegionsView as songRegions
} from '../../song-state.mjs';

/**
 * @typedef {{ id: string, start: number, end: number, effectSettings?: { smoothLoop?: { crossfadeDuration?: number } } }} LoopRegion
 * @typedef {HTMLInputElement & { selectedStartTime?: number, selectedEndTime?: number }} LoopProgressBar
 *
 * @typedef {{
 *   songId: string,
 *   audio: HTMLAudioElement,
 *   progressBar: LoopProgressBar,
 *   songElement: HTMLElement,
 *   audioEditApiUrl: string,
 *   confirmRegionDeletion: (selectedDuration: number, formatTime: (s: number) => string) => Promise<boolean>,
 *   encodeAudioWithoutRegion: (audioUrl: string, startTime: number, endTime: number, onStatus: (msg: string) => void, sourceDuration: number, sourceFile: Blob | null | undefined) => Promise<{ audioUrl?: string, blob?: Blob, duration: number, removedDuration: number, start: number, end: number }>,
 *   createAudioEditIndicator: (message: string) => HTMLElement,
 *   waitForAudioMetadata: (audio: HTMLAudioElement) => Promise<void>,
 *   pauseAudioImmediately: (audio: HTMLAudioElement) => void,
 *   updatePlayerUI: () => void,
 *   applyAudioSeek: (audio: HTMLAudioElement, targetTime: number) => void,
 *   playAudioSafely: (audio: HTMLAudioElement) => Promise<void>,
 *   refreshWaveformOverlay: () => void,
 *   fadeSelecao: {
 *     refreshSelectionActionFlags: () => void,
 *     resetSelectionFadeForEdit: () => void,
 *     clearRemovedRegionFade: (regionId: string, hasRemainingRegions: boolean) => void
 *   },
 *   persistRegionConfiguration: () => void,
 *   syncRegionAudioEffects: (force?: boolean) => void,
 *   toggleActiveRegionEffect: (key: string) => boolean
 * }} LoopTrackContext
 */

/**
 * @param {LoopTrackContext} ctx
 */
export function criarLoop(ctx) {
    const {
        songId,
        audio,
        progressBar,
        songElement,
        audioEditApiUrl,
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
        persistRegionConfiguration,
        syncRegionAudioEffects,
        toggleActiveRegionEffect
    } = ctx;

    /** @param {number} timeInSeconds */
    const formatTime = (timeInSeconds) => formatSafeTime(timeInSeconds, { fallback: '--:--' });

    let isEditingAudio = false;
    const deleteSelectedRegion = async () => {
        if (isEditingAudio) return;

        const selectedStart = progressBar.selectedStartTime;
        const selectedEnd = progressBar.selectedEndTime;
        if (selectedStart === undefined || selectedEnd === undefined || selectedEnd <= selectedStart) return;
        const activeRegionBeforeEdit = /** @type {LoopRegion | null} */ (getActiveSelectedRegion(progressBar));
        const regionsBeforeEdit = /** @type {LoopRegion[]} */ (serializeSelectedRegions(progressBar));

        const selectedDuration = selectedEnd - selectedStart;
        const confirmed = await confirmRegionDeletion(selectedDuration, formatTime);
        if (!confirmed) return;

        isEditingAudio = true;
        const indicator = createAudioEditIndicator('Preparando a edição de áudio…');
        const oldAudioUrl = audio.src;
        /** @type {string | null} */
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

            fadeSelecao.resetSelectionFadeForEdit();

            const state = getSongState(songId);
            if (state) state.status = 'stopped';
            songElement?.classList.remove('playing');
            pauseAudioImmediately(audio);
            updatePlayerUI();

            indicator.textContent = 'Carregando o áudio editado…';
            replacementUrl = edit.audioUrl || URL.createObjectURL(/** @type {Blob} */ (edit.blob));
            if (edit.audioUrl) audio.crossOrigin = 'anonymous';
            audio.src = replacementUrl;
            songElement.dataset.audioUrl = replacementUrl;
            await waitForAudioMetadata(audio);

            audio.currentTime = Math.min(adjustedTime, edit.duration);
            if (state) state.currentTime = audio.currentTime;
            songElement.dataset.audioEdited = 'true';
            if (state) state.audioSource = edit.audioUrl ? null : edit.blob;

            /** @type {number[]} */
            const adjustedMarkers = [];
            /** @type {Record<string, string>} */
            const adjustedLabels = {};
            /** @type {Record<string, string>} */
            const adjustedColors = {};
            /** @type {Record<string, unknown>} */
            const adjustedEvents = {};
            /** @type {number[]} */ (songMarkers[songId] || []).forEach(markerTime => {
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
                        const targetTime = adjustedEvent.targetTime ?? NaN;
                        if (targetTime >= edit.start && targetTime < edit.end) {
                            return;
                        }
                        if (targetTime >= edit.end) {
                            adjustedEvent.targetTime = targetTime - edit.removedDuration;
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
            clearSongWaveform(songId);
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
            fadeSelecao.refreshSelectionActionFlags();
            syncRegionAudioEffects(true);

            if (oldAudioUrl.startsWith('blob:')) {
                URL.revokeObjectURL(oldAudioUrl);
                oldUrlRevoked = true;
            }

            indicator.textContent = 'Região selecionada excluída ✓';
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
            indicator.textContent = 'A edição de áudio falhou';
            setTimeout(() => indicator.remove(), 3000);
            const message = error instanceof Error ? error.message : 'Não foi possível editar este áudio.';
            window.alert(message);
        } finally {
            isEditingAudio = false;
        }
    };

    /** @param {boolean | null} [preferSmooth] */
    const previewLoopSeam = (preferSmooth = null) => {
        const region = /** @type {LoopRegion | null} */ (getActiveSelectedRegion(progressBar));
        if (!region || !Number.isFinite(region.start) || !Number.isFinite(region.end) || region.end <= region.start) {
            return;
        }
        const regionEffects = /** @type {string[]} */ (getRegionEffectKeys(progressBar, region));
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
        const isSmooth = preferSmooth === true ||
            (preferSmooth === null && (hasSmoothLoop || getRegionEffectKeys(progressBar, region).includes('smoothLoop')));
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
        const region = /** @type {LoopRegion | null} */ (getActiveSelectedRegion(progressBar));
        if (!region || !Number.isFinite(region.start) || !Number.isFinite(region.end) || region.end <= region.start) {
            return null;
        }
        try {
            const state = getSongState(songId);
            /** @type {ArrayBuffer | null} */
            let arrayBuffer = null;
            if (state?.audioSource instanceof Blob) {
                arrayBuffer = await state.audioSource.arrayBuffer();
            } else if (audio.src) {
                const response = await fetch(audio.src);
                if (!response.ok) throw new Error('Não foi possível ler o áudio para refinar a emenda.');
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
                refreshWaveformOverlay();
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
        const region = /** @type {LoopRegion | null} */ (getActiveSelectedRegion(progressBar));
        if (!region || !Number.isFinite(region.start) || !Number.isFinite(region.end) || region.end <= region.start) {
            return;
        }
        const titleInput = /** @type {HTMLInputElement | null} */ (songElement?.querySelector('.title-input'));
        const songTitle = titleInput?.value?.trim() || 'Faixa';
        const regionEffects = /** @type {string[]} */ (getRegionEffectKeys(progressBar, region));
        const defaultCrossfade = regionEffects.includes('smoothLoop')
            ? (Number(region.effectSettings?.smoothLoop?.crossfadeDuration) || 2)
            : 0;

        const choice = await promptExtendedLoopExport(/** @type {any} */ ({
            songTitle,
            audioDuration: audio.duration,
            region,
            markers: getMarkers(songId),
            defaultCrossfade,
            onPreviewSeam: (/** @type {boolean} */ useSmooth) => previewLoopSeam(useSmooth)
        }));
        if (!choice) return;

        isEditingAudio = true;
        const indicator = createAudioEditIndicator('Preparando a exportação do loop estendido…');
        try {
            await exportExtendedLoopViaServer({
                apiUrl: audioEditApiUrl,
                audioUrl: audio.src,
                sourceFile: getSongState(songId)?.audioSource,
                songState: getSongState(songId),
                title: choice.title,
                options: choice.options,
                onStatus: (/** @type {string} */ message) => { indicator.textContent = message; }
            });
        } catch (error) {
            console.error('Error exporting extended loop:', error);
            const message = error instanceof Error ? error.message : 'Não foi possível exportar o loop estendido.';
            alert(message);
        } finally {
            indicator.remove();
            isEditingAudio = false;
        }
    };

    const removeCurrentSelectedRegion = () => {
        const removed = /** @type {LoopRegion | null} */ (removeSelectedRegion(progressBar));
        if (!removed) return false;

        const remainingRegions = serializeSelectedRegions(progressBar);
        fadeSelecao.clearRemovedRegionFade(removed.id, remainingRegions.length > 0);
        if (remainingRegions.length > 0) {
            persistRegionConfiguration();
        } else {
            delete songRegions[songId];
            delete songActiveEffects[songId];
        }
        fadeSelecao.refreshSelectionActionFlags();
        syncRegionAudioEffects(true);

        updateProgressBarGradient(progressBar, audio);
        requestAnimationFrame(() => {
            refreshWaveformOverlay();
        });
        return true;
    };

    return {
        deleteSelectedRegion,
        previewLoopSeam,
        refineLoopSeam,
        exportExtendedLoop,
        removeCurrentSelectedRegion,
        limpar: () => {}
    };
}
