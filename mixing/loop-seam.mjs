// @ts-check
/**
 * Pure audio analysis helper for refining loop seam boundaries.
 * Searches near a user-chosen region end for the point whose local energy,
 * brightness (zero-crossing rate), and micro-envelope best match the region
 * start, then snaps to a slope-matched zero crossing to minimize clicks.
 */

const SUBFRAME_COUNT = 8;
const SUBFRAME_SECONDS = 0.02; // 8 * 20ms = 160ms analysis window
const STEP_SECONDS = 0.015; // 15ms search stride
const MIN_REGION_SECONDS = 0.5;
const ZERO_CROSS_SEARCH_SECONDS = 0.012;

/** @param {number} value @param {number} min @param {number} max */
function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

/** @param {ArrayLike<number>} samples @param {number} sampleRate @param {number} centerSample */
function analyzeWindow(samples, sampleRate, centerSample) {
    const subLen = Math.max(16, Math.round(SUBFRAME_SECONDS * sampleRate));
    const totalLen = subLen * SUBFRAME_COUNT;
    const startIdx = clamp(centerSample - Math.floor(totalLen / 2), 0, Math.max(0, samples.length - totalLen));
    const endIdx = Math.min(samples.length, startIdx + totalLen);
    if (endIdx <= startIdx + 2) {
        return { rms: 0, logRms: -12, zcr: 0, profile: new Float32Array(SUBFRAME_COUNT) };
    }

    let sumSq = 0;
    let crossings = 0;
    let prev = samples[startIdx];
    const profile = new Float32Array(SUBFRAME_COUNT);

    for (let sf = 0; sf < SUBFRAME_COUNT; sf++) {
        const s0 = startIdx + sf * subLen;
        const s1 = Math.min(endIdx, s0 + subLen);
        let sfSq = 0;
        for (let i = s0; i < s1; i++) {
            const v = samples[i];
            sfSq += v * v;
            sumSq += v * v;
            if ((v >= 0 && prev < 0) || (v < 0 && prev >= 0)) crossings++;
            prev = v;
        }
        profile[sf] = s1 > s0 ? Math.sqrt(sfSq / (s1 - s0)) : 0;
    }

    const n = endIdx - startIdx;
    const rms = Math.sqrt(sumSq / n);
    const logRms = Math.log(rms + 1e-5);
    const zcr = crossings / n;
    return { rms, logRms, zcr, profile };
}

/** @param {ArrayLike<number>} samples @param {number} sampleIndex */
function getLocalSlopeSign(samples, sampleIndex) {
    const idx = clamp(sampleIndex, 1, Math.max(1, samples.length - 2));
    const diff = samples[idx + 1] - samples[idx - 1];
    return diff >= 0 ? 1 : -1;
}

/** @param {ArrayLike<number>} samples @param {number} sampleRate @param {number} targetSample @param {number} desiredSlopeSign */
function snapToZeroCrossing(samples, sampleRate, targetSample, desiredSlopeSign) {
    const radius = Math.max(8, Math.round(ZERO_CROSS_SEARCH_SECONDS * sampleRate));
    const low = clamp(targetSample - radius, 1, samples.length - 2);
    const high = clamp(targetSample + radius, 1, samples.length - 2);

    let bestIndex = clamp(targetSample, 0, samples.length - 1);
    let bestDist = Infinity;

    for (let i = low; i <= high; i++) {
        const a = samples[i - 1];
        const b = samples[i];
        const crosses = (a <= 0 && b > 0) || (a >= 0 && b < 0);
        if (!crosses) continue;
        const slopeSign = b >= a ? 1 : -1;
        if (desiredSlopeSign && slopeSign !== desiredSlopeSign) continue;
        const dist = Math.abs(i - targetSample);
        if (dist < bestDist) {
            bestDist = dist;
            bestIndex = i;
        }
    }

    if (bestDist < Infinity) return bestIndex;

    // Fallback: closest zero crossing regardless of slope sign
    for (let i = low; i <= high; i++) {
        const a = samples[i - 1];
        const b = samples[i];
        if ((a <= 0 && b > 0) || (a >= 0 && b < 0)) {
            const dist = Math.abs(i - targetSample);
            if (dist < bestDist) {
                bestDist = dist;
                bestIndex = i;
            }
        }
    }
    return bestIndex;
}

