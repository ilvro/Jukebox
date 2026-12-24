import test from 'node:test';
import assert from 'node:assert/strict';

import { CODIGOS_RECURSO_ADAPTATIVO as R, chaveCache, estimarPreparoAdaptativo, politicaInicialAdaptativa } from '../adaptativa/recursos.mjs';
import { CAMADAS_CASA_VAZIA, QUADROS_CASA_VAZIA } from './fixtures/adaptativa-casa-vazia.mjs';

const MiB = 1024 * 1024;
const PCM = QUADROS_CASA_VAZIA * 2 * 4; // 6.144.000 bytes: estéreo a 48 kHz
const canal = (/** @type {string} */ id, /** @type {any} */ extra = {}) => ({ layerId: id, hash: `hash-${id}`, sampleRate: 48000, channelCount: 2, frames: QUADROS_CASA_VAZIA, bytesComprimidos: 3 * MiB, ...extra });
const entrada = (/** @type {any} */ extra = {}) => ({
    sampleRateContexto: 48000, canais: CAMADAS_CASA_VAZIA.map((c) => canal(c)),
    reserva: { hash: 'hash-reserva', sampleRate: 48000, channelCount: 2, frames: QUADROS_CASA_VAZIA, bytesComprimidos: 3 * MiB },
    ativo: null, cachePinado: { hashesPinados: [] }, ...extra,
});

test('política inicial vem da ST03', () => {
    assert.deepEqual(politicaInicialAdaptativa(), { limiteBytesTrabalho: 128 * MiB, limiteBytesComprimidoPorDecode: 15 * MiB, bytesPorAmostra: 4 });
    assert.equal(chaveCache('h', 44100), 'h@44100');
});

test('Casa vazia: 4 estéreo cabem; números concretos', () => {
    const r = estimarPreparoAdaptativo(entrada());
    assert.equal(r.decisao, 'completo');
    assert.equal(r.completo.bytes.residentes, 4 * PCM);
    assert.equal(r.completo.bytes.audioBuffers, 4 * PCM);
    assert.equal(r.completo.bytes.transitorio, 3 * MiB + PCM, 'um decode por vez: comprimido + PCM original');
    assert.equal(r.completo.bytes.anterior, 0);
    assert.equal(r.completo.bytes.total, 8 * PCM + 3 * MiB + PCM);
    assert.equal(r.limiteBytes, 128 * MiB);
    assert.match(r.aviso, /Estimativa conservadora/);
    assert.deepEqual(r.motivos, []);
});

test('mono pesa metade do estéreo', () => {
    const est = estimarPreparoAdaptativo(entrada({ canais: [canal('a')] })).completo.bytes.residentes;
    const mono = estimarPreparoAdaptativo(entrada({ canais: [canal('a', { channelCount: 1 })] })).completo.bytes.residentes;
    assert.equal(est, 2 * mono);
});

test('taxa diferente da do contexto conta a conversão no transitório', () => {
    const r = estimarPreparoAdaptativo(entrada({ canais: [canal('a', { sampleRate: 24000, frames: QUADROS_CASA_VAZIA / 2 })] }));
    assert.equal(r.completo.bytes.residentes, PCM, 'residente na taxa do contexto');
    assert.equal(r.completo.bytes.transitorio, 3 * MiB + PCM / 2 + PCM, 'original + convertido');
});

test('metadados desconhecidos: não há suposição otimista; cai para a reserva ou erro', () => {
    const canais = [canal('a'), canal('b', { sampleRate: null })];
    const r = estimarPreparoAdaptativo(entrada({ canais }));
    assert.equal(r.decisao, 'reserva');
    assert.equal(r.completo.cabe, false);
    assert.equal(r.completo.motivos[0].codigo, R.METADADOS_DESCONHECIDOS);
    const sem = estimarPreparoAdaptativo(entrada({ canais, reserva: null }));
    assert.equal(sem.decisao, 'erro');
    assert.deepEqual(sem.motivos.map((m) => m.codigo), [R.METADADOS_DESCONHECIDOS, R.SEM_RESERVA]);
    assert.equal(estimarPreparoAdaptativo(entrada({ canais: [canal('a', { frames: null })] })).decisao, 'reserva');
    assert.equal(estimarPreparoAdaptativo(entrada({ canais: [canal('a', { bytesComprimidos: null })] })).decisao, 'reserva');
});

