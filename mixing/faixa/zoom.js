// @ts-check
import { updateWaveformProgress } from '../waveform.js';
import { computeWheelZoomFactor, hasValidDuration } from '../../playback-guards.mjs';

const MAX_CANVAS_PIXEL_WIDTH = 8192;

/**
 * @typedef {HTMLCanvasElement & { waveformData?: { average: number, peak: number }[] }} WaveformCanvas
 * @typedef {HTMLElement & { activeRegionId?: string | null }} ProgressBarElement
 *
 * @typedef {{
 *   audio: HTMLAudioElement,
 *   progressContainer: HTMLElement,
 *   waveformCanvas: WaveformCanvas,
 *   progressBar: ProgressBarElement,
 *   zoomIndicator: HTMLButtonElement,
 *   zoomModifier: { isActive: (event: WheelEvent) => boolean },
 *   getExactTime: (event: MouseEvent | WheelEvent, canvas: WaveformCanvas) => number,
 *   getHoverState: () => { hoveredBar: number, hoveredTime: number, hoveredMarker: number }
 * }} ZoomTrackContext
 */

/**
 * @param {ZoomTrackContext} ctx
 */
export function criarZoom(ctx) {
    const {
        audio,
        progressContainer,
        waveformCanvas,
        progressBar,
        zoomIndicator,
        zoomModifier,
        getExactTime,
        getHoverState
    } = ctx;

    let timelineZoom = 1;
    /** @type {number | null} */
    let zoomRedrawRaf = null;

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
        const { hoveredBar, hoveredTime, hoveredMarker } = getHoverState();
        updateWaveformProgress(audio, waveformCanvas, progressBar, hoveredBar, hoveredTime, hoveredMarker);
    };

    /**
     * @param {number} newZoom
     * @param {number} [focusTime]
     * @param {number | null} [anchorOffsetPx]
     */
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
            const anchor = anchorOffsetPx !== null && Number.isFinite(anchorOffsetPx)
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

    /** @param {MouseEvent} event */
    const handleIndicatorMouseDown = event => {
        event.stopPropagation();
    };
    /** @param {MouseEvent} event */
    const handleIndicatorClick = event => {
        event.preventDefault();
        event.stopPropagation();
        setTimelineZoom(1);
    };
    zoomIndicator.addEventListener('mousedown', handleIndicatorMouseDown);
    zoomIndicator.addEventListener('click', handleIndicatorClick);

    progressContainer.addEventListener('scroll', positionZoomIndicator, { passive: true });

    /** @param {WheelEvent} event */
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

    /** @param {WheelEvent} event */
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

    const limpar = () => {
        if (zoomRedrawRaf !== null) {
            cancelAnimationFrame(zoomRedrawRaf);
            zoomRedrawRaf = null;
        }
        zoomIndicator.removeEventListener('mousedown', handleIndicatorMouseDown);
        zoomIndicator.removeEventListener('click', handleIndicatorClick);
        progressContainer.removeEventListener('scroll', positionZoomIndicator);
        progressContainer.removeEventListener('wheel', handleTimelineWheel);
    };

    return {
        getTimelineZoom: () => timelineZoom,
        syncWaveformResolution,
        updateZoomIndicator,
        zoomByWheel,
        limpar
    };
}
