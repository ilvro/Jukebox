import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    CODIGOS_RECURSO,
    VERSAO_CONVERSOR_PCM,
    criarCachePcmLru,
    criarChaveDerivadoPcm,
    ehFormatoAdmitidoV1,
    estimarBytesPcm,
    estimarOrcamentoDecode,
    inspecionarCabecalhoMp3,
    inspecionarCabecalhoWav,
    inspecionarMetadadosAudio,
} from '../studio/recursos.mjs';
import { STATUS_MIDIA, criarRegistroMidias } from '../studio/midias.js';
import {
    CODIGOS_ERRO_DECODIFICACAO,
    ErroDecodificacaoStudio,
    criarDecodificadorStudio,
    decodificarWavPcm,
} from '../studio/decodificacao.js';
import { converterComprimentoEntreTaxas } from '../studio/tempo.mjs';

/** WAV PCM 16-bit LE válido a partir de canais Float32Array. */
function gerarWavPcm16(canais, sampleRate) {
    const numCanais = canais.length;
    const quadros = canais[0].length;
    const blockAlign = numCanais * 2;
    const dataBytes = quadros * blockAlign;
    const buffer = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);

    const escreverAscii = (offset, texto) => {
        for (let i = 0; i < texto.length; i += 1) bytes[offset + i] = texto.charCodeAt(i);
    };

    escreverAscii(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    escreverAscii(8, 'WAVE');
    escreverAscii(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM inteiro
    view.setUint16(22, numCanais, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    escreverAscii(36, 'data');
    view.setUint32(40, dataBytes, true);

    let offset = 44;
    for (let i = 0; i < quadros; i += 1) {
        for (let c = 0; c < numCanais; c += 1) {
            const clamped = Math.max(-1, Math.min(1, canais[c][i]));
            const inteiro = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
            view.setInt16(offset, inteiro, true);
            offset += 2;
        }
    }

    return bytes;
}

/** Cabeçalho MPEG1 Layer III mínimo (44,1 kHz, estéreo, 128 kbps) com tag Xing opcional. */
function gerarMp3CabecalhoMinimo({ totalFramesXing = 10 } = {}) {
    // 0xFF 0xFB: sync + MPEG1 + Layer III; 0x90: 128 kbps, 44,1 kHz; 0x00: estéreo
    const bytes = new Uint8Array(512);
    bytes.set([0xff, 0xfb, 0x90, 0x00]);

    if (totalFramesXing !== null) {
        // Side info MPEG1 estéreo = 32 bytes: Xing começa em 4 + 32
        const view = new DataView(bytes.buffer);
        bytes.set([0x58, 0x69, 0x6e, 0x67], 36); // "Xing"
        view.setUint32(40, 0x00000001, false); // flag: total de frames presente
        view.setUint32(44, totalFramesXing, false);
    }
    return bytes;
}

test('ehFormatoAdmitidoV1 e estimarBytesPcm: formatos, aliases e entradas inválidas', () => {
    for (const [mime, esperado] of [
        ['audio/wav', true], ['audio/x-wav', true], ['audio/mpeg', true], ['audio/mp3', true],
        ['audio/ogg', false], ['audio/flac', false], ['', false], [undefined, false],
    ]) {
        assert.equal(ehFormatoAdmitidoV1(mime), esperado, String(mime));
    }
    assert.equal(estimarBytesPcm(48000, 2), 48000 * 2 * 4);
    for (const [quadros, canais] of [[0, 2], [48000, 0], [48000, 33], [Number.MAX_SAFE_INTEGER, 2]]) {
        assert.equal(estimarBytesPcm(quadros, canais), null, `${quadros}x${canais}`);
    }
});

test('inspeção WAV e MP3 sem decode completo distingue metadados declarados e verificados', () => {
    const wavMono = gerarWavPcm16([new Float32Array(4800)], 48000);
    const inspecaoMono = inspecionarMetadadosAudio(wavMono, {
        mimeType: 'audio/wav',
        declarados: { sampleRate: 44100, channels: 2 },
    });
    assert.equal(inspecaoMono.formatoAdmitido, true);
    assert.equal(inspecaoMono.confianca, 'verificado');
    assert.equal(inspecaoMono.declarados.sampleRate, 44100);
    assert.equal(inspecaoMono.declarados.channels, 2);
    assert.equal(inspecaoMono.verificados?.sampleRate, 48000);
    assert.equal(inspecaoMono.verificados?.channels, 1);
    assert.equal(inspecaoMono.verificados?.originalFrames, 4800);

    const cabEstereo = inspecionarCabecalhoWav(gerarWavPcm16([new Float32Array(2205), new Float32Array(2205)], 44100));
    assert.deepEqual(
        [cabEstereo.ok, cabEstereo.channels, cabEstereo.sampleRate, cabEstereo.originalFrames, cabEstereo.bitsPerSample],
        [true, 2, 44100, 2205, 16]
    );

    // MP3 sem decode completo só declara (verificados = null)
    const inspecaoMp3 = inspecionarMetadadosAudio(gerarMp3CabecalhoMinimo({ totalFramesXing: 20 }), { mimeType: 'audio/mpeg' });
    assert.equal(inspecaoMp3.confianca, 'declarado');
    assert.equal(inspecaoMp3.declarados.sampleRate, 44100);
    assert.equal(inspecaoMp3.declarados.channels, 2);
    assert.equal(inspecaoMp3.declarados.originalFrames, 20 * 1152);
    assert.equal(inspecaoMp3.verificados, null);
});

test('conversão 44,1 -> 48 kHz preserva silêncio inicial, posição do impulso e comprimento convertido verificado', async () => {
    const taxaOrigem = 44100;
    const taxaDestino = 48000;
    const quadrosOrigem = 4410; // 100 ms exatos
    const silencioInicialQuadros = 882; // 20 ms exatos -> 960 quadros a 48 kHz

    const canalEsq = new Float32Array(quadrosOrigem);
    const canalDir = new Float32Array(quadrosOrigem);
    canalEsq[silencioInicialQuadros] = 1.0;
    canalDir[silencioInicialQuadros] = -0.5;

    const registro = criarRegistroMidias();
    const { entrada } = await registro.registrarMidia({
        nome: 'impulso-44k.wav',
        mimeType: 'audio/wav',
        bytes: gerarWavPcm16([canalEsq, canalDir], taxaOrigem),
    });
    assert.equal(entrada.status, STATUS_MIDIA.DISPONIVEL);

    const decodificador = criarDecodificadorStudio({ registroMidias: registro });
    const { variante, doCache } = await decodificador.prepararFonte({ hash: entrada.hash, sampleRateAlvo: taxaDestino });

    const comprimentoEsperado = converterComprimentoEntreTaxas(quadrosOrigem, taxaOrigem, taxaDestino);
    assert.equal(doCache, false);
    assert.equal(comprimentoEsperado, 4800);
    assert.equal(variante.sampleRate, taxaDestino);
    assert.equal(variante.originalSampleRate, taxaOrigem);
    assert.equal(variante.channels, 2);
    assert.equal(variante.originalFrames, quadrosOrigem);
    assert.equal(variante.convertedFrames, comprimentoEsperado);
    assert.equal(variante.canais[0].length, comprimentoEsperado);
    assert.equal(variante.versaoConversor, VERSAO_CONVERSOR_PCM);
    assert.equal(variante.convertidoPeloNavegadorNoDecode, false);
    assert.equal(
        variante.chave,
        criarChaveDerivadoPcm({ hash: entrada.hash, sampleRate: taxaDestino, versaoConversor: VERSAO_CONVERSOR_PCM })
    );

    // Silêncio antes do impulso permanece exatamente 0; o pico cai no quadro 960
    const quadroImpulso = converterComprimentoEntreTaxas(silencioInicialQuadros, taxaOrigem, taxaDestino);
    assert.equal(quadroImpulso, 960);
    for (let i = 0; i < quadroImpulso - 1; i += 1) {
        assert.equal(variante.canais[0][i], 0, `silêncio no canal esquerdo, quadro ${i}`);
        assert.equal(variante.canais[1][i], 0, `silêncio no canal direito, quadro ${i}`);
    }
    assert.ok(variante.canais[0][quadroImpulso] > 0.99);
    assert.ok(variante.canais[1][quadroImpulso] < -0.49);

    // Segunda chamada usa o cache derivado sem redecodificar
    const segunda = await decodificador.prepararFonte({ hash: entrada.hash, sampleRateAlvo: taxaDestino });
    assert.equal(segunda.doCache, true);
    assert.equal(segunda.variante, variante);

    const verificados = registro.obterPorHash(entrada.hash)?.metadadosVerificados;
    assert.equal(verificados?.sampleRate, taxaOrigem);
    assert.equal(verificados?.originalFrames, quadrosOrigem);
    assert.equal(verificados?.projectFrames, comprimentoEsperado);
    assert.equal(verificados?.versaoConversor, VERSAO_CONVERSOR_PCM);
});

test('orçamento com duas fontes residentes faz evicção LRU de não-pinada e recusa antes de alocar quando pinadas estouram teto', async () => {
    // 1. Cache LRU direto, com pin
    const cache = criarCachePcmLru({ limiteBytes: 1000 });
    const inserir = (id, bytesPcm, donoPin) => cache.inserir({
        chave: `${id}@48000@v1`, hash: id, sampleRate: 48000, versaoConversor: 'v1', bytesPcm, valor: `pcm-${id}`, donoPin,
    });

    assert.equal(inserir('a', 450, 'transporte').ok, true);
    assert.equal(inserir('b', 450).ok, true);

    // C (450 B) evicta B (não pinada) e preserva A (pinada)
    const insC = inserir('c', 450, 'transporte');
    assert.equal(insC.ok, true);
    assert.deepEqual(insC.evictadas, ['b@48000@v1']);
    assert.deepEqual([cache.possui('a@48000@v1'), cache.possui('b@48000@v1'), cache.possui('c@48000@v1')], [true, false, true]);

    // A e C pinadas (900 B): D (200 B) falha ANTES de evictar
    const insD = inserir('d', 200);
    assert.equal(insD.ok, false);
    assert.equal(insD.codigo, CODIGOS_RECURSO.CACHE_PINADO_EXCEDIDO);
    assert.deepEqual([cache.possui('a@48000@v1'), cache.possui('c@48000@v1')], [true, true]);

    // 2. Pipeline com teto apertado e duas fontes pinadas.
    // Cada fonte: 1000 quadros mono a 48 kHz => PCM 4.000 B, WAV 2.044 B, operação 2.044 + 4.000*2 + 4.000 = 14.044 B.
    // Teto 22.000 B: fonte 1 (0 pinados) 14.044 OK; fonte 2 (4.000 pinados) 18.044 OK;
    // fonte 3 (8.000 pinados) 22.044 > 22.000 -> recusada antes de alocar.
    const registro = criarRegistroMidias({ limiteBytesTrabalhoPcm: 22000 });
    const hashes = [];
    for (const [nome, valor] of [['f1.wav', 0.1], ['f2.wav', 0.2], ['f3.wav', 0.3]]) {
        const wav = gerarWavPcm16([new Float32Array(1000).fill(valor)], 48000);
        hashes.push((await registro.registrarMidia({ nome, mimeType: 'audio/wav', bytes: wav })).entrada.hash);
    }

    let decoderChamado = false;
    const decodificador = criarDecodificadorStudio({
        registroMidias: registro,
        limiteBytesTrabalho: 22000,
        async decodificarAudio(bytes) {
            decoderChamado = true;
            return decodificarWavPcm(bytes);
        },
    });

    await decodificador.prepararFonte({ hash: hashes[0], donoPin: 'sessao-transporte' });
    await decodificador.prepararFonte({ hash: hashes[1], donoPin: 'sessao-transporte' });
    await assert.rejects(
        () => decodificador.prepararFonte({ hash: hashes[2], forcarDecoderExterno: true }),
        (erro) => erro instanceof ErroDecodificacaoStudio && erro.codigo === CODIGOS_ERRO_DECODIFICACAO.ORCAMENTO_EXCEDIDO
    );

    assert.equal(decoderChamado, false);
    assert.equal(registro.obterPorHash(hashes[2])?.limitacao?.codigo, CODIGOS_RECURSO.ORCAMENTO_EXCEDIDO);
});

test('metadados desconhecidos bloqueiam decode antes de alocar', async () => {
    const orcamento = estimarOrcamentoDecode({ bytesArquivo: 4096, quadros: null, canais: 2, sampleRate: 48000, mimeType: 'audio/mpeg' });
    assert.equal(orcamento.admitido, false);
    assert.equal(orcamento.codigo, CODIGOS_RECURSO.METADADOS_DESCONHECIDOS);

    // MP3 sem cabeçalho MPEG válido: bloqueia antes de chamar o decoder
    const lixoMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02]);
    assert.equal(inspecionarCabecalhoMp3(lixoMp3).ok, false);

    const registro = criarRegistroMidias();
    const { entrada } = await registro.registrarMidia({ nome: 'quebrado.mp3', mimeType: 'audio/mpeg', bytes: lixoMp3 });

    let decoderChamado = false;
    const decodificador = criarDecodificadorStudio({
        registroMidias: registro,
        async decodificarAudio() {
            decoderChamado = true;
            return { sampleRate: 48000, channels: 1, length: 10, canais: [new Float32Array(10)] };
        },
    });

    await assert.rejects(
        () => decodificador.prepararFonte({ hash: entrada.hash }),
        (erro) => erro instanceof ErroDecodificacaoStudio && erro.codigo === CODIGOS_ERRO_DECODIFICACAO.METADADOS_DESCONHECIDOS
    );
    assert.equal(decoderChamado, false);
    assert.equal(registro.obterPorHash(entrada.hash)?.limitacao?.codigo, CODIGOS_RECURSO.METADADOS_DESCONHECIDOS);
});

