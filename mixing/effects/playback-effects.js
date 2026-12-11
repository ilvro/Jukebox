import { initializeAudioContext, disconnectAudioContext, getAudioContext, getTrackVolume, decodeAudioDataSafe, setForwardSourceMuted } from '../audio-context.js';
import { AudioEffect } from './base-effect.js';
import { getRuntimeEffectRegion, getSelectedRegions, isTimeInSelectedRegions, getEffectivePlaybackTime } from '../selection-regions.js';
import { setAccurateInterval, clearAccurateInterval, setAccurateTimeout, clearAccurateTimeout } from '../../background-timer.js';

const MAX_SMOOTH_LOOP_BUFFER_BYTES = 30 * 1024 * 1024; // 30 MB cap (skip 1-hour files)
const MAX_SMOOTH_LOOP_BUFFER_CACHE = 6;
const smoothLoopBufferCache = new Map(); // src -> AudioBuffer
const smoothLoopBufferInFlight = new Map(); // src -> Promise<AudioBuffer|null>

export function getCachedDecodedAudioBuffer(src) {
    return src ? (smoothLoopBufferCache.get(src) || null) : null;
}

export function cacheDecodedAudioBuffer(src, buffer) {
    if (!src || !buffer) return;
    if (smoothLoopBufferCache.has(src)) {
        smoothLoopBufferCache.delete(src);
    }
    smoothLoopBufferCache.set(src, buffer);
    while (smoothLoopBufferCache.size > MAX_SMOOTH_LOOP_BUFFER_CACHE) {
        const oldestKey = smoothLoopBufferCache.keys().next().value;
        smoothLoopBufferCache.delete(oldestKey);
    }
}

export async function loadDecodedAudioBuffer(src) {
    if (!src || typeof fetch !== 'function') return null;
    if (smoothLoopBufferCache.has(src)) return smoothLoopBufferCache.get(src);
    if (smoothLoopBufferInFlight.has(src)) return smoothLoopBufferInFlight.get(src);

    const promise = (async () => {
        try {
            const response = await fetch(src);
            if (!response.ok) return null;
            const contentLength = Number(response.headers?.get?.('content-length'));
            if (Number.isFinite(contentLength) && contentLength > MAX_SMOOTH_LOOP_BUFFER_BYTES) {
                return null;
            }
            const arrayBuffer = await response.arrayBuffer();
            if (!arrayBuffer || arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > MAX_SMOOTH_LOOP_BUFFER_BYTES) {
                return null;
            }
            const decoded = await decodeAudioDataSafe(arrayBuffer);
            if (decoded && decoded.duration > 0) {
                cacheDecodedAudioBuffer(src, decoded);
                return decoded;
            }
            return null;
        } catch {
            return null;
        } finally {
            smoothLoopBufferInFlight.delete(src);
        }
    })();

    smoothLoopBufferInFlight.set(src, promise);
    return promise;
}

export class LoopEffect extends AudioEffect {
    constructor() {
        super('Loop');
    }

    setupNodes(audioContext, sourceNode, dryGainNode, wetGainNode, mainGainNode) {
        // no nodes needed
    }

    setupTimeUpdate(audio, audioContext, progressBar, dryGainNode, wetGainNode) {
        const handleTimeUpdate = () => {
            if (audio._smoothSkipActive || Number.isFinite(progressBar?._reversePlaybackTime)) return;
            const region = getRuntimeEffectRegion(progressBar, 'loop');
            if (this.active && region) {
                const precision = 0.01;
                if (audio.currentTime >= region.end - precision) {
                    audio.currentTime = region.start;
                }
            }
        };
    
        audio.addEventListener('timeupdate', handleTimeUpdate);
        const monitorIntervalId = setAccurateInterval(handleTimeUpdate, 25);
        this.cleanup = () => {
            clearAccurateInterval(monitorIntervalId);
            audio.removeEventListener('timeupdate', handleTimeUpdate);
        };
    }
}

export const DEFAULT_SMOOTH_LOOP_CROSSFADE = 2;
export const MIN_SMOOTH_LOOP_CROSSFADE = 0.05;
export const MAX_SMOOTH_LOOP_CROSSFADE = 6;

export function clampSmoothLoopCrossfade(value, fallback = DEFAULT_SMOOTH_LOOP_CROSSFADE) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.round(Math.max(MIN_SMOOTH_LOOP_CROSSFADE, Math.min(MAX_SMOOTH_LOOP_CROSSFADE, parsed)) * 100) / 100;
}

export class SmoothLoopEffect extends AudioEffect {
    constructor(crossfadeDuration = DEFAULT_SMOOTH_LOOP_CROSSFADE) {
        super('Smooth loop');
        this.crossfading = false;
        this.crossfadeAudio = null;
        this.crossfadeSource = null;
        this.crossfadeBufferSource = null;
        this.crossfadeGain = null;
        this.audioBuffer = null;
        this.bufferStartedAt = 0;
        this.bufferStartOffset = 0;
        this.bufferPlaybackRate = 1;
        this.CROSSFADE_DURATION = clampSmoothLoopCrossfade(crossfadeDuration);
        this.crossfadeDuration = this.CROSSFADE_DURATION;
        this.monitorIntervalId = null;
        this.transitionTimeoutId = null;
        this.previousNativeLoop = false;
    }

    setCrossfadeDuration(seconds) {
        this.crossfadeDuration = clampSmoothLoopCrossfade(seconds, this.crossfadeDuration);
        this.CROSSFADE_DURATION = this.crossfadeDuration;
        return this.crossfadeDuration;
    }

    getSettings() {
        return { crossfadeDuration: this.crossfadeDuration };
    }

    applySettings(settings = {}) {
        if (settings && settings.crossfadeDuration !== undefined) {
            this.setCrossfadeDuration(settings.crossfadeDuration);
        }
        return this.getSettings();
    }

    setupNodes(audioContext, sourceNode, dryGainNode, wetGainNode, mainGainNode) {
        this.audioContextData = { audioContext, sourceNode, dryGainNode, wetGainNode, mainGainNode };
    }

