// @ts-check
import {
    MARKER_EVENT_LABELS,
    MARKER_TIME_EPSILON,
    REGION_MARKER_SNAP_RADIUS_PX,
    addMarker,
    getMarkerEvent,
    getMarkerTolerance,
    markerLabelKey,
    removeMarker,
    snapToMarker
} from '../marcadores.mjs';
import { getSelectedRegions } from '../selection-regions.js';
import {
    MAX_SAFE_WAVEFORM_DURATION,
    cancelWaveformGeneration,
    createLightweightWaveform,
    generateWaveformLazy,
    updateWaveformProgress
} from '../waveform.js';
import { computeTimeFromRatio, hasValidDuration, snapRegionBoundary } from '../../playback-guards.mjs';
import {
    songMarkerLabelsView as songMarkerLabels,
    songMarkersView as songMarkers
} from '../../song-state.mjs';

/**
 * @typedef {HTMLCanvasElement & { waveformData?: { average: number, peak: number }[] }} WaveformCanvas
 * @typedef {HTMLInputElement & { activeRegionId?: string | null }} ProgressBarElement
 * @typedef {{ id: string, start: number, end: number }} SelectedRegion
 *
 * @typedef {{
 *   songId: string,
 *   audio: HTMLAudioElement,
 *   progressContainer: HTMLElement,
 *   progressBar: ProgressBarElement,
 *   waveformCanvas: WaveformCanvas,
 *   timeTooltip: HTMLElement,
 *   regionHandleHitRadiusPx: number,
 *   formatTime: (seconds: number) => string,
 *   getExactTime: (event: MouseEvent | WheelEvent, canvas: WaveformCanvas) => number,
 *   updateTimeDisplay: () => void,
 *   applyAudioSeek: (audio: HTMLAudioElement, targetTime: number) => void
 * }} RegioesTrackContext
 */

/**
 * @param {RegioesTrackContext} ctx
 */