test('arquivo acima do limite ou formato não admitido (OGG/FLAC) é rejeitado antes de alocar e permanece listado com limitação explícita', async () => {
    const registro = criarRegistroMidias();
    let decoderChamado = false;
    const decodificador = criarDecodificadorStudio({
        registroMidias: registro,
        limiteBytesArquivo: 200,
        async decodificarAudio() {
            decoderChamado = true;
            return { sampleRate: 48000, channels: 1, length: 1, canais: [new Float32Array(1)] };
        },
    });

    const casos = [
        { nome: 'trilha.ogg', mimeType: 'audio/ogg', bytes: new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00]), codigo: 'FORMATO_NAO_ADMITIDO' },
        { nome: 'grande.wav', mimeType: 'audio/wav', bytes: gerarWavPcm16([new Float32Array(200)], 48000), codigo: 'ARQUIVO_ACIMA_DO_LIMITE' }, // 444 B > 200
    ];
    for (const { nome, mimeType, bytes, codigo } of casos) {
        const { entrada } = await registro.registrarMidia({ nome, mimeType, bytes });
        assert.equal(entrada.status, STATUS_MIDIA.DISPONIVEL);

        await assert.rejects(
            () => decodificador.prepararFonte({ hash: entrada.hash }),
            (erro) => erro instanceof ErroDecodificacaoStudio && erro.codigo === CODIGOS_ERRO_DECODIFICACAO[codigo]
        );
        assert.equal(registro.obterPorHash(entrada.hash)?.limitacao?.codigo, CODIGOS_RECURSO[codigo], nome);
    }
    assert.equal(decoderChamado, false);
});

