import test from 'node:test';
import assert from 'node:assert/strict';

import { criarRelogio } from '../adaptativa/tempo.mjs';
import { ANTECEDENCIA_PADRAO_SEGUNDOS, antecedenciaEmQuadros, escolherFronteira, fronteiraDaTransicao } from '../adaptativa/fronteiras.mjs';
import { dadosCasaVazia } from './fixtures/adaptativa-casa-vazia.mjs';

const SR = 48000;
const seg = (/** @type {number} */ s) => Math.round(s * SR);
const ANT = antecedenciaEmQuadros(ANTECEDENCIA_PADRAO_SEGUNDOS, SR);
const relogioDe = (/** @type {any} */ dados) => /** @type {any} */ (criarRelogio(dados, SR));
const casa = relogioDe(dadosCasaVazia());
const pedir = (/** @type {number} */ s, /** @type {any} */ extra = {}, r = casa) =>
    /** @type {any} */ (escolherFronteira(r, { quadroAtual: seg(s), antecedenciaFrames: ANT, boundary: 'bar', ...extra }));

test('antecedência: 0,1 s = 4800 quadros; sem ruído de ponto flutuante', () => {
    assert.equal(ANT, 4800);
    assert.equal(antecedenciaEmQuadros(0.1, 44100), 4410);
    assert.equal(antecedenciaEmQuadros(0.0001, 48000), 5);
});

test('Casa vazia: pedido aos 5,3 s escolhe o compasso de 6 s', () => {
    const r = pedir(5.3);
    assert.deepEqual([r.quadroExecucao, r.ciclo, r.quadroMaterial, r.motivo, r.adiada], [seg(6), 1, seg(6), 'proxima', false]);
});

test('igualdade vale: 15,9 s + 0,1 s = 16 s exato (ciclo 2, material 0)', () => {
    const r = pedir(15.9);
    assert.deepEqual([r.quadroExecucao, r.ciclo, r.quadroMaterial, r.motivo, r.adiada], [768000, 2, 0, 'proxima', false]);
});

test('um quadro a menos de margem empurra para o próximo compasso', () => {
    const r = /** @type {any} */ (escolherFronteira(casa, { quadroAtual: seg(15.9), antecedenciaFrames: ANT + 1, boundary: 'bar' }));
    assert.deepEqual([r.quadroExecucao, r.motivo, r.adiada], [seg(18), 'antecedencia-insuficiente', true]);
});

test('atraso do agendador: pedido 5,3 s, atual 5,95 s -> 8 s', () => {
    const r = pedir(5.95, { quadroPedido: seg(5.3) });
    assert.deepEqual([r.quadroExecucao, r.motivo, r.adiada], [seg(8), 'atraso-agendador', true]);
    const sem = pedir(5.95);
    assert.deepEqual([sem.quadroExecucao, sem.motivo], [seg(8), 'antecedencia-insuficiente']);
});

test('beat: pulso de 0,5 s', () => {
    assert.equal(pedir(5.3, { boundary: 'beat' }).quadroExecucao, seg(5.5));
    assert.equal(pedir(5.4, { boundary: 'beat' }).quadroExecucao, seg(5.5), 'igualdade')
    assert.equal(pedir(5.45, { boundary: 'beat' }).quadroExecucao, seg(6));
});

test('now: mínimo válido, imediata possível', () => {
    const r = pedir(5.3, { boundary: 'now' });
    assert.deepEqual([r.quadroExecucao, r.motivo, r.adiada], [seg(5.3) + ANT, 'imediata-possivel', false]);
});

test('cycle: início do próximo ciclo', () => {
    assert.equal(pedir(5.3, { boundary: 'cycle' }).quadroExecucao, 768000);
    assert.equal(pedir(16.1, { boundary: 'cycle' }).quadroExecucao, 2 * 768000);
    assert.equal(pedir(15.8, { boundary: 'cycle' }).quadroExecucao, 768000);
    assert.equal(pedir(15.8, { boundary: 'cycle' }).ciclo, 2);
});

test('marcador ponte (6 s): antes do marcador usa o ciclo atual; depois, o ciclo seguinte', () => {
    const antes = pedir(2, { boundary: 'marker', markerFrame: seg(6) });
    assert.deepEqual([antes.quadroExecucao, antes.motivo], [seg(6), 'proxima']);
    const depois = pedir(7, { boundary: 'marker', markerFrame: seg(6) });
    assert.deepEqual([depois.quadroExecucao, depois.ciclo, depois.quadroMaterial, depois.motivo], [seg(22), 2, seg(6), 'marcador-proximo-ciclo']);
    assert.equal(pedir(5.9, { boundary: 'marker', markerFrame: seg(6) }).quadroExecucao, seg(6), 'igualdade com a margem');
});