export function criarRegioes(ctx) {
    const {
        songId,
        audio,
        progressContainer,
        progressBar,
        waveformCanvas,
        timeTooltip,
        regionHandleHitRadiusPx,
        formatTime,
        getExactTime,
        updateTimeDisplay,
        applyAudioSeek
    } = ctx;

    let hoveredBar = -1;
    let hoveredTime = -1;
    let hoveredMarker = -1;
    /** @type {{ region: SelectedRegion, edge: 'start' | 'end' } | null} */
    let hoveredRegionHandle = null;

    const getCurrentMarkerTolerance = () => getMarkerTolerance(audio.duration, waveformCanvas);
    const getCurrentRegionSnapTolerance = () =>
        getMarkerTolerance(audio.duration, waveformCanvas, REGION_MARKER_SNAP_RADIUS_PX);

    /**
     * @param {number} time
     * @param {boolean} [bypass]
     */
    const snapRegionTime = (time, bypass = false) => snapRegionBoundary(time, {
        markers: songMarkers[songId] || [],
        duration: audio.duration,
        tolerance: getCurrentRegionSnapTolerance(),
        bypass
    });

    /** @param {number} time */
    const findMarkerIndexAtTime = (time) => {
        const markers = /** @type {number[]} */ (songMarkers[songId] || []);
        return markers.findIndex(marker => Math.abs(marker - time) <= MARKER_TIME_EPSILON);
    };

    /**
     * @param {number} clientX
     * @returns {{ region: SelectedRegion, edge: 'start' | 'end' } | null}
     */
    const getRegionHandleAtClientX = (clientX) => {
        if (!Number.isFinite(audio.duration) || audio.duration <= 0) return null;
        const rect = waveformCanvas.getBoundingClientRect();
        if (rect.width <= 0) return null;
        /** @type {{ region: SelectedRegion, edge: 'start' | 'end' } | null} */
        let closest = null;
        let closestDistance = regionHandleHitRadiusPx;
        /** @type {SelectedRegion[]} */ (getSelectedRegions(progressBar)).forEach(region => {
            /** @type {('start' | 'end')[]} */ (['start', 'end']).forEach(edge => {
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

    /** @param {number} clientX */
    const updateRegionHandleCursor = (clientX) => {
        hoveredRegionHandle = getRegionHandleAtClientX(clientX);
        progressContainer.classList.toggle('region-handle-hover', hoveredRegionHandle !== null);
    };

    /** @param {MouseEvent} event */
    const handleMouseMove = (event) => {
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

        const markers = /** @type {number[]} */ (songMarkers[songId] || []);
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
            ? `${MARKER_EVENT_LABELS[markerEvent.type]}${markerEvent.enabled ? '' : ' (desativado)'}`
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
    };
    progressContainer.addEventListener('mousemove', handleMouseMove);

    let isScrubbingTimeline = false;
    /** @param {MouseEvent} event */
    const seekFromPointerEvent = (event) => {
        if (!hasValidDuration(audio.duration)) return;
        let clickTime = getExactTime(event, waveformCanvas);
        if (!Number.isFinite(clickTime) || clickTime < 0 || clickTime > audio.duration) return;
        clickTime = snapToMarker(songId, clickTime, getCurrentMarkerTolerance());
        applyAudioSeek(audio, clickTime);
        progressBar.value = String(clickTime);
        hoveredTime = clickTime;
        updateTimeDisplay();
        requestAnimationFrame(() => {
            updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
        });
    };

    /** @type {(() => void) | null} */
    let activeScrubCleanup = null;

    /** @param {MouseEvent} event */
    const handleProgressBarMouseDown = (event) => {
        if (event.button !== 0) return;
        // Bypass native <input type="range"> thumb-inset geometry so clicking
        // or scrubbing always lands on the exact waveform pixel under the mouse.
        event.preventDefault();
        isScrubbingTimeline = true;
        seekFromPointerEvent(event);

        /** @param {MouseEvent} moveEvent */
        const onScrubMove = (moveEvent) => {
            seekFromPointerEvent(moveEvent);
        };
        const onScrubUp = () => {
            document.removeEventListener('mousemove', onScrubMove);
            document.removeEventListener('mouseup', onScrubUp);
            window.removeEventListener('blur', onScrubUp);
            activeScrubCleanup = null;
            setTimeout(() => { isScrubbingTimeline = false; }, 0);
        };
        activeScrubCleanup = onScrubUp;
        document.addEventListener('mousemove', onScrubMove);
        document.addEventListener('mouseup', onScrubUp);
        window.addEventListener('blur', onScrubUp);
    };
    progressBar.addEventListener('mousedown', handleProgressBarMouseDown);

    /** @param {MouseEvent} event */
    const handleContainerClick = (event) => {
        if (isScrubbingTimeline) return;
        seekFromPointerEvent(event);
    };
    progressContainer.addEventListener('click', handleContainerClick);

    /** @param {MouseEvent} event */
    const handleContainerMiddleMouseDown = (event) => {
        if (event.button === 1) {
            event.preventDefault();
            const clickTime = getExactTime(event, waveformCanvas);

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
    };
    progressContainer.addEventListener('mousedown', handleContainerMiddleMouseDown);

    const handleContainerMouseLeave = () => {
        hoveredBar = -1;
        hoveredTime = -1;
        hoveredMarker = -1;
        hoveredRegionHandle = null;
        progressContainer.classList.remove('region-handle-hover');
        timeTooltip.style.display = 'none';
        requestAnimationFrame(() => {
            updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
        });
    };
    progressContainer.addEventListener('mouseleave', handleContainerMouseLeave);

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
        progressBar.max = String(audio.duration);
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

    const limpar = () => {
        activeScrubCleanup?.();
        progressContainer.removeEventListener('mousemove', handleMouseMove);
        progressBar.removeEventListener('mousedown', handleProgressBarMouseDown);
        progressContainer.removeEventListener('click', handleContainerClick);
        progressContainer.removeEventListener('mousedown', handleContainerMiddleMouseDown);
        progressContainer.removeEventListener('mouseleave', handleContainerMouseLeave);
        audio.removeEventListener('loadedmetadata', handleWaveformMetadata);
        cancelWaveformGeneration(songId, waveformCanvas);
    };

    return {
        getHoverState: () => ({ hoveredBar, hoveredTime, hoveredMarker }),
        /** @param {number} value */
        setHoveredMarker: (value) => { hoveredMarker = value; },
        getCurrentMarkerTolerance,
        getCurrentRegionSnapTolerance,
        snapRegionTime,
        findMarkerIndexAtTime,
        getRegionHandleAtClientX,
        updateRegionHandleCursor,
        refreshWaveformOverlay,
        limpar
    };
}
