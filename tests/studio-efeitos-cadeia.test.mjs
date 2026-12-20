import test from 'node:test';
import assert from 'node:assert/strict';

import { criarClipe, criarFonte, criarGeradorIdSequencial, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { aplicarComando, CODIGOS_COMANDO } from '../studio/comandos.mjs';
import { compilarPlano, calcularCauda } from '../studio/plano-audio.mjs';
import { resumoDaCadeia } from '../studio/efeitos-catalogo.mjs';
import { aplicarEfeitosReferencia } from '../studio/efeitos-referencia.mjs';
import { criarExecucaoAudio } from '../studio/grafo-audio.js';
import { criarRenderizador, CODIGOS_RENDER, POLITICAS_CAUDA } from '../studio/renderizador.js';
import { comandoDesativarIncompativeis, itensIncompativeis, textoEstimativa, resumoResultado } from '../studio/render-ui.mjs';
import { ContextoCalculador } from './contexto-calculador.mjs';

const SR = 48000;
const opc = { gerarId: criarGeradorIdSequencial('x'), agora: () => '2026-12-13T00:00:00.000Z' };
const efeito = (id, tipo, parametros = {}, bypass = false) => ({ id, tipo, bypass, parametros });
const maxDif = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - (b[i] ?? 0))), 0);
const ECO = { delayTime: 0.01, feedback: 0.5, wet: 0.5, dry: 1, lowpass: 20000, stereoWidth: 0.5 };

/** Projeto com um clipe de `dur` quadros na pista p1; a fonte tem um impulso em cada posição de `impulsos`. */
function montar({ efeitos, impulsos = [100], dur = 1000, extraPistas = [] }) {
    const total = 20000;
    const fonte = criarFonte({ id: 'a', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: SR, channels: 2, originalFrames: total }, opc);
    const doc = criarProjeto({
        id: 'prj', sources: [fonte],
        tracks: [criarPista({ id: 'p1', name: 'Voz', effects: efeitos }, opc), ...extraPistas.map((e) => criarPista(e, opc))],
        clips: [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 0, durationFrames: dur })],
    }, opc);
    const canal = new Float32Array(total);
    for (const i of impulsos) canal[i] = 1;
    return { doc, canal, fontesPcm: { obterPcm: () => ({ canais: [canal, canal], sampleRate: SR, convertedFrames: total }), pinar: () => true, despinar: () => {} } };
}
const renderizadorCalc = (fontesPcm, extra = {}) => criarRenderizador({
    criarContextoOffline: (c, frames, sr) => new ContextoCalculador(sr, frames), fontesPcm, ...extra,
});
const entrada = (canal, n) => { const x = new Float64Array(n); x.set(canal.slice(0, n)); return [x, x]; };

test('eco: render com cauda preservada estende a duração, bate com a referência e o corte é o mesmo prefixo', async () => {
    const { doc, canal, fontesPcm } = montar({ efeitos: [efeito('e1', 'echo', ECO)], impulsos: [100, 990] });
    const r = renderizadorCalc(fontesPcm);
    const base = { projeto: doc, inicioFrame: 0, fimFrame: 1000 };
    const corte = await r.renderizar({ ...base, politicaCauda: POLITICAS_CAUDA.CORTE_EXATO });
    const cheio = await r.renderizar({ ...base, politicaCauda: POLITICAS_CAUDA.PRESERVAR_CAUDA });
    assert.equal(corte.ok, true);
    assert.equal(cheio.ok, true);
    assert.equal(corte.frames, 1000);
    assert.equal(corte.caudaFrames, 0);
    // -60 dB: 0,01 s * (1 + floor(log(0,001/0,5)/log(0,5))) = 9 * 480 = 4320 quadros a mais.
    assert.equal(cheio.caudaFrames, 4320);
    assert.equal(cheio.frames, 1000 + 4320);
    assert.equal(cheio.caudaTruncada, false);
    const esperado = aplicarEfeitosReferencia(entrada(canal, 1000).map((x) => { const y = new Float64Array(cheio.frames); y.set(x.subarray(0, 1000)); return y; }), compilarPlano(doc, { inicioFrame: 0, fimFrame: 1000, modo: 'publicacao' }).pistas[0].efeitos, SR);
    assert.ok(maxDif(cheio.canais[0], esperado[0]) < 1e-5 && maxDif(cheio.canais[1], esperado[1]) < 1e-5, 'render = referência do eco');
    assert.ok(maxDif(corte.canais[0], cheio.canais[0].subarray(0, 1000)) < 1e-9, 'cortar é só truncar');
    // Borda: o impulso de 990 só ecoa depois do fim; o corte não o enxerga, a cauda sim.
    const energia = (x, de, ate) => x.subarray(de, ate).reduce((s, v) => s + Math.abs(v), 0);
    assert.ok(energia(cheio.canais[0], 1000, 1500) > 0.01, 'eco do impulso final na cauda');
    assert.ok(Math.max(...cheio.canais[0].subarray(cheio.frames - 480).map(Math.abs)) < 0.004, 'a cauda termina perto de -60 dB');
});

