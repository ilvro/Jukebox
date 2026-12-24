import test from 'node:test';
import assert from 'node:assert/strict';

import { criarRelogio, execucaoDoMaterial, materialDaExecucao, posicaoMusical, quadroDoCompasso, quadroDoPulso } from '../adaptativa/tempo.mjs';
import { dadosCasaVazia } from './fixtures/adaptativa-casa-vazia.mjs';

const SR = 48000;
const grade = (/** @type {any} */ g) => ({ bpm: 120, numerator: 4, denominator: 4, pulseUnit: 4, firstBeatFrame: 0, ...g });
const relogio = (/** @type {any} */ g, loop = { startFrame: 0, endFrame: 768000 }) => {
    const r = criarRelogio({ grid: g === null ? null : grade(g), loop }, SR);
    assert.equal(r.ok, true);
    return /** @type {any} */ (r);
};

test('criarRelogio exige loop e valida grade; resultado é congelado', () => {
    assert.equal(criarRelogio({ grid: null, loop: null }, SR).codigo, 'LOOP_AUSENTE');
    assert.equal(criarRelogio({ grid: grade({ bpm: 0 }), loop: { startFrame: 0, endFrame: 10 } }, SR).codigo, 'GRADE_INVALIDA');
    assert.equal(criarRelogio({ grid: null, loop: { startFrame: 5, endFrame: 5 } }, SR).codigo, 'INTERVALO_INVALIDO');
    assert.equal(criarRelogio({ grid: null, loop: { startFrame: 0, endFrame: 5 } }, 0).codigo, 'TAXA_INVALIDA');
    assert.ok(Object.isFrozen(relogio({})));
});

test('4/4 a 120 BPM: pulso 24000 q, compasso 96000 q', () => {
    const r = relogio({});
    assert.equal(r.quadrosPorPulso, 24000);
    assert.equal(r.pulsosPorCompasso, 4);
    assert.equal(quadroDoPulso(r, 3), 72000);
    assert.equal(quadroDoCompasso(r, 2), 192000);
    const p = posicaoMusical(r, 96000 + 36000);
    assert.deepEqual(p.pulso, { indice: 5, fracao: 0.5 });
    assert.deepEqual(p.compasso, { indice: 1, tempoNoCompasso: 1, fracao: 0.5 });
    assert.equal(p.anacruse, false);
    assert.equal(p.segundosExecucao, 132000 / SR);
    assert.equal(posicaoMusical(r, 96000).compasso.fracao, 0, 'borda exata é o início do compasso');
});

test('3/4, 6/8 (pulso de colcheia e de semínima) e 3/8 fracionário', () => {
    assert.equal(relogio({ numerator: 3 }).pulsosPorCompasso, 3);
    const colcheia = relogio({ numerator: 6, denominator: 8, pulseUnit: 8 });
    assert.equal(colcheia.pulsosPorCompasso, 6);
    assert.equal(quadroDoCompasso(colcheia, 1), 6 * 24000);
    assert.equal(relogio({ numerator: 6, denominator: 8, pulseUnit: 4 }).pulsosPorCompasso, 3);
    const tres8 = relogio({ numerator: 3, denominator: 8, pulseUnit: 4 });
    assert.equal(tres8.pulsosPorCompasso, 1.5);
    assert.equal(quadroDoCompasso(tres8, 3), 108000);
    const p = posicaoMusical(tres8, 36000 + 12000); // compasso 1 começa em 36000
    assert.deepEqual(p.compasso, { indice: 1, tempoNoCompasso: 0, fracao: 0.5 });
});

test('BPM fracionário (97,3): sem deriva em índices grandes', () => {
    const r = relogio({ bpm: 97.3 });
    for (const n of [1, 7, 1000, 1e6, 123456789]) assert.equal(quadroDoPulso(r, n), Math.round((n * SR * 60) / 97.3));
    for (let q of [0, 1, 29600, 29601, 123456, 9999999]) {
        const p = posicaoMusical(r, q).pulso.indice;
        q = materialDaExecucao(r, q).quadroMaterial;
        assert.ok(quadroDoPulso(r, p) <= q && quadroDoPulso(r, p + 1) > q, `quadro ${q}`);
    }
});