/**
 * Finds the best loop end time near `regionEnd` to transition seamlessly back
 * to `regionStart`.
 *
 * @param {Float32Array|number[]} samples Mono PCM samples (-1..1)
 * @param {number} sampleRate Sample rate in Hz
 * @param {number} regionStart Region start in seconds
 * @param {number} regionEnd Region end in seconds
 * @param {{ searchWindow?: number }} [options]
 * @returns {{ start: number, end: number, originalEnd: number, delta: number, score: number }}
 */
export function findBestLoopSeam(samples, sampleRate, regionStart, regionEnd, options = {}) {
    if (!samples || samples.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
        return { start: regionStart, end: regionEnd, originalEnd: regionEnd, delta: 0, score: 0 };
    }

    const duration = samples.length / sampleRate;
    const safeStart = clamp(Number(regionStart) || 0, 0, Math.max(0, duration - MIN_REGION_SECONDS));
    const safeEnd = clamp(Number(regionEnd) || duration, safeStart + MIN_REGION_SECONDS, duration);
    const searchWindow = clamp(Number(options.searchWindow) || 1.5, 0.1, 4);

    const minEnd = Math.max(safeStart + MIN_REGION_SECONDS, safeEnd - searchWindow);
    const maxEnd = Math.min(duration - 0.02, safeEnd + searchWindow);
    if (maxEnd <= minEnd) {
        return { start: safeStart, end: safeEnd, originalEnd: safeEnd, delta: 0, score: 0 };
    }

    const startSample = clamp(Math.round(safeStart * sampleRate), 0, samples.length - 1);
    const startFeatures = analyzeWindow(samples, sampleRate, startSample);
    const startSlope = getLocalSlopeSign(samples, startSample);

    let bestSample = Math.round(safeEnd * sampleRate);
    let bestCost = Infinity;

    const stepSamples = Math.max(32, Math.round(STEP_SECONDS * sampleRate));
    const minSample = Math.round(minEnd * sampleRate);
    const maxSample = Math.round(maxEnd * sampleRate);
    const maxOffset = Math.max(1, searchWindow * sampleRate);

    for (let candidate = minSample; candidate <= maxSample; candidate += stepSamples) {
        const features = analyzeWindow(samples, sampleRate, candidate);
        const energyDiff = Math.abs(features.logRms - startFeatures.logRms);
        const zcrDiff = Math.abs(features.zcr - startFeatures.zcr) * 18;

        let profileDiff = 0;
        const norm = Math.max(startFeatures.rms, features.rms, 1e-4);
        for (let sf = 0; sf < SUBFRAME_COUNT; sf++) {
            profileDiff += Math.abs(features.profile[sf] - startFeatures.profile[sf]) / norm;
        }
        profileDiff /= SUBFRAME_COUNT;

        // Mild preference for staying close to the user's chosen region end
        const distancePenalty = (Math.abs(candidate - safeEnd * sampleRate) / maxOffset) * 0.25;

        const cost = energyDiff * 1.4 + zcrDiff * 0.9 + profileDiff * 0.8 + distancePenalty;
        if (cost < bestCost) {
            bestCost = cost;
            bestSample = candidate;
        }
    }

    const snappedSample = snapToZeroCrossing(samples, sampleRate, bestSample, startSlope);
    const refinedEnd = clamp(snappedSample / sampleRate, safeStart + MIN_REGION_SECONDS, duration);
    const roundedEnd = Math.round(refinedEnd * 1000) / 1000;
    const score = Math.round(Math.exp(-bestCost * 0.6) * 100);

    return {
        start: safeStart,
        end: roundedEnd,
        originalEnd: safeEnd,
        delta: Math.round((roundedEnd - safeEnd) * 1000) / 1000,
        score
    };
}