    getPlaybackRate() {
        const rate = Number(this.audio?.playbackRate);
        return Number.isFinite(rate) && rate > 0 ? Math.max(0.1, rate) : 1;
    }

    setupTimeUpdate(audio, audioContext, progressBar, dryGainNode, wetGainNode) {
        this.audio = audio;
        this.progressBar = progressBar;
        this.audioContextData.sourceGainNode = getAudioContext(audio).sourceGainNode;
        this.previousNativeLoop = audio.loop;
        this.audioBuffer = null;

        // Decode into an AudioBuffer for sample-accurate, zero-silence crossfading.
        // Falls back to a secondary <audio> element only if decoding is unavailable
        // or the file exceeds the size cap.
        const currentSrc = audio.src;
        if (currentSrc) {
            loadDecodedAudioBuffer(currentSrc).then(buffer => {
                if (this.active && this.audio?.src === currentSrc && buffer) {
                    this.audioBuffer = buffer;
                }
            });
        }
        this.prepareCrossfadeAudio();

        const MONITOR_INTERVAL_MS = 25;
        const monitorLoop = () => {
            if (!this.active || audio._smoothSkipActive || Number.isFinite(progressBar?._reversePlaybackTime)) return;

            const region = getRuntimeEffectRegion(progressBar, 'smoothLoop') || this.currentRegion;
            const start = region?.start;
            const end = region?.end;
            if (start !== undefined && end !== undefined && end > start) {
                this.currentRegion = region;
                this.updateNativeLoopSafety(start, end);

                const rate = this.getPlaybackRate();
                const regionDurationWall = (end - start) / rate;
                const crossfadeDuration = Math.min(
                    this.crossfadeDuration,
                    Math.max(MIN_SMOOTH_LOOP_CROSSFADE, regionDurationWall * 0.4)
                );
                const mediaTimeUntilEnd = end - audio.currentTime;
                const wallTimeUntilEnd = mediaTimeUntilEnd / rate;

                if (!this.crossfading && !audio.paused && wallTimeUntilEnd <= crossfadeDuration && wallTimeUntilEnd > 0) {
                    this.startCrossfade(crossfadeDuration);
                } else if (!this.crossfading && audio.currentTime >= end) {
                    // Last-resort protection for a delayed check (e.g. after
                    // the interval got throttled while backgrounded).
                    audio.currentTime = start;
                }
            }
        };
        monitorLoop();
        this.monitorIntervalId = setAccurateInterval(monitorLoop, MONITOR_INTERVAL_MS);

        const handlePause = () => {
            if (this.crossfading) {
                this.stopCrossfade();
                this.prepareCrossfadeAudio();
            }
        };
        audio.addEventListener('pause', handlePause);

        this.cleanup = () => {
            audio.removeEventListener('pause', handlePause);
            if (this.monitorIntervalId !== null) {
                clearAccurateInterval(this.monitorIntervalId);
                this.monitorIntervalId = null;
            }
            audio.loop = this.previousNativeLoop;
            this.stopCrossfade();
        };
    }

    updateNativeLoopSafety(start, end) {
        const duration = this.audio.duration;
        const coversAlmostEntireSong = Number.isFinite(duration) &&
            start <= 0.05 && end >= duration - 0.5;
        this.audio.loop = coversAlmostEntireSong || this.previousNativeLoop;
    }

    prepareCrossfadeAudio() {
        if (this.audioBuffer || this.crossfadeAudio || !this.audio?.src) return;
        const standbyAudio = new Audio(this.audio.src);
        standbyAudio.preload = 'auto';
        if (this.audio.crossOrigin) standbyAudio.crossOrigin = this.audio.crossOrigin;
        standbyAudio.load();
        this.crossfadeAudio = standbyAudio;
    }

    connectCrossfadeGain(gainNode) {
        const { dryGainNode, wetGainNode, mainGainNode } = this.audioContextData;
        // Route through the track's dry/wet graph so active effects (reverb,
        // echo, filters, tremolo, etc.) continue processing seamlessly during
        // the crossfade instead of going dry.
        if (dryGainNode && wetGainNode) {
            gainNode.connect(dryGainNode);
            gainNode.connect(wetGainNode);
        } else {
            gainNode.connect(mainGainNode);
        }
    }

    scheduleEqualPowerCurves(mainAudioGainNode, crossfadeGain, now, duration, targetGain) {
        const curveSteps = 64;
        const fadeOutCurve = new Float32Array(curveSteps);
        const fadeInCurve = new Float32Array(curveSteps);
        for (let index = 0; index < curveSteps; index++) {
            const ratio = index / (curveSteps - 1);
            fadeOutCurve[index] = targetGain * Math.cos(ratio * Math.PI / 2);
            fadeInCurve[index] = targetGain * Math.sin(ratio * Math.PI / 2);
        }
        mainAudioGainNode.gain.cancelScheduledValues(now);
        mainAudioGainNode.gain.setValueCurveAtTime(fadeOutCurve, now, duration);
        crossfadeGain.gain.cancelScheduledValues(now);
        crossfadeGain.gain.setValueCurveAtTime(fadeInCurve, now, duration);
    }

    async startCrossfade(requestedDuration) {
        if (this.crossfading || !this.active || !this.audioContextData) return;

        const { audioContext, dryGainNode, sourceGainNode } = this.audioContextData;
        const mainAudioGainNode = sourceGainNode || dryGainNode;
        const audio = this.audio;
        const progressBar = this.progressBar;

        const activeRegion = getRuntimeEffectRegion(progressBar, 'smoothLoop') || this.currentRegion;
        if (!activeRegion || audio.paused) return;
        this.currentRegion = activeRegion;

        // Prefer sample-accurate AudioBufferSourceNode crossfade: zero start-of-track
        // buffering silence, zero GStreamer MediaElement preroll drop.
        if (this.audioBuffer && typeof audioContext.createBufferSource === 'function') {
            this.startBufferCrossfade(requestedDuration, activeRegion, mainAudioGainNode, audioContext);
            return;
        }

        await this.startMediaElementCrossfade(requestedDuration, mainAudioGainNode, audioContext);
    }

