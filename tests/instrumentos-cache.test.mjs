import test from 'node:test';
import assert from 'node:assert/strict';

import {
    CODIGOS_CACHE,
    calcularChaveCacheProcessador,
    validarInventarioResultado,
    criarArmazenamentoMemoria,
    criarCacheResultados,
} from '../studio/instrumentos/cache.js';
import { sha256Hex } from '../studio/instrumentos/derivados.mjs';
import { validarDadosInstrumentos } from '../studio/instrumentos/documento.mjs';

const INSUMOS_BASE = Object.freeze({
    sourceHash: 'a'.repeat(64),
    startFrame: 0,
    endFrame: 48000,
    sampleRate: 48000,
    contextBeforeFrames: 4800,
    contextAfterFrames: 4800,
    operation: 'separacao',
    protocolVersion: '1.0.0',
    tool: 'separador-local',
    model: 'htdemucs-v4',
    weightsHash: 'b'.repeat(64),
    parameters: { shifts: 1, overlap: 0.25 },
    seed: 42,
});

function criarBytes(texto) {
    return new TextEncoder().encode(texto);
}

function criarInventarioValido(conteudo = 'pcm-piano-isolado', extras = {}) {
    const bytes = criarBytes(conteudo);
    const hash = sha256Hex(bytes);
    return {
        sampleRate: 48000,
        channels: 2,
        durationFrames: 48000,
        latencyFrames: 128,
        startFrame: 0,
        endFrame: 48000,
        outputs: [
            {
                id: 'piano',
                name: 'piano',
                hash,
                expectedBytes: bytes.byteLength,
                bytes,
                format: 'wav',
            },
        ],
        ...extras,
    };
}

function criarContextoTomada(overrides = {}) {
    return {
        id: 'tomada-1',
        sourceId: 'fonte-1',
        sourceHash: INSUMOS_BASE.sourceHash,
        startFrame: INSUMOS_BASE.startFrame,
        endFrame: INSUMOS_BASE.endFrame,
        sampleRate: INSUMOS_BASE.sampleRate,
        contextBeforeFrames: INSUMOS_BASE.contextBeforeFrames,
        contextAfterFrames: INSUMOS_BASE.contextAfterFrames,
        protocolVersion: INSUMOS_BASE.protocolVersion,
        tool: INSUMOS_BASE.tool,
        model: INSUMOS_BASE.model,
        weightsHash: INSUMOS_BASE.weightsHash,
        parameters: { ...INSUMOS_BASE.parameters },
        seed: INSUMOS_BASE.seed,
        esperado: {
            channels: 2,
            maxLatencyFrames: 256,
        },
        ...overrides,
    };
}

test('1. Repetir operação com mesmos insumos reutiliza resultado do cache (hit determinístico)', () => {
    const cache = criarCacheResultados();
    const chave1 = calcularChaveCacheProcessador(INSUMOS_BASE);
    const chave2 = calcularChaveCacheProcessador({
        ...INSUMOS_BASE,
        // Ordem diferente das chaves de parameters deve gerar a mesma chave canônica
        parameters: { overlap: 0.25, shifts: 1 },
    });

    assert.equal(chave1, chave2);
    assert.ok(chave1.startsWith('cache-processador:'));
    assert.equal(cache.obter(chave1), null);

    let execucoesProcessador = 0;
    function executarOuObter(insumos) {
        const chave = calcularChaveCacheProcessador(insumos);
        const hit = cache.obter(chave);
        if (hit) return { hit: true, entrada: hit };

        execucoesProcessador++;
        const inv = criarInventarioValido('resultado-separacao-1');
        const stg = cache.prepararStaging(chave, inv);
        assert.equal(stg.ok, true);
        const pub = cache.publicarStaging(stg.stagingId, {
            sampleRate: 48000,
            channels: 2,
            durationFrames: 48000,
            maxLatencyFrames: 256,
        });
        assert.equal(pub.ok, true);
        return { hit: false, entrada: pub.entrada };
    }

    const r1 = executarOuObter(INSUMOS_BASE);
    const r2 = executarOuObter({ ...INSUMOS_BASE, parameters: { overlap: 0.25, shifts: 1 } });

    assert.equal(r1.hit, false);
    assert.equal(r2.hit, true);
    assert.equal(execucoesProcessador, 1);
    assert.deepEqual(r2.entrada.outputHashes, r1.entrada.outputHashes);

    const tomadaRes = cache.converterParaTomadaVerificada(chave1, criarContextoTomada());
    assert.equal(tomadaRes.ok, true);
    assert.equal(tomadaRes.tomada.id, 'tomada-1');
    assert.deepEqual(tomadaRes.tomada.outputHashes, r1.entrada.outputHashes);
    assert.equal(tomadaRes.tomada.measuredCompensationFrames, 128);
});

