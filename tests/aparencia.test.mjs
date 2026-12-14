import test from 'node:test';
import assert from 'node:assert/strict';
import { aparenciaValida, TOKENS_CLASSICOS } from '../aparencia.mjs';

test('só "classico" escolhe o visual clássico; o resto é o novo', () => {
    assert.equal(aparenciaValida('classico'), 'classico');
    assert.equal(aparenciaValida('novo'), 'novo');
    assert.equal(aparenciaValida(null), 'novo');
    assert.equal(aparenciaValida('x'), 'novo');
});

test('os tokens clássicos mantêm o turquesa', () => {
    assert.equal(TOKENS_CLASSICOS['--acento'], '#14b3ae');
});