test('eco no começo e busca no meio: o estado do eco começa vazio no ponto da busca', () => {
    const { doc, canal } = montar({ efeitos: [efeito('e1', 'echo', ECO)], impulsos: [0, 400, 600] });
    const plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 3000, modo: 'escuta' });
    const rodar = (deFrame) => {
        const ctx = new ContextoCalculador(SR, 3000);
        const exec = criarExecucaoAudio(ctx, ctx.destination);
        exec.agendarEventos({ plano, bufferDaFonte: () => ({ getChannelData: () => canal, numberOfChannels: 1, length: canal.length }), instanteDoQuadro: (f) => f / SR, deFrame });
        return ctx.renderizar();
    };
    const completo = rodar(0);
    assert.ok(Math.abs(completo[0][0] - 1) < 1e-6 && Math.abs(completo[0][480] - 0.5 * 0.5 * 1 * 1) < 0.5, 'impulso na borda inicial passa seco');
    const busca = rodar(500);
    const efeitos = plano.pistas[0].efeitos;
    const esperado = aplicarEfeitosReferencia(entrada(canal.slice(500, 1000), 500).map((x) => x), efeitos, SR);
    assert.ok(maxDif(busca[0].subarray(500, 1000), esperado[0]) < 1e-5);
    // O eco de 400 (cairia em 880) não aparece na busca, mas aparece no começo do zero.
    assert.ok(Math.abs(completo[0][880]) > 1e-3 && Math.abs(busca[0][880]) < Math.abs(completo[0][880]));
});

test('troca de ordem pelo comando muda documento, plano e grafo; o resultado segue a referência de cada ordem', async () => {
    const { doc, canal, fontesPcm } = montar({ efeitos: [efeito('e1', 'echo', ECO), efeito('f1', 'lowpass', { frequency: 1500, Q: 1 })], impulsos: [100] });
    const mov = aplicarComando(doc, { tipo: 'efeito-mover', pistaId: 'p1', efeitoId: 'f1', indice: 0 }, opc);
    assert.equal(mov.ok, true);
    assert.deepEqual(mov.documento.tracks[0].effects.map((e) => e.id), ['f1', 'e1']);
    const r = renderizadorCalc(fontesPcm);
    const p = { inicioFrame: 0, fimFrame: 1000, politicaCauda: POLITICAS_CAUDA.PRESERVAR_CAUDA };
    for (const d of [doc, mov.documento]) {
        const res = await r.renderizar({ ...p, projeto: d });
        const efeitos = compilarPlano(d, { inicioFrame: 0, fimFrame: 1000, modo: 'publicacao' }).pistas[0].efeitos;
        const x = new Float64Array(res.frames); x.set(canal.subarray(0, 1000));
        const esperado = aplicarEfeitosReferencia([x, x], efeitos, SR);
        assert.ok(maxDif(res.canais[0], esperado[0]) < 1e-5, efeitos.map((e) => e.tipo).join('>'));
    }
    assert.deepEqual(compilarPlano(mov.documento, { inicioFrame: 0, fimFrame: 1000, modo: 'publicacao' }).pistas[0].efeitos.map((e) => e.tipo), ['lowpass', 'echo']);
    // Desfazer devolve a ordem original.
    assert.deepEqual(aplicarComando(mov.documento, mov.inversa, opc).documento.tracks[0].effects.map((e) => e.id), ['e1', 'f1']);
});