test('silêncio inicial e anacruse com firstBeatFrame > 0', () => {
    const r = relogio({ firstBeatFrame: 30000 });
    const antes = posicaoMusical(r, 12000);
    assert.equal(antes.anacruse, true);
    assert.deepEqual(antes.pulso, { indice: -1, fracao: 0.25 });
    assert.equal(antes.compasso.indice, -1);
    assert.equal(antes.compasso.tempoNoCompasso, 3);
    assert.equal(quadroDoPulso(r, -1), 6000);
    assert.throws(() => quadroDoPulso(r, -2), RangeError);
    assert.equal(posicaoMusical(r, 30000).anacruse, false);
    assert.deepEqual(posicaoMusical(r, 30000).compasso, { indice: 0, tempoNoCompasso: 0, fracao: 0 });
});

test('sem grade só há quadros, ciclo e segundos', () => {
    const p = posicaoMusical(relogio(null), 100);
    assert.deepEqual([p.pulso, p.compasso, p.anacruse], [null, null, false]);
    assert.throws(() => quadroDoPulso(relogio(null), 0), RangeError);
});

test('introdução antes do loop só soa no ciclo 1', () => {
    const r = relogio({}, { startFrame: 96000, endFrame: 480000 });
    assert.deepEqual(materialDaExecucao(r, 1000), { quadroMaterial: 1000, ciclo: 1 });
    assert.deepEqual(materialDaExecucao(r, 479999), { quadroMaterial: 479999, ciclo: 1 });
    assert.deepEqual(materialDaExecucao(r, 480000), { quadroMaterial: 96000, ciclo: 2 }, 'fim exclusivo: já é o ciclo seguinte');
    assert.deepEqual(materialDaExecucao(r, 480000 + 384000), { quadroMaterial: 96000, ciclo: 3 });
    assert.equal(execucaoDoMaterial(r, 1000, 1).quadroExecucao, 1000);
    assert.equal(execucaoDoMaterial(r, 1000, 2).codigo, 'MATERIAL_INEXISTENTE');
    assert.equal(execucaoDoMaterial(r, 480000, 1).codigo, 'MATERIAL_INEXISTENTE');
    assert.equal(execucaoDoMaterial(r, 96000, 3).quadroExecucao, 480000 + 384000);
    assert.equal(execucaoDoMaterial(r, -1, 1).codigo, 'ARGUMENTO_INVALIDO');
});

test('Casa vazia: 100 ciclos, ida e volta exata', () => {
    const d = dadosCasaVazia();
    const r = /** @type {any} */ (criarRelogio(d, SR));
    assert.equal(r.ok, true);
    assert.deepEqual(materialDaExecucao(r, 100 * 768000 + 5), { quadroMaterial: 5, ciclo: 101 });
    assert.deepEqual(materialDaExecucao(r, 768000), { quadroMaterial: 0, ciclo: 2 });
    assert.deepEqual(materialDaExecucao(r, 768000 - 1), { quadroMaterial: 767999, ciclo: 1 });
    for (const e of [0, 1, 767999, 768000, 768001, 100 * 768000 + 5, 2 ** 40 + 12345]) {
        const { quadroMaterial, ciclo } = materialDaExecucao(r, e);
        assert.equal(execucaoDoMaterial(r, quadroMaterial, ciclo).quadroExecucao, e);
    }
    const p = posicaoMusical(r, 100 * 768000 + 5);
    assert.equal(p.ciclo, 101);
    assert.equal(p.quadroMaterial, 5);
    assert.equal(p.segundosExecucao, (100 * 768000 + 5) / SR);
    const N = 10_000_000;
    assert.equal(quadroDoPulso(r, N), N * 24000, 'sem deriva');
    assert.equal(quadroDoCompasso(r, N), N * 96000);
});