test('cancelamento via AbortSignal não produz resultado utilizável nem polui cache derivado', async () => {
    const registro = criarRegistroMidias();
    const { entrada } = await registro.registrarMidia({
        nome: 'cancelavel.mp3',
        mimeType: 'audio/mpeg',
        bytes: gerarMp3CabecalhoMinimo({ totalFramesXing: 4 }),
    });

    const controller = new AbortController();
    const decodificador = criarDecodificadorStudio({
        registroMidias: registro,
        async decodificarAudio() {
            // Decode nativo não interrompível que termina após o cancelamento
            await new Promise((r) => setTimeout(r, 20));
            return { sampleRate: 44100, channels: 2, length: 4 * 1152, canais: [new Float32Array(4 * 1152), new Float32Array(4 * 1152)] };
        },
    });

    const promessa = decodificador.prepararFonte({ hash: entrada.hash, sampleRateAlvo: 48000, signal: controller.signal });
    controller.abort('usuario-fechou-studio');

    await assert.rejects(
        () => promessa,
        (erro) => erro instanceof ErroDecodificacaoStudio && erro.codigo === CODIGOS_ERRO_DECODIFICACAO.ABORTADO
    );
    assert.equal(registro.obterDerivadoPcm({ hash: entrada.hash, sampleRate: 48000 }), null);
    assert.equal(registro.obterResumoCachePcm().totalEntradas, 0);
});

