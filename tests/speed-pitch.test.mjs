import test from 'node:test';
import assert from 'node:assert/strict';

import { PlaybackSpeedEffect, PitchShiftEffect } from '../mixing/effects/playback-effects.js';

function createFakeAudio(currentTime = 5) {
    const listeners = new Map();
    return {
        currentTime,
        playbackRate: 1,
        preservesPitch: false,
        webkitPreservesPitch: false,
        mozPreservesPitch: false,
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        dispatch(type) {
            for (const fn of listeners.get(type) || []) fn();
        }
    };
}

function createFakeProgressBar(start = 0, end = 20) {
    return {
        selectedRegions: [{ id: 'r1', start, end, activeEffects: ['speed'] }],
        activeRegionId: 'r1'
    };
}

test('PlaybackSpeedEffect preserves pitch when PitchShiftEffect is not active', () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = () => 0;
    try {
        const audio = createFakeAudio(5);
        const progressBar = createFakeProgressBar(0, 20);
        const speed = new PlaybackSpeedEffect(1.25);

        speed.setupTimeUpdate(audio, null, progressBar);
        assert.equal(audio.playbackRate, 1.25);
        assert.equal(audio.preservesPitch, true);
        assert.equal(audio.webkitPreservesPitch, true);
        assert.equal(audio.mozPreservesPitch, true);

        speed.cleanup();
        assert.equal(audio.playbackRate, 1);
        assert.equal(audio.preservesPitch, true);
    } finally {
        globalThis.requestAnimationFrame = origRaf;
    }
});

test('PitchShiftEffect disables preservesPitch inside the region and restores it on cleanup', () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = () => 0;
    try {
        const audio = createFakeAudio(5);
        audio.preservesPitch = true;
        audio.webkitPreservesPitch = true;
        const progressBar = createFakeProgressBar(0, 20);
        const pitch = new PitchShiftEffect();
        const speed = new PlaybackSpeedEffect(1.25);

        pitch.setupTimeUpdate(audio, null, progressBar);
        speed.setupTimeUpdate(audio, null, progressBar);
        assert.equal(audio.playbackRate, 1.25);
        assert.equal(audio.preservesPitch, false);
        assert.equal(audio.webkitPreservesPitch, false);

        // Moving outside the region restores pitch preservation.
        audio.currentTime = 25;
        audio.dispatch('timeupdate');
        assert.equal(audio.preservesPitch, true);
        assert.equal(audio.playbackRate, 1);

        pitch.cleanup();
        speed.cleanup();
        assert.equal(audio.preservesPitch, true);
        assert.equal(audio._pitchShiftEffectActive, false);
    } finally {
        globalThis.requestAnimationFrame = origRaf;
    }
});
