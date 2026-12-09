import {
    initializeAudioContext,
    getAudioContext,
    releaseAudioContext,
    getTrackVolume,
    resumeAudioContextIfSuspended
} from './audio-context.js';
import { getRegionsAtTime, getSelectedRegions } from './selection-regions.js';
import { loadDecodedAudioBuffer } from './effects/playback-effects.js';
import { createReverbChain, createEchoChain } from './effects/time-effects.js';
import { setAccurateTimeout, clearAccurateTimeout } from '../background-timer.js';

export const SMOOTH_SKIP_UNSAFE_EFFECTS = new Set(['loop', 'smoothLoop', 'reverse']);
const PLAYBACK_RATE_EFFECTS = new Set(['speed', 'nightcore', 'hell']);
const MARKER_TIME_EPSILON = 0.001;

export function getSmoothSkipDestinationState(progressBar, targetTime) {
    const conflicts = {
        speed: new Set(['nightcore']),
        nightcore: new Set(['speed', 'hell']),
        hell: new Set(['nightcore'])
    };
    const legacySpeedFactors = {
        speed075: 0.75,
        speed090: 0.9,
        speed110: 1.1,
        speed125: 1.25
    };
    const regions = getRegionsAtTime(progressBar, targetTime)
        .sort((left, right) => {
            if (left.id === progressBar.activeRegionId) return -1;
            if (right.id === progressBar.activeRegionId) return 1;
            return (left.end - left.start) - (right.end - right.start);
        });
    const assignments = new Map();

    regions.forEach(region => {
        (region.effects || []).forEach(storedKey => {
            const key = legacySpeedFactors[storedKey] !== undefined ? 'speed' : storedKey;
            if (SMOOTH_SKIP_UNSAFE_EFFECTS.has(key) || assignments.has(key)) return;
            if ([...assignments.keys()].some(activeKey => conflicts[key]?.has(activeKey))) return;
            assignments.set(key, { region, storedKey });
        });
    });

    const settings = {};
    assignments.forEach(({ region, storedKey }, key) => {
        if (region.effectSettings?.[key] !== undefined) {
            settings[key] = region.effectSettings[key];
        } else if (key === 'speed' && legacySpeedFactors[storedKey] !== undefined) {
            settings.speed = { speedFactor: legacySpeedFactors[storedKey] };
        }
    });
    return { keys: [...assignments.keys()], settings };
}

export function resolveDestinationPlaybackRate(destinationState, audio, audioEffects) {
    const keys = destinationState?.keys || [];
    const settings = destinationState?.settings || {};
    if (keys.includes('speed')) {
        const factor = Number(settings.speed?.speedFactor);
        return Number.isFinite(factor) && factor > 0 ? Math.max(0.1, factor) : 1;
    }
    if (keys.includes('nightcore')) return 1.3;
    if (keys.includes('hell')) return 0.86;

    const activeSourceKeys = audioEffects?.getActiveEffectKeys?.() || [];
    if (activeSourceKeys.some(key => PLAYBACK_RATE_EFFECTS.has(key))) {
        return 1;
    }
    const currentRate = Number(audio?.playbackRate);
    return Number.isFinite(currentRate) && currentRate > 0 ? Math.max(0.1, currentRate) : 1;
}

export function clearStaleLoopRegionsForTarget(progressBar, targetTime) {
    if (!progressBar?.runtimeEffectRegionIds) return;
    const regions = getSelectedRegions(progressBar);
    ['loop', 'smoothLoop'].forEach(key => {
        const regionId = progressBar.runtimeEffectRegionIds[key];
        if (!regionId) return;
        const region = regions.find(candidate => candidate.id === regionId);
        if (!region || targetTime < region.start || targetTime > region.end) {
            delete progressBar.runtimeEffectRegionIds[key];
        }
    });
}

export function getMarkerEventTriggerTime(markerTime, markerEvent, fadeDuration, playbackRate = 1) {
    if (markerEvent?.type !== 'smoothJump') return markerTime;
    const safeRate = Math.max(0.01, Math.abs(Number(playbackRate) || 1));
    const leadTime = Math.max(0, Number(fadeDuration) || 0) * safeRate;
    return Math.max(MARKER_TIME_EPSILON * 2, markerTime - leadTime);
}

