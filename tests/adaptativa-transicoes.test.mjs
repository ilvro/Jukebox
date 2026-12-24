import test from 'node:test';
import assert from 'node:assert/strict';

import { CODIGOS_ADAPTATIVA as C } from '../adaptativa/documento.mjs';
import { podePublicar, validarComposicao } from '../adaptativa/validacao.mjs';
import { compilarTransicoes, duracaoEmQuadros, resolverTransicao, resumoPares, segundosParaDuracaoQuadros } from '../adaptativa/transicoes.mjs';
import { dadosCasaVazia, projetoCasaVazia } from './fixtures/adaptativa-casa-vazia.mjs';

const t = (/** @type {string} */ id, /** @type {any} */ from, /** @type {any} */ to, priority = 0, extra = {}) => ({ id, from, to, boundary: 'now', durationFrames: 0, curve: 'linear', priority, ...extra });
const valida = (/** @type {any} */ d) => validarComposicao(d, { projeto: projetoCasaVazia(d) });
const codigos = (/** @type {{codigo: string}[]} */ ps) => ps.map((p) => p.codigo);

test('Casa vazia: todos os 12 pares resolvem; exceção só em exploração → tensão', () => {
    const d = dadosCasaVazia();
    const pares = resumoPares(d);
    assert.equal(pares.length, 12);
    assert.ok(pares.every((p) => p.transicao && !p.problema));
    for (const p of pares) {
        const esperado = p.from === 'exploracao' && p.to === 'tensao' ? 'excecao' : 'padrao';
        assert.equal(p.origem, esperado, `${p.from}→${p.to}`);
    }
    assert.deepEqual(valida(d), { estruturais: [], publicacao: [] });
});

test('especificidade: (A,B) > (A,*) > (*,B) > (*,*), prioridade desempata dentro do nível', () => {
    const d = { states: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], transitions: [t('geral', null, null, 99), t('dest', null, 'b', 0), t('orig', 'a', null, 0)] };
    const r = (/** @type {string} */ f, /** @type {string} */ to) => resolverTransicao(/** @type {any} */ (d), f, to);
    assert.deepEqual([r('a', 'b').transicao?.id, r('a', 'b').origem], ['orig', 'padrao-origem']);
    assert.deepEqual([r('c', 'b').transicao?.id, r('c', 'b').origem], ['dest', 'padrao-destino']);
    assert.deepEqual([r('b', 'c').transicao?.id, r('b', 'c').origem], ['geral', 'padrao']);
    d.transitions.push(t('exata', 'a', 'b', -5), t('orig2', 'a', null, 3));
    assert.equal(r('a', 'b').transicao?.id, 'exata');
    assert.equal(r('a', 'c').transicao?.id, 'orig2', 'maior prioridade no mesmo nível');
    assert.equal(r('a', 'a').codigo, 'MESMO_ESTADO');
    assert.equal(r('a', 'zz').ok, false);
});

test('a ordem da lista nunca decide: empate de nível e prioridade é conflito', () => {
    const base = [t('x', null, 'b', 1), t('y', null, 'b', 1)];
    const estados = [{ id: 'a' }, { id: 'b' }];
    for (const transitions of [base, [...base].reverse()]) {
        const r = resolverTransicao(/** @type {any} */ ({ states: estados, transitions }), 'a', 'b');
        assert.equal(r.ok, false);
        assert.equal(r.codigo, 'CONFLITO_REGRAS');
        assert.deepEqual(r.candidatas?.map((c) => c.id).sort(), ['x', 'y']);
    }
    assert.equal(resolverTransicao(/** @type {any} */ ({ states: estados, transitions: [] }), 'a', 'b').codigo, 'SEM_REGRA');
});

test('estrutural: from === to e regra duplicada com mesma prioridade, localizados', () => {
    const d = dadosCasaVazia();
    d.transitions.push(t('auto', 'tensao', 'tensao'));
    d.transitions.push(t('dup', null, null, 0));
    const r = valida(d);
    assert.deepEqual(r.estruturais.map((p) => [p.codigo, p.caminho]), [
        [C.REGRA_MESMO_ESTADO, 'extensions.adaptativa.data.transitions[2].to'],
        [C.CONFLITO_REGRAS, 'extensions.adaptativa.data.transitions[3].priority'],
    ]);
});

