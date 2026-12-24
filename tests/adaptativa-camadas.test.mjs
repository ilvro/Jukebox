import test from 'node:test';
import assert from 'node:assert/strict';

import { CODIGOS_ADAPTATIVA as C } from '../adaptativa/documento.mjs';
import { podePublicar, validarComposicao } from '../adaptativa/validacao.mjs';
import { medirCanais, verificarAlinhamento, verificarSomaReferencia } from '../adaptativa/camadas.mjs';
import { analisarCamada } from '../adaptativa/preparo.js';
import { definirFonteCamada, registrarAnalise } from '../studio/adaptativa/edicao.mjs';
import { aplicarComando } from '../studio/comandos.mjs';
import { dadosCasaVazia, projetoCasaVazia } from './fixtures/adaptativa-casa-vazia.mjs';

const N = 4800;
const onda = (/** @type {number} */ atraso = 0, escala = 1) => Float32Array.from({ length: N }, (_, i) => (i - atraso >= 0 ? Math.sin((i - atraso) * 0.05) * 0.25 * escala : 0));
const codigos = (/** @type {{codigo: string}[]} */ ps) => ps.map((p) => p.codigo);
const bloqueios = (/** @type {{aviso?: boolean}[]} */ ps) => ps.filter((p) => !p.aviso);
const pub = (/** @type {any} */ d, /** @type {any} */ projeto = projetoCasaVazia(d)) => validarComposicao(d, { projeto });
const grupoIN03 = (/** @type {any} */ offsets, aceito) => ({
    id: 'g1', composition: 'stems', originSourceId: 'src-ambiente', sampleRate: 48000, lengthFrames: 768000 + 100,
    members: Object.entries(offsets).map(([id, offsetFrames]) => ({ sourceId: id, role: id, offsetFrames })),
    ...(aceito ? { acceptance: { toleranceFrames: 0, driftFrames: {} } } : {}),
});
const comGrupo = (/** @type {any} */ d, /** @type {any} */ grupo) => {
    d.groupId = 'g1';
    const projeto = projetoCasaVazia(d);
    projeto.extensions.instrumentos = { schemaVersion: 1, data: { groups: [grupo], takes: [], scores: [], recipes: [] } };
    return projeto;
};

test('soma dos stems bate com a referência; versão atrasada em 1 quadro falha', () => {
    const a = onda(0, 1);
    const b = onda(0, 0.5);
    const ref = Float32Array.from(a, (v, i) => v * 0.8 + b[i] * 0.5);
    const ok = verificarSomaReferencia([[a], [b]], [0.8, 0.5], [ref, ref]);
    assert.equal(ok.ok, true, 'mono duplicado em L/R');
    const atrasado = verificarSomaReferencia([[onda(1, 1)], [b]], [0.8, 0.5], [ref, ref]);
    assert.equal(atrasado.ok, false);
    assert.ok(atrasado.erroMaximo > 1e-3);
    assert.ok(atrasado.quadroPior >= 0 && atrasado.quadroPior < N);
    assert.equal(verificarSomaReferencia([[a]], [1], [ref.subarray(0, 10)]).ok, false);
});

test('medirCanais devolve pico, quadros e canais; amostra não finita dá pico infinito', () => {
    const c = new Float32Array([0.1, -0.7, 0.3]);
    assert.deepEqual(medirCanais([c, new Float32Array([0, 0.2, 0])]), { peak: Math.fround(0.7), frames: 3, channels: 2 });
    assert.equal(medirCanais([new Float32Array([0, NaN])]).peak, Infinity);
});

test('cena de referência (com análises) passa o alinhamento', () => {
    const d = dadosCasaVazia();
    assert.deepEqual(verificarAlinhamento(d, projetoCasaVazia(d)), []);
});

test('camada desalinhada sem grupo bloqueia a publicação', () => {
    const d = dadosCasaVazia();
    d.layers[2].offsetFrames = 1;
    d.layers[2].analysis.frames = 768000; // cobre o loop com o deslocamento
    const r = pub(d);
    assert.deepEqual(r.estruturais, []);
    assert.ok(codigos(r.publicacao).includes(C.CAMADA_DESALINHADA));
    assert.equal(r.publicacao.find((p) => p.codigo === C.CAMADA_DESALINHADA).caminho, 'extensions.adaptativa.data.layers[2].offsetFrames');
    assert.equal(podePublicar(r), false);
    assert.deepEqual(verificarAlinhamento(d, projetoCasaVazia(d), { toleranciaFrames: 1 }), [], 'a tolerância absorve 1 quadro');
});

