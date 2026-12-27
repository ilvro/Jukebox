// Each song gets its own sourceNode/dryGain/wetGain pair, all sharing one
// AudioContext and one final mainGainNode -> destination bus. This means
// effects (reverb, echo, filters, nightcore, pitch/speed...) now work
// correctly on every song, not just whichever one happened to play first.
let audioContext = null;
let mainGainNode = null;
let masterVolume = 1;
const audioNodes = new Map(); // audio element -> { sourceNode, dryGainNode, wetGainNode, isInitialized }
// Tracks logical volume (0..1) for <audio> elements playing natively without a
// MediaElementAudioSourceNode attached yet. Deferring Web Audio attachment until
// an effect or recording tap is needed avoids WebKitGTK/GStreamer's ~1s WebAudio
// buffering tail, start-of-track drop, and underruns during normal playback.
const directTrackVolumes = new Map();

import { vigiarContexto } from './vigia-contexto.mjs';

let vigiaDoContexto = null;
let contextoVigiado = null;

// algum <audio> do Jukebox está de fato tocando (com ou sem nó Web Audio)
function algumAudioTocando() {
    const tocando = audio => audio && !audio.paused && !audio.ended;
    for (const audio of audioNodes.keys()) if (tocando(audio)) return true;
    for (const audio of directTrackVolumes.keys()) if (tocando(audio)) return true;
    return false;
}

function vigiarContextoAtual() {
    if (!audioContext || contextoVigiado === audioContext) return;
    contextoVigiado = audioContext;
    vigiaDoContexto?.desligar();
    let armazem = null;
    try { armazem = globalThis.localStorage ?? null; } catch { armazem = null; }
    vigiaDoContexto = vigiarContexto({
        contexto: audioContext,
        algoTocando: algumAudioTocando,
        documento: typeof document !== 'undefined' ? document : null,
        armazem,
    });
    if (typeof window !== 'undefined') {
        window.jukeboxDiagnosticoAudio = () => vigiaDoContexto?.registro() ?? [];
    }
}

// Chame antes de suspender o contexto de reprodução de propósito.
// (Hoje nada no Jukebox suspende esse contexto; o único .suspend() é o do contexto
// privado da escuta do estúdio.)
export function marcarSuspensaoPropria() {
    vigiaDoContexto?.marcarSuspensaoPropria();
}

// lets a host page (such as the online table shell) hand over its own
// AudioContext before any song is initialized. The Jukebox page never calls it.
export function useAudioContext(context) {
    if (audioContext && audioContext !== context) {
        throw new Error('A different AudioContext is already in use by the mixing module');
    }
    audioContext = context;
    vigiarContextoAtual();
}

function ensureAudioContext() {
    if (!audioContext) {
        // Use interactive latency and the host's native sample rate so
        // WebKitGTK/PipeWire does not queue ~1s playback buffers (which delay
        // pause/stop) or continuously resample tracks.
        const contextOptions = {
            latencyHint: 'interactive',
        };

        audioContext = new (window.AudioContext || window.webkitAudioContext)(contextOptions);
    }
    vigiarContextoAtual();
    if (!mainGainNode) {
        mainGainNode = audioContext.createGain();
        mainGainNode.gain.value = masterVolume;
        mainGainNode.connect(audioContext.destination);
    }
    if (audioContext.state === 'suspended') {
        audioContext.resume?.()?.catch?.(() => {});
    }
    return audioContext;
}

// Saída compartilhada para uma sessão (música adaptativa): mesmo contexto e mesmo mestre
// dos demais sons, sem criar outro; o tap de gravação já captura o mestre.
export function abrirSaidaDeSessao() {
    const contexto = ensureAudioContext();
    return { contexto, entrada: mainGainNode };
}

export async function decodeAudioDataSafe(arrayBuffer) {
    // Prefer an OfflineAudioContext for waveform decoding so we never open a
    // second live hardware output stream that competes with playback.
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (OfflineCtx) {
        const offline = new OfflineCtx(1, 1, 44100);
        return offline.decodeAudioData(arrayBuffer);
    }
    const ctx = ensureAudioContext();
    return ctx.decodeAudioData(arrayBuffer);
}

export async function resumeAudioContextIfSuspended() {
    if (!audioContext || audioContext.state !== 'suspended') return;
    try {
        await audioContext.resume();
    } catch (error) {
        console.warn('Could not resume AudioContext:', error);
    }
}

// master volume affects every song at once, applied after each song's own
// dry/wet mix, right before the final output
export function setMasterVolume(value) {
    const safeMaster = Math.max(0, Math.min(1, Number.isFinite(Number(value)) ? Number(value) : 1));
    masterVolume = safeMaster;
    if (mainGainNode) {
        mainGainNode.gain.value = safeMaster;
    }
    directTrackVolumes.forEach((trackVol, audio) => {
        audio.volume = trackVol * safeMaster;
    });
}

