import test from 'node:test';
import assert from 'node:assert/strict';
import {
    clearSongStateRegistryForTests,
    getSongState,
    registerSongState,
    removeSongState,
} from '../song-state.mjs';
import {
    CODIGOS_ERRO_MIDIA,
    LIMITE_BYTES_LEITURA_HASH_PADRAO,
    MOTIVO_PENDENCIA_MIDIA,
    STATUS_MIDIA,
    calcularSha256Bytes,
    criarRegistroMidias,
    normalizarMimeAudio,
} from '../studio/midias.js';
import {
    CODIGOS_ERRO_BIBLIOTECA,
    ErroBibliotecaStudio,
    capturarSnapshotFaixaBiblioteca,
    importarFaixaDaBiblioteca,
    listarFaixasBiblioteca,
} from '../studio/biblioteca.js';

/** Cria um cabeçalho mínimo RIFF/WAVE válido seguido de payload arbitrário. */
function criarBytesWav(payloadTexto) {
    const payload = new TextEncoder().encode(payloadTexto);
    const bytes = new Uint8Array(12 + payload.length);
    // "RIFF"
    bytes.set([0x52, 0x49, 0x46, 0x46], 0);
    // tamanho placeholder
    bytes.set([0x24, 0x00, 0x00, 0x00], 4);
    // "WAVE"
    bytes.set([0x57, 0x41, 0x56, 0x45], 8);
    bytes.set(payload, 12);
    return bytes;
}

/** Cria bytes com assinatura ID3 (MP3) seguidos de payload arbitrário. */
function criarBytesMp3(payloadTexto) {
    const payload = new TextEncoder().encode(payloadTexto);
    const bytes = new Uint8Array(3 + payload.length);
    bytes.set([0x49, 0x44, 0x33], 0); // "ID3"
    bytes.set(payload, 3);
    return bytes;
}

/** Cria um objeto Blob/File com propriedade `name` preservada. */
function criarArquivoFake(bytes, nome, mimeType = '') {
    const blob = new Blob([bytes], { type: mimeType });
    Object.defineProperty(blob, 'name', { value: nome, configurable: true });
    return blob;
}

test('mesmo nome com conteúdos diferentes gera hashes diferentes e dois blobs distintos sem colisão', async () => {
    clearSongStateRegistryForTests();
    const registro = criarRegistroMidias();

    const bytesA = criarBytesMp3('batalha-versao-A');
    const bytesB = criarBytesMp3('batalha-versao-B');

    registerSongState('song-a', {
        audioFile: criarArquivoFake(bytesA, 'batalha.mp3', 'audio/mpeg'),
    });
    registerSongState('song-b', {
        audioFile: criarArquivoFake(bytesB, 'batalha.mp3', 'audio/mpeg'),
    });

    const resA = await importarFaixaDaBiblioteca('song-a', { registroMidias: registro });
    const resB = await importarFaixaDaBiblioteca('song-b', { registroMidias: registro });

    assert.equal(resA.midia.status, STATUS_MIDIA.DISPONIVEL);
    assert.equal(resB.midia.status, STATUS_MIDIA.DISPONIVEL);
    assert.notEqual(resA.midia.hash, resB.midia.hash);
    assert.notEqual(resA.midia.blob, resB.midia.blob);
    assert.equal(resA.deduplicada, false);
    assert.equal(resB.deduplicada, false);
    assert.equal(registro.contarBlobs(), 2);

    const hashEsperadoA = await calcularSha256Bytes(bytesA);
    const hashEsperadoB = await calcularSha256Bytes(bytesB);
    assert.equal(resA.midia.hash, hashEsperadoA);
    assert.equal(resB.midia.hash, hashEsperadoB);

    clearSongStateRegistryForTests();
});

test('conteúdo igual com nomes diferentes compartilha mesmo hash e deduplica blob em memória', async () => {
    clearSongStateRegistryForTests();
    const registro = criarRegistroMidias();

    const bytesComuns = criarBytesWav('taverna-acustica-identica');

    registerSongState('song-1', {
        audioFile: criarArquivoFake(bytesComuns, 'taverna-v1.wav', 'audio/wav'),
    });
    registerSongState('song-2', {
        audioFile: criarArquivoFake(bytesComuns, 'estalagem-copia.wav', 'audio/wav'),
    });

    const res1 = await importarFaixaDaBiblioteca('song-1', { registroMidias: registro });
    const res2 = await importarFaixaDaBiblioteca('song-2', { registroMidias: registro });

    assert.equal(res1.midia.status, STATUS_MIDIA.DISPONIVEL);
    assert.equal(res2.midia.status, STATUS_MIDIA.DISPONIVEL);
    assert.equal(res1.midia.hash, res2.midia.hash);
    assert.equal(res1.midia.blob, res2.midia.blob);
    assert.equal(res1.deduplicada, false);
    assert.equal(res2.deduplicada, true);
    assert.equal(registro.contarBlobs(), 1);
    assert.deepEqual(res2.midia.nomesConhecidos, ['taverna-v1.wav', 'estalagem-copia.wav']);

    clearSongStateRegistryForTests();
});

