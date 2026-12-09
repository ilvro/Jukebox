/**
 * Pure planning and FFmpeg filtergraph construction for extended loop exports.
 * Shared by server.js (FFmpeg execution) and the frontend modal (live preview).
 */

export const MAX_EXPORT_DURATION_SECONDS = 3600; // 1 hour safety cap
export const MAX_LOOP_REPETITIONS = 200;
export const DEFAULT_TARGET_DURATION_SECONDS = 600; // 10 minutes
export const DEFAULT_FADE_OUT_SECONDS = 4;

function clampNumber(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

function roundSeconds(value) {
    return Math.round(value * 1000) / 1000;
}

/**
 * Computes exact loop count, clamped crossfade/fades, intro bounds, and final duration
 * for an extended loop export.
 */
export function planExtendedLoop(options = {}) {
    const audioDuration = Number(options.audioDuration);
    const rawStart = Number(options.regionStart);
    const rawEnd = Number(options.regionEnd);

    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawEnd <= rawStart) {
        throw new Error('Região de loop inválida.');
    }

    const maxBound = Number.isFinite(audioDuration) && audioDuration > 0
        ? audioDuration
        : rawEnd;
    const regionStart = clampNumber(rawStart, 0, maxBound, 0);
    const regionEnd = clampNumber(rawEnd, regionStart, maxBound, maxBound);
    const regionDuration = regionEnd - regionStart;
    if (regionDuration < 0.25) {
        throw new Error('A região de loop precisa ter ao menos 0,25 segundo.');
    }

    const includeIntro = Boolean(options.includeIntro);
    const introStart = includeIntro
        ? clampNumber(options.introStart ?? 0, 0, regionStart, 0)
        : regionStart;
    const introDuration = includeIntro ? Math.max(0, regionStart - introStart) : 0;

    // Crossfade cannot exceed 40% of the loop region so consecutive fades never overlap.
    const maxCrossfade = Math.min(8, Math.max(0, regionDuration * 0.4));
    const crossfade = roundSeconds(clampNumber(options.crossfade ?? 0, 0, maxCrossfade, 0));
    const effectiveStep = regionDuration - crossfade;
    if (effectiveStep <= 0.05) {
        throw new Error('A fusão é longa demais para a região selecionada.');
    }

    let repetitions;
    const explicitReps = Number(options.repetitions);
    if (Number.isInteger(explicitReps) && explicitReps >= 1) {
        repetitions = Math.min(MAX_LOOP_REPETITIONS, explicitReps);
    } else {
        const targetDuration = clampNumber(
            options.targetDuration ?? DEFAULT_TARGET_DURATION_SECONDS,
            regionDuration,
            MAX_EXPORT_DURATION_SECONDS,
            DEFAULT_TARGET_DURATION_SECONDS
        );
        // Total duration for N loops = introDuration + regionDuration + (N - 1) * effectiveStep
        // Pick the closest N >= 1 (at least reaching targetDuration unless that exceeds cap).
        const remainingAfterFirst = Math.max(0, targetDuration - introDuration - regionDuration);
        repetitions = 1 + Math.ceil(remainingAfterFirst / effectiveStep);
    }

    // Enforce global duration & repetition caps.
    const maxRepsForCap = Math.max(
        1,
        1 + Math.floor(Math.max(0, MAX_EXPORT_DURATION_SECONDS - introDuration - regionDuration) / effectiveStep)
    );
    repetitions = Math.max(1, Math.min(MAX_LOOP_REPETITIONS, maxRepsForCap, repetitions));

    const totalDuration = roundSeconds(
        introDuration + regionDuration + (repetitions - 1) * effectiveStep
    );

    const fadeIn = roundSeconds(clampNumber(
        options.fadeIn ?? 0,
        0,
        Math.min(15, totalDuration * 0.25),
        0
    ));
    const fadeOut = roundSeconds(clampNumber(
        options.fadeOut ?? DEFAULT_FADE_OUT_SECONDS,
        0,
        Math.min(20, totalDuration * 0.5),
        DEFAULT_FADE_OUT_SECONDS
    ));

    const format = options.format === 'mp4' ? 'mp4' : 'mp3';

    return {
        regionStart: roundSeconds(regionStart),
        regionEnd: roundSeconds(regionEnd),
        regionDuration: roundSeconds(regionDuration),
        includeIntro: introDuration > 0.01,
        introStart: roundSeconds(introStart),
        introDuration: roundSeconds(introDuration),
        crossfade,
        repetitions,
        totalDuration,
        fadeIn,
        fadeOut,
        format
    };
}

