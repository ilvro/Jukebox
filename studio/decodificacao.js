// @ts-check
// Decodificação limitada por orçamento e conversão offline explícita de taxa para o Studio (ST03b).
// NUNCA importa mixing/audio-context.js (não usa decodeAudioDataSafe nem contexto compartilhado).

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
    TAXA_AMOSTRAGEM_PADRAO,
    VERSAO_CONVERSOR_PCM,
    criarChaveDerivadoPcm,
    ehFormatoAdmitidoV1,
    estimarBytesPcm,
    estimarOrcamentoDecode,
    inspecionarCabecalhoWav,
    inspecionarMetadadosAudio,
} from './recursos.mjs';
import { converterComprimentoEntreTaxas } from './tempo.mjs';

/** Códigos de erro específicos do módulo de decodificação do Studio. */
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
 * Representação PCM decodificada por canal (Float32Array) com taxa e comprimento explícitos.
 * @typedef {Object} BufferPcmDecodificado
 * @property {number} sampleRate
 * @property {number} channels
 * @property {number} length
 * @property {Float32Array[]} canais
 */

/**
 * Função injetável de decodificação de bytes de áudio para PCM.
 * @typedef {(bytes: Uint8Array, contexto: { mimeType: string, signal?: AbortSignal, sampleRateAlvo: number }) => Promise<BufferPcmDecodificado>} FuncaoDecodificarAudio
 */

/**
 * Fábrica injetável de `OfflineAudioContext` para conversão explícita de taxa.
 * @typedef {(canais: number, quadros: number, sampleRate: number) => any} FabricaContextoOffline
 */

/**
 * Erro tipado do decodificador do Studio.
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
 * Decodifica WAV PCM (8/16/24/32-bit inteiro ou 32-bit IEEE float) diretamente em Float32Array[]
 * na taxa de amostragem original exata, sem conversão implícita pelo navegador.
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

    /** @type {Float32Array[]} */
    const canais = Array.from({ length: channels }, () => new Float32Array(originalFrames));

    for (let quadro = 0; quadro < originalFrames; quadro += 1) {
        const baseQuadro = dataOffset + quadro * blockAlign;
        for (let canal = 0; canal < channels; canal += 1) {
            const pos = baseQuadro + canal * bytesPorAmostra;
            let amostra = 0;

            if (audioFormat === 3 && bitsPerSample === 32) {
                amostra = view.getFloat32(pos, true);
            } else if (bitsPerSample === 8) {
                amostra = (bytes[pos] - 128) / 128;
            } else if (bitsPerSample === 16) {
                const inteiro = view.getInt16(pos, true);
                amostra = inteiro < 0 ? inteiro / 32768 : inteiro / 32767;
            } else if (bitsPerSample === 24) {
                let inteiro = bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16);
                if (inteiro & 0x800000) inteiro |= ~0xffffff;
                amostra = inteiro < 0 ? inteiro / 8388608 : inteiro / 8388607;
            } else if (bitsPerSample === 32) {
                const inteiro = view.getInt32(pos, true);
                amostra = inteiro < 0 ? inteiro / 2147483648 : inteiro / 2147483647;
            }

            canais[canal][quadro] = amostra;
        }
    }

    return {
        sampleRate,
        channels,
        length: originalFrames,
        canais,
    };
}

/**
 * Reamostra canais PCM Float32 de `taxaOrigem` para `taxaDestino` de forma determinística
 * (interpolação linear em quadros, preservando silêncio inicial e posição temporal de impulsos).
 * @param {Float32Array[]} canaisOrigem
 * @param {number} taxaOrigem
 * @param {number} taxaDestino
 * @returns {Float32Array[]}
 */
