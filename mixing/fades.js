// @ts-check
import {
    getMasterVolume,
    getTrackVolume,
    setMasterVolume,
    setTrackVolume
} from './audio-context.js';
import { clearAccurateInterval, setAccurateInterval } from '../background-timer.js';
import { getFadeDuration } from '../settings.js';
import { getPlayingSongStates, getSongState } from '../song-state.mjs';
import { pararFontesDeSessao } from './fonte-sessao.mjs';

/**
 * @typedef {{
 *   id: string,
 *   audio?: HTMLAudioElement | null,
 *   element?: HTMLElement | null,
 *   status?: string,
 *   volume?: number,
 *   currentTime?: number
 * }} FadeSongState
 *
 * @typedef {{
 *   value: number,
 *   startVolume: number,
 *   startedAt: number,
 *   duration: number
 * }} FadeTargetRef
 *
 * @typedef {{
 *   duckBtn: HTMLElement | null,
 *   masterVolumeSlider: HTMLInputElement | null,
 *   mixMudou: (motivo: string, songId?: string | null) => void,
 *   getSongElement: (songId: string) => HTMLElement | null,
 *   pauseAudioImmediately: (audio: HTMLAudioElement) => void,
 *   updatePlayerUI: () => void,
 *   ensureSongAudio: (songId: string) => HTMLAudioElement | null,
 *   applyAudioSeek: (audio: HTMLAudioElement, targetTime: number) => void,
 *   playAudioSafely: (audio: HTMLAudioElement) => Promise<void>
 * }} FadesContext
 */

export const DUCK_TARGET_RATIO = 0.25;
export const DUCK_TRANSITION_MS = 600;

/** @type {Map<HTMLAudioElement, FadeTargetRef>} */
export const activeFadeTargets = new Map();

/**
 * @param {HTMLInputElement} slider
 */
export function updateVolumeSlider(slider) {
    const value = Number(slider.value);
    const min = Number(slider.min || 0);
    const max = Number(slider.max || 100);
    const percentage = ((value - min) / (max - min)) * 100;

    slider.style.setProperty('--v', `${percentage}%`);
}

// smoothly animates volume using a curve that matches how we perceive loudness
// (loudness is logarithmic, not linear) instead of stepping volume in fixed linear increments.
// fading in eases in (starts slow, speeds up near the end) and fading out eases out
// (drops quickly at first, tapers off gently near silence) - this avoids the "sudden jump"
// feeling you get with a plain linear ramp.
/**
 * @param {HTMLAudioElement} audio
 * @param {number} startVolume
 * @param {number} endVolume
 * @param {number} duration
 * @param {(() => void)=} onComplete
 */
export function animateVolume(audio, startVolume, endVolume, duration, onComplete) {
    /** @type {FadeTargetRef} */
    const targetRef = {
        value: endVolume,
        startVolume,
        startedAt: performance.now(),
        duration: Math.max(0, duration)
    };
    activeFadeTargets.set(audio, targetRef);

    /** @type {number | null} */
    let intervalId = null;

    const step = () => {
        if (activeFadeTargets.get(audio) !== targetRef) {
            if (intervalId !== null) {
                clearAccurateInterval(intervalId);
                intervalId = null;
            }
            return;
        }

        const elapsed = performance.now() - targetRef.startedAt;
        const progress = targetRef.duration <= 0
            ? 1
            : Math.min(elapsed / targetRef.duration, 1);
        const isFadingIn = targetRef.value > targetRef.startVolume;
        const eased = isFadingIn
            ? progress * progress
            : 1 - Math.pow(1 - progress, 2);

        const currentVol = targetRef.startVolume +
            (targetRef.value - targetRef.startVolume) * eased;
        setTrackVolume(audio, currentVol);

        if (progress >= 1) {
            if (intervalId !== null) {
                clearAccurateInterval(intervalId);
                intervalId = null;
            }
            setTrackVolume(audio, targetRef.value);
            if (activeFadeTargets.get(audio) === targetRef) {
                activeFadeTargets.delete(audio);
            }
            onComplete?.();
        }
    };

    step();
    if (activeFadeTargets.get(audio) === targetRef && targetRef.duration > 0) {
        intervalId = setAccurateInterval(step, 20);
    }
}

// Redirect from the volume currently being heard and use only the time left
// in the original fade. This prevents a late slider change from jumping back
// onto the old 0 -> 100% curve on the next animation frame.
/**
 * @param {HTMLAudioElement} audio
 * @param {number} newVolume
 * @returns {boolean}
 */
