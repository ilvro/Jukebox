import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    CODIGOS_RECURSO,
    FORMATOS_ADMITIDOS_V1,
    LIMITE_BYTES_ARQUIVO_DECODE,
    LIMITE_BYTES_TRABALHO_PCM,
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
import { LIMITE_BYTES_LEITURA_HASH_PADRAO, STATUS_MIDIA, criarRegistroMidias } from '../studio/midias.js';
import {
    CODIGOS_ERRO_DECODIFICACAO,
    ErroDecodificacaoStudio,
    criarDecodificadorStudio,
    decodificarWavPcm,
} from '../studio/decodificacao.js';
import { converterComprimentoEntreTaxas } from '../studio/tempo.mjs';

/**
 * Gera um arquivo WAV PCM 16-bit LE válido a partir de canais Float32Array.
 * @param {Float32Array[]} canais
 * @param {number} sampleRate
 * @returns {Uint8Array}
 */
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

/**
 * Gera um buffer mínimo com cabeçalho MPEG1 Layer III válido (44,1 kHz, estéreo, 128 kbps)
 * e tag Xing opcional com totalFrames.
 */
function gerarMp3CabecalhoMinimo({ totalFramesXing = 10 } = {}) {
    // Frame MPEG1 Layer III, 128 kbps, 44.1 kHz, stereo:
    // byte0=0xFF, byte1=0xFB (sync + MPEG1 + Layer III + no CRC)
    // byte2=0x90 (bitrate idx 9=128kbps, sampleRate idx 0=44100Hz, padding=0)
    // byte3=0x00 (stereo)
    const bytes = new Uint8Array(512);
    bytes[0] = 0xff;
    bytes[1] = 0xfb;
    bytes[2] = 0x90;
    bytes[3] = 0x00;

    if (totalFramesXing !== null) {
        // Side info para MPEG1 stereo = 32 bytes -> Xing começa em 4 + 32 = 36
        const view = new DataView(bytes.buffer);
        bytes[36] = 0x58; // X
        bytes[37] = 0x69; // i
        bytes[38] = 0x6e; // n
        bytes[39] = 0x67; // g
        view.setUint32(40, 0x00000001, false); // flag frames presente
        view.setUint32(44, totalFramesXing, false);
    }
    return bytes;
}

test('guardas provisórias centralizadas são compartilhadas entre recursos.mjs e midias.js', () => {
    assert.equal(LIMITE_BYTES_ARQUIVO_DECODE, 15 * 1024 * 1024);
    assert.equal(LIMITE_BYTES_LEITURA_HASH_PADRAO, LIMITE_BYTES_ARQUIVO_DECODE);
    assert.equal(LIMITE_BYTES_TRABALHO_PCM, 128 * 1024 * 1024);
    assert.deepEqual(FORMATOS_ADMITIDOS_V1, ['audio/wav', 'audio/mpeg']);
    assert.equal(ehFormatoAdmitidoV1('audio/wav'), true);
    assert.equal(ehFormatoAdmitidoV1('audio/mpeg'), true);
    assert.equal(ehFormatoAdmitidoV1('audio/ogg'), false);
    assert.equal(ehFormatoAdmitidoV1('audio/flac'), false);
    assert.equal(estimarBytesPcm(48000, 2), 48000 * 2 * 4);
});

test('inspeção WAV mono e estéreo sem decode completo distingue metadados declarados e verificados', () => {
    const mono = new Float32Array(4800);
    const wavMono = gerarWavPcm16([mono], 48000);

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

    const esq = new Float32Array(2205);
    const dir = new Float32Array(2205);
    const wavEstereo = gerarWavPcm16([esq, dir], 44100);
    const cabEstereo = inspecionarCabecalhoWav(wavEstereo);
    assert.equal(cabEstereo.ok, true);
    assert.equal(cabEstereo.channels, 2);
    assert.equal(cabEstereo.sampleRate, 44100);
    assert.equal(cabEstereo.originalFrames, 2205);
    assert.equal(cabEstereo.bitsPerSample, 16);

    // MP3 sem decode completo produz apenas metadados declarados (verificados = null)
    const mp3 = gerarMp3CabecalhoMinimo({ totalFramesXing: 20 });
    const inspecaoMp3 = inspecionarMetadadosAudio(mp3, { mimeType: 'audio/mpeg' });
    assert.equal(inspecaoMp3.formatoAdmitido, true);
    assert.equal(inspecaoMp3.confianca, 'declarado');
    assert.equal(inspecaoMp3.declarados.sampleRate, 44100);
    assert.equal(inspecaoMp3.declarados.channels, 2);
    assert.equal(inspecaoMp3.declarados.originalFrames, 20 * 1152);
    assert.equal(inspecaoMp3.verificados, null);
});