test('comandos de efeito: adicionar, parâmetro, bypass, remover e substituir desfazem exatamente', () => {
    const { doc } = montar({ efeitos: [] });
    let atual = doc;
    const passos = [];
    const rodar = (cmd) => {
        const r = aplicarComando(atual, cmd, opc);
        assert.equal(r.ok, true, JSON.stringify(r.erro));
        passos.push({ antes: atual, inversa: r.inversa });
        atual = r.documento;
        return r;
    };
    const add = rodar({ tipo: 'efeito-adicionar', pistaId: 'p1', efeito: { tipo: 'echo', parametros: { feedback: 0.6 } } });
    const id = add.criados?.efeitoId ?? atual.tracks[0].effects[0].id;
    assert.match(id, /^fx/);
    assert.equal(atual.tracks[0].effects[0].parametros.delayTime, 0.34, 'parâmetros resolvidos persistem');
    rodar({ tipo: 'efeito-adicionar', pistaId: 'p1', efeito: { tipo: 'lowpass' }, indice: 0 });
    assert.deepEqual(atual.tracks[0].effects.map((e) => e.tipo), ['lowpass', 'echo']);
    rodar({ tipo: 'efeito-parametro', pistaId: 'p1', efeitoId: id, parametro: 'wet', valor: 0.2 });
    assert.equal(atual.tracks[0].effects[1].parametros.wet, 0.2);
    rodar({ tipo: 'efeito-bypass', pistaId: 'p1', efeitoId: id, bypass: true });
    assert.equal(atual.tracks[0].effects[1].bypass, true);
    rodar({ tipo: 'efeito-remover', pistaId: 'p1', efeitoId: id });
    assert.equal(atual.tracks[0].effects.length, 1);
    rodar({ tipo: 'efeitos', pistaId: 'p1', efeitos: [] });
    assert.equal(atual.tracks[0].effects.length, 0);
    for (const { antes, inversa } of passos.reverse()) {
        atual = aplicarComando(atual, inversa, opc).documento;
        assert.deepEqual(atual.tracks[0].effects, antes.tracks[0].effects);
    }
});

test('comandos de efeito recusam entrada inválida sem alterar o documento', () => {
    const { doc } = montar({ efeitos: [efeito('e1', 'echo', ECO)] });
    const casos = [
        { tipo: 'efeito-parametro', pistaId: 'p1', efeitoId: 'e1', parametro: 'feedback', valor: 0.96 }, // fora da faixa estável
        { tipo: 'efeito-parametro', pistaId: 'p1', efeitoId: 'e1', parametro: 'wet', valor: Number.NaN },
        { tipo: 'efeito-parametro', pistaId: 'p1', efeitoId: 'e1', parametro: 'inexistente', valor: 1 },
        { tipo: 'efeito-parametro', pistaId: 'p1', efeitoId: 'nao', parametro: 'wet', valor: 1 },
        { tipo: 'efeito-adicionar', pistaId: 'p1', efeito: { tipo: 'nao-existe' } },
        { tipo: 'efeito-adicionar', pistaId: 'p1', efeito: { tipo: 'echo', parametros: { feedback: 1 } } },
        { tipo: 'efeito-adicionar', pistaId: 'p1', efeito: { tipo: 'echo', id: 'e1' } },
        { tipo: 'efeito-mover', pistaId: 'p1', efeitoId: 'e1', indice: 5 },
        { tipo: 'efeito-remover', pistaId: 'pX', efeitoId: 'e1' },
        { tipo: 'efeitos', pistaId: 'p1', efeitos: [efeito('a', 'echo', { feedback: 2 })] },
    ];
    for (const c of casos) {
        const r = aplicarComando(doc, c, opc);
        assert.equal(r.ok, false, JSON.stringify(c));
        assert.ok(r.erro.codigo, JSON.stringify(c));
    }
    assert.equal(CODIGOS_COMANDO.PARAMETRO_INVALIDO, 'PARAMETRO_INVALIDO');
});