test('FileSystemFileHandle com permissão negada falha explicitamente sem corromper estado', async () => {
    clearSongStateRegistryForTests();
    const registro = criarRegistroMidias();
    let getFileChamado = false;

    const handleNegado = {
        name: 'masmorra.wav',
        async queryPermission() {
            return 'prompt';
        },
        async requestPermission() {
            return 'denied';
        },
        async getFile() {
            getFileChamado = true;
            return criarArquivoFake(criarBytesWav('nao-deveria-ler'), 'masmorra.wav', 'audio/wav');
        },
    };

    registerSongState('song-handle-negado', {
        audioFile: null,
        audioSource: null,
        audioFileHandle: handleNegado,
    });

    await assert.rejects(
        () => importarFaixaDaBiblioteca('song-handle-negado', { registroMidias: registro }),
        (erro) => {
            assert.ok(erro instanceof ErroBibliotecaStudio);
            assert.equal(erro.codigo, CODIGOS_ERRO_BIBLIOTECA.PERMISSAO_HANDLE_NEGADA);
            return true;
        }
    );

    assert.equal(getFileChamado, false);
    assert.equal(registro.contarBlobs(), 0);
    assert.equal(registro.listarPendentes().length, 0);
    assert.equal(getSongState('song-handle-negado')?.audio, null);

    // Também cobre NotAllowedError lançado diretamente por getFile()
    registerSongState('song-handle-not-allowed', {
        audioFile: null,
        audioSource: null,
        audioFileHandle: {
            name: 'restrito.mp3',
            async getFile() {
                const err = new Error('Permission denied');
                err.name = 'NotAllowedError';
                throw err;
            },
        },
    });

    await assert.rejects(
        () => importarFaixaDaBiblioteca('song-handle-not-allowed', { registroMidias: registro }),
        (erro) => erro instanceof ErroBibliotecaStudio && erro.codigo === CODIGOS_ERRO_BIBLIOTECA.PERMISSAO_HANDLE_NEGADA
    );
    assert.equal(registro.contarBlobs(), 0);

    clearSongStateRegistryForTests();
});

test('FileSystemFileHandle com permissão concedida importa cópia independente', async () => {
    clearSongStateRegistryForTests();
    const registro = criarRegistroMidias();
    const bytes = criarBytesWav('floresta-noturna');

    registerSongState('song-handle-ok', {
        audioFile: null,
        audioSource: null,
        audioFileHandle: {
            name: 'floresta.wav',
            async queryPermission() {
                return 'granted';
            },
            async getFile() {
                return criarArquivoFake(bytes, 'floresta.wav', 'audio/wav');
            },
        },
    });

    const resultado = await importarFaixaDaBiblioteca('song-handle-ok', { registroMidias: registro });
    assert.equal(resultado.origemTipo, 'file-handle');
    assert.equal(resultado.midia.status, STATUS_MIDIA.DISPONIVEL);
    assert.equal(resultado.midia.nome, 'floresta.wav');
    assert.equal(resultado.midia.mimeType, 'audio/wav');
    assert.equal(registro.contarBlobs(), 1);

    clearSongStateRegistryForTests();
});

test('fetch cancelado via AbortSignal aborta sem gravar no registro de mídia', async () => {
    clearSongStateRegistryForTests();
    const registro = criarRegistroMidias();

    registerSongState('song-static', {
        audioFile: null,
        audioSource: null,
        audioStaticUrl: 'sample/tema-epico.mp3',
    });

    const controller = new AbortController();

    const fetchCancelavel = (_url, init) => new Promise((_resolve, reject) => {
        const sig = init?.signal;
        if (sig?.aborted) {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
            return;
        }
        sig?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
        }, { once: true });
    });

    const promessa = importarFaixaDaBiblioteca('song-static', {
        registroMidias: registro,
        signal: controller.signal,
        fetchImpl: /** @type {any} */ (fetchCancelavel),
    });

    controller.abort('cancelado-pelo-usuario');

    await assert.rejects(
        () => promessa,
        (erro) => {
            assert.equal(erro.name, 'AbortError');
            assert.equal(erro.codigo, CODIGOS_ERRO_BIBLIOTECA.ABORTADO);
            return true;
        }
    );

    assert.equal(registro.contarBlobs(), 0);
    assert.equal(registro.listarPendentes().length, 0);

    clearSongStateRegistryForTests();
});