    startBufferCrossfade(requestedDuration, activeRegion, mainAudioGainNode, audioContext) {
        const audio = this.audio;
        const rate = this.getPlaybackRate();
        const remaining = (activeRegion.end - audio.currentTime) / rate;
        if (remaining <= 0.03) {
            audio.currentTime = activeRegion.start;
            return;
        }
        const duration = Math.min(requestedDuration, remaining);
        const startOffset = Math.max(0, Math.min(activeRegion.start, Math.max(0, this.audioBuffer.duration - 0.05)));

        this.crossfading = true;
        const now = audioContext.currentTime;
        const bufferSource = audioContext.createBufferSource();
        bufferSource.buffer = this.audioBuffer;
        bufferSource.playbackRate.value = rate;

        const gainNode = audioContext.createGain();
        gainNode.gain.setValueAtTime(0, now);
        bufferSource.connect(gainNode);
        this.connectCrossfadeGain(gainNode);

        this.crossfadeBufferSource = bufferSource;
        this.crossfadeGain = gainNode;
        this.bufferStartedAt = now;
        this.bufferStartOffset = startOffset;
        this.bufferPlaybackRate = rate;

        this.mainGainBeforeCrossfade = mainAudioGainNode.gain.value;
        bufferSource.start(now, startOffset);
        this.scheduleEqualPowerCurves(mainAudioGainNode, gainNode, now, duration, this.mainGainBeforeCrossfade);

        this.transitionTimeoutId = setAccurateTimeout(() => {
            if (!this.active) return;
            this.finishBufferCrossfade(mainAudioGainNode, audioContext);
        }, duration * 1000);
    }

    getCurrentBufferPosition(audioContext) {
        const elapsed = Math.max(0, audioContext.currentTime - this.bufferStartedAt);
        return this.bufferStartOffset + elapsed * this.bufferPlaybackRate;
    }

    async finishBufferCrossfade(mainAudioGainNode, audioContext) {
        if (!this.active || !this.crossfadeBufferSource || !this.crossfadeGain || (this.audio.paused && !this.audio.ended)) {
            this.stopCrossfadeLogic();
            return;
        }

        const activeRegion = getRuntimeEffectRegion(this.progressBar, 'smoothLoop') || this.currentRegion;
        if (!activeRegion) {
            this.stopCrossfadeLogic();
            return;
        }
        this.currentRegion = activeRegion;

        // While the AudioBufferSourceNode keeps playing cleanly at full volume,
        // seek the silent main <audio> element and let its media pipeline refill
        // before handing back, avoiding any post-seek silence gap.
        const rate = this.getPlaybackRate();
        let predictedSeekDelay = 0.05;
        for (let attempt = 0; attempt < 2; attempt++) {
            if (!this.active || !this.crossfadeBufferSource || (this.audio.paused && !this.audio.ended)) {
                this.stopCrossfadeLogic();
                return;
            }
            const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const bufferPos = this.getCurrentBufferPosition(audioContext);
            const targetTime = Math.max(
                activeRegion.start,
                Math.min(activeRegion.end - 0.05, bufferPos + predictedSeekDelay * rate)
            );
            this.audio.currentTime = targetTime;
            if (this.audio.ended) {
                try {
                    await this.audio.play();
                } catch {
                    // ignore play rejection during handoff
                }
            }

            if (this.audio.seeking) {
                await Promise.race([
                    new Promise(resolve => this.audio.addEventListener('seeked', resolve, { once: true })),
                    new Promise(resolve => setAccurateTimeout(resolve, 180))
                ]);
            }
            if (!this.active || !this.crossfadeBufferSource || this.audio.paused) {
                this.stopCrossfadeLogic();
                return;
            }

            const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const elapsed = Math.max(0, (nowMs - startedAt) / 1000);
            const actualBufferPos = this.getCurrentBufferPosition(audioContext);
            const drift = actualBufferPos - this.audio.currentTime;
            if (Math.abs(drift) <= 0.03) break;
            predictedSeekDelay = Math.min(0.3, Math.max(0, elapsed + drift / rate));
        }

        // Brief preroll while bufferSource still plays uninterrupted so the
        // main MediaElementAudioSourceNode has refilled after seeking.
        await new Promise(resolve => setAccurateTimeout(resolve, 90));
        if (!this.active || !this.crossfadeGain || this.audio.paused) {
            this.stopCrossfadeLogic();
            return;
        }

        const handoffDuration = 0.05;
        const now = audioContext.currentTime;
        const targetGain = this.mainGainBeforeCrossfade ?? 1;
        const curveSteps = 32;
        const mainIn = new Float32Array(curveSteps);
        const bufOut = new Float32Array(curveSteps);
        for (let i = 0; i < curveSteps; i++) {
            const ratio = i / (curveSteps - 1);
            mainIn[i] = targetGain * Math.sin(ratio * Math.PI / 2);
            bufOut[i] = targetGain * Math.cos(ratio * Math.PI / 2);
        }
        mainAudioGainNode.gain.cancelScheduledValues(now);
        mainAudioGainNode.gain.setValueCurveAtTime(mainIn, now, handoffDuration);
        this.crossfadeGain.gain.cancelScheduledValues(now);
        this.crossfadeGain.gain.setValueCurveAtTime(bufOut, now, handoffDuration);

        this.transitionTimeoutId = setAccurateTimeout(() => {
            this.stopCrossfadeLogic();
        }, handoffDuration * 1000 + 20);
    }

