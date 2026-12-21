import test from 'node:test';
import assert from 'node:assert/strict';

import { erroAbsolutoMaximo, executar, normalizarRmsParaComparacao, ordemDeEscuta, parearNotas, rms, siSdr } from '../scripts/avaliar-instrumentos.mjs';

const nota = (startFrame, pitch, durationFrames = 1000) => ({ startFrame, durationFrames, pitch });

test('pareamento perfeito: precisão, cobertura e F1 iguais a 1', () => {
    const ref = [nota(0, 60), nota(1000, 62), nota(2000, 64)];
    const r = parearNotas(ref, ref.map((n) => ({ ...n })));
    assert.equal(r.verdadeirosPositivos, 3);
    assert.equal(r.precisao, 1);
    assert.equal(r.cobertura, 1);
    assert.equal(r.f1, 1);
    assert.equal(r.erroMedioDuracaoQuadros, 0);
    assert.deepEqual(r.falsosNegativos, []);
});

test('janela de 50 ms a 48 kHz: 2.400 quadros dentro, 2.401 fora', () => {
    const ref = [nota(10000, 60)];
    assert.equal(parearNotas(ref, [nota(10000 + 2400, 60)]).verdadeirosPositivos, 1);
    assert.equal(parearNotas(ref, [nota(10000 - 2400, 60)]).verdadeirosPositivos, 1);
    const fora = parearNotas(ref, [nota(10000 + 2401, 60)]);
    assert.equal(fora.verdadeirosPositivos, 0);
    assert.deepEqual(fora.falsosNegativos, [0]);
    assert.deepEqual(fora.falsosPositivos, [0]);
    assert.equal(fora.f1, 0);
    // a janela depende da taxa: 50 ms a 44,1 kHz = 2.205 quadros
    assert.equal(parearNotas(ref, [nota(10000 + 2205, 60)], { taxa: 44100 }).verdadeirosPositivos, 1);
    assert.equal(parearNotas(ref, [nota(10000 + 2206, 60)], { taxa: 44100 }).verdadeirosPositivos, 0);
});

test('desempate: menor |Δataque|, depois menor Δduração, depois menor índice', () => {
    // uma referência, duas estimativas: ganha a de ataque mais próximo
    let r = parearNotas([nota(1000, 60)], [nota(1100, 60), nota(1040, 60)]);
    assert.deepEqual(r.pares.map((p) => p.est), [1]);
    assert.deepEqual(r.falsosPositivos, [0]);
    // mesmo |Δataque| (±50): ganha a de duração mais próxima
    r = parearNotas([nota(1000, 60, 500)], [nota(950, 60, 900), nota(1050, 60, 600)]);
    assert.deepEqual(r.pares.map((p) => p.est), [1]);
    // empate total: ganha o menor índice da estimativa
    r = parearNotas([nota(1000, 60, 500)], [nota(1050, 60, 600), nota(950, 60, 600)]);
    assert.deepEqual(r.pares.map((p) => p.est), [0]);
    // duas referências idênticas e uma estimativa: ganha o menor índice da referência
    r = parearNotas([nota(1000, 60), nota(1000, 60)], [nota(1000, 60)]);
    assert.deepEqual(r.pares.map((p) => [p.ref, p.est]), [[0, 0]]);
    assert.deepEqual(r.falsosNegativos, [1]);
});

test('pareamento guloso por custo global: o par mais próximo vem primeiro', () => {
    // ref0 e ref1 disputam est0; est0 está mais perto de ref1, então ref0 fica com est1
    const ref = [nota(1000, 60), nota(1060, 60)];
    const est = [nota(1050, 60), nota(1000 - 30, 60)];
    const r = parearNotas(ref, est);
    assert.deepEqual(r.pares.map((p) => [p.ref, p.est]), [[0, 1], [1, 0]]);
    // reordenar a estimativa não muda quem é pareado com quem, só os índices
    const r2 = parearNotas(ref, [...est].reverse());
    assert.deepEqual(r2.pares.map((p) => [p.ref, p.est]), [[0, 0], [1, 1]]);
});

test('erro de oitava: mesmo ataque com altura a ±12 não é par, mas é contado', () => {
    const r = parearNotas([nota(0, 60), nota(5000, 72)], [nota(0, 72), nota(5000, 60)]);
    assert.equal(r.verdadeirosPositivos, 0);
    assert.equal(r.errosOitava, 2);
    assert.deepEqual(r.falsosNegativos, [0, 1]);
    assert.equal(parearNotas([nota(0, 60)], [nota(0, 61)]).errosOitava, 0);
    // uma nota certa e outra uma oitava acima
    const m = parearNotas([nota(0, 60), nota(3000, 64)], [nota(0, 60), nota(3000, 76)]);
    assert.equal(m.verdadeirosPositivos, 1);
    assert.equal(m.errosOitava, 1);
    assert.equal(m.precisao, 0.5);
    assert.equal(m.cobertura, 0.5);
});