export function getMasterVolume() {
    return masterVolume;
}

export function setTrackVolume(audio, volume) {
    if (!audio) return;
    const safeVolume = Math.max(0, Math.min(1, Number.isFinite(Number(volume)) ? Number(volume) : 1));
    const entry = audioNodes.get(audio);
    if (entry?.sourceGainNode) {
        const changed = entry.sourceGainNode.gain.value !== safeVolume;
        entry.sourceGainNode.gain.value = safeVolume;
        // Keep the HTMLMediaElement at unity once routed through Web Audio:
        // MediaElementAudioSourceNode taps the stream AFTER audio.volume, so
        // setting both would square the volume (v * v) on effect activation.
        if (audio.volume !== 1) {
            audio.volume = 1;
        }
        if (changed && typeof Event === 'function' && typeof audio.dispatchEvent === 'function') {
            audio.dispatchEvent(new Event('volumechange'));
        }
    } else {
        directTrackVolumes.set(audio, safeVolume);
        audio.volume = safeVolume * masterVolume;
    }
}

export function getTrackVolume(audio) {
    if (!audio) return 1;
    const entry = audioNodes.get(audio);
    if (entry?.sourceGainNode && Number.isFinite(entry.sourceGainNode.gain.value)) {
        return entry.sourceGainNode.gain.value;
    }
    if (directTrackVolumes.has(audio)) {
        return directTrackVolumes.get(audio);
    }
    return Number.isFinite(audio.volume) ? audio.volume : 1;
}

function rampPauseGate(pauseGateNode, targetGain) {
    if (!pauseGateNode?.gain) return;
    const param = pauseGateNode.gain;
    if (
        audioContext &&
        typeof param.cancelScheduledValues === 'function' &&
        typeof param.setValueAtTime === 'function' &&
        typeof param.linearRampToValueAtTime === 'function'
    ) {
        const now = audioContext.currentTime;
        param.cancelScheduledValues(now);
        param.setValueAtTime(param.value, now);
        param.linearRampToValueAtTime(targetGain, now + 0.005);
    } else {
        param.value = targetGain;
    }
}

function updatePauseGate(entry) {
    if (!entry?.pauseGateNode) return;
    const shouldMute = Boolean(entry.pausedMuted || entry.forwardMuted);
    rampPauseGate(entry.pauseGateNode, shouldMute ? 0 : 1);
}

// Silences a Web Audio track immediately on pause/stop so WebKitGTK/GStreamer's
// buffered MediaElementAudioSource tail does not keep playing for ~1s after
// pause(). Do not toggle HTMLMediaElement.muted here: in WebKitGTK 2.54+,
// setting audio.muted = true before pause() lets GStreamer's async mute
// notification flip audio.muted back to true on the next play(), leaving plain
// tracks permanently silent after stopping and replaying them.
export function muteTrackForPause(audio) {
    if (!audio) return;
    const entry = audioNodes.get(audio);
    if (entry?.pauseGateNode) {
        entry.pausedMuted = true;
        updatePauseGate(entry);
    }
}

export function unmuteTrackForPlay(audio) {
    if (!audio) return;
    const entry = audioNodes.get(audio);
    if (entry?.pauseGateNode) {
        entry.pausedMuted = false;
        updatePauseGate(entry);
    }
}

// Mutes only the forward MediaElementAudioSourceNode path (before
// sourceGainNode) without touching HTMLMediaElement.muted. Used by
// ReverseEffect so its reversed AudioBufferSourceNode can feed into
// sourceGainNode and inherit track volume, fades, and all dry/wet effects.
export function setForwardSourceMuted(audio, muted) {
    if (!audio) return;
    const entry = audioNodes.get(audio);
    if (entry?.pauseGateNode) {
        entry.forwardMuted = Boolean(muted);
        updatePauseGate(entry);
    }
}

// taps the shared output bus into a MediaStream, so whatever is currently
// playing (with its effects applied) can be captured with a MediaRecorder.
// call release() once done to disconnect the tap.
export function createRecordingTap() {
    ensureAudioContext();
    [...directTrackVolumes.keys()].forEach(audio => {
        initializeAudioContext(audio);
    });
    const destination = audioContext.createMediaStreamDestination();
    mainGainNode.connect(destination);
    return {
        stream: destination.stream,
        release: () => {
            try {
                mainGainNode.disconnect(destination);
            } catch (error) {
                // already disconnected, nothing to do
            }
        }
    };
}

