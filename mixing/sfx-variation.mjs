// @ts-check
/**
 * Subtle pitch and volume micro-variation for repetitive SFX tracks so
 * repeated one-shots (footsteps, hits, thunder, etc.) feel organic instead of
 * identical every time they fire.
 */

export const SFX_PITCH_VARIATION = 0.04; // +/- 4%
export const SFX_VOLUME_VARIATION = 0.06; // +/- 6%

const PLAYBACK_RATE_EFFECTS = new Set(['speed', 'nightcore', 'hell']);

/** @param {any} element */
/** @param {any} element */
export function isSfxTrackElement(element) {
    const raw = element?.dataset?.genres;
    if (typeof raw !== 'string' || !raw.trim()) return false;
    return raw.split(',').some(genre => genre.trim().toLowerCase() === 'sfx');
}

/** @param {string[]} [activeEffects] */
/** @param {string[]} [activeEffects] */
export function hasPlaybackRateEffect(activeEffects = []) {
    if (!Array.isArray(activeEffects)) return false;
    return activeEffects.some(key => PLAYBACK_RATE_EFFECTS.has(key) || String(key).startsWith('speed'));
}

/**
 * Computes a subtle random playbackRate and volume around the track's base
 * volume without mutating stored track settings.
 */
export function computeSfxVariation(baseVolume = 1, randomFn = Math.random) {
    const safeVolume = Number.isFinite(Number(baseVolume))
        ? Math.max(0, Math.min(1, Number(baseVolume)))
        : 1;
    const rPitch = Math.max(0, Math.min(1, Number(randomFn())));
    const rVol = Math.max(0, Math.min(1, Number(randomFn())));

    const playbackRate = Math.round((1 + (rPitch * 2 - 1) * SFX_PITCH_VARIATION) * 1000) / 1000;
    const variedVolume = Math.max(0, Math.min(1, safeVolume * (1 + (rVol * 2 - 1) * SFX_VOLUME_VARIATION)));
    const volume = Math.round(variedVolume * 1000) / 1000;

    return {
        playbackRate,
        preservesPitch: false,
        volume
    };
}
