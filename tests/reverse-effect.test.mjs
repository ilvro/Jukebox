import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.requestAnimationFrame = () => 0;
console.log = () => {};

function createParam(initial = 0) {
    const history = [];
    return {
        value: initial,
        history,
        cancelScheduledValues(time) { history.push(['cancel', time]); },
        setValueAtTime(val, time) { this.value = val; history.push(['set', val, time]); },
        linearRampToValueAtTime(val, time) { this.value = val; history.push(['ramp', val, time]); },
        setTargetAtTime(val, time, tc) { this.value = val; history.push(['target', val, time, tc]); }
    };
}

function createFakeAudioContext() {
    const createdBufferSources = [];
    const createdBuffers = [];
    const ctx = {
        currentTime: 0,
        sampleRate: 1000,
        state: 'running',
        destination: { tipo: 'destination', connect() {}, disconnect() {} },
        createdBufferSources,
        createdBuffers,
        createMediaElementSource() {
            return { tipo: 'mediaSource', connections: [], connect(n) { this.connections.push(n); return n; }, disconnect() { this.connections = []; } };
        },
        createGain() {
            return {
                tipo: 'gain',
                gain: createParam(1),
                connections: [],
                connect(n) { this.connections.push(n); return n; },
                disconnect(n) {
                    if (n) this.connections = this.connections.filter(c => c !== n);
                    else this.connections = [];
                }
            };
        },
        createBuffer(channels, length, sampleRate) {
            const data = Array.from({ length: channels }, () => new Float32Array(length));
            const buffer = {
                numberOfChannels: channels,
                length,
                sampleRate,
                duration: length / sampleRate,
                getChannelData: ch => data[ch]
            };
            createdBuffers.push(buffer);
            return buffer;
        },
        createBufferSource() {
            const node = {
                tipo: 'bufferSource',
                buffer: null,
                loop: false,
                loopStart: 0,
                loopEnd: 0,
                playbackRate: createParam(1),
                started: null,
                stopped: false,
                connections: [],
                connect(n) { this.connections.push(n); return n; },
                disconnect() { this.connections = []; },
                start(when = 0, offset = 0) { this.started = { when, offset }; },
                stop() { this.stopped = true; }
            };
            createdBufferSources.push(node);
            return node;
        }
    };
    return ctx;
}

const fakeCtx = createFakeAudioContext();
const { useAudioContext, getAudioContext, releaseAudioContext } = await import('../mixing/audio-context.js');
useAudioContext(fakeCtx);

const { EffectsRegistry } = await import('../mixing/effects-registry.js');
const { cacheDecodedAudioBuffer } = await import('../mixing/effects/playback-effects.js');
const { initializeSelectedRegions, getEffectivePlaybackTime, updateSelectedRegion } = await import('../mixing/selection-regions.js');

function createFakeAudio(src = 'blob:reverse-test') {
    const listeners = new Map();
    return {
        src,
        duration: 30,
        currentTime: 0,
        playbackRate: 1,
        preservesPitch: true,
        volume: 1,
        muted: false,
        loop: false,
        paused: false,
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        emit(type) {
            listeners.get(type)?.forEach(fn => fn());
        }
    };
}

function createRampBuffer(durationSeconds = 30, sampleRate = 1000) {
    const length = Math.floor(durationSeconds * sampleRate);
    const channel = new Float32Array(length);
    for (let i = 0; i < length; i++) {
        channel[i] = i / length;
    }
    return {
        numberOfChannels: 1,
        length,
        sampleRate,
        duration: durationSeconds,
        getChannelData: () => channel
    };
}

test('ReverseEffect inicia em region.end ao entrar pela borda inicial, usa loop nativo e roteia via sourceGainNode sem audio.muted', () => {
    const src = 'blob:reverse-entry';
    cacheDecodedAudioBuffer(src, createRampBuffer(30, 1000));
    const audio = createFakeAudio(src);
    audio.currentTime = 10.01; // logo após entrar na região [10, 20]
    const progressBar = { audio, value: 10.01 };
    initializeSelectedRegions(progressBar, [{ id: 'rev-1', start: 10, end: 20, effects: ['reverse'], active: true }]);

    const registry = new EffectsRegistry(audio, progressBar);
    const reverse = registry.effects.reverse;
    fakeCtx.currentTime = 1.0;

    try {
        registry.activateEffect('reverse');
        assert.equal(reverse.isReversePlaying, true);
        assert.equal(audio.muted, false, 'must not toggle HTMLMediaElement.muted (WebKitGTK safety)');
        assert.equal(audio.loop, true, 'must keep silent background audio from firing ended');

        const { pauseGateNode, sourceGainNode } = getAudioContext(audio);
        assert.equal(pauseGateNode.gain.value, 0, 'forward path must be muted via pauseGateNode');
        assert.ok(reverse.reverseGainNode.connections.includes(sourceGainNode), 'reverseGainNode must feed sourceGainNode');

        const srcNode = fakeCtx.createdBufferSources.at(-1);
        assert.equal(srcNode.loop, true);
        assert.equal(srcNode.started.offset, 0, 'entering at start edge should play full region from region.end (offset 0)');
        assert.equal(progressBar._reversePlaybackTime, 20);
        assert.equal(progressBar.value, 20);

        // Verifica inversão de samples e micro-fade nas bordas
        const reversedData = srcNode.buffer.getChannelData(0);
        assert.equal(reversedData[0], 0, 'start edge should fade from 0');
        assert.equal(reversedData[reversedData.length - 1], 0, 'end edge should fade to 0');
        assert.ok(reversedData[50] > reversedData[reversedData.length - 50], 'samples must be reversed');
    } finally {
        registry.deactivateAllEffects();
        releaseAudioContext(audio);
    }
});