export function selectTriggeredMarkerEvent({
    markers = [],
    getEvent,
    firedEvents = new Set(),
    markerKey = t => String(t),
    previousTime = 0,
    currentTime = 0,
    fadeDuration = 0,
    playbackRate = 1
}) {
    const candidates = [];
    for (const markerTime of markers) {
        const markerEvent = getEvent(markerTime);
        if (!markerEvent?.enabled) continue;
        if (markerEvent.once && firedEvents.has(markerKey(markerTime))) continue;

        const triggerTime = getMarkerEventTriggerTime(markerTime, markerEvent, fadeDuration, playbackRate);
        const tolerance = markerEvent.type === 'smoothJump' ? 0.02 : 0.03;
        const crossedTrigger =
            triggerTime > previousTime + MARKER_TIME_EPSILON &&
            triggerTime <= currentTime + tolerance;

        // If playback started or was sought inside a Fade To marker's lead-in
        // window (between triggerTime and markerTime), still trigger the fade
        // over the remaining window instead of silently missing the marker.
        const insideSmoothLeadWindow =
            markerEvent.type === 'smoothJump' &&
            currentTime > previousTime + MARKER_TIME_EPSILON &&
            previousTime >= triggerTime - MARKER_TIME_EPSILON &&
            currentTime < markerTime - 0.02;

        const crossedMarkerItself =
            markerEvent.type === 'smoothJump' &&
            markerTime > previousTime + MARKER_TIME_EPSILON &&
            markerTime <= currentTime + 0.03;

        if (crossedTrigger || insideSmoothLeadWindow || crossedMarkerItself) {
            candidates.push({ markerTime, markerEvent, triggerTime });
        }
    }

    candidates.sort((left, right) => left.triggerTime - right.triggerTime);
    return candidates[0] || null;
}

export function getNextScheduledMarkerEvent({
    markers = [],
    getEvent,
    firedEvents = new Set(),
    markerKey = t => String(t),
    currentTime = 0,
    fadeDuration = 0,
    playbackRate = 1
}) {
    const candidates = [];
    for (const markerTime of markers) {
        const markerEvent = getEvent(markerTime);
        if (!markerEvent?.enabled) continue;
        if (markerEvent.once && firedEvents.has(markerKey(markerTime))) continue;

        const triggerTime = getMarkerEventTriggerTime(markerTime, markerEvent, fadeDuration, playbackRate);
        if (triggerTime > currentTime + MARKER_TIME_EPSILON) {
            candidates.push({ markerTime, markerEvent, triggerTime, wakeAtTime: triggerTime });
        } else if (markerEvent.type === 'smoothJump' && markerTime > currentTime + 0.02) {
            candidates.push({ markerTime, markerEvent, triggerTime, wakeAtTime: currentTime });
        }
    }

    candidates.sort((left, right) => left.wakeAtTime - right.wakeAtTime);
    return candidates[0] || null;
}

function waitForMediaState(audio, eventName, isReady, timeout = 1500) {
    if (isReady()) return Promise.resolve(true);
    return new Promise(resolve => {
        let timeoutId;
        const finish = (ready) => {
            clearAccurateTimeout(timeoutId);
            audio.removeEventListener?.(eventName, handleReady);
            audio.removeEventListener?.('error', handleError);
            resolve(ready);
        };
        const handleReady = () => finish(true);
        const handleError = () => finish(false);
        audio.addEventListener?.(eventName, handleReady, { once: true });
        audio.addEventListener?.('error', handleError, { once: true });
        timeoutId = setAccurateTimeout(() => finish(isReady()), timeout);
    });
}

