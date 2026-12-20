import test from 'node:test';
import assert from 'node:assert/strict';

import { criarClipe, criarFonte, criarGeradorIdSequencial, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { criarRenderizador, CODIGOS_RENDER } from '../studio/renderizador.js';
import { criarGerenciadorRender, ESTADOS_JOB, ETAPAS_JOB, POLITICAS_CAUDA } from '../studio/render-job.mjs';

const TAXA = 48000;
const opc = { gerarId: criarGeradorIdSequencial('j'), agora: () => '2026-12-13T00:00:00.000Z' };

function projeto({ clipes = true } = {}) {
    return criarProjeto({
        id: 'prj',
        sources: [criarFonte({ id: 'a', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: TAXA, channels: 2, originalFrames: 10000 }, opc)],
        tracks: [criarPista({ id: 'p1' }, opc)],
        clips: clipes ? [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 0, durationFrames: 5000 })] : [],
    }, opc);
}

const diferido = () => { let resolver; const promessa = new Promise((r) => { resolver = r; }); return { promessa, resolver }; };

/** Renderizador falso com controle sobre quando cada render termina. */
function renderizadorFalso() {
    const chamadas = [];
    return {
        chamadas,
        estimar: (p) => ({ ok: true, estimativa: { frames: p.fimFrame - p.inicioFrame, caudaFrames: p.politicaCauda === 'preservar-cauda' ? 77 : 0, caudaTruncada: p.politicaCauda === 'preservar-cauda' } }),
        renderizar(p) {
            const d = diferido();
            const registro = { p, ...d, terminou: false };
            chamadas.push(registro);
            p.aoEtapa?.('preparando-fontes');
            p.aoEtapa?.('renderizando');
            return d.promessa.then((r) => { registro.terminou = true; return r; });
        },
    };
}
const sucesso = (frames = 10, requerConfirmacao = false) => ({
    ok: true, frames, canais: [new Float32Array(frames), new Float32Array(frames)],
    analise: { requerConfirmacao, amostrasClipping: requerConfirmacao ? 1 : 0, picoAmostra: 0.5 },
    gerarWav: ({ confirmarClipping = false } = {}) => (requerConfirmacao && !confirmarClipping ? { ok: false, codigo: 'WAV_CLIPPING_NAO_CONFIRMADO', mensagem: 'x' } : { ok: true, bytes: new Uint8Array([1, 2, 3]) }),
});
const tick = () => new Promise((r) => setImmediate(r));

test('job conclui por etapas, sem percentual, e cadastra uma vez', async () => {
    const rf = renderizadorFalso();
    const g = criarGerenciadorRender({ renderizador: rf });
    const estados = [];
    const cadastros = [];
    const job = g.iniciar({ projeto: projeto(), inicioFrame: 0, fimFrame: 100, aoMudar: (s) => estados.push(s.estado), aoConcluir: (res, s) => { cadastros.push([res.wav.length, s.estado]); } });
    await tick();
    rf.chamadas[0].resolver(sucesso());
    const final = await job.concluido;
    assert.equal(final.estado, ESTADOS_JOB.CONCLUIDO);
    assert.equal(final.resultadoValido, true);
    assert.deepEqual(estados.filter((e, i) => estados.indexOf(e) === i), ['estimando', 'preparando-fontes', 'renderizando', 'codificando', 'concluido']);
    assert.ok(!('percentual' in final) && !('progresso' in final));
    assert.equal(final.totalEtapas, ETAPAS_JOB.length);
    assert.deepEqual(cadastros, [[3, 'codificando']]);
    assert.equal(job.obterResultado().wav.length, 3);
    assert.equal(g.obterAtivo(), null);
});

test('edição durante o job não altera o render: documento congelado com a revisão original', async () => {
    const rf = renderizadorFalso();
    const g = criarGerenciadorRender({ renderizador: rf });
    const doc = projeto();
    doc.revision = 7;
    const job = g.iniciar({ projeto: doc, inicioFrame: 0, fimFrame: 100 });
    doc.clips[0].durationFrames = 1;
    doc.clips.push({ ...doc.clips[0], id: 'novo' });
    doc.revision = 8;
    doc.name = 'editado';
    await tick();
    const usado = rf.chamadas[0].p.projeto;
    assert.equal(usado.revision, 7);
    assert.equal(usado.clips.length, 1);
    assert.equal(usado.clips[0].durationFrames, 5000);
    assert.notEqual(usado, doc);
    assert.equal(job.obterEstado().revisao, 7);
    rf.chamadas[0].resolver(sucesso());
    await job.concluido;
});