test('conflito em nível curinga é sempre duplicata exata, logo estrutural; marcador removido é estrutural', () => {
    const d = dadosCasaVazia();
    d.transitions.push(t('dest-a', null, 'combate', 5), t('dest-b', null, 'combate', 5));
    const r = valida(d);
    assert.deepEqual(codigos(r.estruturais), [C.CONFLITO_REGRAS]);
    assert.equal(r.estruturais[0].caminho, 'extensions.adaptativa.data.transitions[3].priority');
    assert.equal(resolverTransicao(d, 'exploracao', 'combate').codigo, 'CONFLITO_REGRAS');
    const d2 = dadosCasaVazia();
    d2.markers = [];
    assert.ok(codigos(valida(d2).estruturais).includes(C.REFERENCIA_MARCADOR_INEXISTENTE));
});

test('rascunho com par sem regra salva, mas não publica', () => {
    const d = dadosCasaVazia();
    d.transitions = [t('so-um', 'exploracao', 'tensao')];
    const r = valida(d);
    assert.deepEqual(r.estruturais, []);
    assert.equal(r.publicacao.filter((p) => p.codigo === C.PAR_SEM_REGRA).length, 11);
    assert.match(r.publicacao[0].mensagem, /Exploração|Tensão|Combate|Desfecho/);
    assert.equal(podePublicar(r), false);
});

test('fronteira indefinida sem grade: beat/bar e pulsos bloqueiam, now/marker/cycle não', () => {
    const d = dadosCasaVazia();
    d.grid = null;
    d.transitions = [t('p', null, null, 0, { boundary: 'cycle' })];
    assert.deepEqual(valida(d).publicacao, []);
    d.transitions = [t('p', null, null, 0, { boundary: 'beat' })];
    assert.deepEqual(codigos(valida(d).publicacao), [C.GRADE_AUSENTE]);
    d.transitions = [{ ...t('p', null, null), durationFrames: undefined, durationPulses: 2 }];
    delete d.transitions[0].durationFrames;
    assert.deepEqual(codigos(valida(d).publicacao), [C.GRADE_AUSENTE]);
    const c = compilarTransicoes(d, 48000);
    assert.equal(c.ok, false);
});

test('durações: 120 BPM, BPM fracionário sem deriva, frames diretos', () => {
    const grade = (/** @type {number} */ bpm) => ({ grid: { bpm, numerator: 4, denominator: 4, pulseUnit: 4, firstBeatFrame: 0 } });
    assert.equal(duracaoEmQuadros({ durationPulses: 1 }, grade(120), 48000), 24000);
    assert.equal(duracaoEmQuadros({ durationPulses: 2.5 }, grade(120), 48000), 60000);
    assert.equal(duracaoEmQuadros({ durationPulses: 100 }, grade(97.3), 48000), Math.round((100 * 48000 * 60) / 97.3));
    assert.notEqual(duracaoEmQuadros({ durationPulses: 100 }, grade(97.3), 48000), 100 * duracaoEmQuadros({ durationPulses: 1 }, grade(97.3), 48000) + 1);
    assert.equal(duracaoEmQuadros({ durationFrames: 123 }, { grid: null }, 48000), 123);
    assert.throws(() => duracaoEmQuadros({ durationPulses: 1 }, { grid: null }, 48000), RangeError);
    assert.equal(segundosParaDuracaoQuadros(0.5, 48000), 24000);
});

test('compilarTransicoes converte pulsos em quadros sem mutar', () => {
    const d = dadosCasaVazia();
    const copia = structuredClone(d);
    const r = compilarTransicoes(d, 48000);
    assert.equal(r.ok, true);
    assert.deepEqual(r.transitions.map((x) => [x.id, x.durationFrames, 'durationPulses' in x]), [['padrao', 48000, false], ['tensao-ponte', 48000, false]]);
    assert.deepEqual(d, copia);
    d.transitions.push(t('dup', null, null, 0));
    assert.equal(compilarTransicoes(d, 48000).ok, false);
});
