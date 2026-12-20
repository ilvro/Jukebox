import test from 'node:test';
import assert from 'node:assert/strict';

import { clonarProjeto, criarClipe, criarFonte, criarGeradorIdSequencial, criarGrupo, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { validarProjeto } from '../studio/validacao.mjs';
import { aplicarComando, CODIGOS_COMANDO } from '../studio/comandos.mjs';
import { compilarPlano, pistaPrecisaPanner } from '../studio/plano-audio.mjs';
import { ganhoNoQuadro } from '../studio/curvas.mjs';
import { avaliarMix, ganhosDePan } from '../studio/mix-referencia.mjs';
import { criarExecucaoAudio, verificarCapacidadesMix, MENSAGEM_PAN_INDISPONIVEL } from '../studio/grafo-audio.js';
import { estimarOrcamentoReproducao, LIMITE_BYTES_TRABALHO_PCM } from '../studio/recursos.mjs';
import { criarEscutaPrivada } from '../studio/escuta.js';
import { criarTransporte } from '../studio/transporte.js';

const opc = { gerarId: criarGeradorIdSequencial('m'), agora: () => '2026-12-13T00:00:00.000Z' };
const fonte = (id, canais) => criarFonte({ id, hash: `sha256:${id}`, name: `${id}.wav`, mimeType: 'audio/wav', originalSampleRate: 48000, channels: canais, originalFrames: 10000 }, opc);
const clipe = (id, trackId, sourceId, startFrame, durationFrames, extra = {}) => criarClipe({ id, trackId, sourceId, startFrame, durationFrames, ...extra });
const montar = ({ fontes, pistas, grupos = [], clipes }) => criarProjeto({ id: 'prj', sources: fontes, tracks: pistas, groups: grupos, clips: clipes }, opc);
const canal = (v) => new Float64Array(10000).fill(v);
const PCM = { m1: [canal(1)], m2: [canal(1)], e: [canal(0.5), canal(0.25)] };
const pcm = (id) => PCM[id];
const perto = (a, b, tol = 1e-12) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);
const plano = (doc, extra = {}) => compilarPlano(doc, { inicioFrame: 0, fimFrame: 1000, modo: 'publicacao', ...extra });

test('silêncio: plano vazio ou sem pistas audíveis produz zeros', () => {
    const doc = montar({ fontes: [fonte('m1', 1)], pistas: [criarPista({ id: 'p1', muted: true }, opc)], clipes: [clipe('c1', 'p1', 'm1', 0, 500)] });
    const p = plano(doc);
    assert.equal(p.eventos.length, 0);
    const mix = avaliarMix(p, pcm);
    assert.equal(mix.frames, 1000);
    assert.equal(mix.picoAmostra, 0);
    assert.ok(mix.canais.every((c) => c.every((v) => v === 0)));
});

test('ganho acumulado: clipe x pista x grupos, mono centrado a -3 dB', () => {
    const doc = montar({
        fontes: [fonte('m1', 1)],
        grupos: [criarGrupo({ id: 'g1', gain: 0.5 }, opc), criarGrupo({ id: 'g2', gain: 0.5, parentGroupId: 'g1' }, opc)],
        pistas: [criarPista({ id: 'p1', gain: 0.8, parentGroupId: 'g2' }, opc)],
        clipes: [clipe('c1', 'p1', 'm1', 0, 500, { gain: 0.5 })],
    });
    const mix = avaliarMix(plano(doc), pcm);
    const esperado = 0.5 * 0.8 * 0.5 * 0.5 * Math.SQRT1_2;
    perto(mix.canais[0][100], esperado);
    perto(mix.canais[1][100], esperado);
    assert.equal(mix.canais[0][600], 0);
    assert.deepEqual(plano(doc).pistas[0].grupos.map((g) => g.id), ['g2', 'g1']);
});

test('solo e mudo: solo só na escuta, mudo de grupo ancestral prevalece', () => {
    const doc = montar({
        fontes: [fonte('m1', 1)],
        grupos: [criarGrupo({ id: 'g1', muted: true }, opc)],
        pistas: [criarPista({ id: 'p1' }, opc), criarPista({ id: 'p2' }, opc), criarPista({ id: 'p3', parentGroupId: 'g1' }, opc)],
        clipes: [clipe('c1', 'p1', 'm1', 0, 500), clipe('c2', 'p2', 'm1', 0, 500), clipe('c3', 'p3', 'm1', 0, 500)],
    });
    const c = Math.SQRT1_2;
    perto(avaliarMix(plano(doc, { modo: 'publicacao', solo: ['p1'] }), pcm).canais[0][10], 2 * c);
    perto(avaliarMix(plano(doc, { modo: 'escuta', solo: ['p1'] }), pcm).canais[0][10], c);
    perto(avaliarMix(plano(doc, { modo: 'escuta', solo: ['p3'] }), pcm).canais[0][10], 0);
});