test('cancelar e iniciar outro: um por vez, o novo espera o anterior terminar de fato', async () => {
    const rf = renderizadorFalso();
    const g = criarGerenciadorRender({ renderizador: rf });
    const cadastros = [];
    const aoConcluir = (_r, s) => { cadastros.push(s.id); };
    const j1 = g.iniciar({ projeto: projeto(), inicioFrame: 0, fimFrame: 100, aoConcluir });
    await tick();
    assert.equal(rf.chamadas.length, 1);
    const j2 = g.iniciar({ projeto: projeto(), inicioFrame: 0, fimFrame: 200, aoConcluir });
    assert.equal(j1.obterEstado().estado, ESTADOS_JOB.CANCELADO);
    assert.equal(j2.obterEstado().estado, ESTADOS_JOB.NA_FILA);
    assert.equal(g.obterAtivo(), j2);
    await tick();
    assert.equal(rf.chamadas.length, 1, 'o segundo render não começa enquanto o primeiro nativo não terminou');
    // O render nativo do primeiro termina depois do cancelamento: nada é cadastrado.
    rf.chamadas[0].resolver(sucesso());
    await j1.liquidado;
    await tick();
    assert.equal(rf.chamadas.length, 2);
    assert.equal(j1.obterEstado().resultadoValido, false);
    assert.equal(j1.obterResultado(), null);
    assert.deepEqual(cadastros, []);
    rf.chamadas[1].resolver(sucesso());
    assert.equal((await j2.concluido).estado, ESTADOS_JOB.CONCLUIDO);
    assert.deepEqual(cadastros, [j2.id]);
    assert.equal(j1.cancelar(), false);
    assert.equal(j2.cancelar(), false); // concluído não cancela
});

test('cancelar na fila ou durante a estimativa nunca chega ao render', async () => {
    const rf = renderizadorFalso();
    const g = criarGerenciadorRender({ renderizador: rf });
    const j1 = g.iniciar({ projeto: projeto(), inicioFrame: 0, fimFrame: 100 });
    await tick();
    const j2 = g.iniciar({ projeto: projeto(), inicioFrame: 0, fimFrame: 100 });
    const j3 = g.iniciar({ projeto: projeto(), inicioFrame: 0, fimFrame: 100 }); // cancela j2 ainda na fila
    assert.equal(j2.obterEstado().estado, ESTADOS_JOB.CANCELADO);
    rf.chamadas[0].resolver(sucesso());
    await tick();
    await tick();
    assert.equal(rf.chamadas.length, 2); // j1 e j3; j2 nunca renderizou
    assert.equal(j1.obterEstado().estado, ESTADOS_JOB.CANCELADO);
    rf.chamadas[1].resolver(sucesso());
    assert.equal((await j3.concluido).estado, ESTADOS_JOB.CONCLUIDO);
});

test('render real atrasado após cancelar: saída descartada, aoConcluir não é chamado, pins liberados', async () => {
    const pins = new Map();
    const fontesPcm = { obterPcm: () => ({ canais: [new Float32Array(10000), new Float32Array(10000)], sampleRate: TAXA, convertedFrames: 10000 }), pinar: (f, d) => { pins.set(f.id, d); return true; }, despinar: (f) => { pins.delete(f.id); } };
    const d = diferido();
    let contextos = 0;
    const fabrica = (c, f) => {
        contextos += 1;
        return { destination: { tipo: 'destino', entradas: [], connect() {}, disconnect() {} }, createBuffer: () => ({ copyToChannel() {} }), createGain: () => ({ gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} }), createBufferSource: () => ({ connect() {}, disconnect() {}, start() {}, stop() {} }), startRendering: () => d.promessa.then(() => ({ getChannelData: () => new Float32Array(f) })) };
    };
    const g = criarGerenciadorRender({ renderizador: criarRenderizador({ criarContextoOffline: fabrica, fontesPcm }) });
    let cadastrou = false;
    const job = g.iniciar({ projeto: projeto({ clipes: false }), inicioFrame: 0, fimFrame: 1000, aoConcluir: () => { cadastrou = true; } });
    for (let i = 0; i < 5 && job.obterEstado().estado !== ESTADOS_JOB.RENDERIZANDO; i += 1) await tick();
    assert.equal(job.obterEstado().estado, ESTADOS_JOB.RENDERIZANDO);
    assert.equal(contextos, 1);
    assert.equal(job.cancelar(), true);
    assert.equal((await job.concluido).estado, ESTADOS_JOB.CANCELADO);
    d.resolver(); // o render nativo termina depois
    await job.liquidado;
    assert.equal(cadastrou, false);
    assert.equal(job.obterEstado().resultadoValido, false);
    assert.equal(job.obterResultado(), null);
    assert.equal(pins.size, 0);
});