/**
 * Builds an FFmpeg `-filter_complex` string and final audio stream label (`[outa]`)
 * for the given plan. Assumes input `0` is the source audio file.
 *
 * Strategy:
 * - When `crossfade === 0`: trim the region once, use `aloop` (fast, zero filtergraph bloat),
 *   optionally concat the intro before it, then apply fade in/out.
 * - When `crossfade > 0`:
 *   A seamless crossfaded loop of N repetitions is equivalent to:
 *     - Head: first `regionDuration - crossfade` seconds of the region
 *     - Middle (repeated N-1 times): the crossfaded seam (last `crossfade` s blended with
 *       first `crossfade` s using equal-power sin/cos curves) followed by the remaining body
 *       (`crossfade` → `regionDuration - crossfade`)!
 *     - Tail: last `crossfade` seconds of the region
 *   Wait: notice how clean and O(1) that is! Instead of chaining 50 `acrossfade` filters
 *   (which gets slow and eats RAM), we build ONE crossfaded loop unit of length
 *   `regionDuration - crossfade`, repeat it `(N - 1)` times with `aloop`, and bookend it
 *   with the clean head and clean tail!
 *   Let's verify the math:
 *     - Let L = regionDuration, C = crossfade (C <= 0.4 * L).
 *     - Copy 1 plays [0 .. L-C] cleanly, then [L-C .. L] crossfades into Copy 2's [0 .. C].
 *     - Then Copy 2 plays [C .. L-C], then [L-C .. L] crossfades into Copy 3's [0 .. C].
 *     - ...
 *     - Copy N plays [C .. L-C] and finishes cleanly with [L-C .. L].
 *     - Notice that every middle unit is identical:
 *         seam = acrossfade(region[L-C..L], region[0..C], d=C, c1=qsin, c2=qsin)  (length C)
 *         body = region[C..L-C]                                                   (length L - 2C)
 *         unit = concat(seam, body)                                               (length L - C)
 *     - Full sequence for N >= 2:
 *         head (region[0..L-C], length L-C)
 *         + (N-1) copies of unit (total length (N-1)*(L-C))
 *         + tail (region[L-C..L], length C)
 *         = total length (L-C) + (N-1)*(L-C) + C = L + (N-1)*(L-C)!
 *     - Exact match, constant O(1) filter complexity even for 100 loops!
 */
