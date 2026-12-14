// @ts-check
import { decodeAudioDataSafe } from './audio-context.js';
import { PALETA_CLASSICA, paletaDaOnda } from './paleta-onda.mjs';
import {
    DEFAULT_MARKER_COLOR,
    darkenRegionColor,
    getMarkerEvent,
    lightenMarkerColor,
    markerLabelKey
} from './marcadores.mjs';
import {
    DEFAULT_REGION_COLOR,
    getEffectivePlaybackTime,
    getSelectedRegions
} from './selection-regions.js';
import { computeProgressRatio, hasValidDuration } from '../playback-guards.mjs';
import {
    getSongState,
    shouldSkipWaveformDecode,
    songMarkerColorsView as songMarkerColors,
    songMarkersView as songMarkers
} from '../song-state.mjs';

/**
 * @typedef {{ average: number, peak: number }} WaveformPoint
 * @typedef {HTMLCanvasElement & { waveformData?: WaveformPoint[] }} WaveformCanvas
 * @typedef {HTMLElement & { activeRegionId?: string | null }} ProgressBarElement
 * @typedef {{ audio: HTMLAudioElement, canvas: WaveformCanvas, onWaveformChange?: () => void }} WaveformQueueEntry
 * @typedef {{ id?: string, start: number, end: number, color?: string }} SelectionRegion
 */

const shouldSkipDecode = /** @type {(opts: { byteSize?: number | null, durationSeconds?: number | null }) => boolean} */ (/** @type {unknown} */ (shouldSkipWaveformDecode));

export const MAX_WAVEFORM_WIDTH = 500;
export const MAX_WAVEFORM_WIDTH_LONG = 150;
export const MAX_CONCURRENT_GENERATIONS = 1;
export const MAX_SAFE_WAVEFORM_DURATION = 20 * 60;

/** @type {Map<string, WaveformPoint[]>} */
const waveformCache = new Map();
/** @type {Map<string, WaveformQueueEntry>} */
const waveformGenerationQueue = new Map();
/** @type {Map<string, { controller: AbortController, canvas: WaveformCanvas }>} */
const waveformGenerationControllers = new Map();
let currentGenerations = 0;

/** @type {{ tema: string, paleta: ReturnType<typeof paletaDaOnda> } | null} */
let paletaEmCache = null;
/** A paleta do tema atual, lida dos tokens da plataforma e refeita quando o tema muda. */
function paletaAtual() {
    const raiz = document.documentElement;
    if (raiz.dataset.aparencia === 'classico') return PALETA_CLASSICA;
    const tema = raiz.dataset.tema ?? '';
    if (paletaEmCache?.tema === tema) return paletaEmCache.paleta;
    const css = getComputedStyle(raiz);
    const paleta = paletaDaOnda({ '--sinal': css.getPropertyValue('--sinal'), '--texto': css.getPropertyValue('--texto'), '--fundo': css.getPropertyValue('--fundo') });
    paletaEmCache = { tema, paleta };
    return paleta;
}

/**
 * @param {string} songId
 */
export function clearSongWaveform(songId) {
    waveformCache.delete(songId);
    waveformGenerationQueue.delete(songId);
}

export function clearAllWaveforms() {
    waveformGenerationControllers.forEach(({ controller }) => controller.abort());
    waveformGenerationControllers.clear();
    waveformGenerationQueue.clear();
    waveformCache.clear();
}

/**
 * @param {ProgressBarElement} progressBar
 * @param {HTMLAudioElement} audio
 */