    async startMediaElementCrossfade(requestedDuration, mainAudioGainNode, audioContext) {
        const audio = this.audio;
        const progressBar = this.progressBar;

        this.crossfading = true;
        this.prepareCrossfadeAudio();

        const secondaryAudio = this.crossfadeAudio;
        if (!secondaryAudio) {
            this.crossfading = false;
            return;
        }

        const haveMetadata = typeof HTMLMediaElement !== 'undefined' ? HTMLMediaElement.HAVE_METADATA : 1;
        if (secondaryAudio.readyState < haveMetadata) {
            await Promise.race([
                new Promise(resolve => secondaryAudio.addEventListener('loadedmetadata', resolve, { once: true })),
                new Promise(resolve => setAccurateTimeout(resolve, 500))
            ]);
        }
        if (!this.active || audio.paused) {
            this.stopCrossfadeLogic();
            return;
        }

        // Attach MediaElementAudioSourceNode BEFORE seeking/playing so
        // WebKitGTK/GStreamer wires the audio sink cleanly without silent output.
        secondaryAudio.playbackRate = audio.playbackRate;
        secondaryAudio.preservesPitch = audio.preservesPitch;
        secondaryAudio.volume = 1;

        this.crossfadeSource = audioContext.createMediaElementSource(secondaryAudio);
        this.crossfadeGain = audioContext.createGain();
        this.crossfadeGain.gain.setValueAtTime(0, audioContext.currentTime);
        this.crossfadeSource.connect(this.crossfadeGain);
        this.connectCrossfadeGain(this.crossfadeGain);

        try {
            const region = getRuntimeEffectRegion(progressBar, 'smoothLoop') || this.currentRegion;
            if (!region) throw new Error('A região do Repetir suave não está mais disponível');
            this.currentRegion = region;
            secondaryAudio.currentTime = region.start;
            if (secondaryAudio.seeking) {
                await Promise.race([
                    new Promise(resolve => secondaryAudio.addEventListener('seeked', resolve, { once: true })),
                    new Promise(resolve => setAccurateTimeout(resolve, 150))
                ]);
            }
        } catch (error) {
            console.error('Could not seek smooth-loop standby audio:', error);
            const region = getRuntimeEffectRegion(progressBar, 'smoothLoop') || this.currentRegion;
            if (region) audio.currentTime = region.start;
            this.stopCrossfadeLogic();
            this.prepareCrossfadeAudio();
            return;
        }

        if (!this.active || audio.paused) {
            this.stopCrossfadeLogic();
            return;
        }

        try {
            await secondaryAudio.play();
        } catch (error) {
            console.error('crossfade error:', error);
            this.stopCrossfadeLogic();
            return;
        }

        if (!this.active || audio.paused) {
            this.stopCrossfadeLogic();
            return;
        }

        const now = audioContext.currentTime;
        const activeRegion = getRuntimeEffectRegion(progressBar, 'smoothLoop') || this.currentRegion;
        if (!activeRegion) {
            this.stopCrossfadeLogic();
            return;
        }
        this.currentRegion = activeRegion;
        const rate = this.getPlaybackRate();
        const remaining = (activeRegion.end - audio.currentTime) / rate;
        if (remaining <= 0.03) {
            audio.currentTime = activeRegion.start;
            this.stopCrossfadeLogic();
            this.prepareCrossfadeAudio();
            return;
        }
        if (remaining > requestedDuration + 0.15) {
            this.stopCrossfadeLogic();
            this.prepareCrossfadeAudio();
            return;
        }
        const duration = Math.min(requestedDuration, remaining);
        this.mainGainBeforeCrossfade = mainAudioGainNode.gain.value;
        this.scheduleEqualPowerCurves(mainAudioGainNode, this.crossfadeGain, now, duration, this.mainGainBeforeCrossfade);

        this.transitionTimeoutId = setAccurateTimeout(() => {
            if (!this.active) return;
            this.finishCrossfade(duration, mainAudioGainNode, audioContext);
        }, duration * 1000);
    }

    async alignMainAudioForHandoff(activeRegion) {
        const secondaryAudio = this.crossfadeAudio;
        if (!secondaryAudio || !this.audio) return false;
        const rate = this.getPlaybackRate();
        let predictedSeekDelay = 0;

        for (let attempt = 0; attempt < 2; attempt++) {
            if (!this.active || !this.crossfadeAudio || this.audio.paused) return false;
            const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const baseTime = secondaryAudio.currentTime || activeRegion.start;
            const targetTime = Math.max(
                activeRegion.start,
                Math.min(activeRegion.end - 0.01, baseTime + predictedSeekDelay * rate)
            );
            this.audio.currentTime = targetTime;

            if (this.audio.seeking) {
                await Promise.race([
                    new Promise(resolve => this.audio.addEventListener('seeked', resolve, { once: true })),
                    new Promise(resolve => setAccurateTimeout(resolve, 140))
                ]);
            }
            if (!this.active || !this.crossfadeAudio || this.audio.paused) return false;

            const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const elapsed = Math.max(0, (nowMs - startedAt) / 1000);
            const drift = secondaryAudio.currentTime - this.audio.currentTime;
            if (Math.abs(drift) <= 0.025) return true;
            predictedSeekDelay = Math.min(0.25, Math.max(0, elapsed + drift / rate));
        }

        return Math.abs((secondaryAudio.currentTime || 0) - this.audio.currentTime) <= 0.08;
    }

    async finishCrossfade(duration, mainAudioGainNode, audioContext) {
        if (!this.active || !this.crossfadeAudio || !this.crossfadeGain || this.audio.paused) {
            this.stopCrossfadeLogic();
            return;
        }

        const activeRegion = getRuntimeEffectRegion(this.progressBar, 'smoothLoop') || this.currentRegion;
        if (!activeRegion) {
            this.stopCrossfadeLogic();
            return;
        }
        this.currentRegion = activeRegion;

        await this.alignMainAudioForHandoff(activeRegion);
        if (!this.active || !this.crossfadeGain || this.audio.paused) {
            this.stopCrossfadeLogic();
            return;
        }

        const handoffDuration = 0.04;
        const now = audioContext.currentTime;
        mainAudioGainNode.gain.cancelScheduledValues(now);
        mainAudioGainNode.gain.setValueAtTime(0, now);
        mainAudioGainNode.gain.linearRampToValueAtTime(this.mainGainBeforeCrossfade ?? 1, now + handoffDuration);
        this.crossfadeGain.gain.cancelScheduledValues(now);
        this.crossfadeGain.gain.setValueAtTime(this.crossfadeGain.gain.value, now);
        this.crossfadeGain.gain.linearRampToValueAtTime(0, now + handoffDuration);

        this.transitionTimeoutId = setAccurateTimeout(() => {
            this.stopCrossfadeLogic();
            this.prepareCrossfadeAudio();
        }, handoffDuration * 1000 + 15);
    }