test('pan: centro mono, centro estéreo, extremos e upmix de mono em pista estéreo', () => {
    const k = ganhosDePan(0, 1);
    perto(k.ll, Math.SQRT1_2); perto(k.rl, Math.SQRT1_2);
    assert.deepEqual(ganhosDePan(0, 2), { ll: 1, lr: Math.cos(Math.PI / 2), rl: 0, rr: 1 });

    const doc = montar({
        fontes: [fonte('m1', 1), fonte('e', 2)],
        pistas: [criarPista({ id: 'pm' }, opc), criarPista({ id: 'pe' }, opc), criarPista({ id: 'pl', pan: -1 }, opc), criarPista({ id: 'pr', pan: 1 }, opc), criarPista({ id: 'px' }, opc)],
        clipes: [
            clipe('a', 'pm', 'm1', 0, 100),
            clipe('b', 'pe', 'e', 200, 100),
            clipe('c', 'pl', 'e', 400, 100),
            clipe('d', 'pr', 'e', 600, 100),
            clipe('x1', 'px', 'm1', 800, 100),
            clipe('x2', 'px', 'e', 800, 100),
        ],
    });
    const p = plano(doc);
    assert.deepEqual(p.pistas.map((t) => [t.id, t.canais]), [['pm', 1], ['pe', 2], ['pl', 2], ['pr', 2], ['px', 2]]);
    const [L, R] = avaliarMix(p, pcm).canais;
    perto(L[50], Math.SQRT1_2); perto(R[50], Math.SQRT1_2); // mono centro: -3 dB por canal
    perto(L[250], 0.5); perto(R[250], 0.25); // estéreo centro: identidade
    perto(L[450], 0.75); perto(R[450], 0); // estéreo pan -1: L recebe L + R
    perto(L[650], 0); perto(R[650], 0.75); // estéreo pan +1: R recebe R + L
    perto(L[850], 1.5); perto(R[850], 1.25); // mono duplicado em L e R, somado ao estéreo
});

test('curvas nas bordas: fade linear no primeiro e último quadro, seleção cortando o clipe', () => {
    const doc = montar({ fontes: [fonte('m1', 1)], pistas: [criarPista({ id: 'p1', pan: 0 }, opc)], clipes: [clipe('c1', 'p1', 'm1', 100, 400, { fadeIn: 100, fadeOut: 100 })] });
    const p = plano(doc);
    const [e] = p.eventos;
    assert.equal(ganhoNoQuadro(e.curva, 0), 0);
    perto(ganhoNoQuadro(e.curva, 399), 1 / 100);
    perto(ganhoNoQuadro(e.curva, 50), 0.5);
    const [L] = avaliarMix(p, pcm).canais;
    assert.equal(L[99], 0);
    assert.equal(L[100], 0);
    perto(L[150], 0.5 * Math.SQRT1_2);
    perto(L[499], Math.SQRT1_2 / 100);
    assert.equal(L[500], 0);
    // Trecho avaliado isoladamente coincide com o mesmo trecho da mix inteira.
    const parcial = avaliarMix(p, pcm, { deFrame: 120, ateFrame: 180 }).canais[0];
    for (let i = 0; i < 60; i += 1) assert.equal(parcial[i], L[120 + i]);
});

