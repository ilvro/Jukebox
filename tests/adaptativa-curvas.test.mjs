import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acrescentarTransicao, cortarLinha, criarLinha, ganhoEfetivo, ganhosDoEstado, picoPotencial, podarLinha, verticesDesde } from '../adaptativa/curvas.mjs';
import { criarRelogio } from '../adaptativa/tempo.mjs';
import { criarTransporteAdaptativo } from '../adaptativa/transporte.js';
import { criarContextoFalso } from './fixtures/contexto-audio-falso.mjs';
import { dadosCasaVazia, dbParaLinear, TAXA_CASA_VAZIA } from './fixtures/adaptativa-casa-vazia.mjs';

const perto = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
const CURVAS = /** @type {const} */ (['linear', 'potencia-constante']);

test('ganhos do estado multiplicam a matriz pelo ganho de preparo; ausente é silêncio', () => {
    const d = dadosCasaVazia();
    d.layers[0].gain = 0.5;
    const g = ganhosDoEstado(d, 'tensao');
    perto(g.ambiente, 0.5 * dbParaLinear(-3));
    perto(g.cordas, dbParaLinear(-3));
    assert.equal(g.bateria, 0);
    assert.throws(() => ganhosDoEstado(d, 'nada'), RangeError);
});

test('a transição começa no valor atual e termina exatamente na matriz', () => {
    const d = dadosCasaVazia();
    for (const curva of CURVAS) {
        const de = ganhosDoEstado(d, 'exploracao');
        const para = ganhosDoEstado(d, 'combate');
        const linha = acrescentarTransicao(criarLinha(de), { deFrame: 1000, duracaoFrames: 48000, curva, para });
        for (const c of d.layers) {
            assert.equal(ganhoEfetivo(linha, c.id, 0), de[c.id]);
            assert.equal(ganhoEfetivo(linha, c.id, 1000), de[c.id]);
            assert.equal(ganhoEfetivo(linha, c.id, 49000), para[c.id]);
            assert.equal(ganhoEfetivo(linha, c.id, 10 ** 9), para[c.id]);
        }
    }
});

test('potência constante: soma dos quadrados constante e camada compartilhada parada', () => {
    const linha = acrescentarTransicao(criarLinha({ a: 1, fixa: 0.7 }), { deFrame: 0, duracaoFrames: 9600, curva: 'potencia-constante', para: { b: 1, fixa: 0.7 } });
    for (let q = 0; q <= 9600; q += 37) {
        perto(ganhoEfetivo(linha, 'a', q) ** 2 + ganhoEfetivo(linha, 'b', q) ** 2, 1, 4e-4);
        assert.equal(ganhoEfetivo(linha, 'fixa', q), 0.7);
    }
});

test('interromper no meio parte dos ganhos efetivos, sem salto', () => {
    for (const a of CURVAS) for (const b of CURVAS) {
        const um = acrescentarTransicao(criarLinha({ x: 1 }), { deFrame: 1000, duracaoFrames: 4800, curva: a, para: { y: 1 } });
        const dois = acrescentarTransicao(um, { deFrame: 3333, duracaoFrames: 4800, curva: b, para: { x: 1 } });
        for (const id of ['x', 'y']) {
            assert.equal(ganhoEfetivo(dois, id, 3333), ganhoEfetivo(um, id, 3333));
            for (let q = 1; q < 9000; q += 1) assert.ok(Math.abs(ganhoEfetivo(dois, id, q) - ganhoEfetivo(dois, id, q - 1)) < 1e-3);
        }
        assert.ok(ganhoEfetivo(dois, 'x', 3333) < 1 && ganhoEfetivo(dois, 'x', 3333) > 0, 'não é o ganho do estado anterior');
    }
});

test('os vértices reproduzem a função pura de qualquer ponto de partida', () => {
    let linha = criarLinha({ x: 1 });
    linha = acrescentarTransicao(linha, { deFrame: 500, duracaoFrames: 3000, curva: 'potencia-constante', para: { y: 0.8 } });
    linha = acrescentarTransicao(linha, { deFrame: 2000, duracaoFrames: 100, curva: 'linear', para: { x: 0.3 } });
    linha = acrescentarTransicao(linha, { deFrame: 5000, duracaoFrames: 10, curva: 'potencia-constante', para: { y: 1 } });
    for (const id of ['x', 'y', 'inexistente']) for (const desde of [0, 499, 500, 1234, 2000, 2050, 4999, 5003, 9000]) {
        let ant = { quadro: desde, valor: ganhoEfetivo(linha, id, desde) };
        for (const v of verticesDesde(linha, id, desde)) {
            assert.ok(v.quadro > ant.quadro);
            for (let q = ant.quadro; q <= v.quadro; q += 1) perto(ganhoEfetivo(linha, id, q), ant.valor + ((v.valor - ant.valor) * (q - ant.quadro)) / (v.quadro - ant.quadro), 1e-12);
            ant = v;
        }
        perto(ant.valor, ganhoEfetivo(linha, id, 9999), 1e-12);
    }
});

