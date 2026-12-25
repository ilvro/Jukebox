// @ts-check
// Decodificação limitada por orçamento e conversão offline explícita de taxa para o Studio (ST03b).
// NUNCA importa mixing/audio-context.js (nem decodeAudioDataSafe, nem contexto compartilhado).

import {
    CODIGOS_ERRO_MIDIA,
    ErroMidiaStudio,
    criarFilaLeitura,
    verificarAbortoMidia,
} from './midias.js';
import {
    CODIGOS_RECURSO,
    LIMITE_BYTES_ARQUIVO_DECODE,
    LIMITE_BYTES_TRABALHO_PCM,
    VERSAO_CONVERSOR_PCM,
    criarChaveDerivadoPcm,
    ehFormatoAdmitidoV1,
    estimarBytesPcm,
    estimarOrcamentoDecode,
    inspecionarCabecalhoWav,
    inspecionarMetadadosAudio,
    mensagemFormatoNaoAdmitido,
} from './recursos.mjs';
import { TAXA_AMOSTRAGEM_PADRAO, converterComprimentoEntreTaxas } from './tempo.mjs';

export const CODIGOS_ERRO_DECODIFICACAO = Object.freeze({
    ...CODIGOS_RECURSO,
    MIDIA_NAO_ENCONTRADA: /** @type {const} */ ('MIDIA_NAO_ENCONTRADA'),
    DECODER_INDISPONIVEL: /** @type {const} */ ('DECODER_INDISPONIVEL'),
    DECODIFICACAO_FALHOU: /** @type {const} */ ('DECODIFICACAO_FALHOU'),
    CONVERSAO_FALHOU: /** @type {const} */ ('CONVERSAO_FALHOU'),
    ABORTADO: /** @type {const} */ ('ABORTADO'),
});

/** @typedef {typeof CODIGOS_ERRO_DECODIFICACAO[keyof typeof CODIGOS_ERRO_DECODIFICACAO]} CodigoErroDecodificacao */

/**
 * PCM decodificado por canal (Float32Array) com taxa e comprimento explícitos.
 * @typedef {Object} BufferPcmDecodificado
 * @property {number} sampleRate
 * @property {number} channels
 * @property {number} length
 * @property {Float32Array[]} canais
 */

/**
 * Decodificador injetável de bytes de áudio para PCM.
 * @typedef {(bytes: Uint8Array, contexto: { mimeType: string, signal?: AbortSignal, sampleRateAlvo: number }) => Promise<BufferPcmDecodificado>} FuncaoDecodificarAudio
 */

/**
 * Fábrica injetável de `OfflineAudioContext` para a conversão de taxa.
 * @typedef {(canais: number, quadros: number, sampleRate: number) => any} FabricaContextoOffline
 */

export class ErroDecodificacaoStudio extends Error {
    /**
     * @param {CodigoErroDecodificacao} codigo
     * @param {string} mensagem
     * @param {unknown} [causa]
     */
    constructor(codigo, mensagem, causa) {
        super(mensagem);
        this.name = codigo === CODIGOS_ERRO_DECODIFICACAO.ABORTADO ? 'AbortError' : 'ErroDecodificacaoStudio';
        this.codigo = codigo;
        if (causa !== undefined) {
            this.cause = causa;
        }
    }
}

/**
 * @param {AbortSignal | undefined} signal
 * @param {string} [mensagem]
 */
function verificarAbortoDecode(signal, mensagem = 'Decodificação de áudio cancelada.') {
    if (signal?.aborted) {
        throw new ErroDecodificacaoStudio(CODIGOS_ERRO_DECODIFICACAO.ABORTADO, mensagem, signal.reason);
    }
}

/**
 * Decodifica WAV PCM (8/16/24/32-bit inteiro ou 32-bit float) direto em Float32Array[] na taxa original
 * exata, sem conversão implícita do navegador.
 * @param {Uint8Array} bytes
 * @returns {BufferPcmDecodificado}
 */