export function updateProgressBarGradient(progressBar, audio) {
    /** @type {SelectionRegion[]} */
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

/**
 * @param {HTMLAudioElement} audio
 * @param {WaveformCanvas} canvas
 * @param {string} songId
 */
export async function generateWaveformDirect(audio, canvas, songId) {
    const cachedData = waveformCache.get(songId);
    if (cachedData) {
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
        /** @type {WaveformPoint[]} */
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
        console.error('Direct waveform generation error:', error);
        const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
        ctx.fillStyle = paletaAtual().vazio;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
}

/**
 * @param {WaveformCanvas} canvas
 * @param {{ permanent?: boolean }} [options]
 */
export function createLightweightWaveform(canvas, { permanent = true } = {}) {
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

/**
 * @param {string} songId
 * @param {WaveformCanvas | null} [canvas]
 */
export function cancelWaveformGeneration(songId, canvas = null) {
    const queued = waveformGenerationQueue.get(songId);
    if (queued && (canvas === null || queued.canvas === canvas)) {
        waveformGenerationQueue.delete(songId);
    }

    const active = waveformGenerationControllers.get(songId);
    if (active && (canvas === null || active.canvas === canvas)) active.controller.abort();
}

/**
 * @param {HTMLAudioElement} audio
 * @param {WaveformCanvas} canvas
 * @param {string} songId
 * @param {() => void} [onWaveformChange]
 */
export function generateWaveformLazy(audio, canvas, songId, onWaveformChange) {
    const cachedData = waveformCache.get(songId);
    if (cachedData) {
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
        if (!(error instanceof Error) || error.name !== 'AbortError') {
            console.error('Waveform generation failed:', error);
        }
    } finally {
        const active = waveformGenerationControllers.get(songId);
        if (active?.controller === controller) waveformGenerationControllers.delete(songId);
        currentGenerations--;
        if (waveformGenerationQueue.size > 0) {
            setTimeout(() => processWaveformQueue(), 100);
        }
    }
}

/**
 * @param {HTMLAudioElement} audio
 * @param {WaveformCanvas} canvas
 * @param {string} songId
 * @param {AbortSignal} signal
 * @param {() => void} [onWaveformChange]
 */
async function generateWaveformActual(audio, canvas, songId, signal, onWaveformChange) {
    try {
        const cachedData = waveformCache.get(songId);
        if (cachedData) {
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
        if (shouldSkipDecode({ byteSize: sourceSize, durationSeconds: audio.duration })) {
            createLightweightWaveform(canvas, { permanent: true });
            delete canvas.dataset.waveformLoading;
            canvas.removeAttribute('aria-busy');
            onWaveformChange?.();
            return;
        }

        const response = await fetch(audio.src, { signal });
        const contentLength = Number(response.headers?.get?.('content-length'));
        if (shouldSkipDecode({ byteSize: Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null })) {
            createLightweightWaveform(canvas, { permanent: true });
            delete canvas.dataset.waveformLoading;
            canvas.removeAttribute('aria-busy');
            onWaveformChange?.();
            return;
        }
        /** @type {ArrayBuffer | null} */
        let arrayBuffer = await response.arrayBuffer();
        if (signal.aborted) {
            arrayBuffer = null;
            return;
        }
        if (shouldSkipDecode({ byteSize: arrayBuffer.byteLength })) {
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
        /** @type {WaveformPoint[]} */
        const waveformData = new Array(targetWidth);

        const chunkSize = Math.max(1, Math.floor(targetWidth / 10));
        for (let i = 0; i < targetWidth; i += chunkSize) {
            await new Promise(resolve => setTimeout(resolve, 50));
            if (signal.aborted) return;

            const endChunk = Math.min(i + chunkSize, targetWidth);
            for (let j = i; j < endChunk; j++) {
                const start = j * samplesPerPixel;
                const end = Math.min(start + samplesPerPixel, rawData.length);

                const sampleStep = samplesPerPixel > 50000
                    ? Math.floor(samplesPerPixel / 500)
                    : Math.max(1, Math.floor(samplesPerPixel / 5000));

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
        if (error instanceof Error && error.name === 'AbortError') return;
        console.error('Waveform generation error:', error);
        if (canvas.isConnected) {
            // Keep the usable lightweight timeline when decoding fails.
            delete canvas.dataset.waveformLoading;
            canvas.removeAttribute('aria-busy');
            onWaveformChange?.();
        }
    }
}

/**
 * @param {WaveformCanvas} canvas
 * @param {WaveformPoint[]} waveformData
 */
export function drawWaveform(canvas, waveformData) {
    const displayWidth = Math.min(8192, Math.round(canvas.getBoundingClientRect().width));
    if (displayWidth > 0 && canvas.width !== displayWidth) canvas.width = displayWidth;
    if (canvas.height !== 30) canvas.height = 30;

    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
    const width = canvas.width;
    const height = canvas.height;
    canvas.waveformData = waveformData;
    ctx.clearRect(0, 0, width, height);

    const barWidth = 2;
    const gap = 1;
    const totalBarWidth = barWidth + gap;
    const renderBarCount = Math.ceil(width / totalBarWidth);
    const centerY = height / 2;
    const paleta = paletaAtual();

    for (let i = 0; i < renderBarCount; i++) {
        const sourceIndex = Math.min(
            waveformData.length - 1,
            Math.floor((i / Math.max(1, renderBarCount - 1)) * (waveformData.length - 1))
        );
        const point = waveformData[sourceIndex];
        const x = i * totalBarWidth;

        const avgHeight = point.average * height * 0.8;
        const avgY = centerY - (avgHeight / 2);
        ctx.fillStyle = paleta.vazio;
        ctx.fillRect(x, avgY, barWidth, avgHeight);

        const peakHeight = point.peak * height * 0.8;
        const peakTopY = centerY - (peakHeight / 2);
        const peakBottomY = centerY + (peakHeight / 2) - 1;

        ctx.fillStyle = paleta.vazioPico;
        ctx.fillRect(x, peakTopY, barWidth, 1);
        ctx.fillRect(x, peakBottomY, barWidth, 1);
    }
}

/**
 * @param {HTMLAudioElement} audio
 * @param {WaveformCanvas} canvas
 * @param {ProgressBarElement} progressBar
 * @param {number} [hoveredBar]
 * @param {number} [hoveredTime]
 * @param {number} [hoveredMarker]
 */
export function updateWaveformProgress(audio, canvas, progressBar, hoveredBar = -1, hoveredTime = -1, hoveredMarker = -1) {
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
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
    const paleta = paletaAtual();
    const duration = audio.duration;
    const validDuration = hasValidDuration(duration);
    const progress = computeProgressRatio(getEffectivePlaybackTime(progressBar, audio), duration);
    const progressPixel = Math.floor(width * progress);
    const selectedRegionPixels = validDuration
        ? /** @type {SelectionRegion[]} */ (getSelectedRegions(progressBar)).map(region => ({
            ...region,
            startPixel: Math.floor((region.start / duration) * width),
            endPixel: Math.floor((region.end / duration) * width)
        }))
        : [];

    if (validDuration && hoveredTime >= 0) {
        const hoverPixel = Math.floor((hoveredTime / duration) * width);
        ctx.fillStyle = paleta.cursor;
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
                mainColor = paleta.destaque;
                peakColor = paleta.destaque;
            } else if (x <= progressPixel) {
                mainColor = paleta.principal;
                peakColor = paleta.pico;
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
                    mainColor = paleta.vazio;
                    peakColor = paleta.vazioPico;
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

    const trackDiv = /** @type {HTMLElement | null} */ (canvas.closest('.track-item'));
    const songId = trackDiv?.dataset.songId;
    if (validDuration && songId && songMarkers[songId]) {
        /** @type {number[]} */ (songMarkers[songId]).forEach((markerTime, index) => {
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