test('cortar remove o futuro e podar remove o passado sem mudar o que vale', () => {
    const base = criarLinha({ x: 1 });
    const linha = acrescentarTransicao(acrescentarTransicao(base, { deFrame: 100, duracaoFrames: 100, curva: 'linear', para: {} }), { deFrame: 150, duracaoFrames: 100, curva: 'linear', para: { x: 1 } });
    assert.equal(cortarLinha(linha, 150).length, 2);
    assert.equal(cortarLinha(linha, 0).length, 1);
    assert.equal(podarLinha(linha, 99).length, 3);
    const podada = podarLinha(linha, 160);
    assert.equal(podada.length, 1);
    assert.equal(ganhoEfetivo(podada, 'x', 200), ganhoEfetivo(linha, 'x', 200));
    assert.throws(() => acrescentarTransicao(base, { deFrame: 0, duracaoFrames: 0, curva: 'linear', para: {} }), RangeError);
});

test('pico potencial: material correlacionado não passa na linear e estoura na potência constante', () => {
    const passagem = { de: { a: 1 }, para: { b: 1 } };
    perto(picoPotencial({ ...passagem, curva: 'linear' }, { a: 0.9, b: 0.9 }), 0.9);
    perto(picoPotencial({ ...passagem, curva: 'potencia-constante' }, { a: 0.9, b: 0.9 }), 0.9 * Math.SQRT2, 1e-3);
    assert.equal(picoPotencial({ de: { a: 1 }, para: { a: 1 }, curva: 'linear' }, {}), 1, 'sem medição supõe pico cheio');
});

test('transporte: a automação agendada soa igual à função pura, com interrupção e volta do loop', () => {
    const TAXA = TAXA_CASA_VAZIA;
    const ctx = criarContextoFalso();
    const canais = ['x', 'y'].map((layerId) => ({ layerId, pcm: { canais: [new Float32Array(24000)], sampleRate: TAXA, frames: 24000 } }));
    const t = criarTransporteAdaptativo({ contexto: ctx, destino: ctx.createGain(), relogio: criarRelogio({ grid: null, loop: { startFrame: 0, endFrame: 24000 } }, TAXA), canais });
    const inicio = criarLinha({ x: 1 });
    t.iniciar({ linha: inicio });
    const um = acrescentarTransicao(inicio, { deFrame: 20000, duracaoFrames: 12000, curva: 'potencia-constante', para: { y: 1 } });
    assert.deepEqual(t.aplicarLinha(um, 20000), { ok: true });
    ctx.currentTime = t.instanteDoQuadro(22000);
    const dois = acrescentarTransicao(um, { deFrame: 27000, duracaoFrames: 4800, curva: 'linear', para: { x: 1 } });
    assert.deepEqual(t.aplicarLinha(dois, 27000), { ok: true });
    const param = (i) => ctx.log.fontes[i].conexoes[0].conexoes[0].gain;
    const confere = (linha, i0) => ['x', 'y'].forEach((id, i) => {
        for (let q = i0; q < 40000; q += 113) perto(param(i + (ctx.log.fontes.length - 2)).valorEm(t.instanteDoQuadro(q)), ganhoEfetivo(linha, id, q), 1e-6);
    });
    confere(dois, 0);
    assert.equal(ctx.log.fontes.length, 2, 'nenhuma fonte duplicada durante o fade');

    // desistir da interrupção restaura o fade original
    assert.deepEqual(t.aplicarLinha(um, 27000), { ok: true });
    confere(um, 0);

    // pausar no meio e retomar continua o mesmo envelope
    ctx.currentTime = t.instanteDoQuadro(25000);
    t.pausar();
    assert.equal(t.retomar().ok, true);
    confere(um, 25000);

    ctx.currentTime = t.instanteDoQuadro(30000);
    const atrasada = t.aplicarLinha(dois, 27000);
    assert.equal(atrasada.ok === false && atrasada.codigo, 'JANELA_PERDIDA');
});
