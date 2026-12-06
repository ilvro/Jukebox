import { test } from 'node:test';
import assert from 'node:assert/strict';

// the effects use these browser globals
globalThis.requestAnimationFrame = () => 0;
console.log = () => {};

const { criarMotor, estadoDaFaixa } = await import('../mixing/motor.js');
const {
    setTrackVolume,
    getTrackVolume,
    initializeAudioContext,
    getAudioContext,
    releaseAudioContext,
    muteTrackForPause,
    unmuteTrackForPlay
} = await import('../mixing/audio-context.js');
const { EffectsRegistry } = await import('../mixing/effects-registry.js');
const { initializeSelectedRegions } = await import('../mixing/selection-regions.js');

const PARAMETROS = new Set(['gain', 'frequency', 'Q', 'delayTime', 'detune', 'pan', 'threshold', 'ratio', 'knee', 'attack', 'release']);

function criarParametro(chamadas, nome) {
    const param = { value: 0 };
    return new Proxy(param, {
        get(alvo, prop) {
            if (prop in alvo) return alvo[prop];
            return (...args) => { chamadas.push([`${nome}.${String(prop)}`, ...args]); };
        },
        set(alvo, prop, valor) { alvo[prop] = valor; if (prop === 'value') chamadas.push([`${nome}=`, valor]); return true; }
    });
}

function criarNo(chamadas, tipo) {
    const parametros = {};
    const proprios = {};
    return new Proxy({ tipo }, {
        get(alvo, prop) {
            if (prop in alvo) return alvo[prop];
            if (prop in proprios) return proprios[prop];
            if (PARAMETROS.has(prop)) return parametros[prop] ??= criarParametro(chamadas, `${tipo}.${prop}`);
            if (prop === 'connect' || prop === 'disconnect') {
                return (...args) => { chamadas.push([`${tipo}.${prop}`, ...args.map(a => a?.tipo ?? a)]); return args[0]; };
            }
            if (prop === 'then') return undefined;
            return (...args) => { chamadas.push([`${tipo}.${String(prop)}`]); };
        },
        set(alvo, prop, valor) { proprios[prop] = valor; return true; }
    });
}

function criarContextoFalso() {
    const chamadas = [];
    const contexto = {
        chamadas,
        currentTime: 0,
        sampleRate: 48000,
        state: 'running',
        destination: criarNo(chamadas, 'destino'),
        createMediaElementSource: () => criarNo(chamadas, 'fonte'),
    };
    return new Proxy(contexto, {
        get(alvo, prop) {
            if (prop in alvo) return alvo[prop];
            if (typeof prop === 'string' && prop.startsWith('create')) {
                return () => criarNo(chamadas, prop.slice(6).toLowerCase());
            }
            return undefined;
        }
    });
}

function audioFalso() {
    const ouvintes = {};
    return {
        volume: 1,
        playbackRate: 1,
        currentTime: 0,
        paused: false,
        addEventListener: (nome, fn) => { (ouvintes[nome] ??= new Set()).add(fn); },
        removeEventListener: (nome, fn) => { ouvintes[nome]?.delete(fn); },
    };
}

// the mixing module keeps one context per page, so every test shares this one
const ctx = criarContextoFalso();
const motor = criarMotor({ audioContext: ctx, tempoDeRemocao: 0.01 });

const REGIAO = {
    id: 'r1', start: 10, end: 20, active: true, color: '#4a9eff',
    effects: ['echo'], effectSettings: { echo: { delay: 0.3 } },
    playAndFadeOut: false, playAndStop: false
};

test('aplicar liga efeitos, ajustes e regioes e estado volta igual', () => {
    const audio = audioFalso();
    const faixa = motor.prepararFaixa(audio);
    faixa.aplicar({
        volume: 0.4,
        efeitos: ['lowpass', 'tremolo'],
        ajustes: { lowpass: { frequency: 900, Q: 2 } },
        regioes: [REGIAO]
    });
    const estado = faixa.estado();
    assert.equal(audio.volume, 1);
    assert.equal(getTrackVolume(audio), 0.4);
    assert.equal(estado.volume, 0.4);
    assert.deepEqual(estado.efeitos.sort(), ['lowpass', 'tremolo']);
    assert.equal(estado.ajustes.lowpass.frequency, 900);
    assert.equal(estado.ajustes.lowpass.Q, 2);
    assert.deepEqual(estado.regioes, [REGIAO]);
    faixa.soltar();
    assert.equal(audio.volume, 0.4);
});