test('2. Alteração de modelo, weightsHash, parâmetros, versão de protocolo ou intervalo invalida cache', () => {
    const cache = criarCacheResultados();
    const chaveBase = calcularChaveCacheProcessador(INSUMOS_BASE);

    const stg = cache.prepararStaging(chaveBase, criarInventarioValido());
    assert.equal(stg.ok, true);
    assert.equal(cache.publicarStaging(stg.stagingId).ok, true);
    assert.ok(cache.obter(chaveBase));

    const variacoes = [
        { nome: 'model', insumos: { ...INSUMOS_BASE, model: 'bs-roformer-v1' } },
        { nome: 'weightsHash', insumos: { ...INSUMOS_BASE, weightsHash: 'c'.repeat(64) } },
        { nome: 'parameters', insumos: { ...INSUMOS_BASE, parameters: { shifts: 2, overlap: 0.25 } } },
        { nome: 'protocolVersion', insumos: { ...INSUMOS_BASE, protocolVersion: '2.0.0' } },
        { nome: 'intervalo', insumos: { ...INSUMOS_BASE, endFrame: 96000 } },
        { nome: 'contexto', insumos: { ...INSUMOS_BASE, contextBeforeFrames: 0 } },
        { nome: 'seed', insumos: { ...INSUMOS_BASE, seed: 99 } },
    ];

    for (const v of variacoes) {
        const novaChave = calcularChaveCacheProcessador(v.insumos);
        assert.notEqual(novaChave, chaveBase, `Alterar ${v.nome} deve gerar nova chave`);
        assert.equal(cache.obter(novaChave), null, `Alterar ${v.nome} deve causar cache miss`);
    }
});

test('3. Disco cheio / estouro de cota falha com DISCO_CHEIO, limpa staging e preserva entrada existente', () => {
    // 3a. Estouro durante staging
    const armazenamento = criarArmazenamentoMemoria({ cotaBytes: 40 });
    const cache = criarCacheResultados({ armazenamento });

    const chave1 = calcularChaveCacheProcessador(INSUMOS_BASE);
    const invPequeno = criarInventarioValido('1234567890'); // 10 bytes
    const stg1 = cache.prepararStaging(chave1, invPequeno);
    assert.equal(stg1.ok, true);
    const pub1 = cache.publicarStaging(stg1.stagingId);
    assert.equal(pub1.ok, true);
    const hashOriginal = pub1.entrada.outputHashes[0];

    // Tenta gravar entrada maior que o espaço livre (10 usados, cota 40 -> livre 30; 35 bytes estoura)
    const chave2 = calcularChaveCacheProcessador({ ...INSUMOS_BASE, seed: 777 });
    const invGrande = criarInventarioValido('x'.repeat(35));
    const stg2 = cache.prepararStaging(chave2, invGrande);

    assert.equal(stg2.ok, false);
    assert.equal(stg2.codigo, CODIGOS_CACHE.DISCO_CHEIO);
    assert.equal(cache.obter(chave2), null);
    // Staging deve estar limpo e entrada existente intacta
    assert.deepEqual(armazenamento.listarChaves(), [`cache:${chave1}`]);
    assert.equal(cache.obter(chave1)?.outputHashes[0], hashOriginal);

    // 3b. Estouro exatamente na publicação atômica (staging coube, mas promoção falha com ENOSPC)
    const baseMem = criarArmazenamentoMemoria();
    let falharPublicacao = false;
    const armazenamentoFalho = {
        ...baseMem,
        escrever(chave, valor, tamanhoBytes) {
            if (falharPublicacao && chave.startsWith('cache:')) {
                const err = new Error('No space left on device');
                err.code = 'ENOSPC';
                throw err;
            }
            return baseMem.escrever(chave, valor, tamanhoBytes);
        },
    };

    const cache2 = criarCacheResultados({ armazenamento: armazenamentoFalho });
    const stgOk = cache2.prepararStaging(chave1, criarInventarioValido('versao-estavel'));
    assert.equal(stgOk.ok, true);
    const pubOk = cache2.publicarStaging(stgOk.stagingId);
    assert.equal(pubOk.ok, true);
    const hashEstavel = pubOk.entrada.outputHashes[0];

    falharPublicacao = true;
    const stgNovo = cache2.prepararStaging(chave1, criarInventarioValido('versao-nova-que-falha'));
    assert.equal(stgNovo.ok, true);
    const pubFalha = cache2.publicarStaging(stgNovo.stagingId);

    assert.equal(pubFalha.ok, false);
    assert.equal(pubFalha.codigo, CODIGOS_CACHE.DISCO_CHEIO);
    // Staging foi limpo e a entrada publicada anterior não foi corrompida
    assert.deepEqual(baseMem.listarChaves(), [`cache:${chave1}`]);
    assert.equal(cache2.obter(chave1)?.outputHashes[0], hashEstavel);
});

