import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findBestLoopSeam } from '../mixing/loop-seam.mjs';

test('findBestLoopSeam moves end away from a mismatched loud transient toward a matching quiet section', () => {
    const sampleRate = 8000;
    const duration = 6;
    const samples = new Float32Array(sampleRate * duration);

    // Steady 220 Hz sine at amplitude 0.2 throughout
    for (let i = 0; i < samples.length; i++) {
        samples[i] = 0.2 * Math.sin(2 * Math.PI * 220 * (i / sampleRate));
    }

    // Add a loud 1200 Hz burst right around t = 4.0s (3.8s..4.3s) so 4.0s is a bad seam
    for (let i = Math.round(3.8 * sampleRate); i < Math.round(4.3 * sampleRate); i++) {
        samples[i] = 0.9 * Math.sin(2 * Math.PI * 1200 * (i / sampleRate));
    }

    const result = findBestLoopSeam(samples, sampleRate, 1.0, 4.0, { searchWindow: 1.0 });
    assert.ok(
        result.end < 3.75 || result.end > 4.35,
        `expected refined seam outside the loud burst (3.8..4.3s), got ${result.end}s`
    );
    assert.ok(result.score > 50, `expected good match score, got ${result.score}`);
});

test('findBestLoopSeam snaps to a near-zero crossing on a periodic tone', () => {
    const sampleRate = 16000;
    const samples = new Float32Array(sampleRate * 4);
    for (let i = 0; i < samples.length; i++) {
        samples[i] = 0.5 * Math.sin(2 * Math.PI * 100 * (i / sampleRate));
    }

    const result = findBestLoopSeam(samples, sampleRate, 0.5, 2.5025, { searchWindow: 0.2 });
    const idx = Math.round(result.end * sampleRate);
    assert.ok(Math.abs(samples[idx]) < 0.08, `expected sample near zero crossing, got ${samples[idx]}`);
});
