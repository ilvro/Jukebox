// @ts-check
import { buildSampleAssetUrls } from './playback-guards.mjs';

/**
 * Built-in default presets bundled with Jukebox.
 * To add a new default preset:
 * 1. Place its folder (preset_metadata.json + .mp3/.jpg files) under ./presets/<id>/
 * 2. Append an entry to DEFAULT_PRESETS below.
 */
export const DEFAULT_PRESETS = Object.freeze([
    Object.freeze({
        id: 'sample',
        name: 'Preset de exemplo',
        description: 'Faixas gerais de RPG: ambiência, suspense, exploração e combate.',
        folder: 'sample',
        folderName: 'sample',
        trackCount: 30,
        coverTitle: 'DARK%20FOREST%20Ambience%20and%20Music%20-%20sounds%20of%20dark%20misty%20forest%20with%20ambient%20music',
        tags: Object.freeze(['RPG', 'Geral', 'Ambiência'])
    }),
    Object.freeze({
        id: 'vigilia',
        name: 'A Vigília (OST)',
        description: 'Trilha sonora original de A Vigília.',
        folder: 'presets/vigilia',
        folderName: 'A Vigília',
        trackCount: 29,
        coverTitle: 'A%20Torre%20da%20Vig%C3%ADlia',
        backgroundFile: 'preset_background.png',
        tags: Object.freeze(['OST', 'Suspense'])
    })
]);

/** @param {unknown} folder */
/** @param {unknown} folder */
function normalizePresetFolder(folder) {
    return String(folder || '')
        .replace(/^\.?\//, '')
        .replace(/\/+$/, '');
}

/** @param {string} id */
/** @param {string} id */
export function getDefaultPresetById(id) {
    return DEFAULT_PRESETS.find((preset) => preset.id === id) || null;
}

/** @param {any} preset */
/** @param {any} preset */
export function getPresetFolderPath(preset) {
    const cleanFolder = normalizePresetFolder(preset?.folder);
    return cleanFolder ? `./${cleanFolder}/` : './';
}

/** @param {any} preset */
/** @param {any} preset */
export function getPresetMetadataUrl(preset) {
    return `${getPresetFolderPath(preset)}preset_metadata.json`;
}

/** @param {any} preset */
/** @param {any} preset */
export function getPresetCoverUrl(preset) {
    if (!preset?.coverTitle) return '';
    return buildSampleAssetUrls(preset.coverTitle, getPresetFolderPath(preset)).thumbnailStaticUrl;
}

/** @param {any} preset */
/** @param {any} preset */
export function getPresetBackgroundUrl(preset) {
    if (!preset?.backgroundFile) return null;
    return `${getPresetFolderPath(preset)}${encodeURIComponent(String(preset.backgroundFile))}`;
}

/** @param {any} preset @param {unknown} currentTitle */
/** @param {any} preset @param {unknown} currentTitle */
export function buildPresetPublicAudioUrl(preset, currentTitle) {
    const cleanFolder = normalizePresetFolder(preset?.folder);
    const encodedFile = encodeURIComponent(`${String(currentTitle || '')}.mp3`);
    return cleanFolder ? `${cleanFolder}/${encodedFile}` : encodedFile;
}