test('conversão 44,1 -> 48 kHz preserva silêncio inicial, posição do impulso e comprimento convertido verificado', async () => {
    const taxaOrigem = 44100;
    const taxaDestino = 48000;
    const quadrosOrigem = 4410; // 100 ms exatos a 44,1 kHz
    const silencioInicialQuadros = 882; // 20 ms exatos a 44,1 kHz -> 960 quadros a 48 kHz

    const canalEsq = new Float32Array(quadrosOrigem);
    const canalDir = new Float32Array(quadrosOrigem);
    canalEsq[silencioInicialQuadros] = 1.0;
    canalDir[silencioInicialQuadros] = -0.5;

    const wavBytes = gerarWavPcm16([canalEsq, canalDir], taxaOrigem);
    const registro = criarRegistroMidias();
    const { entrada } = await registro.registrarMidia({
        nome: 'impulso-44k.wav',
        mimeType: 'audio/wav',
        bytes: wavBytes,
    });
    assert.equal(entrada.status, STATUS_MIDIA.DISPONIVEL);

    const decodificador = criarDecodificadorStudio({ registroMidias: registro });
    const { variante, doCache } = await decodificador.prepararFonte({
        hash: entrada.hash,
        sampleRateAlvo: taxaDestino,
    });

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

    // Silêncio inicial antes da janela do impulso (960 quadros = 20 ms a 48 kHz) deve permanecer exatamente 0
    const quadroImpulsoEsperado = converterComprimentoEntreTaxas(silencioInicialQuadros, taxaOrigem, taxaDestino);
    assert.equal(quadroImpulsoEsperado, 960);
    for (let i = 0; i < quadroImpulsoEsperado - 1; i += 1) {
        assert.equal(variante.canais[0][i], 0, `Esperado silêncio no quadro ${i}`);
        assert.equal(variante.canais[1][i], 0, `Esperado silêncio no canal direito quadro ${i}`);
    }

    // Pico do impulso deve ocorrer exatamente no quadro 960 (com precisão de 16-bit PCM)
    assert.ok(variante.canais[0][quadroImpulsoEsperado] > 0.99);
    assert.ok(variante.canais[1][quadroImpulsoEsperado] < -0.49);

    // Segunda chamada usa cache derivado sem redecodificar
    const segunda = await decodificador.prepararFonte({
        hash: entrada.hash,
        sampleRateAlvo: taxaDestino,
    });
    assert.equal(segunda.doCache, true);
    assert.equal(segunda.variante, variante);

    // Metadados verificados atualizados no registro de mídias
    const atualizada = registro.obterPorHash(entrada.hash);
    assert.equal(atualizada?.metadadosVerificados?.sampleRate, taxaOrigem);
    assert.equal(atualizada?.metadadosVerificados?.originalFrames, quadrosOrigem);
    assert.equal(atualizada?.metadadosVerificados?.projectFrames, comprimentoEsperado);
    assert.equal(atualizada?.metadadosVerificados?.versaoConversor, VERSAO_CONVERSOR_PCM);
});