function buildDestinationMirrorNodes(audioContext, destinationState) {
    const keys = destinationState?.keys || [];
    const settings = destinationState?.settings || {};
    const extraNodes = [];
    const oscillators = [];
    let head = null;
    let tail = null;

    const appendStage = (input, output, stageNodes = [], stageOscillators = []) => {
        if (!head) {
            head = input;
            tail = output;
        } else {
            tail.connect(input);
            tail = output;
        }
        extraNodes.push(...stageNodes);
        oscillators.push(...stageOscillators);
    };

    for (const key of keys) {
        if (key === 'highpass' || key === 'lowpass') {
            if (typeof audioContext.createBiquadFilter !== 'function') continue;
            const opts = settings[key] || {};
            const defaultFreq = key === 'highpass' ? 1000 : 1200;
            const frequency = Number.isFinite(Number(opts.frequency)) ? Number(opts.frequency) : defaultFreq;
            const Q = Number.isFinite(Number(opts.Q)) ? Number(opts.Q) : 0.7;
            const filter1 = audioContext.createBiquadFilter();
            const filter2 = audioContext.createBiquadFilter();
            filter1.type = key;
            filter2.type = key;
            filter1.frequency.value = frequency;
            filter2.frequency.value = frequency;
            filter1.Q.value = Q;
            filter2.Q.value = Q;
            filter1.connect(filter2);
            appendStage(filter1, filter2, [filter1, filter2]);
        } else if (key === 'tremolo') {
            if (typeof audioContext.createOscillator !== 'function') continue;
            const opts = settings.tremolo || {};
            const gainNode = audioContext.createGain();
            const lfo = audioContext.createOscillator();
            const lfoGain = audioContext.createGain();
            lfo.frequency.value = Number.isFinite(Number(opts.frequency)) ? Number(opts.frequency) : 5;
            lfoGain.gain.value = Number.isFinite(Number(opts.depth)) ? Number(opts.depth) : 0.5;
            lfo.connect(lfoGain);
            lfoGain.connect(gainNode.gain);
            lfo.start();
            appendStage(gainNode, gainNode, [gainNode, lfo, lfoGain], [lfo]);
        } else if (key === 'reverb') {
            if (typeof audioContext.createConvolver !== 'function' || typeof audioContext.createDelay !== 'function') continue;
            const opts = settings.reverb || {};
            const chain = createReverbChain(audioContext, opts);
            const input = audioContext.createGain();
            const dry = audioContext.createGain();
            const output = audioContext.createGain();
            dry.gain.value = Number.isFinite(Number(opts.dry)) ? Number(opts.dry) : 0.78;
            input.connect(dry);
            dry.connect(output);
            input.connect(chain.input);
            chain.output.connect(output);
            appendStage(input, output, [input, dry, output, ...Object.values(chain.nodes)]);
        } else if (key === 'echo') {
            if (typeof audioContext.createDelay !== 'function') continue;
            const opts = settings.echo || {};
            const chain = createEchoChain(audioContext, opts);
            const input = audioContext.createGain();
            const dry = audioContext.createGain();
            const output = audioContext.createGain();
            dry.gain.value = Number.isFinite(Number(opts.dry)) ? Number(opts.dry) : 0.85;
            input.connect(dry);
            dry.connect(output);
            input.connect(chain.input);
            chain.output.connect(output);
            appendStage(input, output, [input, dry, output, ...Object.values(chain.nodes)]);
        }
    }

    return {
        head,
        tail,
        cleanup: () => {
            oscillators.forEach(osc => {
                try { osc.stop(); } catch { /* ignore */ }
            });
            extraNodes.forEach(node => {
                try { node.disconnect(); } catch { /* ignore */ }
            });
        }
    };
}

function buildEqualPowerCurves(peakGain, steps = 64) {
    const fadeOut = new Float32Array(steps);
    const fadeIn = new Float32Array(steps);
    for (let index = 0; index < steps; index++) {
        const ratio = index / (steps - 1);
        fadeOut[index] = peakGain * Math.cos(ratio * Math.PI / 2);
        fadeIn[index] = peakGain * Math.sin(ratio * Math.PI / 2);
    }
    return { fadeOut, fadeIn };
}

function createVirtualSecondaryEffects(destinationState) {
    const keys = [...(destinationState?.keys || [])];
    const settings = { ...(destinationState?.settings || {}) };
    return {
        getActiveEffectKeys: () => keys,
        getEffectSettings: () => settings
    };
}