test('4. Hash errado, arquivo incompleto e formato incompatível são rejeitados e nunca viram tomada válida', () => {
    const cache = criarCacheResultados();
    const chave = calcularChaveCacheProcessador(INSUMOS_BASE);

    // 4a. Hash divergente
    const bytesReais = criarBytes('conteudo-real-do-stem');
    const invHashErrado = {
        sampleRate: 48000,
        channels: 2,
        durationFrames: 48000,
        outputs: [
            {
                id: 'piano',
                hash: '0'.repeat(64),
                expectedBytes: bytesReais.byteLength,
                bytes: bytesReais,
            },
        ],
    };

    const stgHash = cache.prepararStaging(chave, invHashErrado);
    assert.equal(stgHash.ok, true);
    const pubHash = cache.publicarStaging(stgHash.stagingId);
    assert.equal(pubHash.ok, false);
    assert.equal(pubHash.codigo, CODIGOS_CACHE.HASH_DIVERGENTE);
    assert.equal(cache.obter(chave), null);

    // 4b. Arquivo incompleto / truncado
    const bytesTruncados = bytesReais.slice(0, 5);
    const invIncompleto = {
        sampleRate: 48000,
        channels: 2,
        durationFrames: 48000,
        outputs: [
            {
                id: 'piano',
                hash: sha256Hex(bytesReais),
                expectedBytes: bytesReais.byteLength,
                bytes: bytesTruncados,
            },
        ],
    };

    const stgInc = cache.prepararStaging(chave, invIncompleto);
    assert.equal(stgInc.ok, true);
    const pubInc = cache.publicarStaging(stgInc.stagingId);
    assert.equal(pubInc.ok, false);
    assert.equal(pubInc.codigo, CODIGOS_CACHE.ARQUIVO_INCOMPLETO);
    assert.equal(cache.obter(chave), null);

    // 4c. Formato incompatível (taxa/canais/duração)
    const valFmt = validarInventarioResultado(criarInventarioValido('ok', { channels: 1 }), {
        sampleRate: 48000,
        channels: 2,
        durationFrames: 48000,
    });
    assert.equal(valFmt.ok, false);
    assert.equal(valFmt.codigo, CODIGOS_CACHE.FORMATO_INCOMPATIVEL);

    // 4d. Tentar converter entrada ausente ou corrompida em tomada falha sempre
    const tomadaAusente = cache.converterParaTomadaVerificada(chave, criarContextoTomada());
    assert.equal(tomadaAusente.ok, false);
    assert.equal(tomadaAusente.codigo, CODIGOS_CACHE.ENTRADA_AUSENTE);

    // Publica entrada válida e depois simula corrupção silenciosa no armazenamento
    const armazenamento = criarArmazenamentoMemoria();
    const cacheCorrupto = criarCacheResultados({ armazenamento });
    const stgBom = cacheCorrupto.prepararStaging(chave, criarInventarioValido('audio-integro'));
    assert.equal(stgBom.ok, true);
    assert.equal(cacheCorrupto.publicarStaging(stgBom.stagingId).ok, true);

    const entradaBruta = armazenamento.ler(`cache:${chave}`);
    entradaBruta.inventario.outputs[0].bytes[0] ^= 0xff; // corrompe 1 byte no disco

    assert.equal(cacheCorrupto.obter(chave), null);
    const tomadaCorrompida = cacheCorrupto.converterParaTomadaVerificada(chave, criarContextoTomada());
    assert.equal(tomadaCorrompida.ok, false);
    assert.equal(tomadaCorrompida.codigo, CODIGOS_CACHE.HASH_DIVERGENTE);
});