test('marcador na introdução já passada: fallback cycle ou erro', () => {
    const r = relogioDe({ grid: dadosCasaVazia().grid, loop: { startFrame: seg(4), endFrame: seg(16) } });
    const base = { boundary: 'marker', markerFrame: seg(1) };
    const erro = pedir(2, base, r);
    assert.deepEqual([erro.ok, erro.codigo], [false, 'SEM_PROXIMA_VISITA']);
    assert.equal(pedir(2, { ...base, markerFallback: 'error' }, r).codigo, 'SEM_PROXIMA_VISITA');
    const cic = pedir(2, { ...base, markerFallback: 'cycle' }, r);
    assert.deepEqual([cic.quadroExecucao, cic.ciclo, cic.motivo], [seg(16), 2, 'fallback-ciclo']);
    // ainda não passou: a introdução é visitada no ciclo 1
    assert.equal(pedir(0.5, base, r).quadroExecucao, seg(1));
    // marcador >= loop.end nunca é visitado
    assert.equal(pedir(2, { boundary: 'marker', markerFrame: seg(20) }, r).codigo, 'SEM_PROXIMA_VISITA');
    assert.equal(pedir(2, { boundary: 'marker', markerFrame: seg(20), markerFallback: 'cycle' }, r).quadroExecucao, seg(16));
});

test('loop.start fora da grade não vira fronteira de compasso; dentro dela, vira', () => {
    // compassos a cada 2 s; loop [3 s, 11 s): volta ao material 3 s (fora da grade)
    const fora = relogioDe({ grid: dadosCasaVazia().grid, loop: { startFrame: seg(3), endFrame: seg(11) } });
    // pedido aos 10,5 s: próximo compasso do material é 12 s (>= fim); o ciclo 2 volta em 11 s -> primeiro compasso é 4 s do material
    const r = pedir(10.5, {}, fora);
    assert.deepEqual([r.quadroMaterial, r.quadroExecucao, r.ciclo], [seg(4), seg(11) + seg(1), 2]);
    const dentro = relogioDe({ grid: dadosCasaVazia().grid, loop: { startFrame: seg(4), endFrame: seg(12) } });
    const q = pedir(11.5, {}, dentro);
    assert.deepEqual([q.quadroMaterial, q.quadroExecucao, q.ciclo], [seg(4), seg(12), 2], 'a volta cai exatamente num compasso');
});

test('sem grade: beat/bar dão GRADE_AUSENTE; cycle e now seguem', () => {
    const r = relogioDe({ grid: null, loop: { startFrame: 0, endFrame: 1000 } });
    assert.equal(escolherFronteira(r, { quadroAtual: 0, antecedenciaFrames: 0, boundary: 'beat' }).codigo, 'GRADE_AUSENTE');
    assert.equal(escolherFronteira(r, { quadroAtual: 10, antecedenciaFrames: 0, boundary: 'cycle' }).quadroExecucao, 1000);
    assert.equal(escolherFronteira(r, { quadroAtual: 10, antecedenciaFrames: 5, boundary: 'now' }).quadroExecucao, 15);
});

test('argumentos inválidos', () => {
    assert.equal(escolherFronteira(casa, { quadroAtual: 10, quadroPedido: 11, antecedenciaFrames: 0, boundary: 'bar' }).codigo, 'ARGUMENTO_INVALIDO');
    assert.equal(escolherFronteira(casa, { quadroAtual: 10, antecedenciaFrames: 0, boundary: 'marker' }).codigo, 'MARCADOR_AUSENTE');
    assert.equal(escolherFronteira(casa, { quadroAtual: 10, antecedenciaFrames: 0, boundary: /** @type {any} */ ('x') }).codigo, 'FRONTEIRA_INVALIDA');
});

test('fronteiraDaTransicao resolve o marcador e o fallback da regra', () => {
    const d = dadosCasaVazia();
    const regra = d.transitions[1]; // tensao-ponte: marker ponte, fallback cycle
    const r = /** @type {any} */ (fronteiraDaTransicao(casa, d, regra, { quadroAtual: seg(7), antecedenciaFrames: ANT }));
    assert.deepEqual([r.quadroExecucao, r.motivo], [seg(22), 'marcador-proximo-ciclo']);
    const sumiu = fronteiraDaTransicao(casa, d, { ...regra, markerId: 'x' }, { quadroAtual: 0, antecedenciaFrames: 0 });
    assert.equal(sumiu.codigo, 'REFERENCIA_MARCADOR_INEXISTENTE');
    const padrao = /** @type {any} */ (fronteiraDaTransicao(casa, d, d.transitions[0], { quadroAtual: seg(5.3), antecedenciaFrames: ANT }));
    assert.equal(padrao.quadroExecucao, seg(6));
});
