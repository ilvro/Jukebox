// @ts-check
import { DEFAULT_REGION_COLOR } from './selection-regions.js';
import {
    songMarkerColorsView as songMarkerColors,
    songMarkerEventsView as songMarkerEvents,
    songMarkerLabelsView as songMarkerLabels,
    songMarkersView as songMarkers
} from '../song-state.mjs';

export const MARKER_EVENT_TYPES = new Set(['fadeOut', 'stop', 'jump', 'smoothJump']);
export const MARKER_JUMP_EVENT_TYPES = new Set(['jump', 'smoothJump']);
export const MARKER_EVENT_LABELS = {
    fadeOut: 'Esmaecer saída',
    stop: 'Parar',
    jump: 'Pular para',
    smoothJump: 'Esmaecer para'
};

export const MAX_MARKER_SNAP_TOLERANCE = 2.5;
export const MARKER_HIT_RADIUS_PX = 7;
export const REGION_MARKER_SNAP_RADIUS_PX = 12;
export const MARKER_TIME_EPSILON = 0.001;
export const DEFAULT_MARKER_COLOR = '#ffaa00';

/**
 * @typedef {'fadeOut' | 'stop' | 'jump' | 'smoothJump'} MarkerEventType
 * @typedef {{ type: MarkerEventType, enabled: boolean, once: boolean, targetTime?: number }} NormalizedMarkerEvent
 * @typedef {{ type?: string, enabled?: boolean, once?: boolean, targetTime?: number | string }} MarkerEventInput
 * @typedef {number | { time: number | string, text?: string, color?: string, event?: MarkerEventInput | null }} MarkerInput
 * @typedef {{ time: number, text?: string, color?: string, event?: NormalizedMarkerEvent }} MarkerObject
 * @typedef {{ getBoundingClientRect?: () => { width: number }, clientWidth?: number } | null | undefined} MarkerWidthElement
 */

/**
 * @param {number} duration
 * @param {MarkerWidthElement} element
 * @param {number} [radiusPx]
 * @returns {number}
 */
export function getMarkerTolerance(duration, element, radiusPx = MARKER_HIT_RADIUS_PX) {
    const width = element?.getBoundingClientRect?.().width || element?.clientWidth || 0;
    if (!Number.isFinite(duration) || duration <= 0 || width <= 0) {
        return MAX_MARKER_SNAP_TOLERANCE;
    }
    return Math.min(MAX_MARKER_SNAP_TOLERANCE, (duration / width) * radiusPx);
}

/**
 * @param {string} songId
 * @param {number} time
 * @param {number} tolerance
 * @returns {number | null}
 */