test('5. Limpeza conserva entradas protegidas (aceitas/publicadas) e esvaziar cache conserva correções manuais e publicações', () => {
    let relogio = 1000;
    const cache = criarCacheResultados({ agora: () => (relogio += 100) });

    const chaveAceita = calcularChaveCacheProcessador({ ...INSUMOS_BASE, seed: 1 });
    const chavePublicada = calcularChaveCacheProcessador({ ...INSUMOS_BASE, seed: 2 });
    const chaveTempAntiga = calcularChaveCacheProcessador({ ...INSUMOS_BASE, seed: 3 });
    const chaveTempRecente = calcularChaveCacheProcessador({ ...INSUMOS_BASE, seed: 4 });

    const invAceita = criarInventarioValido('A'.repeat(20), { metadados: { tomadaId: 'tomada-aceita' } });
    const invPublicada = criarInventarioValido('P'.repeat(20), { metadados: { publicacaoId: 'pub-1' } });
    const invTempAntiga = criarInventarioValido('T'.repeat(20));
    const invTempRecente = criarInventarioValido('R'.repeat(20));

    for (const [k, inv] of [
        [chaveAceita, invAceita],
        [chavePublicada, invPublicada],
        [chaveTempAntiga, invTempAntiga],
        [chaveTempRecente, invTempRecente],
    ]) {
        const stg = cache.prepararStaging(k, inv);
        assert.equal(stg.ok, true);
        assert.equal(cache.publicarStaging(stg.stagingId).ok, true);
    }

    // Limpeza com limiteBytes = 60: 80 bytes totais -> precisa remover 20 bytes (remove a temporária mais antiga por LRU)
    const limpParcial = cache.limpar({
        idsAceitos: ['tomada-aceita'],
        idsPublicados: ['pub-1'],
        limiteBytes: 60,
    });
    assert.deepEqual(limpParcial.removidas, [chaveTempAntiga]);
    assert.equal(cache.obter(chaveTempAntiga), null);
    assert.ok(cache.obter(chaveTempRecente));
    assert.ok(cache.obter(chaveAceita));
    assert.ok(cache.obter(chavePublicada));

    // Limpeza completa de não protegidas remove a temporária restante, conservando aceita e publicada
    const limpTotal = cache.limpar({
        idsAceitos: ['tomada-aceita'],
        idsPublicados: ['pub-1'],
    });
    assert.deepEqual(limpTotal.removidas, [chaveTempRecente]);
    assert.ok(cache.obter(chaveAceita));
    assert.ok(cache.obter(chavePublicada));

    // Documento do projeto com tomada aceita, partitura com correção manual e receita publicada
    const tomadaRes = cache.converterParaTomadaVerificada(chaveAceita, criarContextoTomada({
        id: 'tomada-aceita',
        evaluation: 'aceita',
    }));
    assert.equal(tomadaRes.ok, true);

    const dadosProjeto = {
        groups: [],
        takes: [tomadaRes.tomada],
        scores: [
            {
                id: 'partitura-manual-1',
                revision: 2,
                sourceTakeId: 'tomada-aceita',
                sampleRate: 48000,
                origin: 'manual',
                notes: [
                    {
                        id: 'n1',
                        startFrame: 0,
                        durationFrames: 12000,
                        pitch: 60,
                        velocity: 100,
                        channel: 0,
                        origin: 'manual',
                    },
                ],
                controls: [],
            },
        ],
        recipes: [
            {
                id: 'receita-pub-1',
                scoreId: 'partitura-manual-1',
                scoreRevision: 2,
                instrument: { bankHash: 'd'.repeat(64), name: 'piano-teste' },
                parameters: {},
                sampleRate: 48000,
                latencyFrames: 0,
                tailFrames: 4800,
                outputHashes: ['e'.repeat(64)],
            },
        ],
    };

    const snapshotAntes = structuredClone(dadosProjeto);

    // Desaparecimento completo do cache volátil
    const esvaziado = cache.esvaziarCacheVolatil();
    assert.equal(esvaziado.removidas, 2);
    assert.equal(cache.listarEntradas().length, 0);
    assert.equal(cache.tamanhoTotalBytes(), 0);

    // Correções manuais e publicações do projeto permanecem 100% intactas e válidas
    assert.deepEqual(dadosProjeto, snapshotAntes);
    const problemas = validarDadosInstrumentos(dadosProjeto, {
        fontes: [{ id: 'fonte-1', hash: INSUMOS_BASE.sourceHash }],
        sampleRate: 48000,
    });
    assert.deepEqual(problemas, []);
});