export function decodificarWavPcm(bytes) {
    const info = inspecionarCabecalhoWav(bytes);
    if (
        !info.ok ||
        info.sampleRate === null ||
        info.channels === null ||
        info.bitsPerSample === null ||
        info.blockAlign === null ||
        info.dataOffset === null ||
        info.originalFrames === null
    ) {
        throw new ErroDecodificacaoStudio(
            info.codigo ?? CODIGOS_ERRO_DECODIFICACAO.WAV_INVALIDO,
            info.mensagem ?? 'Cabeçalho WAV PCM inválido.'
        );
    }

    const { audioFormat, sampleRate, channels, bitsPerSample, blockAlign, dataOffset, originalFrames } = info;
    const bytesPorAmostra = bitsPerSample / 8;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    // Divisor distinto para negativos e positivos mapeia o inteiro para exatamente [-1, 1]
    /** @type {(pos: number) => number} */
    let lerAmostra;
    if (audioFormat === 3) {
        lerAmostra = (pos) => view.getFloat32(pos, true);
    } else if (bitsPerSample === 8) {
        lerAmostra = (pos) => (bytes[pos] - 128) / 128;
    } else if (bitsPerSample === 16) {
        lerAmostra = (pos) => { const n = view.getInt16(pos, true); return n < 0 ? n / 32768 : n / 32767; };
    } else if (bitsPerSample === 24) {
        lerAmostra = (pos) => {
            let n = bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16);
            if (n & 0x800000) n |= ~0xffffff;
            return n < 0 ? n / 8388608 : n / 8388607;
        };
    } else {
        lerAmostra = (pos) => { const n = view.getInt32(pos, true); return n < 0 ? n / 2147483648 : n / 2147483647; };
    }

    const canais = Array.from({ length: channels }, () => new Float32Array(originalFrames));
    for (let quadro = 0; quadro < originalFrames; quadro += 1) {
        const baseQuadro = dataOffset + quadro * blockAlign;
        for (let canal = 0; canal < channels; canal += 1) {
            canais[canal][quadro] = lerAmostra(baseQuadro + canal * bytesPorAmostra);
        }
    }

    return { sampleRate, channels, length: originalFrames, canais };
}

/**
 * Reamostragem linear determinística (preserva silêncio inicial e a posição temporal de impulsos).
 * @param {Float32Array[]} canaisOrigem
 * @param {number} taxaOrigem
 * @param {number} taxaDestino
 * @returns {Float32Array[]}
 */
function reamostrarCanaisLinear(canaisOrigem, taxaOrigem, taxaDestino) {
    if (canaisOrigem.length === 0) return [];
    const quadrosOrigem = canaisOrigem[0].length;
    const quadrosDestino = converterComprimentoEntreTaxas(quadrosOrigem, taxaOrigem, taxaDestino);
    const razao = taxaOrigem / taxaDestino;
    const ultimoIndice = quadrosOrigem - 1;

    return canaisOrigem.map((entrada) => {
        const saida = new Float32Array(quadrosDestino);
        if (quadrosOrigem === 0) return saida;
        for (let i = 0; i < quadrosDestino; i += 1) {
            const pos = i * razao;
            const idx0 = Math.floor(pos);
            if (idx0 >= ultimoIndice) {
                saida[i] = entrada[ultimoIndice];
            } else {
                saida[i] = entrada[idx0] + (entrada[idx0 + 1] - entrada[idx0]) * (pos - idx0);
            }
        }
        return saida;
    });
}

/**
 * @param {{ numberOfChannels: number, sampleRate: number, length: number, getChannelData: (canal: number) => Float32Array }} audioBuffer
 * @returns {BufferPcmDecodificado}
 */
function pcmDeAudioBuffer(audioBuffer) {
    return {
        sampleRate: audioBuffer.sampleRate,
        channels: audioBuffer.numberOfChannels,
        length: audioBuffer.length,
        canais: Array.from({ length: audioBuffer.numberOfChannels }, (_, idx) => new Float32Array(audioBuffer.getChannelData(idx))),
    };
}

/**
 * Converte o PCM para `sampleRateAlvo` por caminho offline explícito: `OfflineAudioContext` (disponível ou
 * injetado) ou, sem Web Audio (ex.: testes Node), reamostragem linear determinística.
 * @param {BufferPcmDecodificado} pcm
 * @param {number} sampleRateAlvo
 * @param {{ criarContextoOffline?: FabricaContextoOffline | null, signal?: AbortSignal }} [opcoes={}]
 * @returns {Promise<BufferPcmDecodificado>}
 */