export function findClosestMarker(songId, time, tolerance) {
    /** @type {number[]} */
    const markers = songMarkers[songId] || [];
    /** @type {number | null} */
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

/**
 * @param {string} songId
 * @param {number} time
 * @param {number} tolerance
 * @returns {number}
 */
export function snapToMarker(songId, time, tolerance) {
    return findClosestMarker(songId, time, tolerance) ?? time;
}

/**
 * @param {string} songId
 * @param {number} time
 * @returns {boolean}
 */
export function addMarker(songId, time) {
    if (!songMarkers[songId]) {
        songMarkers[songId] = [];
    }

    const exists = /** @type {number[]} */ (songMarkers[songId]).some(
        marker => Math.abs(marker - time) <= MARKER_TIME_EPSILON
    );
    if (!exists) {
        songMarkers[songId].push(time);
        songMarkers[songId].sort((/** @type {number} */ a, /** @type {number} */ b) => a - b);
        return true;
    }
    return false;
}

/**
 * @param {string} songId
 * @param {number} time
 * @returns {boolean}
 */
export function removeMarker(songId, time) {
    if (!songMarkers[songId]) return false;

    const index = /** @type {number[]} */ (songMarkers[songId]).findIndex(
        marker => Math.abs(marker - time) <= MARKER_TIME_EPSILON
    );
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

/**
 * @param {string} songId
 * @returns {(number | MarkerObject)[]}
 */
export function getMarkers(songId) {
    return /** @type {number[]} */ (songMarkers[songId] || []).map(time => {
        const key = markerLabelKey(time);
        const text = songMarkerLabels[songId]?.[key] || '';
        const color = songMarkerColors[songId]?.[key] || '';
        const event = normalizeMarkerEvent(songMarkerEvents[songId]?.[key]);
        if (!text && !color && !event) return time;

        /** @type {MarkerObject} */
        const marker = { time };
        if (text) marker.text = text;
        if (color) marker.color = color;
        if (event) marker.event = event;
        return marker;
    });
}

/**
 * @param {string} songId
 * @param {MarkerInput[] | null | undefined} markers
 */
export function setMarkers(songId, markers) {
    songMarkerLabels[songId] = {};
    songMarkerColors[songId] = {};
    songMarkerEvents[songId] = {};
    songMarkers[songId] = (markers || []).map(marker => {
        if (typeof marker === 'number') return marker;
        const time = Number(marker.time);
        if (marker.text) songMarkerLabels[songId][markerLabelKey(time)] = marker.text;
        if (isValidMarkerColor(marker.color)) {
            songMarkerColors[songId][markerLabelKey(time)] = /** @type {string} */ (marker.color).toLowerCase();
        }
        const event = normalizeMarkerEvent(marker.event);
        if (event) {
            songMarkerEvents[songId][markerLabelKey(time)] = event;
        }
        return time;
    }).filter(Number.isFinite).sort((a, b) => a - b);
}

/**
 * @param {number} time
 * @returns {string}
 */
export function markerLabelKey(time) {
    return Number(time).toFixed(3);
}

/**
 * @param {MarkerEventInput | null | undefined} event
 * @returns {NormalizedMarkerEvent | null}
 */
export function normalizeMarkerEvent(event) {
    if (!event || !event.type || !MARKER_EVENT_TYPES.has(event.type)) return null;
    /** @type {NormalizedMarkerEvent} */
    const normalized = {
        type: /** @type {MarkerEventType} */ (event.type),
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

/**
 * @param {string} songId
 * @param {number} markerTime
 * @returns {NormalizedMarkerEvent | null}
 */
export function getMarkerEvent(songId, markerTime) {
    return normalizeMarkerEvent(songMarkerEvents[songId]?.[markerLabelKey(markerTime)]);
}

/**
 * @param {string} songId
 * @param {number} markerTime
 * @param {MarkerEventInput | null | undefined} event
 */
export function setMarkerEvent(songId, markerTime, event) {
    songMarkerEvents[songId] ||= {};
    const key = markerLabelKey(markerTime);
    const normalized = normalizeMarkerEvent(event);
    if (normalized) songMarkerEvents[songId][key] = normalized;
    else delete songMarkerEvents[songId][key];
}

/**
 * @param {string} songId
 * @param {number | string} time
 * @returns {number | null}
 */
export function findMarkerAtTime(songId, time) {
    if (!Number.isFinite(Number(time))) return null;
    return /** @type {number[]} */ (songMarkers[songId] || []).find(
        marker => Math.abs(marker - Number(time)) <= MARKER_TIME_EPSILON
    ) ?? null;
}

/**
 * @param {string} songId
 * @param {number} sourceTime
 * @param {number} targetTime
 * @returns {boolean}
 */
export function wouldCreateMarkerEventCycle(songId, sourceTime, targetTime) {
    const sourceKey = markerLabelKey(sourceTime);
    let current = findMarkerAtTime(songId, targetTime);
    const visited = new Set();

    while (current !== null) {
        const key = markerLabelKey(current);
        if (key === sourceKey || visited.has(key)) return true;
        visited.add(key);
        const event = getMarkerEvent(songId, current);
        if (!event?.enabled || !MARKER_JUMP_EVENT_TYPES.has(event.type)) return false;
        current = findMarkerAtTime(songId, /** @type {number} */ (event.targetTime));
    }
    return false;
}

/**
 * @param {string} songId
 * @param {number} markerTime
 * @returns {string}
 */
export function getMarkerDisplayName(songId, markerTime) {
    const label = songMarkerLabels[songId]?.[markerLabelKey(markerTime)];
    const minutes = Math.floor(markerTime / 60);
    const seconds = Math.floor(markerTime % 60);
    const time = `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
    return label ? `${label} (${time})` : time;
}

/**
 * @param {unknown} color
 * @returns {color is string}
 */
export function isValidMarkerColor(color) {
    return typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
}

/**
 * @param {unknown} color
 * @param {number} [amount]
 * @returns {string}
 */
export function lightenMarkerColor(color, amount = 0.35) {
    const normalized = isValidMarkerColor(color) ? color : DEFAULT_MARKER_COLOR;
    const value = Number.parseInt(normalized.slice(1), 16);
    const channels = [value >> 16, (value >> 8) & 255, value & 255]
        .map(channel => Math.round(channel + (255 - channel) * amount));
    return `#${channels.map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * @param {unknown} color
 * @param {number} [amount]
 * @returns {string}
 */
export function darkenRegionColor(color, amount = 0.25) {
    const normalized = typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)
        ? color
        : DEFAULT_REGION_COLOR;
    const value = Number.parseInt(normalized.slice(1), 16);
    const channels = [value >> 16, (value >> 8) & 255, value & 255]
        .map(channel => Math.round(channel * (1 - amount)));
    return `#${channels.map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * @param {string} color
 * @returns {{ h: number, s: number, l: number }}
 */
export function hexToHsl(color) {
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

/**
 * @param {number | string} hue
 * @param {number | string} saturation
 * @param {number | string} lightness
 * @returns {string}
 */
export function hslToHex(hue, saturation, lightness) {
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