test('estimativa excedida recusa antes de criar contexto; sugestão só quando as fontes completas cabem', async () => {
    const criados = [];
    const montar = (limiteBytesTrabalho) => criarRenderizador({
        criarContextoOffline: () => { criados.push(1); throw new Error('não deveria criar'); },
        fontesPcm: { obterPcm: () => null, pinar: () => true, despinar: () => {} },
        limiteBytesTrabalho,
    });
    // Fonte: 10000 quadros x 2 canais = 80.000 bytes de PCM + 80.000 de buffer = 160.000 fixos.
    const clipeLongo = projeto();
    const base = { projeto: clipeLongo, inicioFrame: 0, fimFrame: 5000 };

    // 1) Seleção grande demais, mas o custo fixo cabe: oferece seleção menor, reavaliada.
    const limite = 200000; // sobra 40.000 - 44 para saída: ~3.329 quadros a 12 bytes
    const r1 = montar(limite);
    const e1 = r1.estimar(base);
    assert.equal(e1.ok, false);
    assert.equal(e1.codigo, CODIGOS_RENDER.ORCAMENTO_EXCEDIDO);
    assert.ok(e1.sugestao);
    assert.equal(e1.sugestao.inicioFrame, 0);
    assert.ok(e1.sugestao.frames > 0 && e1.sugestao.frames < 5000);
    assert.equal(r1.estimar({ ...base, fimFrame: e1.sugestao.fimFrame }).ok, true);
    assert.equal(r1.estimar({ ...base, fimFrame: e1.sugestao.fimFrame + 1 }).ok, false);

    // 2) A decodificação das fontes completas não cabe: sem sugestão, mesmo que uma seleção mínima coubesse.
    const r2 = montar(100000);
    const e2 = r2.estimar({ ...base, fimFrame: 1000 });
    assert.equal(e2.ok, false);
    assert.equal(e2.sugestao, null);
    assert.equal(e2.motivoSemSugestao, 'decode-fontes-completas-nao-cabe');

    // 3) Pelo gerenciador: erro com sugestão exposta e nenhum contexto criado.
    const g = criarGerenciadorRender({ renderizador: r1 });
    const job = g.iniciar({ ...base });
    const final = await job.concluido;
    assert.equal(final.estado, ESTADOS_JOB.ERRO);
    assert.equal(final.erro.codigo, CODIGOS_RENDER.ORCAMENTO_EXCEDIDO);
    assert.equal(final.sugestao.frames, e1.sugestao.frames);
    const g2 = criarGerenciadorRender({ renderizador: r2 });
    const final2 = await g2.iniciar({ ...base, fimFrame: 1000 }).concluido;
    assert.equal(final2.sugestao, null);
    assert.equal(criados.length, 0);
});

test('cauda: a política chega ao renderizador com a seleção intacta e o job expõe a cauda estimada', async () => {
    const rf = renderizadorFalso();
    const g = criarGerenciadorRender({ renderizador: rf });
    const job = g.iniciar({ projeto: projeto(), inicioFrame: 100, fimFrame: 900, politicaCauda: POLITICAS_CAUDA.PRESERVAR_CAUDA });
    await tick();
    const s = job.obterEstado();
    assert.equal(s.politicaEfetiva, 'preservar-cauda');
    assert.equal(s.caudaFrames, 77);
    assert.equal(s.caudaTruncada, true);
    assert.equal(rf.chamadas[0].p.fimFrame, 900);
    assert.equal(rf.chamadas[0].p.politicaCauda, 'preservar-cauda');
    rf.chamadas[0].resolver(sucesso());
    await job.concluido;
    const j2 = g.iniciar({ projeto: projeto(), inicioFrame: 0, fimFrame: 10, politicaCauda: 'inexistente' });
    await tick();
    assert.equal(j2.obterEstado().politicaEfetiva, 'corte-exato');
    assert.equal(j2.obterEstado().caudaFrames, 0);
    rf.chamadas[1].resolver(sucesso());
    await j2.concluido;
});

test('clipping: sem confirmação o job conclui sem WAV e aguardando; com confirmação codifica', async () => {
    const rf = renderizadorFalso();
    const g = criarGerenciadorRender({ renderizador: rf });
    const j = g.iniciar({ projeto: projeto(), inicioFrame: 0, fimFrame: 10 });
    await tick();
    rf.chamadas[0].resolver(sucesso(10, true));
    const f = await j.concluido;
    assert.equal(f.estado, ESTADOS_JOB.CONCLUIDO);
    assert.equal(f.aguardandoConfirmacao, true);
    assert.equal(j.obterResultado().wav, null);
    const j2 = g.iniciar({ projeto: projeto(), inicioFrame: 0, fimFrame: 10, confirmarClipping: true });
    await tick();
    rf.chamadas[1].resolver(sucesso(10, true));
    await j2.concluido;
    assert.equal(j2.obterResultado().wav.length, 3);
});

test('falha do renderizador vira estado erro com código', async () => {
    const rf = renderizadorFalso();
    const g = criarGerenciadorRender({ renderizador: rf });
    const j = g.iniciar({ projeto: projeto(), inicioFrame: 0, fimFrame: 10 });
    await tick();
    rf.chamadas[0].resolver({ ok: false, codigo: 'PCM_INDISPONIVEL', mensagem: 'sem pcm' });
    const f = await j.concluido;
    assert.equal(f.estado, ESTADOS_JOB.ERRO);
    assert.deepEqual(f.erro, { codigo: 'PCM_INDISPONIVEL', mensagem: 'sem pcm' });
    assert.equal(f.resultadoValido, false);
});