    stopCrossfadeLogic() {
        if (this.crossfadeGain) {
            const ctx = this.audioContextData?.audioContext;
            if (ctx && typeof this.crossfadeGain.gain?.setValueAtTime === 'function') {
                this.crossfadeGain.gain.cancelScheduledValues?.(ctx.currentTime);
                this.crossfadeGain.gain.setValueAtTime(0, ctx.currentTime);
            } else if (this.crossfadeGain.gain) {
                this.crossfadeGain.gain.value = 0;
            }
            this.crossfadeGain.disconnect();
            this.crossfadeGain = null;
        }
        if (this.crossfadeBufferSource) {
            try {
                this.crossfadeBufferSource.stop();
            } catch {
                // already stopped
            }
            try {
                this.crossfadeBufferSource.disconnect();
            } catch {
                // already disconnected
            }
            this.crossfadeBufferSource = null;
        }
        if (this.crossfadeAudio) {
            this.crossfadeAudio.muted = true;
            this.crossfadeAudio.pause();
            this.crossfadeAudio.removeAttribute('src');
            this.crossfadeAudio.load();
            this.crossfadeAudio = null;
        }
        if (this.crossfadeSource) {
            this.crossfadeSource.disconnect();
            this.crossfadeSource = null;
        }
        this.crossfading = false;
    }

    stopCrossfade() {
        if (this.transitionTimeoutId) {
            clearAccurateTimeout(this.transitionTimeoutId);
            this.transitionTimeoutId = null;
        }
        
        if (this.crossfading && this.mainGainBeforeCrossfade !== undefined && this.audioContextData?.dryGainNode) {
            const { sourceGainNode, dryGainNode, audioContext } = this.audioContextData;
            const mainAudioGainNode = sourceGainNode || dryGainNode;
            mainAudioGainNode.gain.cancelScheduledValues(audioContext.currentTime);
            mainAudioGainNode.gain.setValueAtTime(this.mainGainBeforeCrossfade, audioContext.currentTime);
        }
        this.mainGainBeforeCrossfade = undefined;

        this.stopCrossfadeLogic();
    }

    deactivate() {
        this.stopCrossfade();
        super.deactivate();
    }
}

const REVERSE_EDGE_FADE_SECONDS = 0.006;
const REVERSE_START_RAMP_SECONDS = 0.008;
const REVERSE_MONITOR_INTERVAL_MS = 25;

export class ReverseEffect extends AudioEffect {
    constructor() {
        super('Reverse');
        this.audioBuffer = null;
        this.audioBufferSrc = null;
        this.bufferSourceNode = null;
        this.reverseGainNode = null;
        this.sourceGainNode = null;
        this.isReversePlaying = false;
        this.activeRegionStart = null;
        this.activeRegionEnd = null;
        this.cachedReversed = null;
        this.bufferOffset = 0;
        this.reversedBufferDuration = 0;
        this.lastUpdateTime = 0;
        this.monitorIntervalId = null;
        this.previousNativeLoop = false;
        this.isInternalSyncSeek = false;
        this.usingSourceGainRouting = false;
    }

    setupNodes(audioContext, sourceNode, dryGainNode, wetGainNode, mainGainNode) {
        this.audioContext = audioContext;
        this.dryGainNode = dryGainNode;
        this.wetGainNode = wetGainNode;
        this.mainGainNode = mainGainNode;
        this.reverseGainNode = audioContext.createGain();
        this.reverseGainNode.gain.value = 0;
    }

    setupTimeUpdate(audio, audioContext, progressBar, dryGainNode, wetGainNode) {
        this.audio = audio;
        this.audioContext = audioContext;
        this.progressBar = progressBar;
        this.dryGainNode = dryGainNode;
        this.wetGainNode = wetGainNode;
        this.sourceGainNode = getAudioContext(audio).sourceGainNode || null;
        this.previousNativeLoop = Boolean(audio.loop);

        const currentSrc = audio.src;
        if (currentSrc && this.audioBufferSrc !== currentSrc) {
            const cached = getCachedDecodedAudioBuffer(currentSrc);
            if (cached) {
                this.audioBuffer = cached;
                this.audioBufferSrc = currentSrc;
                this.cachedReversed = null;
            } else {
                this.audioBuffer = null;
                this.audioBufferSrc = null;
                this.cachedReversed = null;
                loadDecodedAudioBuffer(currentSrc).then(buffer => {
                    if (this.active && this.audio?.src === currentSrc && buffer) {
                        this.audioBuffer = buffer;
                        this.audioBufferSrc = currentSrc;
                        this.tickMonitor();
                    }
                });
            }
        }

        const handleTimeUpdate = () => this.tickMonitor();

        const handleSeeking = () => {
            if (this.isInternalSyncSeek || !this.active) return;
            const currentTime = audio.currentTime;
            const region = getRuntimeEffectRegion(progressBar, 'reverse');
            if (region && currentTime >= region.start && currentTime <= region.end) {
                if (this.isReversePlaying) {
                    this.stopReversePlayback({ syncAudioTime: false });
                }
                if (!audio.paused && this.audioBuffer) {
                    this.startReversePlayback({ position: currentTime, isExplicitSeek: true });
                }
            } else if (this.isReversePlaying) {
                this.stopReversePlayback({ syncAudioTime: false });
            }
        };

        const handlePause = () => {
            if (this.isReversePlaying) {
                this.stopReversePlayback({ syncAudioTime: true });
            }
        };

        const handlePlay = () => {
            this.tickMonitor();
        };

        const handleVolumeChange = () => {
            if (!this.usingSourceGainRouting && this.reverseGainNode && this.isReversePlaying) {
                this.reverseGainNode.gain.value = getTrackVolume(audio);
            }
        };

        audio.addEventListener('timeupdate', handleTimeUpdate);
        audio.addEventListener('seeking', handleSeeking);
        audio.addEventListener('pause', handlePause);
        audio.addEventListener('play', handlePlay);
        audio.addEventListener('volumechange', handleVolumeChange);

        this.monitorIntervalId = setAccurateInterval(() => this.tickMonitor(), REVERSE_MONITOR_INTERVAL_MS);
        this.tickMonitor();

        this.cleanup = () => {
            if (this.monitorIntervalId !== null) {
                clearAccurateInterval(this.monitorIntervalId);
                this.monitorIntervalId = null;
            }
            audio.removeEventListener('timeupdate', handleTimeUpdate);
            audio.removeEventListener('seeking', handleSeeking);
            audio.removeEventListener('pause', handlePause);
            audio.removeEventListener('play', handlePlay);
            audio.removeEventListener('volumechange', handleVolumeChange);
            this.stopReversePlayback({ syncAudioTime: true });
            audio.loop = this.previousNativeLoop;
        };
    }