test('estadoDaFaixa le uma faixa do Jukebox e outra faixa reproduz o mesmo estado', () => {
    // "master" track: the motor stands in for the interface's setupAudioEffects
    const mestreAudio = audioFalso();
    const mestre = motor.prepararFaixa(mestreAudio);
    mestre.aplicar({ volume: 0.7, efeitos: ['highpass'], ajustes: { highpass: { frequency: 500 } }, regioes: [REGIAO] });
    const audioEffects = {
        getActiveEffectKeys: () => mestre.registro.getActiveEffectKeys(),
        getEffectSettings: () => mestre.registro.getEffectSettings()
    };
    const lido = estadoDaFaixa({ audio: mestreAudio, audioEffects, progressBar: mestre.barra });

    const jogadorAudio = audioFalso();
    const jogador = motor.prepararFaixa(jogadorAudio);
    jogador.aplicar(lido);
    assert.deepEqual(jogador.estado(), lido);
    assert.equal(jogadorAudio.volume, 1);
    assert.equal(getTrackVolume(jogadorAudio), 0.7);
    mestre.soltar();
    jogador.soltar();
    assert.equal(jogadorAudio.volume, 0.7);
});

test('aplicar o mesmo estado nao chama nada', () => {
    const audio = audioFalso();
    const faixa = motor.prepararFaixa(audio);
    const estado = { volume: 0.5, efeitos: ['lowpass'], ajustes: { lowpass: { frequency: 1200 } }, regioes: [REGIAO] };
    faixa.aplicar(estado);
    const antes = ctx.chamadas.length;
    faixa.aplicar(JSON.parse(JSON.stringify(estado)));
    assert.equal(ctx.chamadas.length, antes);
    faixa.soltar();
});

test('desligar um filtro passa pela saida gradual e ligar de novo funciona', async () => {
    const audio = audioFalso();
    const faixa = motor.prepararFaixa(audio);
    faixa.aplicar({ efeitos: ['lowpass'] });
    const filtro = faixa.registro.effects.lowpass;
    assert.ok(filtro.active);
    const antes = ctx.chamadas.length;
    faixa.aplicar({ efeitos: [] });
    assert.equal(filtro.active, false);
    // gradual: the cutoff ramps to neutral and the nodes stay connected until the timer
    const novas = ctx.chamadas.slice(antes).map(c => c[0]);
    assert.ok(novas.includes('biquadfilter.frequency.exponentialRampToValueAtTime'), novas.join());
    assert.ok(filtro.pendingRemovalCleanup, 'removal is pending');
    await new Promise(r => setTimeout(r, 80));
    assert.equal(filtro.pendingRemovalCleanup, null);
    faixa.aplicar({ efeitos: ['lowpass'] });
    assert.ok(filtro.active);
    faixa.soltar();
});

test('efeito desconhecido e ignorado e soltar desliga tudo', () => {
    const audio = audioFalso();
    const faixa = motor.prepararFaixa(audio);
    faixa.aplicar({ efeitos: ['nao-existe', 'echo'] });
    assert.deepEqual(faixa.registro.getActiveEffectKeys(), ['echo']);
    faixa.soltar();
    assert.deepEqual(faixa.registro.getActiveEffectKeys(), []);
    faixa.aplicar({ efeitos: ['echo'] }); // after soltar, nothing happens
    assert.deepEqual(faixa.registro.getActiveEffectKeys(), []);
});

test('volumeMestre muda o ganho do destino compartilhado', () => {
    motor.volumeMestre(0.3);
    assert.ok(ctx.chamadas.some(c => c[0] === 'gain.gain=' && c[1] === 0.3));
});

test('ativar e desativar smoothLoop em faixa lazy preserva o volume sem dupla atenuacao', () => {
    const audio = audioFalso();
    audio.duration = 60;
    const barra = { audio };
    initializeSelectedRegions(barra, [{ ...REGIAO, effects: ['smoothLoop'] }]);

    setTrackVolume(audio, 0.35);
    assert.equal(getTrackVolume(audio), 0.35);
    assert.equal(audio.volume, 0.35);

    const registro = new EffectsRegistry(audio, barra, { lazyAudioContext: true });
    registro.activateEffect('smoothLoop');

    const webAudio = getAudioContext(audio);
    assert.equal(audio.volume, 1);
    assert.equal(webAudio.sourceGainNode.gain.value, 0.35);
    assert.equal(getTrackVolume(audio), 0.35);

    // Deactivating before any crossfade runs must not reset sourceGainNode to 1.
    registro.deactivateEffect('smoothLoop');
    assert.equal(webAudio.sourceGainNode.gain.value, 0.35);
    assert.equal(getTrackVolume(audio), 0.35);

    releaseAudioContext(audio);
});

