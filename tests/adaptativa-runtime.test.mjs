// MA11a: a composição como fonte de sessão do player. Runtime com contexto falso; comandos globais reais (player, fades,
// cenas e mesa) sobre o DOM falso de studio-integracao.
const elementoFalso = () => ({
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => {},
    classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} },
    querySelector: () => null, querySelectorAll: () => [], replaceChildren: () => {}, appendChild: () => {}, removeChild: () => {},
    append: () => {}, setAttribute: () => {}, removeAttribute: () => {}, remove: () => {}, dataset: {}, style: {}, value: '', defaultValue: '',
});
globalThis.document = {
    body: elementoFalso(), getElementById: () => elementoFalso(), querySelector: () => elementoFalso(), querySelectorAll: () => [],
    createElement: () => {
        const el = elementoFalso();
        const filhos = [];
        el.append = (...f) => filhos.push(...f);
        el.querySelector = (sel) => filhos.find((f) => sel === `.${f.className}`) ?? null;
        return el;
    }, addEventListener: () => {}, dispatchEvent: () => {},
};
globalThis.window = { addEventListener: () => {} };
const armazem = new Map();
globalThis.localStorage = {
    getItem: (k) => armazem.get(k) ?? null, setItem: (k, v) => { armazem.set(k, String(v)); },
    removeItem: (k) => armazem.delete(k), clear: () => armazem.clear(),
};
globalThis.Audio = class {
    constructor(src) { this.src = src; this.paused = true; this.currentTime = 0; this.volume = 1; this.duration = 1; }
    addEventListener() {} removeEventListener() {} load() {} pause() { this.paused = true; } removeAttribute() {}
    play() { this.paused = false; return Promise.resolve(); }
};

const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { criarPreparador } = await import('../adaptativa/preparo.js');
const { criarRuntimeAdaptativo } = await import('../adaptativa/runtime.js');
const { haFonteDeSessaoTocando, limparFontesDeSessaoParaTestes } = await import('../mixing/fonte-sessao.mjs');
const { criarContextoFalso } = await import('./fixtures/contexto-audio-falso.mjs');
const { dadosCasaVazia, QUADROS_CASA_VAZIA: QUADROS, TAXA_CASA_VAZIA: TAXA } = await import('./fixtures/adaptativa-casa-vazia.mjs');

const silencio = new Float32Array(QUADROS);
const referencia = { publicacaoId: 'pub-viva', versao: 1, compositionId: 'casa-vazia', revision: 1, modo: /** @type {const} */ ('completo') };
const faixaReserva = { songId: 'reserva', title: 'Taverna Viva', publicacaoId: 'pub-viva', publicacaoVersao: 1, regions: [{ start: 0, end: 4, active: true, effects: ['loop'] }] };

function montar(extra = {}) {
    limparFontesDeSessaoParaTestes();
    const ctx = criarContextoFalso();
    const mestre = ctx.createGain();
    const tiques = new Set();
    /** @type {Array<() => void>} */
    const esperas = [];
    const runtime = criarRuntimeAdaptativo({
        abrirSaida: () => ({ contexto: ctx, entrada: mestre }),
        preparador: criarPreparador({ decodificar: async () => ({ canais: [silencio.slice()], sampleRate: TAXA }) }),
        agendarRepeticao: (fn) => { tiques.add(fn); return () => tiques.delete(fn); },
        esperar: () => new Promise((r) => esperas.push(r)),
        ...extra,
    });
    const dados = dadosCasaVazia();
    dados.transitions = dados.transitions.filter((t) => t.id === 'padrao');
    const pedido = {
        dados, sampleRate: TAXA,
        canais: dados.layers.map((c) => ({ layerId: c.id, hash: `h-${c.id}`, sampleRate: TAXA, channelCount: 1, frames: QUADROS, bytesComprimidos: 1000 })),
    };
    const tocar = async () => {
        assert.equal((await runtime.preparar(pedido)).ok, true);
        assert.equal((await runtime.iniciar({ referencia, faixaReserva })).ok, true);
    };
    const ganhoProprio = () => ctx.log.ganhos.find((g) => g.conexoes.includes(mestre));
    const soar = () => ctx.log.fontes.filter((f) => f.fim === null).length;
    return { ctx, mestre, runtime, tocar, esperas, ganhoProprio, soar };
}

test('MA11a: o pacote toca por um ganho próprio no mestre e se registra como fonte de sessão', async () => {
    const m = montar();
    assert.equal(haFonteDeSessaoTocando(), false);
    await m.tocar();
    assert.equal(haFonteDeSessaoTocando(), true);
    assert.equal(m.runtime.modoAtual(), 'completo');
    assert.ok(m.ganhoProprio(), 'a saída passa por um ganho ligado ao mestre (volume, duck e tap continuam valendo)');
    m.runtime.pausar();
    assert.equal(m.runtime.tocando(), true, 'pausado ainda precisa de um parar');
    m.runtime.retomar();
    await m.runtime.parar();
    assert.equal(haFonteDeSessaoTocando(), false);
    assert.equal(m.soar(), 0);
    assert.equal(m.runtime.modoAtual(), null);
});