test('registra convertidoPeloNavegadorNoDecode quando o decoder nativo entrega taxa diferente da original inspecionada', async () => {
    const registro = criarRegistroMidias();
    const { entrada } = await registro.registrarMidia({
        nome: 'musica-44k.mp3',
        mimeType: 'audio/mpeg',
        bytes: gerarMp3CabecalhoMinimo({ totalFramesXing: 5 }), // inspecionado a 44.100 Hz
    });

    const quadros48k = converterComprimentoEntreTaxas(5 * 1152, 44100, 48000);
    const decodificador = criarDecodificadorStudio({
        registroMidias: registro,
        // Navegador que já reamostrou de 44,1 para 48 kHz durante decodeAudioData
        async decodificarAudio() {
            return { sampleRate: 48000, channels: 2, length: quadros48k, canais: [new Float32Array(quadros48k), new Float32Array(quadros48k)] };
        },
    });

    const { variante } = await decodificador.prepararFonte({ hash: entrada.hash, sampleRateAlvo: 48000 });

    assert.equal(variante.originalSampleRate, 44100);
    assert.equal(variante.sampleRate, 48000);
    assert.equal(variante.convertedFrames, quadros48k);
    assert.equal(variante.convertidoPeloNavegadorNoDecode, true);
    assert.equal(registro.obterPorHash(entrada.hash)?.metadadosVerificados?.convertidoPeloNavegadorNoDecode, true);
});

test('studio/decodificacao.js não importa mixing/audio-context.js e studio/recursos.mjs é domínio puro', () => {
    const srcDecode = readFileSync(new URL('../studio/decodificacao.js', import.meta.url), 'utf8');
    assert.ok(!/from\s+['"][^'"]*mixing\/audio-context/.test(srcDecode));
    assert.ok(!/\bdecodeAudioDataSafe\s*\(/.test(srcDecode));

    const srcRecursos = readFileSync(new URL('../studio/recursos.mjs', import.meta.url), 'utf8');
    assert.ok(!/\bAudioContext\b/.test(srcRecursos));
    assert.ok(!/\bdocument\./.test(srcRecursos));
    assert.ok(!/\bwindow\./.test(srcRecursos));
});