export async function converterTaxaOffline(pcm, sampleRateAlvo, opcoes = {}) {
    verificarAbortoDecode(opcoes.signal);

    if (pcm.sampleRate === sampleRateAlvo) {
        return { ...pcm, canais: pcm.canais.map((c) => new Float32Array(c)) };
    }

    const quadrosDestino = converterComprimentoEntreTaxas(pcm.length, pcm.sampleRate, sampleRateAlvo);
    const fabricaOffline =
        opcoes.criarContextoOffline !== undefined
            ? opcoes.criarContextoOffline
            : (typeof globalThis.OfflineAudioContext === 'function'
                ? (/** @type {number} */ c, /** @type {number} */ q, /** @type {number} */ r) =>
                    new globalThis.OfflineAudioContext(c, q, r)
                : null);

    if (typeof fabricaOffline !== 'function') {
        const canais = reamostrarCanaisLinear(pcm.canais, pcm.sampleRate, sampleRateAlvo);
        verificarAbortoDecode(opcoes.signal);
        return { sampleRate: sampleRateAlvo, channels: pcm.channels, length: canais[0]?.length ?? 0, canais };
    }

    try {
        const contexto = fabricaOffline(pcm.channels, quadrosDestino, sampleRateAlvo);
        const audioBuffer = contexto.createBuffer(pcm.channels, pcm.length, pcm.sampleRate);
        for (let c = 0; c < pcm.channels; c += 1) {
            if (typeof audioBuffer.copyToChannel === 'function') {
                audioBuffer.copyToChannel(pcm.canais[c], c);
            } else {
                audioBuffer.getChannelData(c).set(pcm.canais[c]);
            }
        }
        const fonte = contexto.createBufferSource();
        fonte.buffer = audioBuffer;
        fonte.connect(contexto.destination);
        fonte.start(0);

        const renderizado = await contexto.startRendering();
        verificarAbortoDecode(opcoes.signal);
        return pcmDeAudioBuffer(renderizado);
    } catch (erro) {
        if (erro instanceof ErroDecodificacaoStudio) throw erro;
        throw new ErroDecodificacaoStudio(
            CODIGOS_ERRO_DECODIFICACAO.CONVERSAO_FALHOU,
            'Falha na conversão offline de taxa de amostragem.',
            erro
        );
    }
}

/**
 * Decodificador nativo padrão, via `OfflineAudioContext` próprio.
 * @param {Uint8Array} bytes
 * @param {{ sampleRateAlvo: number, signal?: AbortSignal }} opcoes
 * @returns {Promise<BufferPcmDecodificado>}
 */
async function decodificarViaWebAudioNativo(bytes, opcoes) {
    verificarAbortoDecode(opcoes.signal);
    const CtorOffline = globalThis.OfflineAudioContext;
    if (typeof CtorOffline !== 'function') {
        throw new ErroDecodificacaoStudio(
            CODIGOS_ERRO_DECODIFICACAO.DECODER_INDISPONIVEL,
            'Decoder nativo (OfflineAudioContext.decodeAudioData) indisponível neste ambiente.'
        );
    }

    const contexto = new CtorOffline(1, 1, opcoes.sampleRateAlvo);
    const audioBuffer = await contexto.decodeAudioData(bytes.slice().buffer);
    verificarAbortoDecode(opcoes.signal);
    return pcmDeAudioBuffer(audioBuffer);
}

/**
 * Verificados só valem completos (sem campo `null`).
 * @param {import('./recursos.mjs').MetadadosTempoAudio | null} verificados
 * @returns {import('./midias.js').MetadadosVerificadosMidia | undefined}
 */
function verificadosCompletos(verificados) {
    return verificados && Object.values(verificados).every((v) => v !== null)
        ? /** @type {import('./midias.js').MetadadosVerificadosMidia} */ (verificados)
        : undefined;
}