test('faixa removida da biblioteca após importar mantém mídia copiada e metadados íntegros', async () => {
    clearSongStateRegistryForTests();
    const registro = criarRegistroMidias();
    const bytesOriginais = criarBytesWav('tema-independente-123');
    const arquivo = criarArquivoFake(bytesOriginais, 'tema.wav', 'audio/wav');

    const estado = registerSongState('song-removivel', {
        audioFile: arquivo,
        region: [{ id: 'reg-1', start: 2, end: 10, active: true, color: '#ff00aa', effects: ['reverb'] }],
        markers: [1.5, 8.25],
        markerLabels: { '1.500': 'Entrada', '8.250': 'Clímax' },
        activeEffects: ['lowpass'],
        effectSettings: { lowpass: { frequency: 800 } },
    });

    const importada = await importarFaixaDaBiblioteca('song-removivel', { registroMidias: registro });

    // Muta o estado antigo da biblioteca e depois remove a faixa completamente
    estado.region[0].start = 999;
    estado.markers.push(42);
    estado.activeEffects.push('echo');
    estado.effectSettings.lowpass.frequency = 50;
    removeSongState('song-removivel');

    assert.equal(getSongState('song-removivel'), undefined);
    assert.equal(importada.midia.status, STATUS_MIDIA.DISPONIVEL);
    assert.ok(importada.midia.hash);
    assert.ok(registro.possuiHash(importada.midia.hash));

    // Blob copiado continua legível com exatamente os mesmos bytes originais
    const bytesLidos = new Uint8Array(await importada.midia.blob.arrayBuffer());
    assert.deepEqual(bytesLidos, bytesOriginais);

    // Regiões, marcadores e pendências não sofreram mutação
    assert.equal(importada.regioes.length, 1);
    assert.equal(importada.regioes[0].start, 2);
    assert.equal(importada.regioes[0].end, 10);
    assert.equal(importada.marcadores.length, 2);
    assert.equal(importada.marcadores[0].text, 'Entrada');
    assert.equal(importada.pendenciasEfeitos.length, 2);
    assert.deepEqual(importada.pendenciasEfeitos[0].configuracao, { frequency: 800 });

    clearSongStateRegistryForTests();
});

test('arquivo acima do limite de leitura para hash fica pendente sem ler todos os bytes e sem inventar hash', async () => {
    clearSongStateRegistryForTests();
    const limite = 1024;
    const registro = criarRegistroMidias({ limiteBytesLeituraHash: limite });
    let arrayBufferChamado = false;

    const blobGiganteFake = {
        name: 'sessao-inteira.wav',
        size: limite + 500,
        type: 'audio/wav',
        async arrayBuffer() {
            arrayBufferChamado = true;
            throw new Error('Não deveria ler bytes de arquivo acima do limite!');
        },
    };

    registerSongState('song-grande', {
        audioFile: blobGiganteFake,
    });

    const resultado = await importarFaixaDaBiblioteca('song-grande', { registroMidias: registro });

    assert.equal(arrayBufferChamado, false);
    assert.equal(resultado.midia.status, STATUS_MIDIA.PENDENTE);
    assert.equal(resultado.midia.disponibilidade, 'pendente');
    assert.equal(resultado.midia.hash, null);
    assert.equal(resultado.midia.blob, null);
    assert.equal(resultado.midia.preparacaoExternaNecessaria, true);
    assert.equal(resultado.midia.motivoPendencia, MOTIVO_PENDENCIA_MIDIA.LIMITE_LEITURA_HASH_EXCEDIDO);
    assert.equal(resultado.midia.tamanhoBytes, limite + 500);
    assert.equal(resultado.midia.mimeType, 'audio/wav');
    assert.equal(registro.contarBlobs(), 0);
    assert.equal(registro.listarPendentes().length, 1);

    // Também verifica guarda por Content-Length no fetch de URL estática sem ler corpo
    let corpoLido = false;
    let corpoCancelado = false;
    registerSongState('song-url-grande', {
        audioStaticUrl: 'sample/longa.mp3',
    });

    const resUrl = await importarFaixaDaBiblioteca('song-url-grande', {
        registroMidias: registro,
        fetchImpl: /** @type {any} */ (async () => ({
            ok: true,
            status: 200,
            headers: new Headers({
                'content-type': 'audio/mpeg',
                'content-length': String(limite + 2048),
            }),
            body: {
                async cancel() {
                    corpoCancelado = true;
                },
            },
            async arrayBuffer() {
                corpoLido = true;
                return new ArrayBuffer(0);
            },
        })),
    });

    assert.equal(corpoLido, false);
    assert.equal(corpoCancelado, true);
    assert.equal(resUrl.midia.status, STATUS_MIDIA.PENDENTE);
    assert.equal(resUrl.midia.hash, null);
    assert.equal(registro.contarBlobs(), 0);
    assert.equal(LIMITE_BYTES_LEITURA_HASH_PADRAO, 15 * 1024 * 1024);

    clearSongStateRegistryForTests();
});