test('cauda: acumula pela cadeia, respeita o teto de 30 s, avisa a truncagem e alimenta o orçamento', async () => {
    const curto = resumoDaCadeia([efeito('e1', 'echo', ECO), efeito('e2', 'echo', ECO)], SR);
    assert.ok(Math.abs(curto.caudaSegundos - 0.18) < 1e-9, 'eco em série soma as caudas');
    assert.equal(curto.caudaTruncada, false);
    assert.equal(calcularCauda(compilarPlano(montar({ efeitos: [efeito('e1', 'echo', ECO, true)] }).doc, { inicioFrame: 0, fimFrame: 1000, modo: 'publicacao' })).frames, 0, 'bypass não deixa cauda');
    const longo = { ...ECO, delayTime: 2, feedback: 0.95, wet: 1 };
    const res = resumoDaCadeia([efeito('e1', 'echo', longo)], SR);
    assert.equal(res.caudaSegundos, 30);
    assert.equal(res.caudaTruncada, true);
    assert.ok(res.caudaBrutaSegundos > 30);

    const { doc, fontesPcm } = montar({ efeitos: [efeito('e1', 'echo', longo)] });
    const plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 1000, modo: 'publicacao' });
    assert.deepEqual(calcularCauda(plano), { frames: 30 * SR, segundos: 30, truncada: true });
    // Orçamento: o corte cabe, a cauda de 30 s (~17 MB de saída) não.
    const r = renderizadorCalc(fontesPcm, { limiteBytesTrabalho: 1_000_000 });
    const base = { projeto: doc, inicioFrame: 0, fimFrame: 1000 };
    assert.equal(r.estimar({ ...base, politicaCauda: POLITICAS_CAUDA.CORTE_EXATO }).ok, true);
    const est = r.estimar({ ...base, politicaCauda: POLITICAS_CAUDA.PRESERVAR_CAUDA });
    assert.equal(est.ok, false);
    assert.equal(est.codigo, CODIGOS_RENDER.ORCAMENTO_EXCEDIDO);
    // Com limite folgado, a duração estendida aparece na estimativa e na confirmação.
    const folgado = renderizadorCalc(fontesPcm).estimar({ ...base, politicaCauda: POLITICAS_CAUDA.PRESERVAR_CAUDA });
    assert.equal(folgado.estimativa.frames, 1000 + 30 * SR);
    assert.equal(folgado.estimativa.caudaFrames, 30 * SR);
    const t = textoEstimativa(folgado, SR);
    assert.match(t.texto, /cauda/i);
    assert.match(t.texto, /trunc|limit|30/i);
    const linha = resumoResultado({ projeto: doc, alvo: { tipo: 'mix' }, revisao: 1, alteracoesNaoSalvas: false, render: { frames: folgado.estimativa.frames, caudaFrames: 30 * SR, caudaTruncada: true, sampleRate: SR, bytesWav: 1, analise: { amostrasClipping: 0, amostrasNaoFinitas: 0, picoAmostra: 0.1 } } }).find((l) => l.rotulo === 'Duração');
    assert.match(linha.valor, /cauda/i);
});

test('render incompatível informa pista, efeito e motivo e permite desativar em um passo de desfazer', async () => {
    const { doc, fontesPcm } = montar({ efeitos: [efeito('r1', 'reverb'), efeito('e1', 'echo', ECO)], extraPistas: [{ id: 'p2', name: 'Base', effects: [efeito('s1', 'speed')] }] });
    const r = renderizadorCalc(fontesPcm);
    const base = { projeto: doc, inicioFrame: 0, fimFrame: 1000 };
    const bloqueio = r.estimar(base);
    assert.equal(bloqueio.ok, false);
    assert.equal(bloqueio.codigo, CODIGOS_RENDER.PLANO_BLOQUEADO);
    const itens = itensIncompativeis(doc, bloqueio.problemas);
    assert.deepEqual(itens.map((i) => [i.pistaNome, i.efeitoId, i.efeitoNome]), [['Voz', 'r1', 'Reverb']]);
    assert.ok(itens[0].motivo.length > 10);
    assert.equal(comandoDesativarIncompativeis([]), null);
    const comando = comandoDesativarIncompativeis(itens);
    assert.equal(comando.tipo, 'lote');
    const aplicado = aplicarComando(doc, comando, opc);
    assert.equal(aplicado.ok, true);
    assert.deepEqual(aplicado.documento.tracks[0].effects.map((e) => [e.id, e.bypass]), [['r1', true], ['e1', false]]);
    assert.equal(r.estimar({ ...base, projeto: aplicado.documento }).ok, true, 'liberado após o bypass');
    const desfeito = aplicarComando(aplicado.documento, aplicado.inversa, opc);
    assert.deepEqual(desfeito.documento.tracks[0].effects, doc.tracks[0].effects, 'um único passo desfaz tudo');
});
