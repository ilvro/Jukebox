import test from 'node:test';
import assert from 'node:assert/strict';

function paramFalso(nome, log, inicial = 0) {
    let valor = inicial;
    return {
        get value() { return valor; },
        set value(v) { valor = v; log.push([`${nome}=`, v]); },
        setValueAtTime(v, t) { valor = v; log.push([`${nome}.setValueAtTime`, v, t]); },
        linearRampToValueAtTime(v, t) { valor = v; log.push([`${nome}.linearRampToValueAtTime`, v, t]); },
        setTargetAtTime(v, t, tc) { valor = v; log.push([`${nome}.setTargetAtTime`, v, t, tc]); },
        setValueCurveAtTime(curva, t, d) { valor = curva[curva.length - 1]; log.push([`${nome}.setValueCurveAtTime`, curva.length, t, d]); },
        cancelScheduledValues(t) { log.push([`${nome}.cancelScheduledValues`, t]); },
    };
}

function noFalso(tipo, log, extras = {}) {
    return {
        tipo,
        connect(dest) { log.push([`${tipo}.connect`, dest?.tipo ?? 'outro']); return dest; },
        disconnect() { log.push([`${tipo}.disconnect`]); },
        ...extras,
    };
}

function contextoFalso() {
    const chamadas = [];
    const ctx = {
        chamadas,
        state: 'running',
        currentTime: 10,
        sampleRate: 48000,
        destination: { tipo: 'destino' },
        resume: async () => {},
        createMediaElementSource: () => noFalso('source', chamadas),
        createBufferSource: () => noFalso('buffersource', chamadas, {
            buffer: null,
            playbackRate: paramFalso('buffersource.playbackRate', chamadas, 1),
            start(when, offset) { chamadas.push(['buffersource.start', when, offset]); },
            stop() { chamadas.push(['buffersource.stop']); },
        }),
        createGain: () => noFalso('gain', chamadas, { gain: paramFalso('gain.gain', chamadas, 1) }),
        createBiquadFilter: () => noFalso('biquad', chamadas, {
            type: 'lowpass',
            frequency: paramFalso('biquad.frequency', chamadas, 1000),
            Q: paramFalso('biquad.Q', chamadas, 1),
        }),
    };
    return ctx;
}

const ctx = contextoFalso();
globalThis.window = { AudioContext: function () { return ctx; } };

const { initializeAudioContext, getAudioContext, releaseAudioContext } = await import('../mixing/audio-context.js');
const { initializeSelectedRegions } = await import('../mixing/selection-regions.js');
const {
    performSmoothSkip,
    selectTriggeredMarkerEvent,
    getNextScheduledMarkerEvent
} = await import('../mixing/smooth-skip.js');

function audioFalso(overrides = {}) {
    const listeners = new Map();
    const audio = {
        src: 'blob:test-track',
        currentTime: 5,
        duration: 120,
        volume: 1,
        muted: false,
        paused: false,
        ended: false,
        seeking: false,
        playbackRate: 1,
        preservesPitch: true,
        playCalls: 0,
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        dispatchEvent(ev) {
            const set = listeners.get(ev.type);
            if (!set) return;
            for (const fn of [...set]) fn(ev);
        },
        async play() {
            this.playCalls++;
            this.paused = false;
            this.ended = false;
            this.dispatchEvent({ type: 'play' });
        },
        pause() {
            this.paused = true;
            this.dispatchEvent({ type: 'pause' });
        },
        ...overrides,
    };
    return audio;
}

test('performSmoothSkip usa AudioBufferSourceNode, nunca muta HTMLMediaElement e restaura ganho', async () => {
    const audio = audioFalso({ currentTime: 5 });
    let mutedWasEverTrue = false;
    let mutedVal = false;
    Object.defineProperty(audio, 'muted', {
        get() { return mutedVal; },
        set(v) { if (v) mutedWasEverTrue = true; mutedVal = v; }
    });

    const barra = { audio };
    initializeSelectedRegions(barra, []);
    initializeAudioContext(audio, 0.75);
    const fakeBuffer = { duration: 120, sampleRate: 48000, numberOfChannels: 2 };

    const chamadasAntes = ctx.chamadas.length;
    await performSmoothSkip(audio, 42, barra, null, {
        duration: 0.05,
        audioBuffer: fakeBuffer,
        handoffPrerollMs: 5
    });

    const novas = ctx.chamadas.slice(chamadasAntes);
    assert.equal(mutedWasEverTrue, false, 'Smooth Skip must never toggle audio.muted (WebKitGTK race)');
    assert.ok(novas.some(c => c[0] === 'buffersource.start' && Math.abs(c[2] - 42) < 0.01), 'expected AudioBufferSourceNode.start at targetTime');
    assert.ok(novas.some(c => c[0] === 'buffersource.stop'), 'expected AudioBufferSourceNode to stop cleanly');
    assert.ok(audio.currentTime >= 42, `expected main audio to seek to >= 42s, got ${audio.currentTime}`);
    assert.equal(getAudioContext(audio).sourceGainNode.gain.value, 0.75, 'main gain must be restored to pre-skip volume');
    assert.equal(audio._smoothSkipActive, undefined);

    releaseAudioContext(audio);
});