test('comprimentos divergentes que cobrem o loop são só aviso', () => {
    const d = dadosCasaVazia();
    d.layers[1].analysis.frames = 768000 + 480;
    const r = pub(d);
    assert.deepEqual(codigos(r.publicacao), [C.COMPRIMENTOS_DIVERGENTES]);
    assert.equal(podePublicar(r), true);
});

test('camada que não cobre o loop bloqueia', () => {
    const d = dadosCasaVazia();
    d.layers[0].analysis.frames = 700000;
    const r = pub(d);
    assert.ok(codigos(r.publicacao).includes(C.LOOP_FORA_DAS_FONTES));
    assert.equal(podePublicar(r), false);
});

test('grupo IN03 aceito com offsets coerentes passa; sem acceptance bloqueia', () => {
    const d = dadosCasaVazia();
    const offsets = { 'src-ambiente': 100, 'src-caixa': 100, 'src-cordas': 100, 'src-bateria': 100 };
    // todos deslocados do mesmo valor => relativos à origem são 0: sem acceptance também passa
    assert.deepEqual(pub(d, comGrupo(d, grupoIN03(offsets, false))).publicacao, []);

    const d2 = dadosCasaVazia();
    d2.layers[3].offsetFrames = 100;
    d2.layers[3].analysis.frames = 768000;
    const desloc = { 'src-ambiente': 0, 'src-caixa': 0, 'src-cordas': 0, 'src-bateria': 100 };
    assert.deepEqual(bloqueios(pub(d2, comGrupo(d2, grupoIN03(desloc, true))).publicacao), []);
    const sem = pub(d2, comGrupo(d2, grupoIN03(desloc, false)));
    assert.deepEqual(codigos(bloqueios(sem.publicacao)), [C.GRUPO_NAO_ACEITO]);
    assert.equal(podePublicar(sem), false);

    d2.layers[3].offsetFrames = 0; // ignora o deslocamento do grupo
    assert.deepEqual(codigos(bloqueios(pub(d2, comGrupo(d2, grupoIN03(desloc, true))).publicacao)), [C.CAMADA_DESALINHADA]);
});

test('fonte fora do grupo bloqueia', () => {
    const d = dadosCasaVazia();
    const g = grupoIN03({ 'src-ambiente': 0, 'src-caixa': 0, 'src-cordas': 0 }, true);
    assert.deepEqual(codigos(pub(d, comGrupo(d, g)).publicacao), [C.FONTE_FORA_DO_GRUPO]);
});

test('duas mixagens exclusivas sobrepostas bloqueiam até corrigir o ganho', () => {
    const d = dadosCasaVazia();
    Object.assign(d.layers[0], { mode: 'exclusive', exclusiveGroupId: 'mix' });
    Object.assign(d.layers[2], { mode: 'exclusive', exclusiveGroupId: 'mix' });
    d.states[1].gains.ambiente = 1;
    assert.deepEqual(codigos(pub(d).publicacao), [C.EXCLUSIVAS_SOBREPOSTAS, C.EXCLUSIVAS_SOBREPOSTAS]);
    delete d.states[1].gains.cordas;
    delete d.states[2].gains.ambiente;
    assert.deepEqual(pub(d).publicacao, []);
});

test('análise desatualizada após trocar a fonte, e taxa divergente', () => {
    const d = dadosCasaVazia();
    const projeto = projetoCasaVazia(d);
    projeto.sources[0].hash = 'hash-novo';
    assert.deepEqual(codigos(pub(d, projeto).publicacao), [C.ANALISE_DESATUALIZADA]);
    const d2 = dadosCasaVazia();
    d2.layers[0].analysis.sampleRate = 44100;
    assert.deepEqual(codigos(pub(d2).publicacao), [C.TAXA_DIVERGENTE]);
    const d3 = dadosCasaVazia();
    delete d3.layers[1].analysis;
    assert.deepEqual(codigos(pub(d3).publicacao), [C.CAMADA_NAO_ANALISADA]);
});

test('analysis malformada é estrutural', () => {
    const d = dadosCasaVazia();
    d.layers[0].analysis.peak = NaN;
    d.layers[0].analysis.channels = 40;
    assert.deepEqual(pub(d).estruturais.map((p) => p.caminho), ['extensions.adaptativa.data.layers[0].analysis.channels', 'extensions.adaptativa.data.layers[0].analysis.peak']);
});