test('crossfade: comando explícito grava fades e curva; sobreposição sem comando não ganha fade oculto', () => {
    const doc = montar({
        fontes: [fonte('m1', 1)],
        pistas: [criarPista({ id: 'p1' }, opc)],
        clipes: [clipe('a', 'p1', 'm1', 0, 600), clipe('b', 'p1', 'm1', 400, 600)],
    });
    // Sem comando: ganho acumulado na sobreposição (sem fade automático).
    const semFade = avaliarMix(plano(doc, { fimFrame: 1000 }), pcm).canais[0];
    perto(semFade[500], 2 * Math.SQRT1_2);

    const r = aplicarComando(doc, { tipo: 'crossfade', clipeIds: ['b', 'a'] });
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    assert.equal(validarProjeto(r.documento).valido, true);
    const [a, b] = r.documento.clips;
    assert.deepEqual([a.fadeOut, a.fadeOutCurve, b.fadeIn, b.fadeInCurve], [200, 'linear', 200, 'linear']);
    assert.equal(a.fadeIn, 0);
    assert.equal(b.fadeOut, 0);

    // Linear: correlacionados somam 1 (x centro mono) em toda a sobreposição.
    const L = avaliarMix(plano(r.documento), pcm).canais[0];
    for (const f of [400, 450, 500, 599]) perto(L[f], Math.SQRT1_2, 1e-9);
    perto(L[100], Math.SQRT1_2);

    // Potência constante: gin² + gout² = 1 e 1/sqrt(2) no meio.
    const pc = aplicarComando(doc, { tipo: 'crossfade', clipeIds: ['a', 'b'], curva: 'potencia-constante' });
    assert.equal(pc.ok, true);
    const ev = plano(pc.documento).eventos;
    for (const f of [400, 450, 500, 550, 599]) {
        const go = ganhoNoQuadro(ev[0].curva, f);
        const gi = ganhoNoQuadro(ev[1].curva, f - 400);
        perto(go * go + gi * gi, 1, 1e-9);
    }
    perto(ganhoNoQuadro(ev[0].curva, 500), Math.SQRT1_2, 1e-9);
    perto(ganhoNoQuadro(ev[1].curva, 100), Math.SQRT1_2, 1e-9);
    // Bordas: começa e termina em silêncio no clipe correspondente.
    assert.equal(ganhoNoQuadro(ev[1].curva, 0), 0);

    // Reversível; fora de sobreposição e curva inválida são recusados.
    const volta = aplicarComando(pc.documento, pc.inversa);
    assert.deepEqual(volta.documento.clips, doc.clips);
    assert.equal(aplicarComando(doc, { tipo: 'crossfade', clipeIds: ['a', 'b'], curva: 'xyz' }).erro.codigo, CODIGOS_COMANDO.PARAMETRO_INVALIDO);
    const longe = montar({ fontes: [fonte('m1', 1)], pistas: [criarPista({ id: 'p1' }, opc)], clipes: [clipe('a', 'p1', 'm1', 0, 100), clipe('b', 'p1', 'm1', 200, 100)] });
    assert.equal(aplicarComando(longe, { tipo: 'crossfade', clipeIds: ['a', 'b'] }).erro.codigo, CODIGOS_COMANDO.CLIPES_NAO_SOBREPOSTOS);
    const contido = montar({ fontes: [fonte('m1', 1)], pistas: [criarPista({ id: 'p1' }, opc)], clipes: [clipe('a', 'p1', 'm1', 0, 500), clipe('b', 'p1', 'm1', 100, 100)] });
    assert.equal(aplicarComando(contido, { tipo: 'crossfade', clipeIds: ['a', 'b'] }).ok, false);
    // Dividir limpa a curva da borda cortada; documento com curva desconhecida é inválido.
    const ruim = clonarProjeto(r.documento);
    ruim.clips[0].fadeOutCurve = 'xyz';
    assert.equal(validarProjeto(ruim).valido, false);
});

/** Contexto falso que registra a topologia (connect/disconnect). */
function ctxTopologia({ comPanner = true } = {}) {
    const nos = [];
    const no = (tipo, extra = {}) => {
        const n = { tipo, destinos: [], desconectado: false, connect(d) { this.destinos.push(d); }, disconnect() { this.desconectado = true; }, ...extra };
        nos.push(n);
        return n;
    };
    const param = (v) => ({ value: v, setValueAtTime() {}, linearRampToValueAtTime() {} });
    const ctx = {
        destination: { tipo: 'destino' },
        createGain: () => no('ganho', { gain: param(1) }),
        createBufferSource: () => no('fonte', { start() {}, stop() {} }),
    };
    if (comPanner) ctx.createStereoPanner = () => no('panner', { pan: param(0) });
    return { ctx, nos };
}

test('grafo: fonte -> ganho do clipe -> pista -> pan -> grupos -> mestre; descarte total', () => {
    const doc = montar({
        fontes: [fonte('m1', 1), fonte('e', 2)],
        grupos: [criarGrupo({ id: 'g1', gain: 0.5 }, opc), criarGrupo({ id: 'g2', gain: 0.25, parentGroupId: 'g1' }, opc)],
        pistas: [criarPista({ id: 'p1', gain: 0.8, pan: 0.5, parentGroupId: 'g2' }, opc), criarPista({ id: 'p2' }, opc)],
        clipes: [clipe('c1', 'p1', 'm1', 0, 500), clipe('c2', 'p1', 'e', 0, 500), clipe('c3', 'p2', 'e', 0, 500)],
    });
    const p = plano(doc);
    const { ctx, nos } = ctxTopologia();
    const mestre = { tipo: 'mestre' };
    const exec = criarExecucaoAudio(ctx, mestre);
    const n = exec.agendarEventos({ plano: p, bufferDaFonte: () => ({}), instanteDoQuadro: (f) => f / 48000 });
    assert.equal(n, 3);

    const fontes = nos.filter((x) => x.tipo === 'fonte');
    const clipeGanho = (f) => f.destinos[0];
    // Dois clipes de p1 compartilham o mesmo barramento de pista; p2 usa outro.
    const barraP1 = clipeGanho(fontes[0]).destinos[0];
    assert.equal(clipeGanho(fontes[1]).destinos[0], barraP1);
    const barraP2 = clipeGanho(fontes[2]).destinos[0];
    assert.notEqual(barraP2, barraP1);
    assert.equal(barraP1.gain.value, 0.8);
    assert.equal(barraP1.channelCount, 2);
    assert.equal(barraP1.channelCountMode, 'explicit');
    const panner = barraP1.destinos[0];
    assert.equal(panner.tipo, 'panner');
    assert.equal(panner.pan.value, 0.5);
    const g2 = panner.destinos[0];
    assert.equal(g2.gain.value, 0.25);
    const g1 = g2.destinos[0];
    assert.equal(g1.gain.value, 0.5);
    assert.deepEqual(g1.destinos, [mestre]);
    // Pista estéreo com pan 0 e sem grupos: sem panner, direto ao mestre.
    assert.deepEqual(barraP2.destinos, [mestre]);
    assert.equal(barraP2.gain.value, 1);
    assert.equal(nos.filter((x) => x.tipo === 'panner').length, 1);

    assert.ok(exec.nosAtivos() >= 8);
    exec.cancelar();
    assert.equal(exec.nosAtivos(), 0);
    assert.ok(nos.every((x) => x.desconectado));
    assert.equal(exec.agendarEventos({ plano: p, bufferDaFonte: () => ({}), instanteDoQuadro: (f) => f }), 0);
});