export function reamostrarCanaisLinear(canaisOrigem, taxaOrigem, taxaDestino) {
    if (canaisOrigem.length === 0) return [];
    const quadrosOrigem = canaisOrigem[0].length;
    if (taxaOrigem === taxaDestino) {
        return canaisOrigem.map((canal) => new Float32Array(canal));
    }

    const quadrosDestino = converterComprimentoEntreTaxas(quadrosOrigem, taxaOrigem, taxaDestino);
    const razao = taxaOrigem / taxaDestino;

    return canaisOrigem.map((entrada) => {
        const saida = new Float32Array(quadrosDestino);
        if (quadrosOrigem === 0) return saida;
        const ultimoIndice = quadrosOrigem - 1;

        for (let i = 0; i < quadrosDestino; i += 1) {
            const pos = i * razao;
            const idx0 = Math.floor(pos);
            if (idx0 >= ultimoIndice) {
                saida[i] = entrada[ultimoIndice];
                continue;
            }
            const frac = pos - idx0;
            const a = entrada[idx0];
            const b = entrada[idx0 + 1];
            saida[i] = a + (b - a) * frac;
        }
        return saida;
    });
}

/**
 * Converte um buffer PCM decodificado para `sampleRateAlvo` por caminho offline explícito:
 * usa `OfflineAudioContext` quando disponível (ou injetado), ou reamostragem linear determinística
 * como fallback em ambientes sem Web Audio (ex.: testes Node).
 *
 * @param {BufferPcmDecodificado} pcm
 * @param {number} sampleRateAlvo
 * @param {{ criarContextoOffline?: FabricaContextoOffline | null, signal?: AbortSignal }} [opcoes={}]
 * @returns {Promise<BufferPcmDecodificado>}
 */
export async function converterTaxaOffline(pcm, sampleRateAlvo, opcoes = {}) {
    verificarAbortoDecode(opcoes.signal);

    if (pcm.sampleRate === sampleRateAlvo) {
        return {
            sampleRate: sampleRateAlvo,
            channels: pcm.channels,
            length: pcm.length,
            canais: pcm.canais.map((c) => new Float32Array(c)),
        };
    }

    const quadrosDestino = converterComprimentoEntreTaxas(pcm.length, pcm.sampleRate, sampleRateAlvo);
    const fabricaOffline =
        opcoes.criarContextoOffline !== undefined
            ? opcoes.criarContextoOffline
            : (typeof globalThis.OfflineAudioContext === 'function'
                ? (/** @type {number} */ c, /** @type {number} */ q, /** @type {number} */ r) =>
                    new globalThis.OfflineAudioContext(c, q, r)
                : null);

    if (typeof fabricaOffline === 'function') {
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

            const canaisConvertidos = Array.from({ length: renderizado.numberOfChannels }, (_, idx) =>
                new Float32Array(renderizado.getChannelData(idx))
            );
            return {
                sampleRate: renderizado.sampleRate,
                channels: renderizado.numberOfChannels,
                length: renderizado.length,
                canais: canaisConvertidos,
            };
        } catch (erro) {
            if (erro instanceof ErroDecodificacaoStudio) throw erro;
            throw new ErroDecodificacaoStudio(
                CODIGOS_ERRO_DECODIFICACAO.CONVERSAO_FALHOU,
                'Falha na conversão offline de taxa de amostragem.',
                erro
            );
        }
    }

    const canaisConvertidos = reamostrarCanaisLinear(pcm.canais, pcm.sampleRate, sampleRateAlvo);
    verificarAbortoDecode(opcoes.signal);
    return {
        sampleRate: sampleRateAlvo,
        channels: pcm.channels,
        length: canaisConvertidos[0]?.length ?? 0,
        canais: canaisConvertidos,
    };
}