test('definirFonteCamada remove a análise; registrarAnalise a grava', () => {
    const projeto = projetoCasaVazia();
    const analise = { sourceHash: 'hash-x', sampleRate: 48000, frames: 10, channels: 1, peak: 0.5 };
    const r = definirFonteCamada(projeto, 'ambiente', 'src-caixa');
    assert.equal(r.ok, true);
    assert.equal('analysis' in r.comando.envelope.data.layers[0], false);
    assert.equal(projeto.extensions.adaptativa.data.layers[0].analysis.peak, 0.2, 'não muta o documento');
    const g = registrarAnalise(projeto, 'ambiente', analise);
    assert.equal(g.ok, true);
    assert.deepEqual(g.comando.envelope.data.layers[0].analysis, analise);
    assert.equal(registrarAnalise(projeto, 'ambiente', { ...analise, peak: NaN }).ok, false);
    assert.equal(registrarAnalise(projeto, 'nada', analise).ok, false);
    assert.equal(typeof aplicarComando, 'function');
});

test('peak da análise alimenta PICO_SOMA_EXCEDE; picosPorCamada tem precedência', () => {
    const d = dadosCasaVazia();
    for (const c of d.layers) c.analysis.peak = 1;
    const r = pub(d);
    assert.ok(codigos(r.publicacao).includes(C.PICO_SOMA_EXCEDE));
    const r2 = validarComposicao(d, { projeto: projetoCasaVazia(d), picosPorCamada: { ambiente: 0.1, caixa: 0.1, cordas: 0.1, bateria: 0.1 } });
    assert.deepEqual(r2.publicacao, []);
});

const pcm = (/** @type {any} */ extra = {}) => ({ originalSampleRate: 48000, channels: 2, originalFrames: N, canais: [onda(), onda(0, 0.5)], ...extra });

test('analisarCamada mede depois de decodificar', async () => {
    const r = await analisarCamada({ decodificar: async () => pcm(), hash: 'h', sampleRate: 48000 });
    assert.deepEqual(r, { ok: true, analysis: { sourceHash: 'h', sampleRate: 48000, frames: N, channels: 2, peak: Math.fround(0.25) } });
    const conv = await analisarCamada({ decodificar: async () => pcm({ originalSampleRate: 24000, originalFrames: N / 2 }), hash: 'h', sampleRate: 48000 });
    assert.equal(conv.ok, true);
});

test('analisarCamada recusa taxa divergente e canais incoerentes', async () => {
    const taxa = await analisarCamada({ decodificar: async () => pcm({ sampleRate: 44100 }), hash: 'h', sampleRate: 48000 });
    assert.deepEqual([taxa.ok, taxa.erro.codigo], [false, 'TAXA_DIVERGENTE']);
    const nao = await analisarCamada({ decodificar: async () => pcm({ originalSampleRate: 44100 }), hash: 'h', sampleRate: 48000 });
    assert.equal(nao.erro.codigo, 'TAXA_DIVERGENTE', 'canais não foram convertidos');
    const ch = await analisarCamada({ decodificar: async () => pcm({ canais: [onda(), new Float32Array(10)] }), hash: 'h', sampleRate: 48000 });
    assert.equal(ch.erro.codigo, 'CANAIS_INVALIDOS');
    const falha = await analisarCamada({ decodificar: async () => { throw new Error('quebrou'); }, hash: 'h', sampleRate: 48000 });
    assert.deepEqual([falha.erro.codigo, falha.erro.mensagem], ['DECODIFICACAO_FALHOU', 'quebrou']);
});

test('analisarCamada respeita o signal', async () => {
    const antes = new AbortController();
    antes.abort();
    let chamou = false;
    const a = await analisarCamada({ decodificar: async () => { chamou = true; return pcm(); }, hash: 'h', sampleRate: 48000, signal: antes.signal });
    assert.deepEqual([a.ok, a.erro.codigo, chamou], [false, 'CANCELADO', false]);
    const durante = new AbortController();
    const b = await analisarCamada({ decodificar: async () => { durante.abort(); return pcm(); }, hash: 'h', sampleRate: 48000, signal: durante.signal });
    assert.equal(b.erro.codigo, 'CANCELADO');
    assert.equal('analysis' in b, false);
});
