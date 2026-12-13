import test from 'node:test';
import assert from 'node:assert/strict';
import { paletaDaOnda } from '../mixing/paleta-onda.mjs';

test('o progresso usa o sinal do tema e o resto da onda fica entre o fundo e o texto', () => {
    const p = paletaDaOnda({ '--sinal': '#c63f2c', '--texto': '#ffffff', '--fundo': '#000000' });
    assert.equal(p.principal, 'rgb(198, 63, 44)');
    assert.equal(p.vazio, 'rgb(51, 51, 51)');
    assert.equal(p.vazioPico, 'rgb(77, 77, 77)');
    assert.equal(p.cursor, 'rgba(198, 63, 44, 0.4)');
});

test('tema claro: o vazio fica mais claro que a tinta, perto do fundo', () => {
    const p = paletaDaOnda({ '--sinal': '#b2322a', '--texto': '#1c1d1f', '--fundo': '#e9e7e2' });
    assert.equal(p.vazio, 'rgb(192, 191, 187)');
});

test('token ausente ou inválido cai no Ardósia', () => {
    assert.equal(paletaDaOnda({}).principal, 'rgb(198, 63, 44)');
    assert.equal(paletaDaOnda({ '--sinal': 'var(--x)' }).principal, 'rgb(198, 63, 44)');
});