test('MA11a: parar com fade desce o ganho próprio e só depois para; iniciar no meio desfaz o fade', async () => {
    const m = montar();
    await m.tocar();
    const g = m.ganhoProprio().gain;
    const t0 = m.ctx.currentTime;
    const parando = m.runtime.parar({ ms: 500 });
    assert.equal(g.valorEm(t0 + 0.25), 0.5);
    assert.equal(g.valorEm(t0 + 0.5), 0);
    assert.equal(m.runtime.tocando(), true, 'até o fim do fade ainda toca');
    m.esperas.shift()();
    await parando;
    assert.equal(m.runtime.tocando(), false);
    assert.equal(m.soar(), 0);
    assert.equal(g.valorEm(m.ctx.currentTime + 1), 1, 'o ganho volta a 1 para o próximo início');

    await m.tocar();
    const segunda = m.runtime.parar({ ms: 800 });
    await m.runtime.preparar({ dados: dadosCasaVazia(), sampleRate: TAXA, canais: dadosCasaVazia().layers.map((c) => ({ layerId: c.id, hash: `x-${c.id}`, sampleRate: TAXA, channelCount: 1, frames: QUADROS, bytesComprimidos: 1000 })) });
    assert.equal((await m.runtime.iniciar({ referencia, faixaReserva })).ok, true);
    m.esperas.shift()();
    await segunda;
    assert.equal(m.runtime.tocando(), true, 'o fade velho não para a composição nova');
    assert.equal(g.valorEm(m.ctx.currentTime + 2), 1);
});

test('MA11a: captura e mesa online: referência com a faixa da reserva; modo informado à mesa', async () => {
    const registros = [];
    const m = montar({ registrarNaMesa: (s) => { registros.push(s); return () => registros.splice(registros.indexOf(s), 1); } });
    const { capturarFontesDeSessao } = await import('../mixing/fonte-sessao.mjs');
    assert.deepEqual(capturarFontesDeSessao(), []);
    await m.tocar();
    assert.deepEqual(capturarFontesDeSessao(), [{ adaptativa: referencia, faixa: faixaReserva }]);
    assert.equal(registros[0].modoAtual(), 'completo');
    assert.equal(registros[0].escolha(), 'completo');
    m.runtime.descartar();
    assert.equal(registros.length, 0);
    assert.equal(haFonteDeSessaoTocando(), false);
    assert.equal(m.soar(), 0);
});

test('MA11a: parar tudo, fade geral, pedido da Mesa, troca de música e limpar a biblioteca calam o pacote', async () => {
    const { stopAllWithFade, clearAllSongs } = await import('../player.js');
    const { pedidoDeParar } = await import('../mesa.js');

    let m = montar();
    await m.tocar();
    await stopAllWithFade(0);
    assert.equal(m.runtime.tocando(), false, 'parar tudo');
    assert.equal(m.soar(), 0);

    m = montar();
    await m.tocar();
    const fade = stopAllWithFade(300);
    m.esperas.shift()();
    await fade;
    assert.equal(m.runtime.tocando(), false, 'fade geral');

    m = montar();
    await m.tocar();
    const mesa = pedidoDeParar({ ms: 0 });
    assert.deepEqual(await mesa, { ok: true });
    assert.equal(m.runtime.tocando(), false, 'pedido de parar da Mesa');

    // troca de música (corte e fade) pelo módulo de fades, com um contexto falso que não desenha nada
    const { criarFades } = await import('../mixing/fades.js');
    const { registerSongState, removeSongState } = await import('../song-state.mjs');
    const audioFalso = { paused: true, currentTime: 0, volume: 1 };
    registerSongState('vento', { id: 'vento', audio: audioFalso, element: elementoFalso(), status: 'stopped', volume: 1, currentTime: 0 });
    const fades = criarFades({
        duckBtn: null, masterVolumeSlider: null, mixMudou: () => {}, getSongElement: () => elementoFalso(), pauseAudioImmediately: () => {},
        updatePlayerUI: () => {}, ensureSongAudio: () => audioFalso, applyAudioSeek: () => {}, playAudioSafely: async () => { audioFalso.paused = false; },
    });
    m = montar();
    await m.tocar();
    fades.cutTo('vento');
    await new Promise((r) => setImmediate(r));
    assert.equal(m.runtime.tocando(), false, 'corte para outra música');

    audioFalso.paused = true;
    m = montar();
    await m.tocar();
    fades.fadeTo('vento');
    assert.equal(m.runtime.tocando(), true, 'o fade para outra música leva o pacote junto, sem cortar');
    m.esperas.shift()();
    await new Promise((r) => setImmediate(r));
    assert.equal(m.runtime.tocando(), false);
    removeSongState('vento');

    // abrir um preset limpa a biblioteca
    m = montar();
    await m.tocar();
    clearAllSongs();
    await new Promise((r) => setImmediate(r));
    assert.equal(m.runtime.tocando(), false, 'abrir um preset limpa a biblioteca e cala o pacote');
});

test('MA11a: "Salvar mix atual" guarda o pacote e a reserva uma vez só', async () => {
    const { captureCurrentMix } = await import('../scenes.js');
    const m = montar();
    assert.equal(captureCurrentMix().adaptativa, null);
    await m.tocar();
    const { tracks, adaptativa } = captureCurrentMix();
    assert.deepEqual(adaptativa, referencia);
    assert.equal(tracks.filter((t) => t.publicacaoId === 'pub-viva').length, 1);
    assert.deepEqual(tracks[0], faixaReserva);
    await m.runtime.parar();
});