test('importar e listar não chamam ensureSongAudio, não tocam áudio e não modificam a biblioteca', async () => {
    clearSongStateRegistryForTests();
    const registro = criarRegistroMidias();

    const bytes = criarBytesMp3('ambiente-silencioso');
    const arquivo = criarArquivoFake(bytes, 'ambiente.mp3', 'audio/mpeg');

    registerSongState('song-lazy', {
        audio: null,
        audioFile: arquivo,
        audioSource: arquivo,
        audioBlobUrl: null,
        status: 'stopped',
        lastUsedAt: 0,
        volume: 0.75,
    });

    const listagem = listarFaixasBiblioteca();
    assert.equal(listagem.length, 1);
    assert.equal(listagem[0].songIdOrigem, 'song-lazy');
    assert.equal(listagem[0].tipoOrigemDisponivel, 'file-blob');

    const snapshotAntes = capturarSnapshotFaixaBiblioteca('song-lazy');
    await importarFaixaDaBiblioteca('song-lazy', { registroMidias: registro });

    const estadoDepois = getSongState('song-lazy');
    assert.equal(estadoDepois.audio, null);
    assert.equal(estadoDepois.audioBlobUrl, null);
    assert.equal(estadoDepois.status, 'stopped');
    assert.equal(estadoDepois.lastUsedAt, 0);
    assert.equal(estadoDepois.volume, 0.75);
    assert.deepEqual(capturarSnapshotFaixaBiblioteca('song-lazy'), snapshotAntes);

    clearSongStateRegistryForTests();
});

test('regiões/marcadores compatíveis são copiados e efeitos ativos entram como pendências visíveis não aplicadas', async () => {
    clearSongStateRegistryForTests();
    const registro = criarRegistroMidias();

    registerSongState('song-efeitos', {
        audioFile: criarArquivoFake(criarBytesMp3('musica-com-efeitos'), 'caverna.mp3', 'audio/mpeg'),
        region: [
            {
                id: 'r2',
                start: 12,
                end: 24,
                active: true,
                color: '#00ff88',
                playAndFadeOut: true,
                effects: ['echo'],
                effectSettings: { echo: { delay: 0.4, feedback: 0.3 } },
            },
            {
                id: 'r1',
                start: 1,
                end: 5,
                active: false,
                color: '#112233',
                playAndStop: true,
            },
        ],
        markers: [10, 2.5],
        markerLabels: { '2.500': 'Intro', '10.000': 'Loop' },
        markerColors: { '10.000': '#AA1122' },
        markerEvents: { '10.000': { type: 'jump', enabled: true, once: false, targetTime: 2.5 } },
        activeEffects: ['reverb', 'speed'],
        effectSettings: {
            reverb: { mix: 0.5 },
            speed: { rate: 0.85 },
        },
    });

    const resultado = await importarFaixaDaBiblioteca('song-efeitos', { registroMidias: registro });

    // Regiões ordenadas por start
    assert.equal(resultado.regioes.length, 2);
    assert.equal(resultado.regioes[0].id, 'r1');
    assert.equal(resultado.regioes[0].playAndStop, true);
    assert.equal(resultado.regioes[1].id, 'r2');
    assert.equal(resultado.regioes[1].playAndFadeOut, true);

    // Marcadores ordenados por tempo com label, cor normalizada e evento
    assert.equal(resultado.marcadores.length, 2);
    assert.equal(resultado.marcadores[0].time, 2.5);
    assert.equal(resultado.marcadores[0].text, 'Intro');
    assert.equal(resultado.marcadores[1].time, 10);
    assert.equal(resultado.marcadores[1].color, '#aa1122');
    assert.deepEqual(resultado.marcadores[1].event, {
        type: 'jump',
        enabled: true,
        once: false,
        targetTime: 2.5,
    });

    // Efeitos ativos entram como pendências explícitas e NUNCA marcados como aplicados
    assert.equal(resultado.snapshot.temEfeitosPendentes, true);
    assert.equal(resultado.pendenciasEfeitos.length, 3);
    assert.ok(resultado.pendenciasEfeitos.every((p) => p.aplicado === false && p.status === 'pendente'));
    assert.deepEqual(
        resultado.pendenciasEfeitos.map((p) => ({ id: p.id, escopo: p.escopo, regiaoId: p.regiaoId })),
        [
            { id: 'reverb', escopo: 'faixa', regiaoId: null },
            { id: 'speed', escopo: 'faixa', regiaoId: null },
            { id: 'echo', escopo: 'regiao', regiaoId: 'r2' },
        ]
    );

    clearSongStateRegistryForTests();
});