test('muteTrackForPause silencia via pauseGate sem mutar HTMLMediaElement nem perder volume', () => {
    // Plain <audio> (without Web Audio attached) must never have audio.muted toggled
    // during pause/play, because WebKitGTK 2.54+/GStreamer can leave it stuck muted on resume.
    const plainAudio = audioFalso();
    plainAudio.muted = false;
    setTrackVolume(plainAudio, 0.7);
    muteTrackForPause(plainAudio);
    assert.equal(plainAudio.muted, false);
    assert.equal(getTrackVolume(plainAudio), 0.7);
    unmuteTrackForPlay(plainAudio);
    assert.equal(plainAudio.muted, false);
    releaseAudioContext(plainAudio);

    const audio = audioFalso();
    audio.muted = false;
    initializeAudioContext(audio, 0.6);
    const webAudio = getAudioContext(audio);
    assert.equal(webAudio.pauseGateNode.gain.value, 1);

    const antes = ctx.chamadas.length;
    muteTrackForPause(audio);
    const chamadasMute = ctx.chamadas.slice(antes);
    assert.equal(audio.muted, false);
    assert.equal(getTrackVolume(audio), 0.6);
    assert.ok(chamadasMute.some(c => c[0] === 'gain.gain.linearRampToValueAtTime' && c[1] === 0));

    // Restoring track volume right after pause (as stopSong/fadeOut do) must not reopen the gate.
    const antesVol = ctx.chamadas.length;
    setTrackVolume(audio, 0.6);
    const chamadasVol = ctx.chamadas.slice(antesVol);
    assert.equal(audio.muted, false);
    assert.ok(!chamadasVol.some(c => c[0] === 'gain.gain.linearRampToValueAtTime' && c[1] === 1));

    const antesPlay = ctx.chamadas.length;
    unmuteTrackForPlay(audio);
    const chamadasPlay = ctx.chamadas.slice(antesPlay);
    assert.equal(audio.muted, false);
    assert.ok(chamadasPlay.some(c => c[0] === 'gain.gain.linearRampToValueAtTime' && c[1] === 1));

    // External mute (e.g. ReverseEffect) is preserved across pause/play gate transitions.
    audio.muted = true;
    muteTrackForPause(audio);
    unmuteTrackForPlay(audio);
    assert.equal(audio.muted, true);

    releaseAudioContext(audio);
});

test('smoothLoop persiste crossfadeDuration, roteia por dry/wet e respeita playbackRate', async () => {
    const FakeAudio = class {
        constructor(src) {
            this.src = src;
            this.readyState = 4;
            this.currentTime = 0;
            this.playbackRate = 1;
            this.preservesPitch = true;
            this.volume = 1;
            this.muted = false;
            this.seeking = false;
            this._listeners = new Map();
        }
        addEventListener(type, fn) {
            if (!this._listeners.has(type)) this._listeners.set(type, new Set());
            this._listeners.get(type).add(fn);
        }
        removeEventListener(type, fn) { this._listeners.get(type)?.delete(fn); }
        load() {}
        pause() {}
        removeAttribute() {}
        async play() {}
    };
    const prevAudio = globalThis.Audio;
    const prevHTMLMediaElement = globalThis.HTMLMediaElement;
    globalThis.Audio = FakeAudio;
    globalThis.HTMLMediaElement = { HAVE_METADATA: 1 };

    let registro = null;
    const audio = audioFalso();
    try {
        audio.src = 'blob:fake-loop';
        audio.duration = 60;
        audio.playbackRate = 2;
        audio.currentTime = 18.5; // 1.5s media time = 0.75s wall time at 2x
        const barra = { audio };
        initializeSelectedRegions(barra, [{ ...REGIAO, start: 10, end: 20, effects: ['smoothLoop'] }]);

        registro = new EffectsRegistry(audio, barra);
        registro.setEffectSettings({ smoothLoop: { crossfadeDuration: 1.25 } });
        assert.equal(registro.getEffectSettings().smoothLoop.crossfadeDuration, 1.25);

        // Clamping bounds
        registro.setEffectSettings({ smoothLoop: { crossfadeDuration: 99 } });
        assert.equal(registro.getEffectSettings().smoothLoop.crossfadeDuration, 6);
        registro.setEffectSettings({ smoothLoop: { crossfadeDuration: 0.001 } });
        assert.equal(registro.getEffectSettings().smoothLoop.crossfadeDuration, 0.05);

        // Set crossfade to 1.0s wall time; at 2x speed, 1.5s media remaining = 0.75s wall <= 1.0s triggers crossfade
        registro.setEffectSettings({ smoothLoop: { crossfadeDuration: 1.0 } });
        const chamadasAntes = ctx.chamadas.length;
        registro.activateEffect('smoothLoop');
        await new Promise(r => setTimeout(r, 80));

        const novasChamadas = ctx.chamadas.slice(chamadasAntes);
        const crossfadeConnects = novasChamadas.filter(c => c[0] === 'gain.connect');
        // Crossfade gain must connect to dryGainNode and wetGainNode (both 'gain'), not directly to destino
        assert.ok(crossfadeConnects.length >= 2, 'crossfadeGain should connect to both dry and wet gain nodes');
        assert.ok(
            !crossfadeConnects.some(c => c[1] === 'destino'),
            'crossfadeGain must not bypass effects directly to destination'
        );
        // Curve duration scheduled must reflect wall-clock remaining (0.75s), not media remaining (1.5s)
        const curveCall = novasChamadas.find(c => c[0] === 'gain.gain.setValueCurveAtTime');
        assert.ok(curveCall, 'expected crossfade gain curve to be scheduled');
        assert.ok(Math.abs(curveCall[3] - 0.75) < 0.05, `expected ~0.75s wall duration, got ${curveCall[3]}`);
    } finally {
        registro?.deactivateEffect('smoothLoop');
        releaseAudioContext(audio);
        globalThis.Audio = prevAudio;
        globalThis.HTMLMediaElement = prevHTMLMediaElement;
    }
});