export async function performSmoothSkip(audio, targetTime, progressBar, audioEffects, options = {}) {
    if (!audio || audio._smoothSkipActive) return;
    if (audio.paused) {
        clearStaleLoopRegionsForTarget(progressBar, targetTime);
        audio.currentTime = targetTime;
        return;
    }

    const configuredDuration = Number(options.duration ?? 2);
    const requestedDuration = Number.isFinite(configuredDuration)
        ? Math.max(0.04, configuredDuration)
        : 2;
    const completeAtSourceTime = Number(options.completeAtSourceTime);
    const hasCompletionDeadline = Number.isFinite(completeAtSourceTime);

    audio._smoothSkipActive = true;
    let aborted = false;
    let abortWake = null;
    const handleUserPause = () => {
        // Reaching the end of the track while fading out fires 'pause' with
        // audio.ended === true; that is not a user pause and handoff will
        // resume playback at the destination.
        if (audio.ended) return;
        aborted = true;
        abortWake?.();
    };
    audio.addEventListener?.('pause', handleUserPause);

    const waitInterruptible = (ms) => {
        if (aborted || ms <= 0) return Promise.resolve();
        return new Promise(resolve => {
            let timerId = null;
            const done = () => {
                if (timerId !== null) clearAccurateTimeout(timerId);
                timerId = null;
                if (abortWake === done) abortWake = null;
                resolve();
            };
            abortWake = done;
            timerId = setAccurateTimeout(done, ms);
        });
    };

    let audioContext = null;
    let mainAudioGainNode = null;
    let crossfadeGainNode = null;
    let bufferSource = null;
    let mirrorChain = null;
    let fallbackAudio = null;
    let fallbackEffects = null;
    let mainGainBeforeSkip = 1;
    let capturedMainGain = false;

    try {
        // If SmoothLoopEffect is currently mid-crossfade, stop it first so
        // mainAudioGainNode is restored to full track volume before we capture it.
        if (audioEffects?.isCrossfading?.()) {
            audioEffects.stopCrossfade?.();
        }

        const trackVolume = getTrackVolume(audio);
        initializeAudioContext(audio, trackVolume);
        await resumeAudioContextIfSuspended();

        const mainContext = getAudioContext(audio);
        audioContext = mainContext.audioContext;
        mainAudioGainNode = mainContext.sourceGainNode || mainContext.dryGainNode;
        if (!audioContext || !mainAudioGainNode) {
            throw new Error('O grafo de áudio do Salto suave não está disponível.');
        }

        const currentGain = mainAudioGainNode.gain.value;
        mainGainBeforeSkip = currentGain > 0.0001 || trackVolume <= 0.0001 ? currentGain : trackVolume;
        capturedMainGain = true;

        if (aborted) return;

        // Prefer decoded AudioBuffer + AudioBufferSourceNode for zero standby
        // silence, zero GStreamer preroll drops, and sample-accurate timing.
        const decodedBuffer = options.audioBuffer !== undefined
            ? options.audioBuffer
            : await loadDecodedAudioBuffer(audio.src);

        if (aborted) return;

        if (decodedBuffer && typeof audioContext.createBufferSource === 'function') {
            const safeTarget = Math.max(0, Math.min(targetTime, Math.max(0, decodedBuffer.duration - 0.05)));
            const destinationState = getSmoothSkipDestinationState(progressBar, safeTarget);
            const destRate = resolveDestinationPlaybackRate(destinationState, audio, audioEffects);
            const availableSeconds = (decodedBuffer.duration - safeTarget) / Math.max(0.01, destRate);
            if (availableSeconds < 0.12) {
                clearStaleLoopRegionsForTarget(progressBar, safeTarget);
                audio.currentTime = safeTarget;
                options.onDestinationSeeked?.();
                return;
            }

            const sourceRate = Math.max(0.01, Math.abs(audio.playbackRate) || 1);
            const secondsUntilDeadline = hasCompletionDeadline
                ? (completeAtSourceTime - audio.currentTime) / sourceRate
                : Number.POSITIVE_INFINITY;

            if (hasCompletionDeadline && secondsUntilDeadline <= 0.04) {
                clearStaleLoopRegionsForTarget(progressBar, safeTarget);
                audio.currentTime = safeTarget;
                options.onDestinationSeeked?.();
                return;
            }

            const duration = Math.min(
                requestedDuration,
                Math.max(0.04, availableSeconds - 0.05),
                Math.max(0.04, secondsUntilDeadline - 0.02)
            );

            bufferSource = audioContext.createBufferSource();
            bufferSource.buffer = decodedBuffer;
            bufferSource.playbackRate.value = destRate;

            crossfadeGainNode = audioContext.createGain();
            const fadeNow = audioContext.currentTime + 0.015;
            crossfadeGainNode.gain.setValueAtTime(0, audioContext.currentTime);
            bufferSource.connect(crossfadeGainNode);

            mirrorChain = buildDestinationMirrorNodes(audioContext, destinationState);
            if (mirrorChain.head && mirrorChain.tail) {
                crossfadeGainNode.connect(mirrorChain.head);
                mirrorChain.tail.connect(mainContext.mainGainNode);
            } else {
                crossfadeGainNode.connect(mainContext.mainGainNode);
            }

            const { fadeOut, fadeIn } = buildEqualPowerCurves(mainGainBeforeSkip, 64);
            bufferSource.start(fadeNow, safeTarget);

            mainAudioGainNode.gain.cancelScheduledValues(fadeNow);
            mainAudioGainNode.gain.setValueCurveAtTime(fadeOut, fadeNow, duration);
            crossfadeGainNode.gain.cancelScheduledValues(fadeNow);
            crossfadeGainNode.gain.setValueCurveAtTime(fadeIn, fadeNow, duration);

            const getLiveBufferPosition = () => {
                const elapsed = Math.max(0, audioContext.currentTime - fadeNow);
                return Math.min(decodedBuffer.duration - 0.02, safeTarget + elapsed * destRate);
            };

            options.onSecondaryStart?.({
                audio: {
                    src: audio.src,
                    get currentTime() { return getLiveBufferPosition(); },
                    paused: false,
                    playbackRate: destRate,
                    loop: false,
                    get volume() { return crossfadeGainNode?.gain?.value ?? mainGainBeforeSkip; }
                },
                audioEffects: createVirtualSecondaryEffects(destinationState),
                progressBar
            });

            await waitInterruptible((duration + 0.025) * 1000);
            if (aborted) return;

            // Keep bufferSource playing cleanly at full volume while the silent
            // main <audio> element seeks to match, resumes if it hit EOF during
            // the fade-out, and refills its MediaElementAudioSourceNode buffer.
            // Never toggle audio.muted here (WebKitGTK async mute race).
            clearStaleLoopRegionsForTarget(progressBar, getLiveBufferPosition());
            let predictedSeekDelay = 0.04;
            for (let attempt = 0; attempt < 2; attempt++) {
                if (aborted) return;
                const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
                const mediaDuration = Number.isFinite(audio.duration) ? audio.duration : decodedBuffer.duration;
                const seekTarget = Math.max(
                    0,
                    Math.min(mediaDuration - 0.02, getLiveBufferPosition() + predictedSeekDelay * destRate)
                );
                audio.currentTime = seekTarget;
                if (audio.ended) {
                    try {
                        await audio.play();
                    } catch {
                        // ignore play rejection during handoff
                    }
                }
                if (audio.seeking) {
                    await waitForMediaState(audio, 'seeked', () => !audio.seeking, 250);
                }
                if (aborted) return;

                const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                const elapsed = Math.max(0, (nowMs - startedAt) / 1000);
                const drift = getLiveBufferPosition() - audio.currentTime;
                if (Math.abs(drift) <= 0.03) break;
                predictedSeekDelay = Math.min(0.3, Math.max(0, elapsed + drift / destRate));
            }

            options.onDestinationSeeked?.();

            // Brief preroll so WebKitGTK/GStreamer refills the main audio sink
            // before we crossfade back from bufferSource.
            const prerollMs = Number.isFinite(Number(options.handoffPrerollMs))
                ? Math.max(0, Number(options.handoffPrerollMs))
                : 90;
            await waitInterruptible(prerollMs);
            if (aborted) return;

            const handoffDuration = 0.05;
            const now = audioContext.currentTime;
            const handoffNow = now + 0.01;
            const { fadeOut: handoffOut, fadeIn: handoffIn } = buildEqualPowerCurves(mainGainBeforeSkip, 32);

            mainAudioGainNode.gain.cancelScheduledValues(now);
            mainAudioGainNode.gain.setValueAtTime(0, now);
            mainAudioGainNode.gain.setValueCurveAtTime(handoffIn, handoffNow, handoffDuration);
            crossfadeGainNode.gain.cancelScheduledValues(now);
            crossfadeGainNode.gain.setValueAtTime(mainGainBeforeSkip, now);
            crossfadeGainNode.gain.setValueCurveAtTime(handoffOut, handoffNow, handoffDuration);
            await waitInterruptible((handoffDuration + 0.03) * 1000);
            return;
        }

        // Fallback for >30 MB files or environments without decodeAudioData:
        // attach MediaElementAudioSourceNode BEFORE seeking/playing so
        // WebKitGTK/GStreamer wires the sink without standby silence.
        fallbackAudio = new Audio(audio.src);
        fallbackAudio.preload = 'auto';
        fallbackAudio.playbackRate = audio.playbackRate;
        fallbackAudio.preservesPitch = audio.preservesPitch;
        if (audio.crossOrigin) fallbackAudio.crossOrigin = audio.crossOrigin;

        initializeAudioContext(fallbackAudio, trackVolume);
        const secondaryContext = getAudioContext(fallbackAudio);
        crossfadeGainNode = secondaryContext.sourceGainNode || secondaryContext.dryGainNode;
        if (!crossfadeGainNode) {
            throw new Error('O grafo de áudio reserva do Salto suave não está disponível.');
        }
        crossfadeGainNode.gain.cancelScheduledValues(audioContext.currentTime);
        crossfadeGainNode.gain.setValueAtTime(0, audioContext.currentTime);

        fallbackAudio.load();
        const metadataReady = await waitForMediaState(
            fallbackAudio,
            'loadedmetadata',
            () => fallbackAudio.readyState >= 1
        );
        if (aborted) return;
        if (!metadataReady || !Number.isFinite(fallbackAudio.duration)) {
            throw new Error('O Salto suave não conseguiu carregar o áudio de destino.');
        }

        const safeTarget = Math.max(0, Math.min(targetTime, fallbackAudio.duration - 0.01));
        const destinationState = getSmoothSkipDestinationState(progressBar, safeTarget);
        const destRate = resolveDestinationPlaybackRate(destinationState, audio, audioEffects);
        fallbackAudio.playbackRate = destRate;

        const availableSeconds = (fallbackAudio.duration - safeTarget) / Math.max(0.01, destRate);
        if (availableSeconds < 0.12) {
            clearStaleLoopRegionsForTarget(progressBar, safeTarget);
            audio.currentTime = safeTarget;
            options.onDestinationSeeked?.();
            return;
        }

        if (typeof options.setupFallbackEffects === 'function') {
            fallbackEffects = options.setupFallbackEffects(fallbackAudio, progressBar, destinationState);
        }

        fallbackAudio.currentTime = safeTarget;
        const seekReady = await waitForMediaState(fallbackAudio, 'seeked', () => !fallbackAudio.seeking, 3000);
        if (aborted) return;
        if (!seekReady) throw new Error('O Salto suave não conseguiu preparar a posição de destino.');

        const haveFutureData = typeof HTMLMediaElement !== 'undefined' ? HTMLMediaElement.HAVE_FUTURE_DATA : 3;
        await waitForMediaState(fallbackAudio, 'canplay', () => fallbackAudio.readyState >= haveFutureData, 5000);
        if (aborted) return;

        await fallbackAudio.play();
        if (aborted) return;

        options.onSecondaryStart?.({
            audio: fallbackAudio,
            audioEffects: fallbackEffects || createVirtualSecondaryEffects(destinationState),
            progressBar
        });

        const fadeNow = audioContext.currentTime + 0.02;
        const destinationSeconds = (fallbackAudio.duration - fallbackAudio.currentTime) / Math.max(0.01, destRate);
        const sourceRate = Math.max(0.01, Math.abs(audio.playbackRate) || 1);
        const secondsUntilDeadline = hasCompletionDeadline
            ? (completeAtSourceTime - audio.currentTime) / sourceRate
            : Number.POSITIVE_INFINITY;

        if (hasCompletionDeadline && secondsUntilDeadline <= 0.04) {
            clearStaleLoopRegionsForTarget(progressBar, safeTarget);
            audio.currentTime = safeTarget;
            options.onDestinationSeeked?.();
            return;
        }

        const duration = Math.min(
            requestedDuration,
            Math.max(0.04, destinationSeconds - 0.05),
            Math.max(0.04, secondsUntilDeadline - 0.02)
        );
        const { fadeOut, fadeIn } = buildEqualPowerCurves(mainGainBeforeSkip, 64);
        mainAudioGainNode.gain.cancelScheduledValues(fadeNow);
        mainAudioGainNode.gain.setValueCurveAtTime(fadeOut, fadeNow, duration);
        crossfadeGainNode.gain.cancelScheduledValues(fadeNow);
        crossfadeGainNode.gain.setValueCurveAtTime(fadeIn, fadeNow, duration);

        await waitInterruptible((duration + 0.03) * 1000);
        if (aborted) return;

        clearStaleLoopRegionsForTarget(progressBar, fallbackAudio.currentTime);
        let predictedSeekDelay = 0.04;
        for (let attempt = 0; attempt < 2; attempt++) {
            if (aborted) return;
            const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const mediaDuration = Number.isFinite(audio.duration) ? audio.duration : fallbackAudio.duration;
            const seekTarget = Math.max(
                0,
                Math.min(mediaDuration - 0.02, fallbackAudio.currentTime + predictedSeekDelay * destRate)
            );
            audio.currentTime = seekTarget;
            if (audio.ended) {
                try {
                    await audio.play();
                } catch {
                    // ignore play rejection during handoff
                }
            }
            if (audio.seeking) {
                await waitForMediaState(audio, 'seeked', () => !audio.seeking, 1200);
            }
            if (aborted) return;

            const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const elapsed = Math.max(0, (nowMs - startedAt) / 1000);
            const drift = fallbackAudio.currentTime - audio.currentTime;
            if (Math.abs(drift) <= 0.045) break;
            predictedSeekDelay = Math.min(0.3, Math.max(0, elapsed + drift / destRate));
        }

        options.onDestinationSeeked?.();
        await waitInterruptible(90);
        if (aborted) return;

        const handoffDuration = 0.06;
        const now = audioContext.currentTime;
        const handoffNow = now + 0.015;
        const { fadeOut: handoffOut, fadeIn: handoffIn } = buildEqualPowerCurves(mainGainBeforeSkip, 32);
        mainAudioGainNode.gain.cancelScheduledValues(now);
        mainAudioGainNode.gain.setValueAtTime(0, now);
        mainAudioGainNode.gain.setValueCurveAtTime(handoffIn, handoffNow, handoffDuration);
        crossfadeGainNode.gain.cancelScheduledValues(now);
        crossfadeGainNode.gain.setValueAtTime(mainGainBeforeSkip, now);
        crossfadeGainNode.gain.setValueCurveAtTime(handoffOut, handoffNow, handoffDuration);
        await waitInterruptible((handoffDuration + 0.04) * 1000);
    } catch (error) {
        console.error('Smooth Skip error:', error);
        if (!aborted && Number.isFinite(targetTime)) {
            clearStaleLoopRegionsForTarget(progressBar, targetTime);
            audio.currentTime = targetTime;
            options.onDestinationSeeked?.();
        }
    } finally {
        audio.removeEventListener?.('pause', handleUserPause);
        if (capturedMainGain && audioContext && mainAudioGainNode) {
            const now = audioContext.currentTime;
            mainAudioGainNode.gain.cancelScheduledValues(now);
            mainAudioGainNode.gain.setValueAtTime(mainGainBeforeSkip, now);
        }
        if (audioContext && crossfadeGainNode) {
            const now = audioContext.currentTime;
            crossfadeGainNode.gain.cancelScheduledValues(now);
            crossfadeGainNode.gain.setValueAtTime(0, now);
            try { crossfadeGainNode.disconnect(); } catch { /* ignore */ }
        }
        if (bufferSource) {
            try { bufferSource.stop(); } catch { /* ignore */ }
            try { bufferSource.disconnect(); } catch { /* ignore */ }
        }
        mirrorChain?.cleanup();
        if (fallbackAudio) {
            fallbackAudio.pause();
            fallbackAudio.removeAttribute?.('src');
            fallbackAudio.load?.();
            fallbackEffects?.cleanup?.();
            releaseAudioContext(fallbackAudio);
        }
        delete audio._smoothSkipActive;
        options.onSecondaryEnd?.();
    }
}