test('MIME real preserva WAV sem renomear como MP3 mesmo com nome ou MIME incorreto', async () => {
    const bytesWav = criarBytesWav('pcm-real');
    assert.equal(
        normalizarMimeAudio({ mimeDeclarado: 'audio/mpeg', nome: 'falso.mp3', bytes: bytesWav }),
        'audio/wav'
    );

    const registro = criarRegistroMidias();
    const res = await registro.registrarMidia({
        nome: 'som-renomeado.mp3',
        mimeType: 'audio/mpeg',
        bytes: bytesWav,
    });

    assert.equal(res.entrada.status, STATUS_MIDIA.DISPONIVEL);
    assert.equal(res.entrada.mimeType, 'audio/wav');
    assert.equal(res.entrada.blob.type, 'audio/wav');
});

test('fila de leitura processa um arquivo por vez (concorrência máxima = 1)', async () => {
    let emExecucao = 0;
    let maxConcorrencia = 0;

    const registro = criarRegistroMidias({
        async calcularHash(bytes) {
            emExecucao += 1;
            maxConcorrencia = Math.max(maxConcorrencia, emExecucao);
            await new Promise((r) => setTimeout(r, 15));
            const hash = await calcularSha256Bytes(bytes);
            emExecucao -= 1;
            return hash;
        },
    });

    const tarefas = [
        registro.registrarMidia({ nome: 'a.wav', bytes: criarBytesWav('item-1') }),
        registro.registrarMidia({ nome: 'b.wav', bytes: criarBytesWav('item-2') }),
        registro.registrarMidia({ nome: 'c.wav', bytes: criarBytesWav('item-3') }),
    ];

    const resultados = await Promise.all(tarefas);
    assert.equal(maxConcorrencia, 1);
    assert.equal(resultados.length, 3);
    assert.equal(registro.contarBlobs(), 3);
});

test('faixa apenas com blob: URL efêmera sem fonte durável é recusada explicitamente', async () => {
    clearSongStateRegistryForTests();
    const registro = criarRegistroMidias();

    registerSongState('song-so-blob-url', {
        audioFile: null,
        audioSource: 'blob:http://localhost:3000/1234-5678',
        audioBlobUrl: 'blob:http://localhost:3000/1234-5678',
        audioFileHandle: null,
        audioStaticUrl: null,
    });

    await assert.rejects(
        () => importarFaixaDaBiblioteca('song-so-blob-url', { registroMidias: registro }),
        (erro) => erro instanceof ErroBibliotecaStudio && erro.codigo === CODIGOS_ERRO_BIBLIOTECA.APENAS_BLOB_URL
    );

    // AbortSignal já cancelado antes de registrar mídia também não grava nada
    const ctrl = new AbortController();
    ctrl.abort();
    await assert.rejects(
        () => registro.registrarMidia({ nome: 'x.wav', bytes: criarBytesWav('x') }, { signal: ctrl.signal }),
        (erro) => erro.codigo === CODIGOS_ERRO_MIDIA.ABORTADO
    );
    assert.equal(registro.contarBlobs(), 0);

    clearSongStateRegistryForTests();
});