test('performSmoothSkip retoma reproducao se faixa principal atingir EOF durante fade-out', async () => {
    const audio = audioFalso({ currentTime: 119.5, duration: 120 });
    const barra = { audio };
    initializeSelectedRegions(barra, []);
    initializeAudioContext(audio, 0.8);
    const fakeBuffer = { duration: 120, sampleRate: 48000, numberOfChannels: 2 };

    // Simulate track reaching EOF mid-crossfade
    setTimeout(() => {
        audio.ended = true;
        audio.paused = true;
        audio.dispatchEvent({ type: 'pause' });
    }, 15);

    await performSmoothSkip(audio, 30, barra, null, {
        duration: 0.06,
        audioBuffer: fakeBuffer,
        handoffPrerollMs: 5
    });

    assert.equal(audio.playCalls, 1, 'expected audio.play() to resume playback after EOF during fade-out');
    assert.equal(audio.paused, false);
    assert.ok(audio.currentTime >= 30);

    releaseAudioContext(audio);
});

test('performSmoothSkip aborta imediatamente ao pausar manualmente no meio do crossfade', async () => {
    const audio = audioFalso({ currentTime: 10 });
    const barra = { audio };
    initializeSelectedRegions(barra, []);
    initializeAudioContext(audio, 0.6);
    const fakeBuffer = { duration: 120, sampleRate: 48000, numberOfChannels: 2 };

    const startedAt = Date.now();
    setTimeout(() => {
        audio.pause();
    }, 25);

    await performSmoothSkip(audio, 60, barra, null, {
        duration: 3.0,
        audioBuffer: fakeBuffer,
        handoffPrerollMs: 5
    });

    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 500, `expected immediate abort on pause, took ${elapsed}ms`);
    assert.equal(audio.currentTime, 10, 'must not seek main audio after user paused');
    assert.equal(getAudioContext(audio).sourceGainNode.gain.value, 0.6, 'main gain must be restored after abort');

    releaseAudioContext(audio);
});

test('performSmoothSkip para crossfade de SmoothLoop ativo, limpa regiao de loop antiga e espelha filtros do destino', async () => {
    const audio = audioFalso({ currentTime: 18 });
    const barra = { audio };
    initializeSelectedRegions(barra, [
        { id: 'loop-reg', start: 10, end: 20, effects: ['smoothLoop'], effectSettings: {} },
        { id: 'dest-reg', start: 50, end: 80, effects: ['lowpass', 'speed'], effectSettings: { lowpass: { frequency: 600, Q: 1.2 }, speed: { speedFactor: 1.25 } } }
    ]);
    barra.runtimeEffectRegionIds = { smoothLoop: 'loop-reg' };
    initializeAudioContext(audio, 0.9);
    // Simulate SmoothLoop having attenuated main gain mid-crossfade
    const mainGain = getAudioContext(audio).sourceGainNode;
    mainGain.gain.value = 0.1;

    let stopCrossfadeCalled = false;
    let destinationSynced = false;
    const fakeEffects = {
        isCrossfading: () => true,
        stopCrossfade: () => {
            stopCrossfadeCalled = true;
            mainGain.gain.value = 0.9;
        },
        getActiveEffectKeys: () => ['smoothLoop']
    };
    const fakeBuffer = { duration: 120, sampleRate: 48000, numberOfChannels: 2 };
    const chamadasAntes = ctx.chamadas.length;

    await performSmoothSkip(audio, 55, barra, fakeEffects, {
        duration: 0.05,
        audioBuffer: fakeBuffer,
        handoffPrerollMs: 5,
        onDestinationSeeked: () => { destinationSynced = true; }
    });

    const novas = ctx.chamadas.slice(chamadasAntes);
    assert.equal(stopCrossfadeCalled, true, 'expected active SmoothLoop crossfade to be stopped first');
    assert.equal(destinationSynced, true, 'expected onDestinationSeeked callback to sync destination effects');
    assert.equal(barra.runtimeEffectRegionIds.smoothLoop, undefined, 'stale loop region must be cleared when jumping outside it');
    assert.equal(mainGain.gain.value, 0.9, 'main gain must reflect restored pre-skip volume, not attenuated 0.1');
    assert.ok(novas.some(c => c[0] === 'biquad.frequency=' && c[1] === 600), 'expected destination lowpass filter mirror');
    assert.ok(novas.some(c => c[0] === 'buffersource.playbackRate=' && c[1] === 1.25), 'expected destination speed playbackRate');

    releaseAudioContext(audio);
});

test('selectTriggeredMarkerEvent e getNextScheduledMarkerEvent disparam Fade To mesmo iniciando dentro da janela de lead-in', () => {
    const markers = [20];
    const events = new Map([[20, { enabled: true, type: 'smoothJump', targetTime: 50, once: false }]]);
    const getEvent = t => events.get(t);

    // Normal crossing of triggerTime (20 - 3.5 = 16.5)
    const normal = selectTriggeredMarkerEvent({
        markers,
        getEvent,
        previousTime: 16.4,
        currentTime: 16.51,
        fadeDuration: 3.5,
        playbackRate: 1
    });
    assert.equal(normal?.markerTime, 20);

    // Seeking/starting at 18.0s (already inside [16.5, 20.0) lead-in window) must STILL fire
    const insideWindow = selectTriggeredMarkerEvent({
        markers,
        getEvent,
        previousTime: 18.0,
        currentTime: 18.05,
        fadeDuration: 3.5,
        playbackRate: 1
    });
    assert.equal(insideWindow?.markerTime, 20);

    // Scheduler must wake immediately when inside the lead-in window
    const scheduled = getNextScheduledMarkerEvent({
        markers,
        getEvent,
        currentTime: 18.0,
        fadeDuration: 3.5,
        playbackRate: 1
    });
    assert.equal(scheduled?.markerTime, 20);
    assert.equal(scheduled?.wakeAtTime, 18.0);
});