test('orçamento com duas fontes residentes faz evicção LRU de não-pinada e recusa antes de alocar quando pinadas estouram teto', async () => {
    // 1. Teste direto do cache LRU com pin
    const cache = criarCachePcmLru({ limiteBytes: 1000 });
    const insA = cache.inserir({
        chave: 'a@48000@v1',
        hash: 'a',
        sampleRate: 48000,
        versaoConversor: 'v1',
        bytesPcm: 450,
        valor: 'pcm-a',
        donoPin: 'transporte',
    });
    assert.equal(insA.ok, true);

    const insB = cache.inserir({
        chave: 'b@48000@v1',
        hash: 'b',
        sampleRate: 48000,
        versaoConversor: 'v1',
        bytesPcm: 450,
        valor: 'pcm-b',
    });
    assert.equal(insB.ok, true);

    // Inserir C (450 B) deve evictar B (não pinada) e preservar A (pinada)
    const insC = cache.inserir({
        chave: 'c@48000@v1',
        hash: 'c',
        sampleRate: 48000,
        versaoConversor: 'v1',
        bytesPcm: 450,
        valor: 'pcm-c',
        donoPin: 'transporte',
    });
    assert.equal(insC.ok, true);
    assert.deepEqual(insC.evictadas, ['b@48000@v1']);
    assert.equal(cache.possui('a@48000@v1'), true);
    assert.equal(cache.possui('b@48000@v1'), false);
    assert.equal(cache.possui('c@48000@v1'), true);

    // Agora A e C estão pinadas (900 B pinados): tentar inserir D (200 B) deve falhar ANTES de evictar
    const insD = cache.inserir({
        chave: 'd@48000@v1',
        hash: 'd',
        sampleRate: 48000,
        versaoConversor: 'v1',
        bytesPcm: 200,
        valor: 'pcm-d',
    });
    assert.equal(insD.ok, false);
    assert.equal(insD.codigo, CODIGOS_RECURSO.CACHE_PINADO_EXCEDIDO);
    assert.equal(cache.possui('a@48000@v1'), true);
    assert.equal(cache.possui('c@48000@v1'), true);

    // 2. Teste integrado no pipeline com teto apertado e duas fontes pinadas
    // Cada fonte: 1000 quadros mono a 48 kHz -> PCM = 4.000 B; arquivo WAV = 2.044 B
    // Operação estimada por fonte = 2.044 + 4.000*2 + 4.000 = 14.044 B
    // Com limite = 22.000 B:
    // - Fonte 1 (0 residentes): 14.044 <= 22.000 -> OK (residente = 4.000 B, pinada)
    // - Fonte 2 (4.000 pinados): 4.000 + 14.044 = 18.044 <= 22.000 -> OK (residente = 8.000 B, ambas pinadas)
    // - Fonte 3 (8.000 pinados): 8.000 + 14.044 = 22.044 > 22.000 -> RECUSADA ANTES DE ALOCAR!
    const registro = criarRegistroMidias({ limiteBytesTrabalhoPcm: 22000 });
    let decoderChamadoParaTerceira = false;

    const wav1 = gerarWavPcm16([new Float32Array(1000).fill(0.1)], 48000);
    const wav2 = gerarWavPcm16([new Float32Array(1000).fill(0.2)], 48000);
    const wav3 = gerarWavPcm16([new Float32Array(1000).fill(0.3)], 48000);

    const r1 = await registro.registrarMidia({ nome: 'f1.wav', mimeType: 'audio/wav', bytes: wav1 });
    const r2 = await registro.registrarMidia({ nome: 'f2.wav', mimeType: 'audio/wav', bytes: wav2 });
    const r3 = await registro.registrarMidia({ nome: 'f3.wav', mimeType: 'audio/wav', bytes: wav3 });

    const decodificador = criarDecodificadorStudio({
        registroMidias: registro,
        limiteBytesTrabalho: 22000,
        async decodificarAudio(bytes) {
            decoderChamadoParaTerceira = true;
            return decodificarWavPcm(bytes);
        },
    });

    await decodificador.prepararFonte({ hash: r1.entrada.hash, donoPin: 'sessao-transporte' });
    await decodificador.prepararFonte({ hash: r2.entrada.hash, donoPin: 'sessao-transporte' });

    await assert.rejects(
        () => decodificador.prepararFonte({
            hash: r3.entrada.hash,
            forcarDecoderExterno: true,
        }),
        (erro) => erro instanceof ErroDecodificacaoStudio && erro.codigo === CODIGOS_ERRO_DECODIFICACAO.ORCAMENTO_EXCEDIDO
    );

    assert.equal(decoderChamadoParaTerceira, false);
    assert.equal(registro.obterPorHash(r3.entrada.hash)?.limitacao?.codigo, CODIGOS_RECURSO.ORCAMENTO_EXCEDIDO);
});

