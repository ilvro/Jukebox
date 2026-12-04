import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    SFX_PITCH_VARIATION,
    SFX_VOLUME_VARIATION,
    isSfxTrackElement,
    hasPlaybackRateEffect,
    computeSfxVariation
} from '../mixing/sfx-variation.mjs';

test('isSfxTrackElement detects sfx genre case-insensitively', () => {
    assert.equal(isSfxTrackElement({ dataset: { genres: 'horror, sfx' } }), true);
    assert.equal(isSfxTrackElement({ dataset: { genres: 'SFX' } }), true);
    assert.equal(isSfxTrackElement({ dataset: { genres: 'horror, mystery' } }), false);
    assert.equal(isSfxTrackElement(null), false);
});

test('hasPlaybackRateEffect flags speed, nightcore, and hell', () => {
    assert.equal(hasPlaybackRateEffect(['reverb', 'smoothLoop']), false);
    assert.equal(hasPlaybackRateEffect(['speed']), true);
    assert.equal(hasPlaybackRateEffect(['speed125']), true);
    assert.equal(hasPlaybackRateEffect(['nightcore']), true);
    assert.equal(hasPlaybackRateEffect(['hell']), true);
});

test('computeSfxVariation stays within +/-4% pitch and +/-6% volume bounds', () => {
    const low = computeSfxVariation(0.5, () => 0);
    assert.equal(low.preservesPitch, false);
    assert.equal(low.playbackRate, 1 - SFX_PITCH_VARIATION);
    assert.equal(low.volume, Math.round(0.5 * (1 - SFX_VOLUME_VARIATION) * 1000) / 1000);

    const high = computeSfxVariation(0.5, () => 1);
    assert.equal(high.playbackRate, 1 + SFX_PITCH_VARIATION);
    assert.equal(high.volume, Math.round(0.5 * (1 + SFX_VOLUME_VARIATION) * 1000) / 1000);

    const mid = computeSfxVariation(0.8, () => 0.5);
    assert.equal(mid.playbackRate, 1);
    assert.equal(mid.volume, 0.8);

    // Clamps at 1.0 max volume
    const clamped = computeSfxVariation(1, () => 1);
    assert.equal(clamped.volume, 1);
});