test('execução anterior ativa entra na conta e troca completo por reserva', () => {
    const base = estimarPreparoAdaptativo(entrada());
    assert.equal(base.decisao, 'completo');
    const r = estimarPreparoAdaptativo(entrada({ ativo: { bytesResidentes: 80 * MiB } }));
    assert.equal(r.completo.bytes.anterior, 80 * MiB);
    assert.equal(r.completo.cabe, false);
    assert.equal(r.completo.motivos[0].codigo, R.ORCAMENTO_EXCEDIDO);
    assert.equal(r.decisao, 'reserva');
    assert.equal(r.reserva?.bytes.total, 2 * PCM + 3 * MiB + PCM + 80 * MiB);
    const erro = estimarPreparoAdaptativo(entrada({ ativo: { bytesResidentes: 120 * MiB } }));
    assert.equal(erro.decisao, 'erro');
    assert.ok(erro.motivos.some((m) => m.codigo === R.ORCAMENTO_EXCEDIDO));
});

test('cache pinado reduz o transitório mas mantém o AudioBuffer', () => {
    const todos = CAMADAS_CASA_VAZIA.map((c) => chaveCache(`hash-${c}`, 48000));
    const r = estimarPreparoAdaptativo(entrada({ cachePinado: { hashesPinados: new Set(todos) } }));
    assert.equal(r.completo.bytes.transitorio, 0);
    assert.equal(r.completo.bytes.audioBuffers, 4 * PCM);
    const parcial = estimarPreparoAdaptativo(entrada({ cachePinado: { hashesPinados: todos.slice(0, 3) } }));
    assert.equal(parcial.completo.bytes.transitorio, 3 * MiB + PCM, 'só o canal sem pin decodifica');
    const outraTaxa = estimarPreparoAdaptativo(entrada({ cachePinado: { hashesPinados: [chaveCache('hash-ambiente', 44100)] } }));
    assert.equal(outraTaxa.completo.bytes.transitorio, 3 * MiB + PCM, 'pin em outra taxa não vale');
});

test('arquivo comprimido acima de 15 MiB não cabe, ainda que o PCM seja pequeno', () => {
    const grande = canal('a', { bytesComprimidos: 15 * MiB + 1, frames: 1000 });
    const r = estimarPreparoAdaptativo(entrada({ canais: [grande] }));
    assert.equal(r.completo.cabe, false);
    assert.equal(r.completo.motivos[0].codigo, R.COMPRIMIDO_EXCEDE);
    assert.equal(r.decisao, 'reserva');
    const doisLados = estimarPreparoAdaptativo(entrada({ canais: [grande], reserva: { ...entrada().reserva, bytesComprimidos: 16 * MiB } }));
    assert.equal(doisLados.decisao, 'erro');
    assert.equal(estimarPreparoAdaptativo(entrada({ canais: [canal('a', { bytesComprimidos: 15 * MiB })] })).decisao, 'completo', 'exatamente no limite cabe');
});

test('determinismo: mesma entrada, mesma saída; ordem dos canais não muda a decisão', () => {
    const e = entrada({ canais: [canal('a'), canal('b', { sampleRate: null }), canal('c')], ativo: { bytesResidentes: 10 * MiB } });
    const copia = structuredClone(e);
    const r1 = estimarPreparoAdaptativo(e);
    assert.deepEqual(estimarPreparoAdaptativo(e), r1);
    assert.deepEqual(e, copia, 'não muta a entrada');
    const invertida = estimarPreparoAdaptativo({ ...e, canais: [...e.canais].reverse() });
    assert.deepEqual(invertida, r1);
    assert.equal(estimarPreparoAdaptativo({ sampleRateContexto: 0, canais: [], reserva: null, ativo: null, cachePinado: { hashesPinados: [] } }).motivos[0].codigo, R.ENTRADA_INVALIDA);
});

test('política injetada não é elevada pelo tamanho comprimido', () => {
    const justa = { limiteBytesTrabalho: 8 * PCM, limiteBytesComprimidoPorDecode: 15 * MiB, bytesPorAmostra: 4 };
    assert.equal(estimarPreparoAdaptativo(entrada(), justa).decisao, 'reserva');
});