/**
 * Decodificador nativo padrão via `OfflineAudioContext` próprio (sem usar `mixing/audio-context.js`).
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

    const copia = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(copia).set(bytes);

    const contexto = new CtorOffline(1, 1, opcoes.sampleRateAlvo);
    const audioBuffer = await contexto.decodeAudioData(copia);
    verificarAbortoDecode(opcoes.signal);

    const canais = Array.from({ length: audioBuffer.numberOfChannels }, (_, idx) =>
        new Float32Array(audioBuffer.getChannelData(idx))
    );

    return {
        sampleRate: audioBuffer.sampleRate,
        channels: audioBuffer.numberOfChannels,
        length: audioBuffer.length,
        canais,
    };
}

/**
 * Cria o pipeline de inspeção, orçamento, decodificação e conversão de taxa do Studio.
 * - Serializa tarefas pesadas (1 tarefa por vez).
 * - Valida formato, tamanho, metadados conhecidos e orçamento PCM ANTES de alocar/decodificar.
 * - Armazena variantes PCM no cache LRU com pin do `registroMidias`.
 * - Registra se o navegador converteu a taxa durante o decode (`convertidoPeloNavegadorNoDecode`).
 * - Respeita `AbortSignal`, descartando qualquer resultado cancelado sem gravar no cache.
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
     * Inspeciona uma mídia já registrada no `registroMidias` sem realizar decode completo.
     * Atualiza metadados declarados/verificados e eventuais limitações na entrada da mídia.
     * @param {string} hash
     * @param {{ signal?: AbortSignal }} [opcoesInspecao={}]
     */
    async function inspecionarFonte(hash, opcoesInspecao = {}) {
        const signal = opcoesInspecao.signal;
        verificarAbortoDecode(signal);

        const entrada = registroMidias.obterPorHash(hash);
        if (!entrada) {
            throw new ErroDecodificacaoStudio(
                CODIGOS_ERRO_DECODIFICACAO.MIDIA_NAO_ENCONTRADA,
                `Mídia com hash "${hash}" não encontrada no registro.`
            );
        }

        if (!ehFormatoAdmitidoV1(entrada.mimeType)) {
            const mensagem = `Formato "${entrada.mimeType}" não admitido na V1 do Studio (apenas WAV PCM e MP3).`;
            registroMidias.atualizarMetadadosPorHash(hash, {
                limitacao: { codigo: CODIGOS_RECURSO.FORMATO_NAO_ADMITIDO, mensagem },
            });
            return inspecionarMetadadosAudio(new Uint8Array(0), { mimeType: entrada.mimeType });
        }

        const buffer = await entrada.blob.arrayBuffer();
        verificarAbortoDecode(signal);
        const bytes = new Uint8Array(buffer);

        const inspecao = inspecionarMetadadosAudio(bytes, {
            mimeType: entrada.mimeType,
            declarados: entrada.metadadosDeclarados,
        });

        registroMidias.atualizarMetadadosPorHash(hash, {
            declarados: inspecao.declarados,
            verificados: inspecao.verificados &&
                inspecao.verificados.sampleRate !== null &&
                inspecao.verificados.channels !== null &&
                inspecao.verificados.originalFrames !== null &&
                inspecao.verificados.durationSeconds !== null
                ? {
                    sampleRate: inspecao.verificados.sampleRate,
                    channels: inspecao.verificados.channels,
                    originalFrames: inspecao.verificados.originalFrames,
                    durationSeconds: inspecao.verificados.durationSeconds,
                }
                : undefined,
            limitacao: inspecao.codigo
                ? { codigo: inspecao.codigo, mensagem: inspecao.mensagem ?? 'Falha na inspeção da mídia.' }
                : null,
        });

        return inspecao;
    }

    /**
     * Prepara (inspeciona, valida orçamento, decodifica e converte para `sampleRateAlvo`)
     * uma fonte registrada, armazenando a variante PCM no cache LRU com pin opcional.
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

        // 1. Verifica cache PCM derivado antes de enfileirar trabalho pesado
        const emCache = registroMidias.obterDerivadoPcm({ hash, sampleRate: sampleRateAlvo, versaoConversor });
        if (emCache) {
            if (donoPin) {
                registroMidias.pinarDerivadoPcm({ hash, sampleRate: sampleRateAlvo, versaoConversor }, donoPin);
            }
            return {
                variante: emCache,
                doCache: true,
                orcamento: null,
                inspecao: null,
            };
        }

        const entradaInicial = registroMidias.obterPorHash(hash);
        if (!entradaInicial) {
            throw new ErroDecodificacaoStudio(
                CODIGOS_ERRO_DECODIFICACAO.MIDIA_NAO_ENCONTRADA,
                `Mídia com hash "${hash}" não encontrada no registro.`
            );
        }

        // 2. Recusa rápida antes de ler ou alocar para formato não admitido ou arquivo acima do limite
        if (!ehFormatoAdmitidoV1(entradaInicial.mimeType)) {
            const mensagem = `Formato "${entradaInicial.mimeType}" não admitido na V1 do Studio (apenas WAV PCM e MP3).`;
            registroMidias.atualizarMetadadosPorHash(hash, {
                limitacao: { codigo: CODIGOS_RECURSO.FORMATO_NAO_ADMITIDO, mensagem },
            });
            throw new ErroDecodificacaoStudio(CODIGOS_ERRO_DECODIFICACAO.FORMATO_NAO_ADMITIDO, mensagem);
        }

        if (entradaInicial.tamanhoBytes > limiteBytesArquivo) {
            const mensagem = `Arquivo de ${entradaInicial.tamanhoBytes} bytes excede o limite de ${limiteBytesArquivo} bytes para decode.`;
            registroMidias.atualizarMetadadosPorHash(hash, {
                limitacao: { codigo: CODIGOS_RECURSO.ARQUIVO_ACIMA_DO_LIMITE, mensagem },
            });
            throw new ErroDecodificacaoStudio(CODIGOS_ERRO_DECODIFICACAO.ARQUIVO_ACIMA_DO_LIMITE, mensagem);
        }

        // 3. Executa na fila pesada (1 tarefa por vez)
        try {
            return await filaPesada.enfileirar(async () => {
                verificarAbortoDecode(signal);

                // Recheca cache caso outra tarefa anterior tenha preparado a mesma variante
                const emCacheAposFila = registroMidias.obterDerivadoPcm({
                    hash,
                    sampleRate: sampleRateAlvo,
                    versaoConversor,
                });
                if (emCacheAposFila) {
                    if (donoPin) {
                        registroMidias.pinarDerivadoPcm({ hash, sampleRate: sampleRateAlvo, versaoConversor }, donoPin);
                    }
                    return {
                        variante: emCacheAposFila,
                        doCache: true,
                        orcamento: null,
                        inspecao: null,
                    };
                }

                const entrada = registroMidias.obterPorHash(hash);
                if (!entrada) {
                    throw new ErroDecodificacaoStudio(
                        CODIGOS_ERRO_DECODIFICACAO.MIDIA_NAO_ENCONTRADA,
                        `Mídia com hash "${hash}" foi removida antes do decode.`
                    );
                }

                const buffer = await entrada.blob.arrayBuffer();
                verificarAbortoDecode(signal);
                const bytes = new Uint8Array(buffer);

                const inspecao = inspecionarMetadadosAudio(bytes, {
                    mimeType: entrada.mimeType,
                    declarados: entrada.metadadosDeclarados,
                });

                registroMidias.atualizarMetadadosPorHash(hash, {
                    declarados: inspecao.declarados,
                });

                const metaBase = inspecao.verificados ?? inspecao.declarados;
                const resumoCache = registroMidias.obterResumoCachePcm();

                // 4. Guarda de orçamento ANTES de decodificar/alocar PCM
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
                    const codigo = orcamento.codigo ?? CODIGOS_ERRO_DECODIFICACAO.ORCAMENTO_EXCEDIDO;
                    const mensagem = orcamento.mensagem ?? 'Fonte recusada pelas guardas de orçamento de memória.';
                    registroMidias.atualizarMetadadosPorHash(hash, {
                        limitacao: { codigo, mensagem },
                    });
                    throw new ErroDecodificacaoStudio(codigo, mensagem);
                }

                verificarAbortoDecode(signal);

                // 5. Decodificação (WAV PCM direto ou decoder injetado/nativo)
                /** @type {BufferPcmDecodificado} */
                let decodificado;
                const usarWavDireto = entrada.mimeType === 'audio/wav' && !forcarDecoderExterno;

                if (usarWavDireto) {
                    decodificado = decodificarWavPcm(bytes);
                } else if (typeof decodificarAudio === 'function') {
                    try {
                        decodificado = await decodificarAudio(bytes, {
                            mimeType: entrada.mimeType,
                            signal,
                            sampleRateAlvo,
                        });
                    } catch (erro) {
                        if (erro instanceof ErroDecodificacaoStudio) throw erro;
                        if (signal?.aborted || (/** @type {any} */ (erro))?.name === 'AbortError') {
                            throw new ErroDecodificacaoStudio(
                                CODIGOS_ERRO_DECODIFICACAO.ABORTADO,
                                'Decodificação cancelada.',
                                erro
                            );
                        }
                        throw new ErroDecodificacaoStudio(
                            CODIGOS_ERRO_DECODIFICACAO.DECODIFICACAO_FALHOU,
                            'Falha ao decodificar o áudio com o decoder configurado.',
                            erro
                        );
                    }
                } else {
                    decodificado = await decodificarViaWebAudioNativo(bytes, { sampleRateAlvo, signal });
                }

                // Se cancelado durante decode, descarta o resultado sem gravar no cache
                verificarAbortoDecode(signal);

                const taxaOriginalInspecionada = inspecao.verificados?.sampleRate ?? inspecao.declarados.sampleRate;
                const convertidoPeloNavegadorNoDecode = Boolean(
                    !usarWavDireto &&
                    taxaOriginalInspecionada !== null &&
                    decodificado.sampleRate !== taxaOriginalInspecionada
                );

                // 6. Conversão explícita para a taxa do projeto quando necessário
                const convertido = await converterTaxaOffline(decodificado, sampleRateAlvo, {
                    criarContextoOffline,
                    signal,
                });

                verificarAbortoDecode(signal);

                const comprimentoConvertidoVerificado = convertido.canais[0]?.length ?? convertido.length;
                const bytesPcm = estimarBytesPcm(comprimentoConvertidoVerificado, convertido.channels) ?? 0;
                const chave = criarChaveDerivadoPcm({
                    hash,
                    sampleRate: sampleRateAlvo,
                    versaoConversor,
                });

                const taxaOriginalFinal = taxaOriginalInspecionada ?? decodificado.sampleRate;
                const quadrosOriginaisFinal = inspecao.verificados?.originalFrames ?? decodificado.length;

                /** @type {import('./midias.js').VariantePcmDerivada} */
                const variante = {
                    chave,
                    hash,
                    sampleRate: convertido.sampleRate,
                    originalSampleRate: taxaOriginalFinal,
                    channels: convertido.channels,
                    originalFrames: quadrosOriginaisFinal,
                    convertedFrames: comprimentoConvertidoVerificado,
                    versaoConversor,
                    convertidoPeloNavegadorNoDecode,
                    bytesPcm,
                    canais: convertido.canais,
                };

                // 7. Armazena no cache PCM LRU com pin opcional
                const insercao = registroMidias.armazenarDerivadoPcm({ variante, donoPin });
                if (!insercao.ok) {
                    const codigo = insercao.codigo ?? CODIGOS_ERRO_DECODIFICACAO.ORCAMENTO_EXCEDIDO;
                    const mensagem = insercao.mensagem ?? 'Não foi possível armazenar a variante PCM no cache.';
                    registroMidias.atualizarMetadadosPorHash(hash, {
                        limitacao: { codigo, mensagem },
                    });
                    throw new ErroDecodificacaoStudio(codigo, mensagem);
                }

                registroMidias.atualizarMetadadosPorHash(hash, {
                    verificados: {
                        sampleRate: taxaOriginalFinal,
                        channels: convertido.channels,
                        originalFrames: quadrosOriginaisFinal,
                        durationSeconds: quadrosOriginaisFinal / taxaOriginalFinal,
                        projectFrames: comprimentoConvertidoVerificado,
                        sampleRateProjeto: convertido.sampleRate,
                        versaoConversor,
                        convertidoPeloNavegadorNoDecode,
                    },
                    limitacao: null,
                });

                return {
                    variante,
                    doCache: false,
                    orcamento,
                    inspecao,
                    evictadas: insercao.evictadas,
                };
            }, signal);
        } catch (erro) {
            if (erro instanceof ErroMidiaStudio && erro.codigo === CODIGOS_ERRO_MIDIA.ABORTADO) {
                throw new ErroDecodificacaoStudio(CODIGOS_ERRO_DECODIFICACAO.ABORTADO, erro.message, erro);
            }
            throw erro;
        }
    }

    return Object.freeze({
        inspecionarFonte,
        prepararFonte,
    });
}