/**
 * Pipeline de inspeção, orçamento, decodificação e conversão de taxa do Studio.
 * - Serializa as tarefas pesadas (1 por vez).
 * - Valida formato, tamanho, metadados e orçamento PCM ANTES de alocar/decodificar.
 * - Guarda as variantes PCM no cache LRU com pin do `registroMidias`.
 * - Registra se o navegador converteu a taxa durante o decode (`convertidoPeloNavegadorNoDecode`).
 * - Respeita `AbortSignal`: resultado cancelado é descartado sem entrar no cache.
 *
 * @param {{
 *   registroMidias: ReturnType<typeof import('./midias.js').criarRegistroMidias>,
 *   decodificarAudio?: FuncaoDecodificarAudio | null,
 *   criarContextoOffline?: FabricaContextoOffline | null,
 *   limiteBytesArquivo?: number,
 *   limiteBytesTrabalho?: number,
 *   versaoConversor?: string,
 * }} opcoes
 */
export function criarDecodificadorStudio(opcoes) {
    const {
        registroMidias,
        decodificarAudio = null,
        criarContextoOffline,
        limiteBytesArquivo = registroMidias?.obterLimiteBytesLeituraHash?.() ?? LIMITE_BYTES_ARQUIVO_DECODE,
        limiteBytesTrabalho = registroMidias?.obterLimiteBytesTrabalhoPcm?.() ?? LIMITE_BYTES_TRABALHO_PCM,
        versaoConversor = VERSAO_CONVERSOR_PCM,
    } = opcoes;

    const filaPesada = criarFilaLeitura();

    /**
     * @param {string} hash
     * @param {string} [mensagem]
     */
    function obterEntrada(hash, mensagem = `Mídia com hash "${hash}" não encontrada no registro.`) {
        const entrada = registroMidias.obterPorHash(hash);
        if (!entrada) throw new ErroDecodificacaoStudio(CODIGOS_ERRO_DECODIFICACAO.MIDIA_NAO_ENCONTRADA, mensagem);
        return entrada;
    }

    /**
     * Registra a limitação na mídia e devolve o erro correspondente para o chamador lançar.
     * @param {string} hash
     * @param {CodigoErroDecodificacao} codigo
     * @param {string} mensagem
     */
    function recusar(hash, codigo, mensagem) {
        registroMidias.atualizarMetadadosPorHash(hash, { limitacao: { codigo, mensagem } });
        return new ErroDecodificacaoStudio(codigo, mensagem);
    }

    /**
     * @param {import('./midias.js').EntradaMidiaDisponivel} entrada
     * @param {AbortSignal | undefined} signal
     */
    async function lerEInspecionar(entrada, signal) {
        const bytes = new Uint8Array(await entrada.blob.arrayBuffer());
        verificarAbortoDecode(signal);
        const inspecao = inspecionarMetadadosAudio(bytes, {
            mimeType: entrada.mimeType,
            declarados: entrada.metadadosDeclarados,
        });
        return { bytes, inspecao };
    }

    /**
     * Variante PCM já em cache (com pin opcional), ou `null`.
     * @param {string} hash
     * @param {number} sampleRateAlvo
     * @param {string | null} donoPin
     */
    function buscarEmCache(hash, sampleRateAlvo, donoPin) {
        const chave = { hash, sampleRate: sampleRateAlvo, versaoConversor };
        const variante = registroMidias.obterDerivadoPcm(chave);
        if (!variante) return null;
        if (donoPin) registroMidias.pinarDerivadoPcm(chave, donoPin);
        return { variante, doCache: true, orcamento: null, inspecao: null };
    }

    /**
     * Inspeciona uma mídia registrada sem decode completo e atualiza seus metadados e limitação.
     * @param {string} hash
     * @param {{ signal?: AbortSignal }} [opcoesInspecao={}]
     */
    async function inspecionarFonte(hash, opcoesInspecao = {}) {
        const signal = opcoesInspecao.signal;
        verificarAbortoDecode(signal);

        const entrada = obterEntrada(hash);
        if (!ehFormatoAdmitidoV1(entrada.mimeType)) {
            registroMidias.atualizarMetadadosPorHash(hash, {
                limitacao: {
                    codigo: CODIGOS_RECURSO.FORMATO_NAO_ADMITIDO,
                    mensagem: mensagemFormatoNaoAdmitido(entrada.mimeType),
                },
            });
            return inspecionarMetadadosAudio(new Uint8Array(0), { mimeType: entrada.mimeType });
        }

        const { inspecao } = await lerEInspecionar(entrada, signal);
        registroMidias.atualizarMetadadosPorHash(hash, {
            declarados: inspecao.declarados,
            verificados: verificadosCompletos(inspecao.verificados),
            limitacao: inspecao.codigo
                ? { codigo: inspecao.codigo, mensagem: inspecao.mensagem ?? 'Falha na inspeção da mídia.' }
                : null,
        });
        return inspecao;
    }

    /**
     * Decodifica (WAV direto, decoder injetado ou nativo).
     * @param {Uint8Array} bytes
     * @param {{ mimeType: string, usarWavDireto: boolean, sampleRateAlvo: number, signal?: AbortSignal }} contexto
     * @returns {Promise<BufferPcmDecodificado>}
     */
    async function decodificar(bytes, { mimeType, usarWavDireto, sampleRateAlvo, signal }) {
        if (usarWavDireto) return decodificarWavPcm(bytes);
        if (typeof decodificarAudio !== 'function') return decodificarViaWebAudioNativo(bytes, { sampleRateAlvo, signal });

        try {
            return await decodificarAudio(bytes, { mimeType, signal, sampleRateAlvo });
        } catch (erro) {
            if (erro instanceof ErroDecodificacaoStudio) throw erro;
            if (signal?.aborted || (/** @type {any} */ (erro))?.name === 'AbortError') {
                throw new ErroDecodificacaoStudio(CODIGOS_ERRO_DECODIFICACAO.ABORTADO, 'Decodificação cancelada.', erro);
            }
            throw new ErroDecodificacaoStudio(
                CODIGOS_ERRO_DECODIFICACAO.DECODIFICACAO_FALHOU,
                'Falha ao decodificar o áudio com o decoder configurado.',
                erro
            );
        }
    }

    /**
     * Prepara uma fonte registrada: inspeciona, valida o orçamento, decodifica, converte para
     * `sampleRateAlvo` e guarda a variante PCM no cache LRU (com pin opcional).
     *
     * @param {{
     *   hash: string,
     *   sampleRateAlvo?: number,
     *   donoPin?: string | null,
     *   signal?: AbortSignal,
     *   forcarDecoderExterno?: boolean,
     * }} params
     */
    async function prepararFonte(params) {
        const {
            hash,
            sampleRateAlvo = TAXA_AMOSTRAGEM_PADRAO,
            donoPin = null,
            signal,
            forcarDecoderExterno = false,
        } = params;

        verificarAbortoDecode(signal);

        const emCache = buscarEmCache(hash, sampleRateAlvo, donoPin);
        if (emCache) return emCache;

        // Recusa rápida, antes de ler ou alocar
        const entradaInicial = obterEntrada(hash);
        if (!ehFormatoAdmitidoV1(entradaInicial.mimeType)) {
            throw recusar(hash, CODIGOS_ERRO_DECODIFICACAO.FORMATO_NAO_ADMITIDO, mensagemFormatoNaoAdmitido(entradaInicial.mimeType));
        }
        if (entradaInicial.tamanhoBytes > limiteBytesArquivo) {
            throw recusar(
                hash,
                CODIGOS_ERRO_DECODIFICACAO.ARQUIVO_ACIMA_DO_LIMITE,
                `Arquivo de ${entradaInicial.tamanhoBytes} bytes excede o limite de ${limiteBytesArquivo} bytes para decode.`
            );
        }

        try {
            return await filaPesada.enfileirar(async () => {
                verificarAbortoDecode(signal);

                // Outra tarefa da fila pode ter preparado a mesma variante
                const emCacheAposFila = buscarEmCache(hash, sampleRateAlvo, donoPin);
                if (emCacheAposFila) return emCacheAposFila;

                const entrada = obterEntrada(hash, `Mídia com hash "${hash}" foi removida antes do decode.`);
                const { bytes, inspecao } = await lerEInspecionar(entrada, signal);
                registroMidias.atualizarMetadadosPorHash(hash, { declarados: inspecao.declarados });

                // Guarda de orçamento ANTES de decodificar/alocar PCM
                const metaBase = inspecao.verificados ?? inspecao.declarados;
                const resumoCache = registroMidias.obterResumoCachePcm();
                const orcamento = estimarOrcamentoDecode({
                    bytesArquivo: bytes.byteLength,
                    quadros: metaBase.originalFrames,
                    canais: metaBase.channels,
                    sampleRate: metaBase.sampleRate,
                    sampleRateAlvo,
                    mimeType: entrada.mimeType,
                    bytesResidentes: resumoCache.bytesUsados,
                    bytesResidentesPinados: resumoCache.bytesPinados,
                    limiteBytesArquivo,
                    limiteBytesTrabalho,
                });
                if (!orcamento.admitido) {
                    throw recusar(
                        hash,
                        orcamento.codigo ?? CODIGOS_ERRO_DECODIFICACAO.ORCAMENTO_EXCEDIDO,
                        orcamento.mensagem ?? 'Fonte recusada pelas guardas de orçamento de memória.'
                    );
                }

                verificarAbortoDecode(signal);

                const usarWavDireto = entrada.mimeType === 'audio/wav' && !forcarDecoderExterno;
                const decodificado = await decodificar(bytes, { mimeType: entrada.mimeType, usarWavDireto, sampleRateAlvo, signal });
                // Cancelado durante o decode: descarta sem gravar no cache
                verificarAbortoDecode(signal);

                const taxaOriginalInspecionada = inspecao.verificados?.sampleRate ?? inspecao.declarados.sampleRate;
                const convertidoPeloNavegadorNoDecode = Boolean(
                    !usarWavDireto &&
                    taxaOriginalInspecionada !== null &&
                    decodificado.sampleRate !== taxaOriginalInspecionada
                );

                const convertido = await converterTaxaOffline(decodificado, sampleRateAlvo, { criarContextoOffline, signal });
                verificarAbortoDecode(signal);

                const quadrosConvertidos = convertido.canais[0]?.length ?? convertido.length;
                const taxaOriginalFinal = taxaOriginalInspecionada ?? decodificado.sampleRate;
                const quadrosOriginaisFinal = inspecao.verificados?.originalFrames ?? decodificado.length;

                /** @type {import('./midias.js').VariantePcmDerivada} */
                const variante = {
                    chave: criarChaveDerivadoPcm({ hash, sampleRate: sampleRateAlvo, versaoConversor }),
                    hash,
                    sampleRate: convertido.sampleRate,
                    originalSampleRate: taxaOriginalFinal,
                    channels: convertido.channels,
                    originalFrames: quadrosOriginaisFinal,
                    convertedFrames: quadrosConvertidos,
                    versaoConversor,
                    convertidoPeloNavegadorNoDecode,
                    bytesPcm: estimarBytesPcm(quadrosConvertidos, convertido.channels) ?? 0,
                    canais: convertido.canais,
                };

                const insercao = registroMidias.armazenarDerivadoPcm({ variante, donoPin });
                if (!insercao.ok) {
                    throw recusar(
                        hash,
                        insercao.codigo ?? CODIGOS_ERRO_DECODIFICACAO.ORCAMENTO_EXCEDIDO,
                        insercao.mensagem ?? 'Não foi possível armazenar a variante PCM no cache.'
                    );
                }

                registroMidias.atualizarMetadadosPorHash(hash, {
                    verificados: {
                        sampleRate: taxaOriginalFinal,
                        channels: convertido.channels,
                        originalFrames: quadrosOriginaisFinal,
                        durationSeconds: quadrosOriginaisFinal / taxaOriginalFinal,
                        projectFrames: quadrosConvertidos,
                        sampleRateProjeto: convertido.sampleRate,
                        versaoConversor,
                        convertidoPeloNavegadorNoDecode,
                    },
                    limitacao: null,
                });

                return { variante, doCache: false, orcamento, inspecao, evictadas: insercao.evictadas };
            }, signal);
        } catch (erro) {
            if (erro instanceof ErroMidiaStudio && erro.codigo === CODIGOS_ERRO_MIDIA.ABORTADO) {
                throw new ErroDecodificacaoStudio(CODIGOS_ERRO_DECODIFICACAO.ABORTADO, erro.message, erro);
            }
            throw erro;
        }
    }

    return Object.freeze({ inspecionarFonte, prepararFonte });
}