    computeMediaTime() {
        if (!Number.isFinite(this.activeRegionStart) || !Number.isFinite(this.activeRegionEnd)) {
            return this.audio?.currentTime ?? 0;
        }
        const regionDuration = this.activeRegionEnd - this.activeRegionStart;
        if (!(regionDuration > 0) || !(this.reversedBufferDuration > 0)) {
            return this.activeRegionStart;
        }
        const normalizedOffset = ((this.bufferOffset % this.reversedBufferDuration) + this.reversedBufferDuration) % this.reversedBufferDuration;
        const scaledOffset = (normalizedOffset / this.reversedBufferDuration) * regionDuration;
        return Math.max(this.activeRegionStart, Math.min(this.activeRegionEnd, this.activeRegionEnd - scaledOffset));
    }

    tickMonitor() {
        if (!this.active || !this.audio || !this.progressBar) return;
        if (this.audio._smoothSkipActive) {
            if (this.isReversePlaying) this.stopReversePlayback({ syncAudioTime: false });
            return;
        }
        if (this.audio.paused) {
            if (this.isReversePlaying) this.stopReversePlayback({ syncAudioTime: true });
            return;
        }

        const region = getRuntimeEffectRegion(this.progressBar, 'reverse');
        if (!region || !(region.end > region.start)) {
            if (this.isReversePlaying) this.stopReversePlayback({ syncAudioTime: true });
            return;
        }

        if (!this.isReversePlaying) {
            if (!this.audioBuffer) return;
            const currentTime = this.audio.currentTime;
            if (currentTime >= region.start && currentTime <= region.end) {
                this.startReversePlayback({ position: currentTime, isExplicitSeek: false });
            }
            return;
        }

        const now = this.audioContext.currentTime;
        const elapsed = Math.max(0, now - this.lastUpdateTime);
        this.lastUpdateTime = now;

        const targetRate = this.getReverseSpeedFactor();
        const activeRate = this.bufferSourceNode?.playbackRate?.value || targetRate;
        if (this.bufferSourceNode && Math.abs(activeRate - targetRate) > 0.001) {
            this.bufferSourceNode.playbackRate.value = targetRate;
        }

        if (this.reversedBufferDuration > 0) {
            this.bufferOffset = (this.bufferOffset + elapsed * activeRate) % this.reversedBufferDuration;
        }

        const currentMediaTime = this.computeMediaTime();

        // If the user resized or moved the region while reverse is playing,
        // rebuild the reversed buffer seamlessly around the current playhead.
        if (
            Math.abs(region.start - this.activeRegionStart) > 0.01 ||
            Math.abs(region.end - this.activeRegionEnd) > 0.01
        ) {
            const clampedNextPos = Math.max(region.start, Math.min(region.end, currentMediaTime));
            this.stopReversePlayback({ syncAudioTime: false });
            this.startReversePlayback({ position: clampedNextPos, isExplicitSeek: true });
            return;
        }

        this.progressBar._reversePlaybackTime = currentMediaTime;
        this.progressBar.value = currentMediaTime;
        this.progressBar._onReverseTick?.(currentMediaTime);
    }