// options.destino: where this song's output goes instead of the shared
// mainGainNode (used by the headless engine to route songs into a channel)
export function initializeAudioContext(audio, initialVolume = undefined, options = {}) {
    if (!audio) {
        console.error("Audio element is required for initialization");
        return false;
    }

    const fallbackVolume = directTrackVolumes.has(audio)
        ? directTrackVolumes.get(audio)
        : (Number.isFinite(audio.volume) ? audio.volume : 1);
    const resolvedVolume = Math.max(0, Math.min(1, Number.isFinite(Number(initialVolume)) ? Number(initialVolume) : fallbackVolume));

    try {
        ensureAudioContext();

        let entry = audioNodes.get(audio);

        if (!entry) {
            // Set HTMLMediaElement.volume to unity before attaching when paused
            // so WebKitGTK/GStreamer never wires MediaElementAudioSourceNode
            // with an already-attenuated pipeline volume.
            if (audio.paused && audio.volume !== 1) {
                audio.volume = 1;
            }

            // createMediaElementSource can only ever be called once per audio
            // element, so each song's source node is created a single time
            // and reused for the lifetime of that audio element
            const sourceNode = audioContext.createMediaElementSource(audio);
            const pauseGateNode = audioContext.createGain();
            const sourceGainNode = audioContext.createGain();
            const dryGainNode = audioContext.createGain();
            const wetGainNode = audioContext.createGain();

            directTrackVolumes.delete(audio);
            pauseGateNode.gain.value = audio.paused ? 0 : 1;
            sourceGainNode.gain.value = resolvedVolume;
            // Unity element volume avoids double-attenuating through both
            // HTMLMediaElement.volume and sourceGainNode.gain.
            if (audio.volume !== 1) {
                audio.volume = 1;
            }

            sourceNode.connect(pauseGateNode);
            pauseGateNode.connect(sourceGainNode);
            sourceGainNode.connect(dryGainNode);
            sourceGainNode.connect(wetGainNode);
            dryGainNode.connect(options?.destino || mainGainNode);

            const handlePause = () => muteTrackForPause(audio);
            const handlePlay = () => unmuteTrackForPlay(audio);
            audio.addEventListener?.('pause', handlePause);
            audio.addEventListener?.('play', handlePlay);

            entry = {
                sourceNode,
                pauseGateNode,
                sourceGainNode,
                dryGainNode,
                wetGainNode,
                destino: options?.destino || null,
                pausedMuted: Boolean(audio.paused),
                forwardMuted: false,
                handlePause,
                handlePlay,
                isInitialized: true
            };
            audioNodes.set(audio, entry);

            console.log("Audio context initialized for song");
        } else if (!entry.isInitialized) {
            entry.sourceGainNode.connect(entry.wetGainNode);

            entry.isInitialized = true;
            console.log("Audio context connections restored for song");
        }

        return true;
    } catch (error) {
        directTrackVolumes.set(audio, resolvedVolume);
        audio.volume = resolvedVolume * masterVolume;
        console.warn('Web Audio API unavailable for track, falling back to direct element volume:', error);
        return false;
    }
}

export function disconnectAudioContext(audio) {
    const entry = audioNodes.get(audio);
    if (!entry || !entry.isInitialized) return;

    try {
        entry.forwardMuted = false;
        updatePauseGate(entry);
        entry.wetGainNode.gain.setValueAtTime(0, audioContext.currentTime);
        entry.dryGainNode.gain.setValueAtTime(1, audioContext.currentTime);

        // disconnect the wet path but keep the dry path intact, so the song
        // keeps playing normally once its effects are turned off
        entry.sourceGainNode.disconnect(entry.wetGainNode);

        entry.isInitialized = false;
        console.log("Audio context disconnected for song");
    } catch (error) {
        console.error("Error disconnecting audio context:", error);
    }
}

// Permanently releases a song that was removed from the jukebox. Pausing a
// song uses disconnectAudioContext() because its MediaElementSource must be
// reused; deletion uses this so the internal map cannot retain abandoned
// audio elements after a new preset is loaded.
export function releaseAudioContext(audio) {
    directTrackVolumes.delete(audio);
    const entry = audioNodes.get(audio);
    if (!entry) return;

    try {
        if (entry.handlePause) audio.removeEventListener?.('pause', entry.handlePause);
        if (entry.handlePlay) audio.removeEventListener?.('play', entry.handlePlay);
        entry.sourceNode.disconnect();
        entry.pauseGateNode?.disconnect();
        entry.sourceGainNode.disconnect();
        entry.dryGainNode.disconnect();
        entry.wetGainNode.disconnect();
    } catch (error) {
        console.warn('Error releasing audio context:', error);
    } finally {
        audioNodes.delete(audio);
    }
}

export function getAudioContext(audio) {
    const entry = audioNodes.get(audio) || {};
    return {
        audioContext,
        sourceNode: entry.sourceNode,
        pauseGateNode: entry.pauseGateNode,
        mainGainNode: entry.destino || mainGainNode,
        sourceGainNode: entry.sourceGainNode,
        dryGainNode: entry.dryGainNode,
        wetGainNode: entry.wetGainNode,
        isInitialized: !!entry.isInitialized
    };
}