test('ReverseEffect move playhead para tras respeitando velocidade e mantem getEffectivePlaybackTime na regiao', () => {
    const src = 'blob:reverse-playhead';
    cacheDecodedAudioBuffer(src, createRampBuffer(30, 1000));
    const audio = createFakeAudio(src);
    audio.currentTime = 10.0;
    const progressBar = { audio, value: 10.0 };
    initializeSelectedRegions(progressBar, [{ id: 'rev-2', start: 10, end: 20, effects: ['reverse', 'speed'], active: true }]);

    const registry = new EffectsRegistry(audio, progressBar);
    registry.effects.speed.setSpeedFactor(1.5);
    fakeCtx.currentTime = 5.0;

    try {
        registry.activateEffect('speed');
        registry.activateEffect('reverse');
        const reverse = registry.effects.reverse;
        assert.equal(reverse.isReversePlaying, true);
        assert.equal(reverse.bufferSourceNode.playbackRate.value, 1.5);

        // Simula o <audio> mudo andando para fora da região (25s) enquanto 2s se passam no AudioContext
        audio.currentTime = 25.0;
        fakeCtx.currentTime = 7.0;
        reverse.tickMonitor();

        // 2s * 1.5x = 3s para trás a partir de 20s -> 17s
        assert.ok(Math.abs(progressBar._reversePlaybackTime - 17) < 0.01, `expected ~17, got ${progressBar._reversePlaybackTime}`);
        assert.ok(Math.abs(progressBar.value - 17) < 0.01);
        assert.ok(Math.abs(getEffectivePlaybackTime(progressBar, audio) - 17) < 0.01);

        // Após completar mais 6s (6 * 1.5 = 9s -> total 12s -> mod 10 = 2s -> 18s), faz wrap sem parar
        fakeCtx.currentTime = 13.0;
        reverse.tickMonitor();
        assert.equal(reverse.isReversePlaying, true);
        assert.ok(Math.abs(progressBar._reversePlaybackTime - 18) < 0.01, `expected ~18 after wrap, got ${progressBar._reversePlaybackTime}`);
    } finally {
        registry.deactivateAllEffects();
        releaseAudioContext(audio);
    }
});

test('ReverseEffect trata seek dentro/fora da regiao, pause/play e redimensionamento de regiao', () => {
    const src = 'blob:reverse-seek-pause';
    cacheDecodedAudioBuffer(src, createRampBuffer(30, 1000));
    const audio = createFakeAudio(src);
    audio.currentTime = 10.0;
    const progressBar = { audio, value: 10.0 };
    initializeSelectedRegions(progressBar, [{ id: 'rev-3', start: 10, end: 20, effects: ['reverse'], active: true }]);

    const registry = new EffectsRegistry(audio, progressBar);
    const reverse = registry.effects.reverse;
    fakeCtx.currentTime = 10.0;

    try {
        registry.activateEffect('reverse');
        const buffersBeforeSeek = fakeCtx.createdBuffers.length;

        // Seek explícito para 14s dentro da região [10, 20] -> offset = 6s no buffer reverso
        audio.currentTime = 14.0;
        audio.emit('seeking');
        assert.equal(reverse.isReversePlaying, true);
        assert.equal(fakeCtx.createdBuffers.length, buffersBeforeSeek, 'reversed buffer should be reused from cache');
        assert.ok(Math.abs(reverse.bufferSourceNode.started.offset - 6) < 0.02);
        assert.ok(Math.abs(progressBar._reversePlaybackTime - 14) < 0.02);

        // Avança 1s no reverso -> 13s
        fakeCtx.currentTime = 11.0;
        reverse.tickMonitor();
        assert.ok(Math.abs(progressBar._reversePlaybackTime - 13) < 0.02);

        // Redimensionar a região para [10, 18] reconstrói o buffer mantendo o playhead em 13s
        updateSelectedRegion(progressBar, 'rev-3', 10, 18);
        reverse.tickMonitor();
        assert.equal(fakeCtx.createdBuffers.length, buffersBeforeSeek + 1, 'resized region should rebuild reversed buffer');
        assert.ok(Math.abs(progressBar._reversePlaybackTime - 13) < 0.05);

        // Pause para o buffer e sincroniza audio.currentTime com a posição reversa (~13s)
        audio.paused = true;
        audio.emit('pause');
        assert.equal(reverse.isReversePlaying, false);
        assert.equal(progressBar._reversePlaybackTime, null);
        assert.ok(Math.abs(audio.currentTime - 13) < 0.05);

        // Play retoma o Reverse a partir de ~13s
        audio.paused = false;
        audio.emit('play');
        assert.equal(reverse.isReversePlaying, true);
        assert.ok(Math.abs(progressBar._reversePlaybackTime - 13) < 0.05);

        // Seek para fora da região (25s) para o Reverse sem sobrescrever audio.currentTime
        audio.currentTime = 25.0;
        audio.emit('seeking');
        assert.equal(reverse.isReversePlaying, false);
        assert.equal(audio.currentTime, 25.0);
        assert.equal(getAudioContext(audio).pauseGateNode.gain.value, 1, 'forward path restored after leaving region');
    } finally {
        registry.deactivateAllEffects();
        releaseAudioContext(audio);
    }
});