    startReversePlayback({ position = null, isExplicitSeek = false } = {}) {
        if (!this.active || !this.audioBuffer || this.isReversePlaying || !this.audio || this.audio.paused) return;

        const region = getRuntimeEffectRegion(this.progressBar, 'reverse');
        if (!region || !(region.end > region.start)) return;

        const reversedBuffer = this.getOrCreateReversedBuffer(region.start, region.end);
        if (!reversedBuffer || !(reversedBuffer.duration > 0)) return;

        const regionDuration = region.end - region.start;
        const rawPosition = Number.isFinite(position) ? position : this.audio.currentTime;
        const clampedPosition = Math.max(region.start, Math.min(region.end, rawPosition));
        const relativePosition = (clampedPosition - region.start) / regionDuration;

        // Entering naturally from the start edge of the region starts cleanly
        // at region.end (playing the full region backwards) instead of playing
        // a tiny ~20ms sliver at the very end of the reversed buffer.
        let startOffset = 0;
        if ((isExplicitSeek || relativePosition >= 0.08) && (clampedPosition - region.start) >= 0.02) {
            const reversedRatio = (region.end - clampedPosition) / regionDuration;
            startOffset = Math.max(0, Math.min(reversedBuffer.duration - 0.005, reversedRatio * reversedBuffer.duration));
        }

        // Prevent the silent background <audio> element from firing 'ended'
        // while the reversed region loops near the end of the track.
        this.audio.loop = true;

        // Route the reversed AudioBufferSourceNode through the track's own
        // sourceGainNode (which feeds dryGainNode + wetGainNode), so track
        // volume, fades, and every active effect (reverb, echo, filters,
        // tremolo, nightcore, hell) apply live without mirroring or touching
        // HTMLMediaElement.muted.
        const sourceGainNode = this.sourceGainNode || getAudioContext(this.audio).sourceGainNode || null;
        this.sourceGainNode = sourceGainNode;
        const now = this.audioContext.currentTime;
        let targetGain = 1.0;

        try {
            this.reverseGainNode.disconnect();
        } catch {
            // not connected yet
        }

        if (sourceGainNode) {
            setForwardSourceMuted(this.audio, true);
            this.reverseGainNode.connect(sourceGainNode);
            this.usingSourceGainRouting = true;
            targetGain = 1.0;
        } else {
            this.audio.muted = true;
            if (this.dryGainNode && this.wetGainNode) {
                this.reverseGainNode.connect(this.dryGainNode);
                this.reverseGainNode.connect(this.wetGainNode);
            } else if (this.mainGainNode) {
                this.reverseGainNode.connect(this.mainGainNode);
            }
            this.usingSourceGainRouting = false;
            targetGain = getTrackVolume(this.audio);
        }

        const bufferSource = this.audioContext.createBufferSource();
        bufferSource.buffer = reversedBuffer;
        bufferSource.loop = true;
        bufferSource.loopStart = 0;
        bufferSource.loopEnd = reversedBuffer.duration;
        bufferSource.playbackRate.value = this.getReverseSpeedFactor();
        bufferSource.connect(this.reverseGainNode);

        const gainParam = this.reverseGainNode.gain;
        if (
            typeof gainParam.cancelScheduledValues === 'function' &&
            typeof gainParam.setValueAtTime === 'function' &&
            typeof gainParam.linearRampToValueAtTime === 'function'
        ) {
            gainParam.cancelScheduledValues(now);
            gainParam.setValueAtTime(0, now);
            gainParam.linearRampToValueAtTime(targetGain, now + REVERSE_START_RAMP_SECONDS);
        } else {
            gainParam.value = targetGain;
        }

        bufferSource.start(0, startOffset);

        this.bufferSourceNode = bufferSource;
        this.isReversePlaying = true;
        this.activeRegionStart = region.start;
        this.activeRegionEnd = region.end;
        this.reversedBufferDuration = reversedBuffer.duration;
        this.bufferOffset = startOffset;
        this.lastUpdateTime = now;

        const currentMediaTime = this.computeMediaTime();
        this.progressBar._reversePlaybackTime = currentMediaTime;
        this.progressBar.value = currentMediaTime;
        this.progressBar._onReverseTick?.(currentMediaTime);
    }

    stopReversePlayback({ syncAudioTime = false } = {}) {
        if (!this.isReversePlaying) return;

        const finalMediaTime = this.computeMediaTime();

        if (this.bufferSourceNode) {
            this.bufferSourceNode.onended = null;
            try {
                this.bufferSourceNode.stop();
            } catch {
                // already stopped
            }
            try {
                this.bufferSourceNode.disconnect();
            } catch {
                // already disconnected
            }
            this.bufferSourceNode = null;
        }

        if (this.reverseGainNode) {
            try {
                this.reverseGainNode.disconnect();
            } catch {
                // already disconnected
            }
            if (this.reverseGainNode.gain) {
                this.reverseGainNode.gain.value = 0;
            }
        }

        if (this.audio) {
            this.audio.loop = this.previousNativeLoop;
            if (this.usingSourceGainRouting) {
                setForwardSourceMuted(this.audio, false);
            } else {
                this.audio.muted = false;
            }
        }

        this.isReversePlaying = false;
        this.activeRegionStart = null;
        this.activeRegionEnd = null;
        this.reversedBufferDuration = 0;
        this.bufferOffset = 0;
        this.usingSourceGainRouting = false;

        if (this.progressBar) {
            this.progressBar._reversePlaybackTime = null;
        }

        if (syncAudioTime && this.audio && Number.isFinite(finalMediaTime)) {
            this.isInternalSyncSeek = true;
            try {
                this.audio.currentTime = finalMediaTime;
            } finally {
                this.isInternalSyncSeek = false;
            }
            if (this.progressBar) {
                this.progressBar.value = finalMediaTime;
                this.progressBar._onReverseTick?.(finalMediaTime);
            }
        }
    }

    getReverseSpeedFactor() {
        const activeKeys = this.effectsRegistry ? this.effectsRegistry.getActiveEffectKeys() : [];
        const speedKey = activeKeys.find(key => key.startsWith('speed'));
        if (speedKey) {
            const factor = this.effectsRegistry?.effects[speedKey]?.speedFactor;
            if (Number.isFinite(factor) && factor > 0) return factor;
        }
        if (activeKeys.includes('nightcore')) return 1.3;
        if (activeKeys.includes('hell')) return 0.86;
        const elementRate = Number(this.audio?.playbackRate);
        return Number.isFinite(elementRate) && elementRate > 0 ? elementRate : 1;
    }

    getOrCreateReversedBuffer(startTime, endTime) {
        if (!this.audioBuffer || !this.audioContext) return null;
        const sampleRate = this.audioBuffer.sampleRate;
        const maxSample = this.audioBuffer.length;
        const startSample = Math.max(0, Math.min(maxSample - 1, Math.floor(startTime * sampleRate)));
        const endSample = Math.max(startSample, Math.min(maxSample, Math.floor(endTime * sampleRate)));
        const regionLength = endSample - startSample;
        if (regionLength < 2) return null;

        if (
            this.cachedReversed &&
            this.cachedReversed.sourceBuffer === this.audioBuffer &&
            this.cachedReversed.startSample === startSample &&
            this.cachedReversed.endSample === endSample
        ) {
            return this.cachedReversed.buffer;
        }

        const reversedBuffer = this.audioContext.createBuffer(
            this.audioBuffer.numberOfChannels,
            regionLength,
            sampleRate
        );

        const fadeSamples = Math.min(
            Math.floor(sampleRate * REVERSE_EDGE_FADE_SECONDS),
            Math.floor(regionLength / 4)
        );

        for (let channel = 0; channel < this.audioBuffer.numberOfChannels; channel++) {
            const originalData = this.audioBuffer.getChannelData(channel);
            const reversedData = reversedBuffer.getChannelData(channel);

            for (let i = 0; i < regionLength; i++) {
                let sample = originalData[endSample - 1 - i];
                if (fadeSamples > 0) {
                    if (i < fadeSamples) {
                        sample *= i / fadeSamples;
                    } else if (i >= regionLength - fadeSamples) {
                        sample *= (regionLength - 1 - i) / fadeSamples;
                    }
                }
                reversedData[i] = sample;
            }
        }

        this.cachedReversed = {
            sourceBuffer: this.audioBuffer,
            startSample,
            endSample,
            buffer: reversedBuffer
        };
        return reversedBuffer;
    }