test('smoothLoop usa AudioBufferSourceNode quando audioBuffer esta disponivel (sem silencio de standby)', async () => {
    let registro = null;
    const audio = audioFalso();
    try {
        audio.src = '';
        audio.duration = 60;
        audio.playbackRate = 1;
        audio.currentTime = 18.5; // 1.5s remaining, crossfade 2.0s -> triggers immediately
        const barra = { audio };
        initializeSelectedRegions(barra, [{ ...REGIAO, start: 10, end: 20, effects: ['smoothLoop'] }]);

        registro = new EffectsRegistry(audio, barra);
        const smoothLoop = registro.effects.smoothLoop;
        smoothLoop.setCrossfadeDuration(2.0);
        // Simulate decoded AudioBuffer ready
        const fakeBuffer = { duration: 60, sampleRate: 48000, numberOfChannels: 2 };
        const chamadasAntes = ctx.chamadas.length;
        registro.activateEffect('smoothLoop');
        smoothLoop.audioBuffer = fakeBuffer;

        await new Promise(r => setTimeout(r, 80));

        const novasChamadas = ctx.chamadas.slice(chamadasAntes);
        assert.ok(
            novasChamadas.some(c => c[0] === 'buffersource.start'),
            'expected AudioBufferSourceNode.start to be called for zero-silence crossfade'
        );
        const curveCall = novasChamadas.find(c => c[0] === 'gain.gain.setValueCurveAtTime');
        assert.ok(curveCall, 'expected equal-power crossfade curve to be scheduled');
        assert.ok(Math.abs(curveCall[3] - 1.5) < 0.05, `expected ~1.5s crossfade curve, got ${curveCall[3]}`);
    } finally {
        registro?.deactivateEffect('smoothLoop');
        releaseAudioContext(audio);
    }
});

test('initializeAudioContext normaliza audio.volume para 1 antes de createMediaElementSource quando pausado', () => {
    const audio = audioFalso();
    audio.paused = true;
    audio.duration = 60;
    const barra = { audio };
    initializeSelectedRegions(barra, [{ ...REGIAO, effects: ['smoothLoop'] }]);

    setTrackVolume(audio, 0.4);
    assert.equal(audio.volume, 0.4);

    let volumeNoAnexo = null;
    const originalCreateSource = ctx.createMediaElementSource.bind(ctx);
    ctx.createMediaElementSource = (el) => {
        volumeNoAnexo = el.volume;
        return originalCreateSource(el);
    };

    try {
        initializeAudioContext(audio);
        assert.equal(volumeNoAnexo, 1, 'audio.volume deve estar em 1 antes de anexar MediaElementAudioSourceNode');
        const webAudio = getAudioContext(audio);
        assert.equal(webAudio.sourceGainNode.gain.value, 0.4);
        assert.equal(getTrackVolume(audio), 0.4);

        unmuteTrackForPlay(audio);
        audio.paused = false;

        // Subsequent Smooth Loop activation must reuse the already-attached graph
        // without re-creating the media source or changing track gain.
        volumeNoAnexo = null;
        const registro = new EffectsRegistry(audio, barra, { lazyAudioContext: true });
        registro.activateEffect('smoothLoop');
        assert.equal(volumeNoAnexo, null, 'ativar smoothLoop nao deve reanexar MediaElementAudioSourceNode');
        assert.equal(webAudio.sourceGainNode.gain.value, 0.4);
        assert.equal(audio.volume, 1);
        registro.deactivateEffect('smoothLoop');
    } finally {
        ctx.createMediaElementSource = originalCreateSource;
        releaseAudioContext(audio);
    }
});
