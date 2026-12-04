import { initializeAudioContext, disconnectAudioContext, getAudioContext, getTrackVolume } from '../audio-context.js';
import { AudioEffect } from './base-effect.js';
import { getRuntimeEffectRegion, getSelectedRegions, isTimeInSelectedRegions } from '../selection-regions.js';
import { createEchoChain, createReverbChain } from './time-effects.js';
import { setAccurateInterval, clearAccurateInterval, setAccurateTimeout, clearAccurateTimeout } from '../../background-timer.js';

export class LoopEffect extends AudioEffect {
    constructor() {
        super('Loop');
    }

    setupNodes(audioContext, sourceNode, dryGainNode, wetGainNode, mainGainNode) {
        // no nodes needed
    }

    setupTimeUpdate(audio, audioContext, progressBar, dryGainNode, wetGainNode) {
        const handleTimeUpdate = () => {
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
        super('Smooth Loop');
        this.crossfading = false;
        this.crossfadeAudio = null;
        this.crossfadeSource = null;
        this.crossfadeGain = null;
        this.CROSSFADE_DURATION = clampSmoothLoopCrossfade(crossfadeDuration);
        this.crossfadeDuration = this.CROSSFADE_DURATION;
        this.standbyPreparedStart = null;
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
        const initialRegion = getRuntimeEffectRegion(progressBar, 'smoothLoop') || this.currentRegion;
        this.prepareCrossfadeAudio(initialRegion?.start);

        // requestAnimationFrame is fully suspended by the browser whenever
        // the document isn't visible (a different tab is active, window is
        // minimized, etc.) — it doesn't just throttle, it stops firing
        // entirely. That made the crossfade window get missed every time
        // regardless of how it was sized. setInterval keeps running while
        // hidden (only getting throttled after several minutes in the
        // background), which matches how Loop's own timeupdate-based
        // monitoring already survives being backgrounded.
        const MONITOR_INTERVAL_MS = 25;
        const monitorLoop = () => {
            if (!this.active) return;

            const region = getRuntimeEffectRegion(progressBar, 'smoothLoop') || this.currentRegion;
            const start = region?.start;
            const end = region?.end;
            if (start !== undefined && end !== undefined && end > start) {
                this.currentRegion = region;
                this.updateNativeLoopSafety(start, end);
                if (!this.crossfading) {
                    this.preseekStandbyAudio(start);
                }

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
                const region = getRuntimeEffectRegion(progressBar, 'smoothLoop') || this.currentRegion;
                this.prepareCrossfadeAudio(region?.start);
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

    preseekStandbyAudio(targetStart) {
        if (!Number.isFinite(targetStart) || !this.crossfadeAudio) return;
        const standbyAudio = this.crossfadeAudio;
        if (this.standbyPreparedStart !== null && Math.abs(this.standbyPreparedStart - targetStart) <= 0.01) {
            return;
        }
        const haveMetadata = typeof HTMLMediaElement !== 'undefined' ? HTMLMediaElement.HAVE_METADATA : 1;
        if (standbyAudio.readyState >= haveMetadata) {
            try {
                standbyAudio.currentTime = targetStart;
                this.standbyPreparedStart = targetStart;
            } catch {
                // will seek again right before crossfade starts
            }
        }
    }

    prepareCrossfadeAudio(targetStart = undefined) {
        if (this.crossfadeAudio || !this.audio?.src) return;
        const standbyAudio = new Audio(this.audio.src);
        standbyAudio.preload = 'auto';
        if (this.audio.crossOrigin) standbyAudio.crossOrigin = this.audio.crossOrigin;
        this.standbyPreparedStart = null;
        if (Number.isFinite(targetStart)) {
            standbyAudio.addEventListener('loadedmetadata', () => {
                if (this.crossfadeAudio !== standbyAudio || this.crossfading) return;
                this.preseekStandbyAudio(targetStart);
            }, { once: true });
        }
        standbyAudio.load();
        this.crossfadeAudio = standbyAudio;
    }

    async startCrossfade(requestedDuration) {
        if (this.crossfading || !this.active || !this.audioContextData) return;
        
        const { audioContext, dryGainNode, wetGainNode, sourceGainNode, mainGainNode } = this.audioContextData;
        const mainAudioGainNode = sourceGainNode || dryGainNode;
        const audio = this.audio;
        const progressBar = this.progressBar;

        this.crossfading = true;
        const initialRegion = getRuntimeEffectRegion(progressBar, 'smoothLoop') || this.currentRegion;
        this.prepareCrossfadeAudio(initialRegion?.start);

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

        try {
            const region = getRuntimeEffectRegion(progressBar, 'smoothLoop') || this.currentRegion;
            if (!region) throw new Error('Smooth Loop region is no longer available');
            this.currentRegion = region;
            if (Math.abs((secondaryAudio.currentTime || 0) - region.start) > 0.03) {
                secondaryAudio.currentTime = region.start;
                if (secondaryAudio.seeking) {
                    await Promise.race([
                        new Promise(resolve => secondaryAudio.addEventListener('seeked', resolve, { once: true })),
                        new Promise(resolve => setAccurateTimeout(resolve, 120))
                    ]);
                }
            }
            this.standbyPreparedStart = region.start;
        } catch (error) {
            console.error('Could not seek smooth-loop standby audio:', error);
            const region = getRuntimeEffectRegion(progressBar, 'smoothLoop') || this.currentRegion;
            if (region) audio.currentTime = region.start;
            this.stopCrossfadeLogic();
            this.prepareCrossfadeAudio(region?.start);
            return;
        }

        if (!this.active || audio.paused) {
            this.stopCrossfadeLogic();
            return;
        }

        secondaryAudio.playbackRate = audio.playbackRate;
        secondaryAudio.preservesPitch = audio.preservesPitch;
        // Unity element volume: crossfadeGain ramps to mainGainBeforeCrossfade.
        secondaryAudio.volume = 1;
        
        this.crossfadeSource = audioContext.createMediaElementSource(secondaryAudio);
        this.crossfadeGain = audioContext.createGain();
        this.crossfadeGain.gain.setValueAtTime(0, audioContext.currentTime);
        this.crossfadeSource.connect(this.crossfadeGain);
        // Route through the track's dry/wet graph so active effects (reverb,
        // echo, filters, tremolo, etc.) continue processing seamlessly during
        // the crossfade instead of going dry.
        if (dryGainNode && wetGainNode) {
            this.crossfadeGain.connect(dryGainNode);
            this.crossfadeGain.connect(wetGainNode);
        } else {
            this.crossfadeGain.connect(mainGainNode);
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
            this.prepareCrossfadeAudio(activeRegion.start);
            return;
        }
        if (remaining > requestedDuration + 0.15) {
            // The main element wrapped through the native safety loop while
            // the standby media was becoming ready. Retry at the next real
            // crossfade window instead of fading at the beginning.
            this.stopCrossfadeLogic();
            this.prepareCrossfadeAudio(activeRegion.start);
            return;
        }
        const duration = Math.min(requestedDuration, remaining);
        const curveSteps = 64;
        const fadeOutCurve = new Float32Array(curveSteps);
        const fadeInCurve = new Float32Array(curveSteps);
        this.mainGainBeforeCrossfade = mainAudioGainNode.gain.value;
        for (let index = 0; index < curveSteps; index++) {
            const ratio = index / (curveSteps - 1);
            fadeOutCurve[index] = this.mainGainBeforeCrossfade * Math.cos(ratio * Math.PI / 2);
            fadeInCurve[index] = this.mainGainBeforeCrossfade * Math.sin(ratio * Math.PI / 2);
        }

        mainAudioGainNode.gain.cancelScheduledValues(now);
        mainAudioGainNode.gain.setValueCurveAtTime(fadeOutCurve, now, duration);
        this.crossfadeGain.gain.cancelScheduledValues(now);
        this.crossfadeGain.gain.setValueCurveAtTime(fadeInCurve, now, duration);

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

        // Seek the silent main element to the exact position currently heard
        // from the secondary element, compensating for seek latency so the
        // handoff does not produce a comb-filter / double-hit artifact.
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

        const handoffDuration = 0.03;
        const now = audioContext.currentTime;
        mainAudioGainNode.gain.cancelScheduledValues(now);
        mainAudioGainNode.gain.setValueAtTime(0, now);
        mainAudioGainNode.gain.linearRampToValueAtTime(this.mainGainBeforeCrossfade ?? 1, now + handoffDuration);
        this.crossfadeGain.gain.cancelScheduledValues(now);
        this.crossfadeGain.gain.setValueAtTime(this.crossfadeGain.gain.value, now);
        this.crossfadeGain.gain.linearRampToValueAtTime(0, now + handoffDuration);

        this.transitionTimeoutId = setAccurateTimeout(() => {
            this.stopCrossfadeLogic();
            this.prepareCrossfadeAudio(activeRegion.start);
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
        this.standbyPreparedStart = null;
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

// builds a small, throwaway Web Audio chain that mirrors a currently active
// wet-path effect, so the reversed buffer (which otherwise bypasses the
// normal wet/dry graph entirely) can also be processed by it
function buildMirrorEffectNodes(audioContext, key, effectInstance) {
    switch (key) {
        case 'reverb': {
            const chain = createReverbChain(audioContext, effectInstance.options);
            const input = audioContext.createGain();
            const dry = audioContext.createGain();
            const output = audioContext.createGain();
            dry.gain.value = effectInstance.options.dry;
            input.connect(dry);
            dry.connect(output);
            input.connect(chain.input);
            chain.output.connect(output);
            return {
                input,
                output,
                extraNodes: [input, dry, output, ...Object.values(chain.nodes)]
            };
        }
        case 'echo': {
            const chain = createEchoChain(audioContext, effectInstance.options);
            const input = audioContext.createGain();
            const dry = audioContext.createGain();
            const output = audioContext.createGain();
            dry.gain.value = effectInstance.options.dry;
            input.connect(dry);
            dry.connect(output);
            input.connect(chain.input);
            chain.output.connect(output);
            return {
                input,
                output,
                extraNodes: [input, dry, output, ...Object.values(chain.nodes)]
            };
        }
        case 'tremolo': {
            const gainNode = audioContext.createGain();
            const lfo = audioContext.createOscillator();
            const lfoGain = audioContext.createGain();
            lfo.frequency.value = effectInstance.options.frequency;
            lfoGain.gain.value = effectInstance.options.depth;
            lfo.connect(lfoGain);
            lfoGain.connect(gainNode.gain);
            lfo.start();
            return { input: gainNode, output: gainNode, extraNodes: [gainNode, lfo, lfoGain] };
        }
        case 'highpass':
        case 'lowpass': {
            const filter1 = audioContext.createBiquadFilter();
            const filter2 = audioContext.createBiquadFilter();
            filter1.type = effectInstance.filterType;
            filter2.type = effectInstance.filterType;
            filter1.frequency.value = effectInstance.options.frequency;
            filter2.frequency.value = effectInstance.options.frequency;
            filter1.Q.value = effectInstance.options.Q;
            filter2.Q.value = effectInstance.options.Q;
            filter1.connect(filter2);
            return { input: filter1, output: filter2, extraNodes: [filter1, filter2] };
        }
        default:
            return null; // nightcore, loops, and reverse itself aren't mirrored
    }
}

export class ReverseEffect extends AudioEffect {
    constructor() {
        super('Reverse');
        this.audioBuffer = null;
        this.sourceNode = null;
        this.bufferSourceNode = null;
        this.isReversePlaying = false;
        this.lastStartTime = 0;
        this.startPosition = 0;
        this.reverseGainNode = null;
        this.currentPlaybackTime = 0;
        this.lastUpdateTime = 0;
        this.seekPosition = null;
        this.animationFrameId = null;
        this.mirrorNodes = [];
    }

    setupNodes(audioContext, sourceNode, dryGainNode, wetGainNode, mainGainNode) {
        // store nodes for later use
        this.mainGainNode = mainGainNode;
        
        // create a gain node specifically for the reverse effect
        this.reverseGainNode = audioContext.createGain();
        this.reverseGainNode.gain.value = 1.0;
    }

    setupTimeUpdate(audio, audioContext, progressBar, dryGainNode, wetGainNode) {
        this.audio = audio;
        this.audioContext = audioContext;
        this.progressBar = progressBar;
        this.dryGainNode = dryGainNode;
        this.wetGainNode = wetGainNode;
        
        // create a buffer to store audio data
        this.fetchAudioData(audio.src);

        const handleTimeUpdate = () => {
            const region = getRuntimeEffectRegion(progressBar, 'reverse');
            if (!this.active || !region || !this.audioBuffer) return;

            // audio keeps genuinely playing (muted) the whole time reverse is
            // active — we deliberately never pause it, since pause() fires
            // the app's own 'pause' listener, which tears down and rebuilds
            // the whole track (including every effect) mid-reverse. so this
            // handler only cares about detecting when we've just ENTERED
            // the region; region-exit is handled by the reversed buffer's
            // own onended, not by watching this (muted) forward drift
            if (!this.isReversePlaying) {
                const currentTime = audio.currentTime;
                const isInSelectedRegion = currentTime >= region.start && currentTime <= region.end;
                if (isInSelectedRegion) {
                    this.startReversePlayback();
                }
            }
        };

        const handleSeeking = () => {
            // if the user seeks, we need to adjust the reverse playback
            // seeking is skipping to a specific part in the track
            if (this.isReversePlaying && this.active) {
                const currentTime = audio.currentTime;
                const region = getRuntimeEffectRegion(progressBar, 'reverse');
                if (region && currentTime >= region.start && currentTime <= region.end) {
                    // user seeked within the selected region
                    this.seekPosition = currentTime;
                    this.stopReversePlayback();
                    this.startReversePlayback();
                } else {
                    // user seeked outside the region — audio was never
                    // paused, just muted, so no need to resume playback
                    this.stopReversePlayback();
                    audio.muted = false;
                }
            }
        };

        // update volume when user changes it
        const handleVolumeChange = () => {
            if (this.reverseGainNode && this.isReversePlaying) {
                this.reverseGainNode.gain.value = getTrackVolume(audio);
            }
        };

        audio.addEventListener('timeupdate', handleTimeUpdate);
        audio.addEventListener('seeking', handleSeeking);
        audio.addEventListener('volumechange', handleVolumeChange);
        
        this.cleanup = () => {
            audio.removeEventListener('timeupdate', handleTimeUpdate);
            audio.removeEventListener('seeking', handleSeeking);
            audio.removeEventListener('volumechange', handleVolumeChange);
            this.stopReversePlayback();
            audio.muted = false;
        };
    }
    
    // fetch and decode the audio data
    fetchAudioData(url) {
        fetch(url)
            .then(response => response.arrayBuffer())
            .then(arrayBuffer => this.audioContext.decodeAudioData(arrayBuffer))
            .then(audioBuffer => {
                this.audioBuffer = audioBuffer;
                console.log('Audio data loaded for reverse effect');
            })
            .catch(error => {
                console.error('Error loading audio for reverse effect:', error);
            });
    }
    
    // start playing reversed audio
    startReversePlayback() {
        if (!this.audioBuffer || this.isReversePlaying) return;
        
        // calculate region properties
        const region = getRuntimeEffectRegion(this.progressBar, 'reverse');
        if (!region) return;
        const regionStart = region.start;
        const regionEnd = region.end;
        const regionDuration = regionEnd - regionStart;
        
        // determine where to start in the reversed buffer
        let currentPosition;
        if (this.seekPosition !== null) {
            // if we're responding to a seek event
            currentPosition = this.seekPosition;
            this.seekPosition = null;
        } else {
            currentPosition = this.audio.currentTime;
        }
        
        // calculate position as percentage through the region
        const positionInRegion = Math.min(1, Math.max(0, (currentPosition - regionStart) / regionDuration));
        const reversedPosition = 1 - positionInRegion; // reverse the position
        
        // create the reversed buffer
        const reversedBuffer = this.createReversedBuffer(regionStart, regionEnd);
        
        // mute the original element, but deliberately never pause() it —
        // pausing would fire the app's own 'pause' listener, which tears
        // down and rebuilds the whole track (including every effect,
        // reverse included) mid-playback. it keeps drifting forward,
        // muted, in the background, but nothing here reacts to that
        // drift anymore — only the reversed buffer's own onended below
        // decides when reverse is done, which is what actually fixes the
        // erratic "plays for a bit then gets stuck looping" bug (it used
        // to come from these two independent clocks racing each other)
        this.audio.muted = true;
        
        // create a new buffer source for reversed playback
        this.bufferSourceNode = this.audioContext.createBufferSource();
        this.bufferSourceNode.buffer = reversedBuffer;
        
        // connect through a dedicated gain node, then through equivalent
        // nodes for whichever OTHER effects are currently active, so this
        // doesn't go completely unprocessed compared to normal playback
        this.reverseGainNode.gain.value = getTrackVolume(this.audio);
        this.bufferSourceNode.connect(this.reverseGainNode);

        this.mirrorNodes = [];
        let lastNode = this.reverseGainNode;
        const activeKeys = this.effectsRegistry ? this.effectsRegistry.getActiveEffectKeys() : [];
        activeKeys.forEach(key => {
            if (key === 'reverse') return;
            const effectInstance = this.effectsRegistry.effects[key];
            const mirror = buildMirrorEffectNodes(this.audioContext, key, effectInstance);
            if (mirror) {
                lastNode.connect(mirror.input);
                lastNode = mirror.output;
                this.mirrorNodes.push(...mirror.extraNodes);
            }
        });
        lastNode.connect(this.mainGainNode);

        // match the active Speed effect (see getReverseSpeedFactor for the
        // pitch-coupling caveat with a raw buffer source)
        this.bufferSourceNode.playbackRate.value = this.getReverseSpeedFactor(activeKeys);
        
        // calculate start position in the buffer
        const startOffset = reversedPosition * reversedBuffer.duration;
        
        // start playback from calculated position
        this.bufferSourceNode.start(0, startOffset);
        this.isReversePlaying = true;
        
        // set up tracking for reverse playback time
        this.lastUpdateTime = this.audioContext.currentTime;
        this.currentPlaybackTime = reversedPosition * regionDuration;
        this.reverseStartedAt = this.audioContext.currentTime;
        const maxReverseDuration = regionDuration * 1.5 + 1; // safety margin

        // drives the progress bar and keeps the reversed buffer's rate in
        // sync with the Speed effect — driven by its own rAF loop instead of
        // the audio element's 'timeupdate', since that's the only thing
        // that fired reliably during reverse before
        const tick = () => {
            if (!this.isReversePlaying) return;

            // safety net: if something goes wrong (e.g. rounding on the
            // buffer duration) and onended never fires, force a stop rather
            // than let this run forever and require a page reload
            if (this.audioContext.currentTime - this.reverseStartedAt > maxReverseDuration) {
                this.stopReversePlayback();
                this.audio.currentTime = regionStart;
                this.audio.muted = false;
                return;
            }

            if (this.bufferSourceNode) {
                const targetRate = this.getReverseSpeedFactor(
                    this.effectsRegistry ? this.effectsRegistry.getActiveEffectKeys() : []
                );
                if (this.bufferSourceNode.playbackRate.value !== targetRate) {
                    this.bufferSourceNode.playbackRate.value = targetRate;
                }
            }

            const now = this.audioContext.currentTime;
            const elapsed = now - this.lastUpdateTime;
            this.lastUpdateTime = now;

            if (this.currentPlaybackTime !== null) {
                // in reverse, subtract time rather than add
                this.currentPlaybackTime -= elapsed;
                this.progressBar.value = regionEnd - this.currentPlaybackTime;
            }

            this.animationFrameId = requestAnimationFrame(tick);
        };
        this.animationFrameId = requestAnimationFrame(tick);
        
        // when reverse playback reaches the beginning of the region, loop
        // it — restarting deterministically from the exact end of the
        // region via seekPosition. crucially, this does NOT touch
        // audio.currentTime: doing that fires a 'timeupdate' event, and
        // since stopReversePlayback() just set isReversePlaying to false,
        // handleTimeUpdate's own entry-check could react to THAT event and
        // call startReversePlayback() itself first — using the stale
        // position, before this function gets to set seekPosition. that
        // race is what caused every loop to collapse into a tiny ~0.2-1s
        // blip near the start of the region, no matter its actual size.
        // the (muted) element just keeps drifting forward in the
        // background; nothing reacts to that while isReversePlaying is true
        this.bufferSourceNode.onended = () => {
            if (this.isReversePlaying) {
                this.stopReversePlayback();
                this.seekPosition = regionEnd;
                this.startReversePlayback();
            }
        };
    }
    
    // stop playing reversed audio
    stopReversePlayback() {
        if (!this.isReversePlaying) return;

        if (this.animationFrameId) {
            cancelAnimationFrame(this.animationFrameId);
            this.animationFrameId = null;
        }
        
        // stop and disconnect the buffer source node
        if (this.bufferSourceNode) {
            this.bufferSourceNode.onended = null; // remove event handler
            this.bufferSourceNode.stop();
            this.bufferSourceNode.disconnect();
            this.bufferSourceNode = null;
        }

        this.reverseGainNode.disconnect();
        this.mirrorNodes.forEach(node => {
            if (typeof node.stop === 'function') {
                try { node.stop(); } catch (e) { /* already stopped */ }
            }
            node.disconnect();
        });
        this.mirrorNodes = [];
        
        this.isReversePlaying = false;
        this.currentPlaybackTime = null;
    }

    // decides the reversed buffer's playback rate from the currently active
    // Speed effect. note: a raw AudioBufferSourceNode has no equivalent to
    // the native preservesPitch, so changing its rate always changes pitch
    // a bit too — there's no way to time-stretch it without a proper pitch-
    // shifting algorithm. Speed still applies on its own though, since
    // "no effect at all unless Pitch Shift is also on" was more confusing
    // than a bit of incidental pitch change
    getReverseSpeedFactor(activeKeys) {
        const speedKey = activeKeys.find(key => key.startsWith('speed'));
        if (!speedKey) return 1;
        const factor = this.effectsRegistry?.effects[speedKey]?.speedFactor;
        return Number.isFinite(factor) ? factor : 1;
    }
    
    // create a reversed copy of the audio buffer for the selected region
    createReversedBuffer(startTime, endTime) {
        const startSample = Math.floor(startTime * this.audioBuffer.sampleRate);
        const endSample = Math.floor(endTime * this.audioBuffer.sampleRate);
        const regionLength = endSample - startSample;
        
        // create a new buffer for the reversed audio
        const reversedBuffer = this.audioContext.createBuffer(
            this.audioBuffer.numberOfChannels,
            regionLength,
            this.audioBuffer.sampleRate
        );
        
        // reverse each channel
        for (let channel = 0; channel < this.audioBuffer.numberOfChannels; channel++) {
            const originalData = this.audioBuffer.getChannelData(channel);
            const reversedData = reversedBuffer.getChannelData(channel);
            
            for (let i = 0; i < regionLength; i++) {
                // copy samples in reverse order
                reversedData[i] = originalData[endSample - 1 - i];
            }
        }
        
        return reversedBuffer;
    }
    
    // override deactivate to ensure cleanup
    deactivate() {
        if (this.active) {
            this.stopReversePlayback();
            if (this.audio) {
                // just unmute — the effect never calls pause() on this
                // element itself (that used to be the cause of a much worse
                // bug), so if it's paused here, the user paused it on
                // purpose and we must not override that
                this.audio.muted = false;
            }
            if (this.cleanup) this.cleanup();
            this.active = false;
            console.log(`${this.name} effect deactivated`);
        }
    }
}

export class PlaybackSpeedEffect extends AudioEffect {
    constructor(speedFactor) {
        super(`Speed ${speedFactor}x`);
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
                isTimeInSelectedRegions(progressBar, audio.currentTime);
            audio.playbackRate = isInSelectedRegion ? this.speedFactor : 1.0;
        };

        this.applyPlaybackRate = handleTimeUpdate;
        this.speedTimeUpdateHandler = handleTimeUpdate;
        audio.addEventListener('timeupdate', handleTimeUpdate);
        requestAnimationFrame(handleTimeUpdate);
        this.cleanup = () => {
            audio.removeEventListener('timeupdate', handleTimeUpdate);
            audio.playbackRate = 1.0;
            this.applyPlaybackRate = null;
            this.speedTimeUpdateHandler = null;
        };
    }

    setSpeedFactor(value) {
        this.speedFactor = Math.max(0.5, Math.min(2, Number(value) || this.speedFactor));
        this.name = `Speed ${this.speedFactor.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}x`;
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
        super('Pitch Shift');
    }

    setupNodes(audioContext, sourceNode, dryGainNode, wetGainNode, mainGainNode) {
        // store the audio reference for later use
        this.audioContextData = { audioContext, sourceNode, dryGainNode, wetGainNode, mainGainNode };
    }
    
    setupTimeUpdate(audio, audioContext, progressBar, dryGainNode, wetGainNode) {
        this.audio = audio;
        
        audio.preservesPitch = false;
        
        const handleTimeUpdate = () => {
            const isInSelectedRegion = getSelectedRegions(progressBar).length > 0 &&
                isTimeInSelectedRegions(progressBar, audio.currentTime);
            audio.preservesPitch = !isInSelectedRegion;
        };
    
        audio.addEventListener('timeupdate', handleTimeUpdate);
        requestAnimationFrame(handleTimeUpdate);
        this.cleanup = () => {
            audio.removeEventListener('timeupdate', handleTimeUpdate);
            audio.preservesPitch = true;
        };
    }
}