export function buildLoopFilterComplex(plan, sampleRate = 48000) {
    const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? Math.round(sampleRate) : 48000;
    const filters = [];
    const {
        regionStart,
        regionEnd,
        regionDuration,
        includeIntro,
        introStart,
        crossfade,
        repetitions,
        totalDuration,
        fadeIn,
        fadeOut
    } = plan;

    const sourceLabel = includeIntro ? 'src_loop' : '0:a';
    if (includeIntro) {
        filters.push(`[0:a]aresample=${sr},asplit=2[src_intro][src_loop]`);
    }

    let loopLabel;

    if (repetitions === 1 || crossfade <= 0.001) {
        const prefix = includeIntro ? `[${sourceLabel}]` : `[0:a]aresample=${sr},`;
        if (repetitions === 1) {
            filters.push(
                `${prefix}atrim=start=${regionStart}:end=${regionEnd},asetpts=PTS-STARTPTS[loop_raw]`
            );
        } else {
            // Compute exact sample count for aloop `size` so looping is sample-accurate.
            const loopSamples = Math.max(1, Math.round(regionDuration * sr));
            filters.push(
                `${prefix}atrim=start=${regionStart}:end=${regionEnd},asetpts=PTS-STARTPTS,` +
                `aloop=loop=${repetitions - 1}:size=${loopSamples}[loop_raw]`
            );
        }
        loopLabel = 'loop_raw';
    } else {
        // O(1) crossfaded loop using head + aloop(seam + body) + tail.
        const bodyEnd = roundSeconds(regionDuration - crossfade);
        const seamStart = bodyEnd;
        const unitSamples = Math.max(1, Math.round((regionDuration - crossfade) * sr));
        const hasBody = bodyEnd - crossfade > 0.002;
        const prefix = includeIntro ? `[${sourceLabel}]` : `[0:a]aresample=${sr},`;

        // Normalize sample rate first so atrim/aloop sample counts match exactly.
        filters.push(
            `${prefix}atrim=start=${regionStart}:end=${regionEnd},asetpts=PTS-STARTPTS,` +
            `asplit=${hasBody ? 5 : 4}[r_head][r_seam_out][r_seam_in]${hasBody ? '[r_body]' : ''}[r_tail]`
        );
        filters.push(`[r_head]atrim=start=0:end=${bodyEnd},asetpts=PTS-STARTPTS[head]`);
        filters.push(`[r_seam_out]atrim=start=${seamStart}:end=${regionDuration},asetpts=PTS-STARTPTS[seam_out]`);
        filters.push(`[r_seam_in]atrim=start=0:end=${crossfade},asetpts=PTS-STARTPTS[seam_in]`);
        // Equal-power quarter-sine crossfade (matches SmoothLoopEffect's cos/sin curve)
        filters.push(`[seam_out][seam_in]acrossfade=d=${crossfade}:c1=qsin:c2=qsin[seam]`);

        if (hasBody) {
            filters.push(`[r_body]atrim=start=${crossfade}:end=${bodyEnd},asetpts=PTS-STARTPTS[body]`);
            filters.push(`[seam][body]concat=n=2:v=0:a=1[unit]`);
        } else {
            filters.push(`[seam]anull[unit]`);
        }

        if (repetitions > 2) {
            filters.push(`[unit]aloop=loop=${repetitions - 2}:size=${unitSamples}[units]`);
        } else {
            filters.push(`[unit]anull[units]`);
        }

        filters.push(`[r_tail]atrim=start=${seamStart}:end=${regionDuration},asetpts=PTS-STARTPTS[tail]`);
        filters.push(`[head][units][tail]concat=n=3:v=0:a=1[loop_raw]`);
        loopLabel = 'loop_raw';
    }

    let combinedLabel = loopLabel;
    if (includeIntro) {
        filters.push(
            `[src_intro]atrim=start=${introStart}:end=${regionStart},asetpts=PTS-STARTPTS[intro]`
        );
        filters.push(`[intro][${loopLabel}]concat=n=2:v=0:a=1[with_intro]`);
        combinedLabel = 'with_intro';
    }

    const postFilters = [];
    if (fadeIn > 0.01) {
        postFilters.push(`afade=t=in:st=0:d=${fadeIn}:curve=qsin`);
    }
    if (fadeOut > 0.01) {
        const fadeOutStart = roundSeconds(Math.max(0, totalDuration - fadeOut));
        postFilters.push(`afade=t=out:st=${fadeOutStart}:d=${fadeOut}:curve=qsin`);
    }

    if (postFilters.length > 0) {
        filters.push(`[${combinedLabel}]${postFilters.join(',')}[outa]`);
    } else {
        filters.push(`[${combinedLabel}]anull[outa]`);
    }

    return {
        filterComplex: filters.join(';'),
        audioOutLabel: '[outa]'
    };
}