test('metadados desconhecidos bloqueiam decode antes de alocar', async () => {
    const orcamento = estimarOrcamentoDecode({
        bytesArquivo: 4096,
        quadros: null,
        canais: 2,
        sampleRate: 48000,
        mimeType: 'audio/mpeg',
    });
    assert.equal(orcamento.admitido, false);
    assert.equal(orcamento.codigo, CODIGOS_RECURSO.METADADOS_DESCONHECIDOS);

    // MP3 sem cabeçalho MPEG válido -> metadados desconhecidos bloqueiam antes de chamar decoder
    const registro = criarRegistroMidias();
    const lixoMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02]);
    assert.equal(inspecionarCabecalhoMp3(lixoMp3).ok, false);

    const { entrada } = await registro.registrarMidia({
        nome: 'quebrado.mp3',
        mimeType: 'audio/mpeg',
        bytes: lixoMp3,
    });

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

    // 1. Formato não admitido (OGG)
    const oggBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00]); // "OggS..."
    const regOgg = await registro.registrarMidia({
        nome: 'trilha.ogg',
        mimeType: 'audio/ogg',
        bytes: oggBytes,
    });
    assert.equal(regOgg.entrada.status, STATUS_MIDIA.DISPONIVEL);

    let decoderChamado = false;
    const decodificador = criarDecodificadorStudio({
        registroMidias: registro,
        limiteBytesArquivo: 200,
        async decodificarAudio() {
            decoderChamado = true;
            return { sampleRate: 48000, channels: 1, length: 1, canais: [new Float32Array(1)] };
        },
    });

    await assert.rejects(
        () => decodificador.prepararFonte({ hash: regOgg.entrada.hash }),
        (erro) => erro instanceof ErroDecodificacaoStudio && erro.codigo === CODIGOS_ERRO_DECODIFICACAO.FORMATO_NAO_ADMITIDO
    );
    assert.equal(decoderChamado, false);
    const oggListado = registro.obterPorHash(regOgg.entrada.hash);
    assert.ok(oggListado);
    assert.equal(oggListado.limitacao?.codigo, CODIGOS_RECURSO.FORMATO_NAO_ADMITIDO);

    // 2. Arquivo WAV acima do limite do decodificador (permanece listado com limitação explícita)
    const wavGrande = gerarWavPcm16([new Float32Array(200)], 48000); // 444 bytes > 200
    const regGrande = await registro.registrarMidia({
        nome: 'grande.wav',
        mimeType: 'audio/wav',
        bytes: wavGrande,
    });

    await assert.rejects(
        () => decodificador.prepararFonte({ hash: regGrande.entrada.hash }),
        (erro) => erro instanceof ErroDecodificacaoStudio && erro.codigo === CODIGOS_ERRO_DECODIFICACAO.ARQUIVO_ACIMA_DO_LIMITE
    );
    assert.equal(decoderChamado, false);
    const grandeListada = registro.obterPorHash(regGrande.entrada.hash);
    assert.ok(grandeListada);
    assert.equal(grandeListada.limitacao?.codigo, CODIGOS_RECURSO.ARQUIVO_ACIMA_DO_LIMITE);
});

test('cancelamento via AbortSignal não produz resultado utilizável nem polui cache derivado', async () => {
    const registro = criarRegistroMidias();
    const mp3 = gerarMp3CabecalhoMinimo({ totalFramesXing: 4 });
    const { entrada } = await registro.registrarMidia({
        nome: 'cancelavel.mp3',
        mimeType: 'audio/mpeg',
        bytes: mp3,
    });

    const controller = new AbortController();
    const decodificador = criarDecodificadorStudio({
        registroMidias: registro,
        async decodificarAudio() {
            // Simula decode nativo não interrompível que termina após o cancelamento
            await new Promise((r) => setTimeout(r, 20));
            return {
                sampleRate: 44100,
                channels: 2,
                length: 4 * 1152,
                canais: [new Float32Array(4 * 1152), new Float32Array(4 * 1152)],
            };
        },
    });

    const promessa = decodificador.prepararFonte({
        hash: entrada.hash,
        sampleRateAlvo: 48000,
        signal: controller.signal,
    });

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
    const mp3 = gerarMp3CabecalhoMinimo({ totalFramesXing: 5 }); // inspecionado a 44.100 Hz
    const { entrada } = await registro.registrarMidia({
        nome: 'musica-44k.mp3',
        mimeType: 'audio/mpeg',
        bytes: mp3,
    });

    const quadros48k = converterComprimentoEntreTaxas(5 * 1152, 44100, 48000);
    const decodificador = criarDecodificadorStudio({
        registroMidias: registro,
        async decodificarAudio() {
            // Simula navegador que já reamostrou de 44,1 kHz para 48 kHz durante decodeAudioData
            return {
                sampleRate: 48000,
                channels: 2,
                length: quadros48k,
                canais: [new Float32Array(quadros48k), new Float32Array(quadros48k)],
            };
        },
    });

    const { variante } = await decodificador.prepararFonte({
        hash: entrada.hash,
        sampleRateAlvo: 48000,
    });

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
