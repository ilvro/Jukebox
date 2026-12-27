import test from 'node:test';
import assert from 'node:assert/strict';
import { vigiarContexto, CHAVE_DIAGNOSTICO, LIMITE_REGISTRO } from '../mixing/vigia-contexto.mjs';

function alvo() {
    const ouvintes = {};
    return {
        ouvintes,
        addEventListener(tipo, fn) { (ouvintes[tipo] ||= []).push(fn); },
        removeEventListener(tipo, fn) { ouvintes[tipo] = (ouvintes[tipo] || []).filter(f => f !== fn); },
        emitir(tipo) { (ouvintes[tipo] || []).forEach(fn => fn({ type: tipo })); },
    };
}
function contextoFalso(state = 'running') {
    const c = alvo();
    c.state = state;
    c.retomadas = 0;
    c.resume = async () => { c.retomadas += 1; };
    return c;
}
function armazemFalso() {
    const dados = new Map();
    return { getItem: k => dados.get(k) ?? null, setItem: (k, v) => dados.set(k, v) };
}
const doc = (visibilityState = 'visible') => Object.assign(alvo(), { visibilityState });
const lerLog = armazem => JSON.parse(armazem.getItem(CHAVE_DIAGNOSTICO));

test('statechange para suspended com algo tocando retoma e registra', async () => {
    const contexto = contextoFalso(), armazem = armazemFalso();
    vigiarContexto({ contexto, algoTocando: () => true, documento: doc('hidden'), armazem, janela: alvo() });
    contexto.state = 'suspended';
    contexto.emitir('statechange');
    await new Promise(r => setImmediate(r));
    assert.equal(contexto.retomadas, 1);
    const eventos = lerLog(armazem).map(l => l.evento);
    assert.ok(eventos.includes('statechange:suspended'));
    assert.ok(eventos.includes('resume:ok'));
    const linha = lerLog(armazem)[0];
    assert.deepEqual(Object.keys(linha).sort(), ['estado', 'evento', 't', 'tocando', 'visivel']);
    assert.equal(linha.visivel, false);
});

test('com nada tocando não retoma', () => {
    const contexto = contextoFalso();
    vigiarContexto({ contexto, algoTocando: () => false, documento: doc(), armazem: armazemFalso(), janela: alvo() });
    contexto.state = 'suspended';
    contexto.emitir('statechange');
    assert.equal(contexto.retomadas, 0);
});

test('suspensão marcada como do próprio Jukebox não retoma', () => {
    const contexto = contextoFalso();
    const vigia = vigiarContexto({ contexto, algoTocando: () => true, documento: doc(), armazem: armazemFalso(), janela: alvo() });
    vigia.marcarSuspensaoPropria();
    contexto.state = 'suspended';
    contexto.emitir('statechange');
    assert.equal(contexto.retomadas, 0);
});

test('visibilitychange para visível com contexto interrupted retoma', () => {
    const contexto = contextoFalso('interrupted'), documento = doc('visible');
    vigiarContexto({ contexto, algoTocando: () => true, documento, armazem: armazemFalso(), janela: alvo() });
    documento.emitir('visibilitychange');
    assert.equal(contexto.retomadas, 1);
});

test('focus retoma contexto suspenso com algo tocando', () => {
    const contexto = contextoFalso('suspended'), janela = alvo();
    vigiarContexto({ contexto, algoTocando: () => true, documento: doc(), armazem: armazemFalso(), janela });
    janela.emitir('focus');
    assert.equal(contexto.retomadas, 1);
});

test('o registro não passa de 200 linhas', () => {
    const contexto = contextoFalso(), armazem = armazemFalso(), documento = doc();
    const vigia = vigiarContexto({ contexto, algoTocando: () => false, documento, armazem, janela: alvo() });
    for (let i = 0; i < 350; i++) documento.emitir('visibilitychange');
    assert.equal(LIMITE_REGISTRO, 200);
    assert.equal(lerLog(armazem).length, 200);
    assert.equal(vigia.registro().length, 200);
});

test('tolera ausência de documento e de armazenamento, ou armazenamento que falha', async () => {
    const contexto = contextoFalso();
    const vigia = vigiarContexto({ contexto, algoTocando: () => true });
    contexto.state = 'suspended';
    contexto.emitir('statechange');
    await new Promise(r => setImmediate(r));
    assert.equal(contexto.retomadas, 1);
    assert.ok(vigia.registro().length > 0);
    const ruim = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } };
    assert.doesNotThrow(() => vigiarContexto({ contexto: contextoFalso(), armazem: ruim }));
});