test('erro médio de duração e conjuntos vazios', () => {
    const r = parearNotas([nota(0, 60, 1000), nota(2000, 62, 1000)], [nota(10, 60, 1100), nota(2000, 62, 700)]);
    assert.equal(r.erroMedioDuracaoQuadros, 200);
    assert.equal(r.erroMedioDuracaoSegundos, 200 / 48000);
    assert.equal(r.erroMedioDuracaoComSinalQuadros, -100);
    assert.equal(r.erroMedioAtaqueQuadros, 5);
    const vazio = parearNotas([], []);
    assert.deepEqual([vazio.precisao, vazio.cobertura, vazio.f1, vazio.erroMedioDuracaoQuadros], [null, null, null, null]);
    const semEst = parearNotas([nota(0, 60)], []);
    assert.deepEqual([semEst.precisao, semEst.cobertura, semEst.f1], [null, 0, null]);
    assert.throws(() => parearNotas([{ startFrame: 'x', durationFrames: 1, pitch: 60 }], []), /referencia\[0\]/);
});

test('SI-SDR: sinal idêntico, escalado, ruidoso e estimativa nula', () => {
    const ref = [Float32Array.from({ length: 2000 }, (_, i) => Math.sin(i / 7))];
    assert.equal(siSdr(ref, ref).siSdrDb, Infinity);
    assert.equal(siSdr(ref, [ref[0].map((v) => v * 0.25)]).siSdrDb, Infinity); // invariante à escala
    const ruido = [ref[0].map((v, i) => v + 0.1 * Math.sin(i * 13.7))];
    const r = siSdr(ref, ruido);
    assert.equal(r.silencio, false);
    assert.ok(r.siSdrDb > 15 && r.siSdrDb < 25, String(r.siSdrDb));
    assert.equal(siSdr(ref, [new Float32Array(2000)]).siSdrDb, -Infinity);
    assert.throws(() => siSdr(ref, [new Float32Array(10)]), /quadros/);
});

test('SI-SDR com referência silenciosa não calcula razão: relata erro absoluto e RMS', () => {
    const ref = [new Float32Array(1000), new Float32Array(1000)];
    const est = [new Float32Array(1000), Float32Array.from({ length: 1000 }, (_, i) => (i === 10 ? 0.5 : 0))];
    const r = siSdr(ref, est);
    assert.equal(r.silencio, true);
    assert.equal(r.siSdrDb, null);
    assert.equal(r.erroAbsolutoMaximo, 0.5);
    assert.ok(Math.abs(r.rmsErro - Math.sqrt(0.25 / 2000)) < 1e-12);
    assert.equal(r.rmsReferencia, 0);
    const ambosSilenciosos = siSdr(ref, ref);
    assert.deepEqual([ambosSilenciosos.silencio, ambosSilenciosos.siSdrDb, ambosSilenciosos.erroAbsolutoMaximo], [true, null, 0]);
});

test('normalização de RMS só na comparação: devolve cópia e não altera a fonte', () => {
    const x = [Float32Array.from({ length: 100 }, (_, i) => (i % 2 ? 0.2 : -0.2))];
    const copia = Float32Array.from(x[0]);
    const n = normalizarRmsParaComparacao(x, -20);
    assert.deepEqual(x[0], copia);
    assert.ok(Math.abs(rms(n.sinal) - 0.1) < 1e-6);
    assert.notEqual(n.sinal[0], x[0]);
    const mudo = normalizarRmsParaComparacao([new Float32Array(10)]);
    assert.deepEqual([mudo.silencio, mudo.ganho], [true, 1]);
    assert.equal(erroAbsolutoMaximo([[0, 1]], [[0, 0.25]]), 0.75);
});

test('ordem de escuta determinística por seed, sem alterar a lista', () => {
    const itens = ['original', 'troca-a', 'troca-b', 'troca-c', 'fundo', 'sem-fundo'];
    const a = ordemDeEscuta(20261214, itens);
    assert.deepEqual(a, ordemDeEscuta(20261214, itens));
    assert.deepEqual([...a].sort(), [...itens].sort());
    assert.deepEqual(itens, ['original', 'troca-a', 'troca-b', 'troca-c', 'fundo', 'sem-fundo']);
    assert.notDeepEqual(a, ordemDeEscuta(20261215, itens));
    // valor fixo: detecta mudança do PRNG ou do embaralhamento entre ambientes
    assert.deepEqual(ordemDeEscuta(1, ['a', 'b', 'c', 'd', 'e']), ['e', 'c', 'b', 'a', 'd']);
    assert.deepEqual(executar(['ordem', '20261214', ...itens]), { seed: 20261214, ordem: a });
    assert.throws(() => ordemDeEscuta(1.5, itens), /inteiro/);
});