test('capacidade de pan ausente bloqueia só o que precisa de pan, com mensagem', () => {
    const base = (pan, canais) => montar({ fontes: [fonte('x', canais)], pistas: [criarPista({ id: 'p1', pan }, opc)], clipes: [clipe('c1', 'p1', 'x', 0, 100)] });
    const { ctx } = ctxTopologia({ comPanner: false });
    assert.equal(verificarCapacidadesMix(ctx, plano(base(0, 2))), null);
    assert.equal(verificarCapacidadesMix(ctx, plano(base(0.3, 2))), MENSAGEM_PAN_INDISPONIVEL);
    assert.equal(verificarCapacidadesMix(ctx, plano(base(0, 1))), MENSAGEM_PAN_INDISPONIVEL);
    assert.equal(verificarCapacidadesMix(ctxTopologia().ctx, plano(base(0.3, 1))), null);
    assert.equal(pistaPrecisaPanner({ pan: 0, canais: 2 }), false);
});

test('orçamento de reprodução conta PCM pinado mais cópias em AudioBuffer', () => {
    const fontes = [{ quadros: 768000, canais: 2 }];
    const bytes = 768000 * 2 * 4;
    const ok = estimarOrcamentoReproducao({ bytesPcmPinados: bytes, fontes });
    assert.equal(ok.ok, true);
    assert.equal(ok.bytesBuffersAudio, bytes);
    assert.equal(ok.bytesTotal, 2 * bytes);
    const cheio = estimarOrcamentoReproducao({ bytesPcmPinados: bytes, fontes, limiteBytesTrabalho: 2 * bytes - 1 });
    assert.equal(cheio.ok, false);
    assert.equal(cheio.codigo, 'ORCAMENTO_EXCEDIDO');
    assert.equal(estimarOrcamentoReproducao({ bytesPcmPinados: 0, fontes: [{ quadros: 0, canais: 2 }] }).ok, false);
    assert.ok(LIMITE_BYTES_TRABALHO_PCM > 0);
});

test('transporte recusa antes de criar contexto quando PCM pinado + buffers não cabem', async () => {
    const doc = montar({ fontes: [fonte('e', 2)], pistas: [criarPista({ id: 'p1' }, opc)], clipes: [clipe('c1', 'p1', 'e', 0, 1000)] });
    let criados = 0;
    const escuta = criarEscutaPrivada({ criarContexto: () => { criados += 1; throw new Error('não deveria criar'); }, detectarSessaoAtiva: () => ({ ativa: false, faixasTocando: 0 }) });
    const bytes = 10000 * 2 * 4;
    const fontesPcm = {
        obterPcm: () => ({ canais: [new Float32Array(1), new Float32Array(1)], sampleRate: 48000, convertedFrames: 10000 }),
        pinar: () => true,
        despinar: () => {},
        bytesPinados: () => bytes,
        limiteBytes: 2 * bytes - 1,
    };
    const t = criarTransporte({ escuta, obterProjeto: () => doc, fontesPcm, relogio: { agendarRepeticao: () => () => {} }, quadroAnimacao: null });
    const r = await t.tocar({ inicioFrame: 0, fimFrame: 1000 });
    assert.equal(r.ok, false);
    assert.equal(r.motivo, 'orcamento-excedido');
    assert.equal(criados, 0);
    assert.equal(t.obterEstado().estado, 'parado');
});