    activate(...args) {
        super.activate(...args);
        if (this.active) this.tickMonitor();
    }

    deactivate() {
        if (this.active) {
            this.active = false;
            if (this.cleanup) {
                this.cleanup();
                this.cleanup = null;
            } else {
                this.stopReversePlayback({ syncAudioTime: true });
            }
            console.log(`${this.name} effect deactivated`);
        }
    }
}

function setAudioPreservesPitch(audio, preserve) {
    if (!audio) return;
    audio.preservesPitch = preserve;
    if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = preserve;
    if ('mozPreservesPitch' in audio) audio.mozPreservesPitch = preserve;
}

export class PlaybackSpeedEffect extends AudioEffect {
    constructor(speedFactor) {
        super(`Velocidade ${speedFactor}x`);
        this.speedFactor = Math.max(0.5, Math.min(2, Number(speedFactor) || 1));
        this.applyPlaybackRate = null;
        this.speedTimeUpdateHandler = null;
        this.removalFrameId = null;
    }

    activate(...args) {
        this.finishPendingDeactivation();
        super.activate(...args);
    }

    setupNodes(audioContext, sourceNode, dryGainNode, wetGainNode, mainGainNode) {
        // no audio nodes needed for this effect
    }

    setupTimeUpdate(audio, audioContext, progressBar, dryGainNode, wetGainNode) {
        const handleTimeUpdate = () => {
            const isInSelectedRegion = getSelectedRegions(progressBar).length > 0 &&
                isTimeInSelectedRegions(progressBar, getEffectivePlaybackTime(progressBar, audio));
            setAudioPreservesPitch(audio, !audio._pitchShiftEffectActive);
            audio.playbackRate = isInSelectedRegion ? this.speedFactor : 1.0;
        };

        this.applyPlaybackRate = handleTimeUpdate;
        this.speedTimeUpdateHandler = handleTimeUpdate;
        audio.addEventListener('timeupdate', handleTimeUpdate);
        handleTimeUpdate();
        requestAnimationFrame(handleTimeUpdate);
        this.cleanup = () => {
            audio.removeEventListener('timeupdate', handleTimeUpdate);
            audio.playbackRate = 1.0;
            if (!audio._pitchShiftEffectActive) {
                setAudioPreservesPitch(audio, true);
            }
            this.applyPlaybackRate = null;
            this.speedTimeUpdateHandler = null;
        };
    }

    setSpeedFactor(value) {
        this.speedFactor = Math.max(0.5, Math.min(2, Number(value) || this.speedFactor));
        this.name = `Velocidade ${this.speedFactor.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}x`;
        this.applyPlaybackRate?.();
        return this.speedFactor;
    }

    getSettings() {
        return { speedFactor: this.speedFactor };
    }

    applySettings(settings = {}) {
        if (settings.speedFactor !== undefined) this.setSpeedFactor(settings.speedFactor);
        return this.getSettings();
    }

    deactivate(duration = 0) {
        if (!this.active) return;
        if (!(duration > 0) || !this.audio) {
            super.deactivate();
            return;
        }

        const audio = this.audio;
        if (this.speedTimeUpdateHandler) {
            audio.removeEventListener('timeupdate', this.speedTimeUpdateHandler);
        }
        this.speedTimeUpdateHandler = null;
        this.applyPlaybackRate = null;
        this.cleanup = null;
        this.active = false;

        const startRate = audio.playbackRate;
        const startedAt = performance.now();
        const transitionMs = duration * 1000;
        const animate = () => {
            const progress = Math.min(1, (performance.now() - startedAt) / transitionMs);
            // Smoothstep avoids an abrupt change in acceleration at either
            // end while preserving a predictable total transition time.
            const eased = progress * progress * (3 - 2 * progress);
            audio.playbackRate = startRate + (1 - startRate) * eased;
            if (progress >= 1) {
                if (this.removalTimerId !== null) {
                    clearAccurateInterval(this.removalTimerId);
                    this.removalTimerId = null;
                }
                audio.playbackRate = 1;
            }
        };
        this.finishPendingDeactivation();
        this.removalTimerId = setAccurateInterval(animate, 20);
        console.log(`${this.name} effect returning to normal over ${duration}s`);
    }

    finishPendingDeactivation() {
        if (this.removalTimerId != null) {
            clearAccurateInterval(this.removalTimerId);
            this.removalTimerId = null;
        }
        if (this.audio) this.audio.playbackRate = 1;
    }
}

export class PitchShiftEffect extends AudioEffect {
    constructor() {
        super('Pitch shift');
    }

    setupNodes(audioContext, sourceNode, dryGainNode, wetGainNode, mainGainNode) {
        // store the audio reference for later use
        this.audioContextData = { audioContext, sourceNode, dryGainNode, wetGainNode, mainGainNode };
    }
    
    setupTimeUpdate(audio, audioContext, progressBar, dryGainNode, wetGainNode) {
        this.audio = audio;

        const handleTimeUpdate = () => {
            const isInSelectedRegion = getSelectedRegions(progressBar).length > 0 &&
                isTimeInSelectedRegions(progressBar, getEffectivePlaybackTime(progressBar, audio));
            audio._pitchShiftEffectActive = isInSelectedRegion;
            setAudioPreservesPitch(audio, !isInSelectedRegion);
        };

        audio.addEventListener('timeupdate', handleTimeUpdate);
        handleTimeUpdate();
        requestAnimationFrame(handleTimeUpdate);
        this.cleanup = () => {
            audio.removeEventListener('timeupdate', handleTimeUpdate);
            audio._pitchShiftEffectActive = false;
            setAudioPreservesPitch(audio, true);
        };
    }
}