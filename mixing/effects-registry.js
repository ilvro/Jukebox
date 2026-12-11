/* to add a new effect:
    1. add the effect class code to a new or an existing file, using a new class that extends AudioEffect
       the effect must always have the following line of code: 
           setupNodes(audioContext, sourceNode, dryGainNode, wetGainNode, mainGainNode) { // }
           setupTimeUpdate(audio, audioContext, progressBar, dryGainNode, wetGainNode) { // }
        to be able to be connect to the audio context. otherwise, they wont be heard. look into any effect code for examples


    2. import the file as seen below
    3. add it to the appropriate category in initializeEffects and getEffectsByCategory
*/

import { initializeAudioContext, disconnectAudioContext, getAudioContext } from './audio-context.js';
import { LoopEffect, SmoothLoopEffect, PlaybackSpeedEffect, PitchShiftEffect, ReverseEffect } from './effects/playback-effects.js';
import { ReverbEffect, EchoEffect, TremoloEffect } from './effects/time-effects.js';
import { FilterEffect } from './effects/filter-effects.js';
import { HellEffect, NightcoreEffect } from './effects/preset-effects.js';
import { getEffectRemovalDuration } from './removal-duration.js';

const LEGACY_SPEED_FACTORS = {
    speed075: 0.75,
    speed090: 0.9,
    speed110: 1.1,
    speed125: 1.25
};

export class EffectsRegistry {
    // options.destino: output node for this song (default: the shared main bus)
    // options.removalDuration: seconds (or a function returning seconds) for the
    // gradual effect removal; default is the shared removal-duration value
    constructor(audioElement, progressBar, options = {}) {
        this.audio = audioElement;
        this.progressBar = progressBar;
        this.removalDuration = options.removalDuration;
        this.effects = this.initializeEffects();
        
        if (!options.lazyAudioContext) {
            initializeAudioContext(this.audio, undefined, { destino: options.destino });
        }
    }

    initializeEffects() {
        return {
            loop: new LoopEffect(),
            smoothLoop: new SmoothLoopEffect(),
            reverse: new ReverseEffect(),
            speed: new PlaybackSpeedEffect(1),
            pitchShift: new PitchShiftEffect(),
            reverb: new ReverbEffect(),
            echo: new EchoEffect(),
            tremolo: new TremoloEffect(),
            highpass: new FilterEffect('highpass'),
            lowpass: new FilterEffect('lowpass'),
            nightcore: new NightcoreEffect(),
            hell: new HellEffect()
        };
    }

    getEffectsByCategory() {
        const categories = {
            'Reprodução': ['loop', 'smoothLoop', 'reverse'],
            'Velocidade e pitch': ['speed', 'pitchShift'],
            'Efeitos': ['echo', 'reverb', 'tremolo'],
            'Filtros': ['highpass', 'lowpass'],
            'Presets': ['nightcore', 'hell']
        };

        return categories;
    }

    activateEffect(effectKey) {
        const requestedKey = effectKey;
        effectKey = this.normalizeEffectKey(effectKey);
        const effect = this.effects[effectKey];
        if (!effect) return false;

        if (LEGACY_SPEED_FACTORS[requestedKey] !== undefined) {
            effect.setSpeedFactor(LEGACY_SPEED_FACTORS[requestedKey]);
        }

        // special cases for mutually exclusive effects (loops)
        if (effectKey === 'loop' && this.effects.smoothLoop?.active) {
            this.deactivateEffect('smoothLoop');
        } else if (effectKey === 'smoothLoop' && this.effects.loop?.active) {
            this.deactivateEffect('loop');
        }

        // Only one playback-rate controller may own audio.playbackRate at a
        // time. Older builds allowed several Speed effects to fight on each
        // timeupdate, which made the resulting rate unpredictable.
        if (effectKey.startsWith('speed') && !effect.active) {
            Object.entries(this.effects).forEach(([key, candidate]) => {
                if (key !== effectKey && key.startsWith('speed') && candidate.active) {
                    this.deactivateEffect(key);
                }
            });
        }

        // Only one effect may own playbackRate/pitch at a time.
        const playbackOwners = ['speed', 'nightcore', 'hell'];
        if (playbackOwners.includes(effectKey) && !effect.active) {
            playbackOwners.forEach(key => {
                if (key !== effectKey && this.effects[key]?.active) this.deactivateEffect(key);
            });
        }

        // ensure audio context is initialized before activating effects
        const initialized = initializeAudioContext(this.audio);
        if (!initialized) {
            console.error("Failed to initialize audio context for effect:", effectKey);
            return false;
        }
        
        const context = getAudioContext(this.audio);
        
        // check all required nodes
        if (!context.audioContext || !context.sourceNode || 
            !context.dryGainNode || !context.wetGainNode || !context.mainGainNode) {
            console.error("Missing required audio nodes for effect:", effectKey);
            return false;
        }
        
        if (effect.active) {
            this.deactivateEffect(effectKey, { gradual: true });
        } else {
            effect.activate(
                context.audioContext,
                context.sourceNode,
                context.dryGainNode,
                context.wetGainNode,
                context.mainGainNode,
                this.audio,
                this.progressBar,
                this
            );
        }
        return effect.active;
    }
    
    deactivateEffect(effectKey, { gradual = false } = {}) {
        effectKey = this.normalizeEffectKey(effectKey);
        const effect = this.effects[effectKey];
        if (effect && effect.active) {
            const supportsRemovalTransition = effectKey === 'speed' || effectKey === 'highpass' || effectKey === 'lowpass';
            const duration = gradual && supportsRemovalTransition ? this.getRemovalDuration() : 0;
            effect.deactivate(duration);
            return true;
        }
        return false;
    }

    getRemovalDuration() {
        const value = typeof this.removalDuration === 'function' ? this.removalDuration() : this.removalDuration;
        return Number.isFinite(Number(value)) && value !== undefined && value !== null
            ? Math.max(0, Number(value))
            : getEffectRemovalDuration();
    }

    deactivateAllEffects() {
        Object.values(this.effects).forEach(effect => {
            effect.finishPendingDeactivation?.();
            if (effect.active) {
                effect.deactivate(0);
            }
        });
    }

    isLooping() {
        return this.effects.loop?.active || this.effects.smoothLoop?.active;
    }

    getActiveEffectKeys() {
        return Object.entries(this.effects)
            .filter(([, effect]) => effect.active)
            .map(([key]) => key);
    }

    normalizeEffectKey(effectKey) {
        return LEGACY_SPEED_FACTORS[effectKey] !== undefined ? 'speed' : effectKey;
    }

    normalizeEffectKeys(effectKeys = []) {
        const legacySpeedKey = [...effectKeys].reverse().find(key => LEGACY_SPEED_FACTORS[key] !== undefined);
        if (legacySpeedKey) this.effects.speed.setSpeedFactor(LEGACY_SPEED_FACTORS[legacySpeedKey]);
        return [...new Set(effectKeys.map(key => this.normalizeEffectKey(key)))];
    }

    getActiveTailDuration() {
        return Math.max(0, ...Object.values(this.effects)
            .filter(effect => effect.active && typeof effect.getTailDuration === 'function')
            .map(effect => effect.getTailDuration()));
    }

    getEffectSettings() {
        return Object.fromEntries(Object.entries(this.effects)
            .filter(([, effect]) => typeof effect.getSettings === 'function')
            .map(([key, effect]) => [key, effect.getSettings()]));
    }

    setEffectSettings(settings = {}) {
        Object.entries(settings).forEach(([key, value]) => {
            this.effects[key]?.applySettings?.(value);
        });
        return this.getEffectSettings();
    }
}