export function redirectFadeTarget(audio, newVolume) {
    const targetRef = activeFadeTargets.get(audio);
    if (!targetRef) return false;

    const now = performance.now();
    const elapsed = now - targetRef.startedAt;
    targetRef.startVolume = getTrackVolume(audio);
    targetRef.startedAt = now;
    targetRef.duration = Math.max(0, targetRef.duration - elapsed);
    targetRef.value = newVolume;
    return true;
}

/**
 * @param {FadesContext} ctx
 */
export function criarFades(ctx) {
    let isDucked = false;
    /** @type {number | null} */
    let preDuckMasterVolume = null;
    let duckAnimationToken = 0;

    function updateDuckButtonUI() {
        const { duckBtn } = ctx;
        if (!duckBtn) return;
        duckBtn.classList.toggle('is-ducked', isDucked);
        duckBtn.setAttribute('aria-pressed', String(isDucked));
        duckBtn.textContent = isDucked ? 'Abafado' : 'Abafar';
    }

    /**
     * @param {number} targetVolume
     * @param {number=} durationMs
     */
    function animateMasterVolumeTo(targetVolume, durationMs = DUCK_TRANSITION_MS) {
        const token = ++duckAnimationToken;
        const startVolume = getMasterVolume();
        const clampedTarget = Math.max(0, Math.min(1, Number(targetVolume) || 0));
        if (durationMs <= 0 || Math.abs(clampedTarget - startVolume) < 0.002) {
            setMasterVolume(clampedTarget);
            if (ctx.masterVolumeSlider) ctx.masterVolumeSlider.value = String(clampedTarget);
            ctx.mixMudou('mestre');
            return;
        }

        const startTime = performance.now();
        /** @param {number} now */
        const step = now => {
            if (token !== duckAnimationToken) return;
            const progress = Math.min(1, (now - startTime) / durationMs);
            // Smooth ease-in-out curve for gentle narration transitions
            const eased = progress < 0.5
                ? 2 * progress * progress
                : 1 - Math.pow(-2 * progress + 2, 2) / 2;
            const current = startVolume + (clampedTarget - startVolume) * eased;
            setMasterVolume(current);
            if (ctx.masterVolumeSlider) ctx.masterVolumeSlider.value = String(Math.round(current * 100) / 100);
            ctx.mixMudou('mestre');
            if (progress < 1) {
                requestAnimationFrame(step);
            }
        };
        requestAnimationFrame(step);
    }

    function toggleDucking() {
        if (!isDucked) {
            const currentMaster = getMasterVolume();
            preDuckMasterVolume = currentMaster;
            isDucked = true;
            updateDuckButtonUI();
            const duckTarget = currentMaster > 0 ? Math.max(0.05, currentMaster * DUCK_TARGET_RATIO) : 0;
            animateMasterVolumeTo(duckTarget, DUCK_TRANSITION_MS);
        } else {
            const restoreTarget = preDuckMasterVolume !== null && Number.isFinite(preDuckMasterVolume)
                ? preDuckMasterVolume
                : 1;
            isDucked = false;
            preDuckMasterVolume = null;
            updateDuckButtonUI();
            animateMasterVolumeTo(restoreTarget, DUCK_TRANSITION_MS);
        }
    }

    function handleMasterVolumeInput() {
        if (!ctx.masterVolumeSlider) return;
        duckAnimationToken++;
        if (isDucked) {
            isDucked = false;
            preDuckMasterVolume = null;
            updateDuckButtonUI();
        }
        setMasterVolume(parseFloat(ctx.masterVolumeSlider.value));
        ctx.mixMudou('mestre');
    }

    /**
     * @param {string} targetSongId
     */
    function fadeOut(targetSongId) {
        const fadeDuration = getFadeDuration();
        const state = /** @type {FadeSongState | null} */ (getSongState(targetSongId));
        const audio = state?.audio;
        if (!state || state.status !== 'playing' || !audio || audio.paused) return;

        const startVolume = getTrackVolume(audio);

        animateVolume(audio, startVolume, 0, fadeDuration * 1000, () => {
            // remember where playback stopped, so fadeTo/cutTo resume here later
            state.currentTime = audio.currentTime;

            ctx.pauseAudioImmediately(audio);
            setTrackVolume(audio, state.volume ?? startVolume);

            // mark the central state as stopped
            state.status = 'stopped';

            // remove playing class from grid (to remove the green color)
            const songElement = ctx.getSongElement(targetSongId);
            if (songElement) {
                songElement.classList.remove('playing');
            }

            ctx.updatePlayerUI();
        });
    }

    // instant stop for a single song, no fade — the "cut" counterpart to fadeOut
    /**
     * @param {string} targetSongId
     */
    function stopSong(targetSongId) {
        const state = /** @type {FadeSongState | null} */ (getSongState(targetSongId));
        if (!state) return;
        const audio = state.audio;
        if (state.status !== 'playing' || !audio) {
            if (state.status === 'player-paused') {
                state.status = 'stopped';
                ctx.updatePlayerUI();
            }
            return;
        }

        // remember where playback stopped, so fadeTo/cutTo resume here later
        state.currentTime = audio.currentTime;

        ctx.pauseAudioImmediately(audio);
        setTrackVolume(audio, state.volume ?? getTrackVolume(audio));
        state.status = 'stopped';

        const songElement = ctx.getSongElement(targetSongId);
        if (songElement) {
            songElement.classList.remove('playing');
        }

        ctx.updatePlayerUI();
    }

    /**
     * @param {number=} ms
     * @returns {Promise<void>}
     */
    function stopAllWithFade(ms = 1000) {
        // A composição adaptativa sai junto, com o mesmo fade.
        const sessao = pararFontesDeSessao({ ms });
        return Promise.all([pararFaixas(ms), sessao]).then(() => {});
    }

    /**
     * @param {number} ms
     * @returns {Promise<void>}
     */
    function pararFaixas(ms) {
        const playing = /** @type {FadeSongState[]} */ (getPlayingSongStates());
        if (!playing.length) {
            ctx.updatePlayerUI();
            return Promise.resolve();
        }

        if (ms <= 0) {
            playing.forEach(state => {
                const { id, audio } = state;
                if (audio) {
                    ctx.pauseAudioImmediately(audio);
                    setTrackVolume(audio, state.volume ?? getTrackVolume(audio));
                }
                const item = ctx.getSongElement(id);
                item?.classList.remove('playing');
                state.status = 'stopped';
            });
            ctx.updatePlayerUI();
            return Promise.resolve();
        }

        return new Promise(resolve => {
            let remaining = playing.length;
            const done = () => {
                remaining--;
                if (remaining <= 0) {
                    ctx.updatePlayerUI();
                    resolve();
                }
            };

            playing.forEach(state => {
                const { id, audio } = state;
                if (!audio || audio.paused) {
                    state.status = 'stopped';
                    done();
                    return;
                }
                const startVolume = getTrackVolume(audio);
                animateVolume(audio, startVolume, 0, ms, () => {
                    state.currentTime = audio.currentTime;
                    ctx.pauseAudioImmediately(audio);
                    setTrackVolume(audio, state.volume ?? startVolume);
                    state.status = 'stopped';
                    const item = ctx.getSongElement(id);
                    item?.classList.remove('playing');
                    done();
                });
            });
        });
    }

    /**
     * @param {string} targetSongId
     */
    function fadeTo(targetSongId) {
        const fadeDuration = getFadeDuration() * 1000; // ms
        const targetItem = ctx.getSongElement(targetSongId);

        if (!targetItem) return;

        const targetState = /** @type {FadeSongState} */ (getSongState(targetSongId));
        const targetAudio = ctx.ensureSongAudio(targetSongId);
        if (!targetAudio) {
            console.error(`No audio found for song ${targetSongId}`);
            return;
        }

        const savedVolume = targetState.volume ?? 1;
        const savedTime = targetState.currentTime ?? 0;

        void pararFontesDeSessao({ ms: fadeDuration });
        // fade out and stop all other active audios
        /** @type {FadeSongState[]} */ (getPlayingSongStates()).forEach(state => {
            const id = state.id;
            if (id !== targetSongId) {
                const audio = state.audio;
                if (!audio) return;
                const item = ctx.getSongElement(id);

                const startVol = getTrackVolume(audio);
                state.volume = startVol;
                state.currentTime = audio.currentTime;
                animateVolume(audio, startVol, 0, fadeDuration, () => {
                    ctx.pauseAudioImmediately(audio);
                    setTrackVolume(audio, state.volume ?? 1);
                    item?.classList.remove('playing');
                    state.status = 'stopped';
                    ctx.updatePlayerUI();
                });
            }
        });

        // if target audio is already playing, just fade volume smoothly
        if (!targetAudio.paused && targetState.status === 'playing') {
            const currentVol = getTrackVolume(targetAudio);
            animateVolume(targetAudio, currentVol, savedVolume, fadeDuration);
            ctx.updatePlayerUI();
            return;
        }

        if (targetAudio.paused) {
            setTrackVolume(targetAudio, 0);
            ctx.applyAudioSeek(targetAudio, savedTime);

            (async () => {
                try {
                    await ctx.playAudioSafely(targetAudio);
                    targetState.status = 'playing';
                    targetItem.classList.add('playing');
                    ctx.updatePlayerUI();

                    animateVolume(targetAudio, 0, savedVolume, fadeDuration);
                } catch (error) {
                    console.error("Error playing audio:", error);
                    targetState.status = 'stopped';
                    setTrackVolume(targetAudio, savedVolume);
                    ctx.updatePlayerUI();
                }
            })();
        }
    }

    // starts a song from silence and fades it up to its saved volume, without
    // touching whatever else is currently playing — unlike fadeTo, which fades
    // everything else out first
    /**
     * @param {string} targetSongId
     */
    function fadeIn(targetSongId) {
        const fadeDuration = getFadeDuration() * 1000; // ms
        const targetItem = ctx.getSongElement(targetSongId);

        if (!targetItem) return;

        const targetState = /** @type {FadeSongState} */ (getSongState(targetSongId));
        const targetAudio = ctx.ensureSongAudio(targetSongId);
        if (!targetAudio) {
            console.error(`No audio found for song ${targetSongId}`);
            return;
        }

        const savedVolume = targetState.volume ?? 1;
        const savedTime = targetState.currentTime ?? 0;

        // if it's already playing, just fade its volume up from where it is
        if (!targetAudio.paused && targetState.status === 'playing') {
            const currentVol = getTrackVolume(targetAudio);
            animateVolume(targetAudio, currentVol, savedVolume, fadeDuration);
            ctx.updatePlayerUI();
            return;
        }

        if (targetAudio.paused) {
            setTrackVolume(targetAudio, 0);
            ctx.applyAudioSeek(targetAudio, savedTime);

            (async () => {
                try {
                    await ctx.playAudioSafely(targetAudio);
                    targetState.status = 'playing';
                    targetItem.classList.add('playing');
                    ctx.updatePlayerUI();

                    animateVolume(targetAudio, 0, savedVolume, fadeDuration);
                } catch (error) {
                    console.error("Error playing audio:", error);
                    targetState.status = 'stopped';
                    setTrackVolume(targetAudio, savedVolume);
                    ctx.updatePlayerUI();
                }
            })();
        } else {
            const currentVol = getTrackVolume(targetAudio);
            animateVolume(targetAudio, currentVol, savedVolume, fadeDuration);
        }
    }

    // instant transition to selected audio
    /**
     * @param {string} targetSongId
     */
    function cutTo(targetSongId) {
        const targetItem = ctx.getSongElement(targetSongId);

        if (!targetItem) return;

        const targetState = /** @type {FadeSongState} */ (getSongState(targetSongId));
        const targetAudio = ctx.ensureSongAudio(targetSongId);
        if (!targetAudio) {
            console.error(`No audio found for song ${targetSongId}`);
            return;
        }
        const savedVolume = targetState.volume ?? 1;
        const savedTime = targetState.currentTime ?? 0;

        // stop everything else immediately
        void pararFontesDeSessao({ ms: 0 });
        /** @type {FadeSongState[]} */ (getPlayingSongStates()).forEach(state => {
            const id = state.id;
            if (id !== targetSongId) {
                const audio = state.audio;
                if (!audio) return;
                const item = ctx.getSongElement(id);

                state.volume = getTrackVolume(audio);
                state.currentTime = audio.currentTime;

                ctx.pauseAudioImmediately(audio);
                setTrackVolume(audio, state.volume ?? 1);
                item?.classList.remove('playing');
                state.status = 'stopped';
            }
        });

        // play target immediately
        if (targetAudio.paused) {
            ctx.applyAudioSeek(targetAudio, savedTime);
            setTrackVolume(targetAudio, savedVolume);

            ctx.playAudioSafely(targetAudio).then(() => {
                targetState.status = 'playing';
                targetItem.classList.add('playing');
                ctx.updatePlayerUI();
            }).catch(error => {
                targetState.status = 'stopped';
                console.error("Error playing audio:", error);
                ctx.updatePlayerUI();
            });
        } else {
            setTrackVolume(targetAudio, savedVolume);
            ctx.updatePlayerUI();
        }
    }

    return {
        toggleDucking,
        handleMasterVolumeInput,
        fadeOut,
        stopSong,
        stopAllWithFade,
        fadeTo,
        fadeIn,
        cutTo
    };
}
