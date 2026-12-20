// @ts-check
// Registro de mídias imutáveis do Studio: identidade por SHA-256 dos bytes, deduplicação por hash,
// fila de leitura de um arquivo por vez e guarda de tamanho (ST03a).

import { DISPONIBILIDADE_FONTE } from './projeto.mjs';
import {
    LIMITE_BYTES_ARQUIVO_DECODE,
    LIMITE_BYTES_TRABALHO_PCM,
    criarCachePcmLru,
    criarChaveDerivadoPcm,
    lerFourCC,
    normalizarLimiteBytes,
    normalizarMimeBasico,
} from './recursos.mjs';

/** Limite padrão para ler um arquivo inteiro na memória e calcular o hash (guarda provisória de 15 MiB). */
export const LIMITE_BYTES_LEITURA_HASH_PADRAO = LIMITE_BYTES_ARQUIVO_DECODE;

export const STATUS_MIDIA = Object.freeze({
    DISPONIVEL: /** @type {const} */ ('disponivel'),
    PENDENTE: /** @type {const} */ ('pendente'),
});

/** Motivos para uma mídia permanecer pendente de preparação externa. */
export const MOTIVO_PENDENCIA_MIDIA = Object.freeze({
    LIMITE_LEITURA_HASH_EXCEDIDO: /** @type {const} */ ('LIMITE_LEITURA_HASH_EXCEDIDO'),
});

export const CODIGOS_ERRO_MIDIA = Object.freeze({
    ABORTADO: /** @type {const} */ ('ABORTADO'),
    ENTRADA_INVALIDA: /** @type {const} */ ('ENTRADA_INVALIDA'),
    CRYPTO_INDISPONIVEL: /** @type {const} */ ('CRYPTO_INDISPONIVEL'),
    LEITURA_FALHOU: /** @type {const} */ ('LEITURA_FALHOU'),
});

/** Falhas na religação de mídia por hash. */
export const CODIGOS_RELIGACAO = Object.freeze({
    HASH_INCOMPATIVEL: /** @type {const} */ ('HASH_INCOMPATIVEL'),
    LIMITE_LEITURA_HASH_EXCEDIDO: /** @type {const} */ ('LIMITE_LEITURA_HASH_EXCEDIDO'),
    ENTRADA_INVALIDA: /** @type {const} */ ('ENTRADA_INVALIDA'),
});

/** @typedef {'disponivel' | 'pendente'} StatusMidia */
/** @typedef {'LIMITE_LEITURA_HASH_EXCEDIDO'} MotivoPendenciaMidia */
/** @typedef {'ABORTADO' | 'ENTRADA_INVALIDA' | 'CRYPTO_INDISPONIVEL' | 'LEITURA_FALHOU'} CodigoErroMidia */

/**
 * Limitação explícita de uma mídia (acima do teto, formato não admitido, metadados desconhecidos).
 * @typedef {Object} LimitacaoMidia
 * @property {string} codigo
 * @property {string} mensagem
 */

/**
 * Metadados verificados após inspeção confiável ou decodificação/conversão.
 * @typedef {Object} MetadadosVerificadosMidia
 * @property {number} sampleRate
 * @property {number} channels
 * @property {number} originalFrames
 * @property {number} durationSeconds
 * @property {number | null} [projectFrames]
 * @property {number | null} [sampleRateProjeto]
 * @property {string | null} [versaoConversor]
 * @property {boolean} [convertidoPeloNavegadorNoDecode]
 */

/**
 * Variante PCM derivada guardada no cache LRU do registro.
 * @typedef {Object} VariantePcmDerivada
 * @property {string} chave
 * @property {string} hash
 * @property {number} sampleRate
 * @property {number} originalSampleRate
 * @property {number} channels
 * @property {number} originalFrames
 * @property {number} convertedFrames
 * @property {string} versaoConversor
 * @property {boolean} convertidoPeloNavegadorNoDecode
 * @property {number} bytesPcm
 * @property {Float32Array[]} canais
 */

/** @typedef {{ hash: string, sampleRate: number, versaoConversor?: string }} ChaveDerivadoPcm */

/**
 * Mídia em memória, identificada exclusivamente pelo SHA-256 dos bytes.
 * @typedef {Object} EntradaMidiaDisponivel
 * @property {string} id
 * @property {'disponivel'} status
 * @property {'disponivel'} disponibilidade
 * @property {string} hash
 * @property {Blob} blob
 * @property {number} tamanhoBytes
 * @property {string} nome
 * @property {string} mimeType
 * @property {string} criadaEm
 * @property {string[]} nomesConhecidos
 * @property {boolean} preparacaoExternaNecessaria
 * @property {null} motivoPendencia
 * @property {import('./recursos.mjs').MetadadosTempoAudio | null} metadadosDeclarados
 * @property {MetadadosVerificadosMidia | null} metadadosVerificados
 * @property {LimitacaoMidia | null} limitacao
 * @property {Record<string, unknown> | null} origem
 */

/**
 * Mídia acima do limite de leitura para hash: pendente de preparação externa, sem ler os bytes
 * e sem inventar hash.
 * @typedef {Object} EntradaMidiaPendente
 * @property {string} id
 * @property {'pendente'} status
 * @property {'pendente'} disponibilidade
 * @property {null} hash
 * @property {null} blob
 * @property {number} tamanhoBytes
 * @property {number} limiteBytesLeituraHash
 * @property {string} nome
 * @property {string} mimeType
 * @property {string} criadaEm
 * @property {string[]} nomesConhecidos
 * @property {true} preparacaoExternaNecessaria
 * @property {MotivoPendenciaMidia} motivoPendencia
 * @property {import('./recursos.mjs').MetadadosTempoAudio | null} metadadosDeclarados
 * @property {null} metadadosVerificados
 * @property {LimitacaoMidia} limitacao
 * @property {Record<string, unknown> | null} origem
 */

/** @typedef {EntradaMidiaDisponivel | EntradaMidiaPendente} EntradaMidia */

/**
 * @typedef {Object} ResultadoRegistroMidia
 * @property {EntradaMidia} entrada
 * @property {boolean} deduplicada
 * @property {string} nomeImportado
 */

/**
 * Entrada aceita por `registrarMidia`.
 * @typedef {Object} EntradaRegistroMidia
 * @property {string} nome
 * @property {string} [mimeType]
 * @property {Blob | null} [blob]
 * @property {Uint8Array | ArrayBuffer | null} [bytes]
 * @property {number | null} [tamanhoBytes]
 * @property {Record<string, unknown> | null} [origem]
 */

/**
 * @typedef {Object} OpcoesRegistroMidias
 * @property {number} [limiteBytesLeituraHash]
 * @property {number} [limiteBytesTrabalhoPcm]
 * @property {(prefixo?: string) => string} [gerarId]
 * @property {() => string} [agora]
 * @property {(bytes: Uint8Array, opcoes?: { signal?: AbortSignal }) => Promise<string>} [calcularHash]
 */

/**
 * @typedef {Object} OpcoesRegistrarMidia
 * @property {AbortSignal} [signal]
 * @property {number} [limiteBytesLeituraHash]
 */

/**
 * Registro de mídia serializável para o store `media` do repositório (sem referências vivas).
 * @typedef {Object} EntradaMidiaPersistida
 * @property {string} hash
 * @property {Blob} blob
 * @property {number} tamanhoBytes
 * @property {string} nome
 * @property {string} mimeType
 * @property {string[]} nomesConhecidos
 * @property {string} criadaEm
 * @property {import('./recursos.mjs').MetadadosTempoAudio | null} metadadosDeclarados
 * @property {MetadadosVerificadosMidia | null} metadadosVerificados
 * @property {LimitacaoMidia | null} limitacao
 * @property {Record<string, unknown> | null} origem
 */

export class ErroMidiaStudio extends Error {
    /**
     * @param {CodigoErroMidia} codigo
     * @param {string} mensagem
     * @param {unknown} [causa]
     */
    constructor(codigo, mensagem, causa) {
        super(mensagem);
        this.name = codigo === CODIGOS_ERRO_MIDIA.ABORTADO ? 'AbortError' : 'ErroMidiaStudio';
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
export function verificarAbortoMidia(signal, mensagem = 'Operação de mídia cancelada.') {
    if (signal?.aborted) {
        throw new ErroMidiaStudio(CODIGOS_ERRO_MIDIA.ABORTADO, mensagem, signal.reason);
    }
}

/** @type {Readonly<Record<string, string>>} */
const MIME_POR_EXTENSAO = Object.freeze({
    wav: 'audio/wav',
    wave: 'audio/wav',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
    oga: 'audio/ogg',
    opus: 'audio/opus',
    flac: 'audio/flac',
    m4a: 'audio/mp4',
    mp4: 'audio/mp4',
    aac: 'audio/aac',
    webm: 'audio/webm',
});

/**
 * MIME de áudio pela assinatura binária (magic bytes), quando reconhecível. Nunca mascara WAV como MP3.
 * @param {Uint8Array | null | undefined} bytes
 * @returns {string | null}
 */
export function detectarMimePorAssinatura(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 4) return null;

    const inicio = lerFourCC(bytes, 0);
    const temCabecalhoIso = bytes.byteLength >= 12;
    if (inicio === 'RIFF' && temCabecalhoIso && lerFourCC(bytes, 8) === 'WAVE') return 'audio/wav';
    if (inicio === 'fLaC') return 'audio/flac';
    if (inicio === 'OggS') return 'audio/ogg';
    if (inicio.startsWith('ID3')) return 'audio/mpeg';
    // Frame sync MPEG: 11 bits em 1, versão != 01, layer != 00
    if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x18) !== 0x08 && (bytes[1] & 0x06) !== 0x00) {
        return 'audio/mpeg';
    }
    if (temCabecalhoIso && lerFourCC(bytes, 4) === 'ftyp') return 'audio/mp4';
    if (inicio === '\x1aE\xdf\xa3') return 'audio/webm';
    return null;
}

/**
 * @param {string | null | undefined} nome
 * @returns {string | null}
 */
export function detectarMimePorNome(nome) {
    if (typeof nome !== 'string' || !nome.trim()) return null;
    const limpo = nome.split(/[?#]/)[0];
    const ultimoPonto = limpo.lastIndexOf('.');
    if (ultimoPonto < 0 || ultimoPonto === limpo.length - 1) return null;
    return MIME_POR_EXTENSAO[limpo.slice(ultimoPonto + 1).toLowerCase()] ?? null;
}

/**
 * MIME real de um áudio: a assinatura binária prevalece sobre MIME declarado e nome incorretos.
 * @param {{ mimeDeclarado?: string | null, nome?: string | null, bytes?: Uint8Array | null }} dados
 * @returns {string}
 */
export function normalizarMimeAudio({ mimeDeclarado = '', nome = '', bytes = null } = {}) {
    const porAssinatura = detectarMimePorAssinatura(bytes);
    if (porAssinatura) return porAssinatura;

    const declarado = normalizarMimeBasico(mimeDeclarado);
    if (declarado && declarado !== 'application/octet-stream') return declarado;

    return detectarMimePorNome(nome) ?? (declarado || 'application/octet-stream');
}

/**
 * SHA-256 (hex minúsculo) dos bytes, respeitando `AbortSignal`.
 * @param {Uint8Array | ArrayBuffer} dados
 * @param {{ signal?: AbortSignal }} [opcoes={}]
 * @returns {Promise<string>}
 */
export async function calcularSha256Bytes(dados, opcoes = {}) {
    verificarAbortoMidia(opcoes.signal);

    const subtle = globalThis.crypto?.subtle;
    if (!subtle || typeof subtle.digest !== 'function') {
        throw new ErroMidiaStudio(
            CODIGOS_ERRO_MIDIA.CRYPTO_INDISPONIVEL,
            'Web Crypto API (crypto.subtle.digest) indisponível neste ambiente.'
        );
    }

    // Cópia contígua de ArrayBuffer: compatibilidade estrita com BufferSource
    const copia = (dados instanceof Uint8Array ? dados : new Uint8Array(dados)).slice().buffer;
    const digest = await subtle.digest('SHA-256', copia);
    verificarAbortoMidia(opcoes.signal);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Fila sequencial (1 tarefa por vez) com cancelamento por `AbortSignal`: tarefas canceladas antes de
 * iniciar são descartadas sem aguardar a fila.
 */
export function criarFilaLeitura() {
    /** @type {Promise<void>} */
    let cauda = Promise.resolve();

    /**
     * @template T
     * @param {() => Promise<T>} tarefa
     * @param {AbortSignal} [signal]
     * @returns {Promise<T>}
     */
    function enfileirar(tarefa, signal) {
        verificarAbortoMidia(signal);

        return /** @type {Promise<T>} */ (new Promise((resolve, reject) => {
            let iniciada = false;
            let finalizada = false;

            const aoAbortar = () => {
                if (finalizada || iniciada) return;
                finalizada = true;
                reject(new ErroMidiaStudio(CODIGOS_ERRO_MIDIA.ABORTADO, 'Leitura cancelada na fila.', signal?.reason));
            };
            signal?.addEventListener('abort', aoAbortar, { once: true });

            cauda = cauda.then(async () => {
                if (finalizada) return;
                if (signal?.aborted) {
                    aoAbortar();
                    return;
                }
                iniciada = true;
                try {
                    const resultado = await tarefa();
                    if (signal?.aborted) {
                        throw new ErroMidiaStudio(CODIGOS_ERRO_MIDIA.ABORTADO, 'Leitura cancelada.', signal.reason);
                    }
                    finalizada = true;
                    resolve(resultado);
                } catch (erro) {
                    finalizada = true;
                    reject(erro);
                } finally {
                    signal?.removeEventListener('abort', aoAbortar);
                }
            });
        }));
    }

    return Object.freeze({ enfileirar });
}

let contadorIdMidia = 0;

/**
 * @param {string} [prefixo='med']
 * @returns {string}
 */
function gerarIdMidiaPadrao(prefixo = 'med') {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return `${prefixo}-${globalThis.crypto.randomUUID()}`;
    }
    contadorIdMidia += 1;
    return `${prefixo}-${Date.now().toString(36)}-${contadorIdMidia.toString(36)}`;
}

/**
 * Clone sem referências vivas.
 * @param {Record<string, unknown> | null | undefined} origem
 * @returns {Record<string, unknown> | null}
 */
function clonarOrigem(origem) {
    if (!origem || typeof origem !== 'object') return null;
    try {
        return structuredClone(origem);
    } catch {
        return { ...origem };
    }
}

/**
 * Cópia rasa de um objeto de metadados (ou `null`).
 * @template {object} O
 * @param {O | null | undefined} objeto
 * @returns {O | null}
 */
function copiarObjeto(objeto) {
    return objeto ? { ...objeto } : null;
}

/**
 * Cópia rasa de uma entrada com `nomesConhecidos` independente.
 * @template {{ nomesConhecidos: string[] }} E
 * @param {E} entrada
 * @returns {E}
 */
function copiarEntrada(entrada) {
    return { ...entrada, nomesConhecidos: [...entrada.nomesConhecidos] };
}

/**
 * @param {string[]} existentes
 * @param {Iterable<string>} novos
 */
function mesclarNomes(existentes, novos) {
    for (const nome of novos) {
        if (!existentes.includes(nome)) existentes.push(nome);
    }
}

/**
 * @param {Uint8Array} bytes
 * @param {string} mimeType
 * @returns {Blob}
 */
function criarBlobIndependente(bytes, mimeType) {
    return new Blob([bytes.slice()], { type: mimeType });
}

/**
 * @param {Pick<EntradaMidiaDisponivel, 'id' | 'hash' | 'blob' | 'tamanhoBytes' | 'nome' | 'mimeType' | 'criadaEm' | 'nomesConhecidos' | 'origem'>
 *   & Partial<Pick<EntradaMidiaDisponivel, 'metadadosDeclarados' | 'metadadosVerificados' | 'limitacao'>>} campos
 * @returns {EntradaMidiaDisponivel}
 */
function montarEntradaDisponivel(campos) {
    return {
        status: STATUS_MIDIA.DISPONIVEL,
        disponibilidade: DISPONIBILIDADE_FONTE.DISPONIVEL,
        preparacaoExternaNecessaria: false,
        motivoPendencia: null,
        metadadosDeclarados: null,
        metadadosVerificados: null,
        limitacao: null,
        ...campos,
    };
}

/**
 * Cópia independente dos bytes de um `Uint8Array`, `ArrayBuffer` ou `Blob`.
 * @param {EntradaRegistroMidia} entrada
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<Uint8Array>}
 */
async function lerBytesIndependentes(entrada, signal) {
    verificarAbortoMidia(signal);

    if (entrada.bytes instanceof Uint8Array) return new Uint8Array(entrada.bytes);
    if (entrada.bytes instanceof ArrayBuffer) return new Uint8Array(entrada.bytes.slice(0));
    if (entrada.blob && typeof entrada.blob.arrayBuffer === 'function') {
        try {
            const buffer = await entrada.blob.arrayBuffer();
            verificarAbortoMidia(signal);
            return new Uint8Array(buffer.slice(0));
        } catch (erro) {
            if (erro instanceof ErroMidiaStudio) throw erro;
            throw new ErroMidiaStudio(
                CODIGOS_ERRO_MIDIA.LEITURA_FALHOU,
                'Não foi possível ler os bytes da mídia fornecida.',
                erro
            );
        }
    }

    throw new ErroMidiaStudio(CODIGOS_ERRO_MIDIA.ENTRADA_INVALIDA, 'Entrada de mídia sem Blob nem bytes legíveis.');
}

/**
 * Tamanho conhecido ANTES de ler os bytes para a memória.
 * @param {EntradaRegistroMidia} entrada
 * @returns {number | null}
 */
function obterTamanhoConhecido(entrada) {
    if (entrada.bytes instanceof Uint8Array || entrada.bytes instanceof ArrayBuffer) return entrada.bytes.byteLength;
    if (entrada.blob && typeof entrada.blob.size === 'number' && Number.isFinite(entrada.blob.size)) {
        return entrada.blob.size;
    }
    if (typeof entrada.tamanhoBytes === 'number' && Number.isFinite(entrada.tamanhoBytes) && entrada.tamanhoBytes >= 0) {
        return entrada.tamanhoBytes;
    }
    return null;
}

/**
 * @param {EntradaMidiaDisponivel} entrada
 * @returns {EntradaMidiaPersistida}
 */
export function criarEntradaMidiaPersistida(entrada) {
    return {
        hash: entrada.hash,
        blob: entrada.blob,
        tamanhoBytes: entrada.tamanhoBytes,
        nome: entrada.nome,
        mimeType: entrada.mimeType,
        nomesConhecidos: [...entrada.nomesConhecidos],
        criadaEm: entrada.criadaEm,
        metadadosDeclarados: copiarObjeto(entrada.metadadosDeclarados),
        metadadosVerificados: copiarObjeto(entrada.metadadosVerificados),
        limitacao: copiarObjeto(entrada.limitacao),
        origem: clonarOrigem(entrada.origem),
    };
}

/**
 * Registro de mídias em memória: identidade pelo SHA-256 dos bytes (nunca por nome ou metadados),
 * blobs deduplicados por hash, leitura em fila de um arquivo por vez e guarda de tamanho antes de ler
 * (acima do limite a mídia fica pendente).
 *
 * @param {OpcoesRegistroMidias} [opcoes={}]
 */
export function criarRegistroMidias(opcoes = {}) {
    const limitePadrao = normalizarLimiteBytes(opcoes.limiteBytesLeituraHash, LIMITE_BYTES_LEITURA_HASH_PADRAO);
    const limiteTrabalhoPcm = normalizarLimiteBytes(opcoes.limiteBytesTrabalhoPcm, LIMITE_BYTES_TRABALHO_PCM);
    const gerarId = typeof opcoes.gerarId === 'function' ? opcoes.gerarId : gerarIdMidiaPadrao;
    const agora = typeof opcoes.agora === 'function' ? opcoes.agora : () => new Date().toISOString();
    const calcularHash = typeof opcoes.calcularHash === 'function' ? opcoes.calcularHash : calcularSha256Bytes;

    const fila = criarFilaLeitura();

    /** @type {ReturnType<typeof criarCachePcmLru<VariantePcmDerivada>>} */
    const cachePcm = criarCachePcmLru({ limiteBytes: limiteTrabalhoPcm });

    /** @type {Map<string, EntradaMidiaDisponivel>} */
    const porHash = new Map();

    /** @type {Map<string, EntradaMidiaPendente>} */
    const pendentes = new Map();

    /**
     * Registra uma mídia acima do limite como pendente, sem hash nem blob.
     * @param {EntradaRegistroMidia} entrada
     * @param {string} nome
     * @param {number} tamanhoBytes
     * @param {number} limite
     * @param {Uint8Array | null} bytes
     * @returns {ResultadoRegistroMidia}
     */
    function registrarPendente(entrada, nome, tamanhoBytes, limite, bytes) {
        /** @type {EntradaMidiaPendente} */
        const pendente = {
            id: gerarId('med-pend'),
            status: STATUS_MIDIA.PENDENTE,
            disponibilidade: DISPONIBILIDADE_FONTE.PENDENTE,
            hash: null,
            blob: null,
            tamanhoBytes,
            limiteBytesLeituraHash: limite,
            nome,
            mimeType: normalizarMimeAudio({ mimeDeclarado: entrada.mimeType ?? entrada.blob?.type ?? '', nome, bytes }),
            criadaEm: agora(),
            nomesConhecidos: [nome],
            preparacaoExternaNecessaria: true,
            motivoPendencia: MOTIVO_PENDENCIA_MIDIA.LIMITE_LEITURA_HASH_EXCEDIDO,
            metadadosDeclarados: null,
            metadadosVerificados: null,
            limitacao: {
                codigo: MOTIVO_PENDENCIA_MIDIA.LIMITE_LEITURA_HASH_EXCEDIDO,
                mensagem: `Arquivo de ${tamanhoBytes} bytes excede o limite de ${limite} bytes para leitura e hash em memória.`,
            },
            origem: clonarOrigem(entrada.origem),
        };

        pendentes.set(pendente.id, pendente);
        return { entrada: copiarEntrada(pendente), deduplicada: false, nomeImportado: nome };
    }

    /**
     * Registra uma mídia: guarda de tamanho, fila de leitura, SHA-256 dos bytes e deduplicação por hash.
     * @param {EntradaRegistroMidia} entrada
     * @param {OpcoesRegistrarMidia} [opcoesRegistro={}]
     * @returns {Promise<ResultadoRegistroMidia>}
     */
    async function registrarMidia(entrada, opcoesRegistro = {}) {
        const signal = opcoesRegistro.signal;
        verificarAbortoMidia(signal);

        if (!entrada || typeof entrada !== 'object') {
            throw new ErroMidiaStudio(CODIGOS_ERRO_MIDIA.ENTRADA_INVALIDA, 'Entrada de mídia inválida.');
        }

        const nome = typeof entrada.nome === 'string' && entrada.nome.trim() ? entrada.nome.trim() : 'midia-sem-nome';
        const limite = normalizarLimiteBytes(opcoesRegistro.limiteBytesLeituraHash, limitePadrao);

        const tamanhoConhecido = obterTamanhoConhecido(entrada);
        if (tamanhoConhecido !== null && tamanhoConhecido > limite) {
            return registrarPendente(entrada, nome, tamanhoConhecido, limite, null);
        }

        return fila.enfileirar(async () => {
            verificarAbortoMidia(signal);

            const bytes = await lerBytesIndependentes(entrada, signal);
            verificarAbortoMidia(signal);

            // Revalida: o tamanho real pode só ter ficado conhecido após a leitura
            if (bytes.byteLength > limite) {
                return registrarPendente(entrada, nome, bytes.byteLength, limite, bytes);
            }

            const hash = await calcularHash(bytes, { signal });
            verificarAbortoMidia(signal);

            const existente = porHash.get(hash);
            if (existente) {
                mesclarNomes(existente.nomesConhecidos, [nome]);
                return { entrada: copiarEntrada(existente), deduplicada: true, nomeImportado: nome };
            }

            const mimeType = normalizarMimeAudio({
                mimeDeclarado: entrada.mimeType ?? entrada.blob?.type ?? '',
                nome,
                bytes,
            });
            const novaEntrada = montarEntradaDisponivel({
                id: gerarId('med'),
                hash,
                blob: criarBlobIndependente(bytes, mimeType),
                tamanhoBytes: bytes.byteLength,
                nome,
                mimeType,
                criadaEm: agora(),
                nomesConhecidos: [nome],
                origem: clonarOrigem(entrada.origem),
            });

            porHash.set(hash, novaEntrada);
            return { entrada: copiarEntrada(novaEntrada), deduplicada: false, nomeImportado: nome };
        }, signal);
    }

    /**
     * @param {string} hash
     * @returns {EntradaMidiaDisponivel | null}
     */
    function obterPorHash(hash) {
        const item = porHash.get(hash);
        return item ? copiarEntrada(item) : null;
    }

    /** @param {string} hash */
    function possuiHash(hash) {
        return porHash.has(hash);
    }

    /**
     * @param {string} hash
     * @returns {Blob | null}
     */
    function obterBlobPorHash(hash) {
        return porHash.get(hash)?.blob ?? null;
    }

    /** @returns {EntradaMidiaPendente[]} */
    function listarPendentes() {
        return [...pendentes.values()].map(copiarEntrada);
    }

    /** Quantidade de blobs únicos em memória. */
    function contarBlobs() {
        return porHash.size;
    }

    /**
     * Atualiza metadados declarados/verificados ou a limitação de uma mídia disponível.
     * @param {string} hash
     * @param {{
     *   declarados?: import('./recursos.mjs').MetadadosTempoAudio | null,
     *   verificados?: MetadadosVerificadosMidia | null,
     *   limitacao?: LimitacaoMidia | null,
     * }} atualizacao
     * @returns {EntradaMidiaDisponivel | null}
     */
    function atualizarMetadadosPorHash(hash, atualizacao) {
        const item = porHash.get(hash);
        if (!item) return null;
        if (atualizacao.declarados !== undefined) item.metadadosDeclarados = copiarObjeto(atualizacao.declarados);
        if (atualizacao.verificados !== undefined) item.metadadosVerificados = copiarObjeto(atualizacao.verificados);
        if (atualizacao.limitacao !== undefined) item.limitacao = copiarObjeto(atualizacao.limitacao);
        return copiarEntrada(item);
    }

    /**
     * Variante PCM derivada do cache LRU (promovida no LRU).
     * @param {ChaveDerivadoPcm} chave
     * @returns {VariantePcmDerivada | null}
     */
    function obterDerivadoPcm(chave) {
        return cachePcm.obter(criarChaveDerivadoPcm(chave));
    }

    /**
     * Guarda uma variante PCM no cache LRU respeitando orçamento e pins ativos.
     * @param {{ variante: VariantePcmDerivada, donoPin?: string | null }} dados
     */
    function armazenarDerivadoPcm({ variante, donoPin = null }) {
        return cachePcm.inserir({
            chave: variante.chave,
            hash: variante.hash,
            sampleRate: variante.sampleRate,
            versaoConversor: variante.versaoConversor,
            bytesPcm: variante.bytesPcm,
            valor: variante,
            donoPin,
        });
    }

    /**
     * Pina uma variante PCM para um dono (ex.: transporte ou render).
     * @param {ChaveDerivadoPcm} chave
     * @param {string} donoId
     * @returns {boolean}
     */
    function pinarDerivadoPcm(chave, donoId) {
        return cachePcm.pinar(criarChaveDerivadoPcm(chave), donoId);
    }

    /**
     * @param {ChaveDerivadoPcm} chave
     * @param {string} donoId
     * @returns {boolean}
     */
    function despinarDerivadoPcm(chave, donoId) {
        return cachePcm.despinar(criarChaveDerivadoPcm(chave), donoId);
    }

    /**
     * Hidrata uma mídia carregada do repositório persistente, sem re-hashear: mantém a deduplicação por
     * hash e mescla os nomes conhecidos.
     * @param {{
     *   hash: string,
     *   blob: Blob,
     *   tamanhoBytes?: number,
     *   nome?: string,
     *   mimeType?: string,
     *   nomesConhecidos?: string[],
     *   criadaEm?: string,
     *   metadadosDeclarados?: import('./recursos.mjs').MetadadosTempoAudio | null,
     *   metadadosVerificados?: MetadadosVerificadosMidia | null,
     *   limitacao?: LimitacaoMidia | null,
     *   origem?: Record<string, unknown> | null,
     * }} registroPersistido
     * @returns {EntradaMidiaDisponivel}
     */
    function hidratarMidiaPersistida(registroPersistido) {
        if (
            !registroPersistido ||
            typeof registroPersistido.hash !== 'string' ||
            !registroPersistido.hash.trim() ||
            !registroPersistido.blob
        ) {
            throw new ErroMidiaStudio(
                CODIGOS_ERRO_MIDIA.ENTRADA_INVALIDA,
                'Registro persistido de mídia inválido para hidratação.'
            );
        }

        const { hash, blob } = registroPersistido;
        const nome = typeof registroPersistido.nome === 'string' && registroPersistido.nome.trim()
            ? registroPersistido.nome.trim()
            : 'midia-sem-nome';
        const nomesRecebidos = Array.isArray(registroPersistido.nomesConhecidos) && registroPersistido.nomesConhecidos.length > 0
            ? registroPersistido.nomesConhecidos.filter((n) => typeof n === 'string' && n.trim().length > 0)
            : [nome];

        const existente = porHash.get(hash);
        if (existente) {
            mesclarNomes(existente.nomesConhecidos, nomesRecebidos);
            return copiarEntrada(existente);
        }

        const hidratada = montarEntradaDisponivel({
            id: gerarId('med'),
            hash,
            blob,
            tamanhoBytes: typeof registroPersistido.tamanhoBytes === 'number' && Number.isFinite(registroPersistido.tamanhoBytes)
                ? registroPersistido.tamanhoBytes
                : (typeof blob.size === 'number' ? blob.size : 0),
            nome,
            mimeType: normalizarMimeAudio({ mimeDeclarado: registroPersistido.mimeType ?? blob.type ?? '', nome, bytes: null }),
            criadaEm: typeof registroPersistido.criadaEm === 'string' && registroPersistido.criadaEm.trim()
                ? registroPersistido.criadaEm
                : agora(),
            nomesConhecidos: nomesRecebidos.length > 0 ? [...new Set(nomesRecebidos)] : [nome],
            metadadosDeclarados: copiarObjeto(registroPersistido.metadadosDeclarados),
            metadadosVerificados: copiarObjeto(registroPersistido.metadadosVerificados),
            limitacao: copiarObjeto(registroPersistido.limitacao),
            origem: clonarOrigem(registroPersistido.origem),
        });

        porHash.set(hash, hidratada);
        return copiarEntrada(hidratada);
    }

    return Object.freeze({
        registrarMidia,
        obterPorHash,
        possuiHash,
        obterBlobPorHash,
        listarPendentes,
        contarBlobs,
        atualizarMetadadosPorHash,
        obterDerivadoPcm,
        armazenarDerivadoPcm,
        pinarDerivadoPcm,
        despinarDerivadoPcm,
        obterResumoCachePcm: cachePcm.obterResumo,
        hidratarMidiaPersistida,
        obterLimiteBytesLeituraHash: () => limitePadrao,
        obterLimiteBytesTrabalhoPcm: () => limiteTrabalhoPcm,
    });
}

/**
 * Religa bytes candidatos a uma mídia ausente validando estritamente o SHA-256 dos bytes; nunca aceita
 * correspondência só pelo nome:
 * - mesmo nome + bytes diferentes => `HASH_INCOMPATIVEL`, sem gravar nem sobrescrever;
 * - nome diferente + mesmos bytes => aceito, hidratado em `registroMidias` e persistido em `repositorio` (se fornecido).
 *
 * @param {{
 *   hashEsperado: string,
 *   arquivoOuBytes: Blob | Uint8Array | ArrayBuffer | EntradaRegistroMidia,
 *   nome?: string,
 *   mimeType?: string,
 *   registroMidias?: ReturnType<typeof criarRegistroMidias> | null,
 *   repositorio?: {
 *     salvarMidia: (entrada: EntradaMidiaPersistida, opcoes?: { signal?: AbortSignal }) => Promise<unknown>,
 *   } | null,
 *   limiteBytesLeituraHash?: number,
 *   calcularHash?: (bytes: Uint8Array, opcoes?: { signal?: AbortSignal }) => Promise<string>,
 *   signal?: AbortSignal,
 * }} opcoes
 * @returns {Promise<
 *   | {
 *       ok: true,
 *       hash: string,
 *       entrada: EntradaMidiaDisponivel,
 *       persistidaNoRepositorio: boolean,
 *     }
 *   | {
 *       ok: false,
 *       codigo: 'HASH_INCOMPATIVEL' | 'LIMITE_LEITURA_HASH_EXCEDIDO' | 'ENTRADA_INVALIDA',
 *       hashEsperado: string,
 *       hashCalculado: string | null,
 *       nomeCandidato: string,
 *       mensagem: string,
 *     }
 * >}
 */
export async function religarMidiaPorHash(opcoes) {
    const signal = opcoes?.signal;
    verificarAbortoMidia(signal);

    const hashEsperado = typeof opcoes?.hashEsperado === 'string' ? opcoes.hashEsperado.trim().toLowerCase() : '';

    /**
     * @param {'HASH_INCOMPATIVEL' | 'LIMITE_LEITURA_HASH_EXCEDIDO' | 'ENTRADA_INVALIDA'} codigo
     * @param {string} nomeCandidato
     * @param {string} mensagem
     * @param {string | null} [hashCalculado]
     */
    const falha = (codigo, nomeCandidato, mensagem, hashCalculado = null) =>
        ({ ok: /** @type {const} */ (false), codigo, hashEsperado, hashCalculado, nomeCandidato, mensagem });

    if (!hashEsperado) {
        return falha(CODIGOS_RELIGACAO.ENTRADA_INVALIDA, opcoes?.nome ?? '', 'hashEsperado inválido para religação de mídia.');
    }

    const origem = opcoes.arquivoOuBytes;
    /** @type {EntradaRegistroMidia} */
    let entradaNormalizada;
    if (origem instanceof Uint8Array || origem instanceof ArrayBuffer) {
        entradaNormalizada = { nome: opcoes.nome || 'midia-religada', mimeType: opcoes.mimeType, bytes: origem };
    } else if (typeof Blob !== 'undefined' && origem instanceof Blob) {
        const nomeArquivo = /** @type {any} */ (origem).name;
        entradaNormalizada = {
            nome: typeof nomeArquivo === 'string' ? nomeArquivo : (opcoes.nome || 'midia-religada'),
            mimeType: opcoes.mimeType ?? origem.type,
            blob: origem,
        };
    } else if (origem && typeof origem === 'object') {
        const entradaObj = /** @type {EntradaRegistroMidia} */ (origem);
        entradaNormalizada = {
            ...entradaObj,
            nome: entradaObj.nome || opcoes.nome || 'midia-religada',
            mimeType: entradaObj.mimeType ?? opcoes.mimeType,
        };
    } else {
        return falha(CODIGOS_RELIGACAO.ENTRADA_INVALIDA, opcoes.nome ?? '', 'Candidato de religação sem Blob nem bytes legíveis.');
    }

    const nomeCandidato = entradaNormalizada.nome || 'midia-religada';
    const limite = normalizarLimiteBytes(
        opcoes.limiteBytesLeituraHash,
        opcoes.registroMidias?.obterLimiteBytesLeituraHash?.() ?? LIMITE_BYTES_LEITURA_HASH_PADRAO
    );
    const excedeLimite = (/** @type {number} */ tamanho) => falha(
        CODIGOS_RELIGACAO.LIMITE_LEITURA_HASH_EXCEDIDO,
        nomeCandidato,
        `Arquivo "${nomeCandidato}" (${tamanho} bytes) excede o limite de ${limite} bytes para verificação de hash.`
    );

    const tamanhoConhecido = obterTamanhoConhecido(entradaNormalizada);
    if (tamanhoConhecido !== null && tamanhoConhecido > limite) return excedeLimite(tamanhoConhecido);

    const bytes = await lerBytesIndependentes(entradaNormalizada, signal);
    verificarAbortoMidia(signal);
    if (bytes.byteLength > limite) return excedeLimite(bytes.byteLength);

    const calcularHash = typeof opcoes.calcularHash === 'function' ? opcoes.calcularHash : calcularSha256Bytes;
    const hashCalculado = (await calcularHash(bytes, { signal })).trim().toLowerCase();
    verificarAbortoMidia(signal);

    if (hashCalculado !== hashEsperado) {
        return falha(
            CODIGOS_RELIGACAO.HASH_INCOMPATIVEL,
            nomeCandidato,
            `O arquivo "${nomeCandidato}" tem conteúdo diferente do esperado (hash ${hashCalculado.slice(0, 12)} ≠ ${hashEsperado.slice(0, 12)}).`,
            hashCalculado
        );
    }

    const mimeType = normalizarMimeAudio({
        mimeDeclarado: entradaNormalizada.mimeType ?? entradaNormalizada.blob?.type ?? '',
        nome: nomeCandidato,
        bytes,
    });

    /** @type {EntradaMidiaPersistida} */
    const persistivel = {
        hash: hashCalculado,
        blob: criarBlobIndependente(bytes, mimeType),
        tamanhoBytes: bytes.byteLength,
        nome: nomeCandidato,
        mimeType,
        nomesConhecidos: [nomeCandidato],
        criadaEm: new Date().toISOString(),
        metadadosDeclarados: null,
        metadadosVerificados: null,
        limitacao: null,
        origem: { tipo: 'religacao-por-hash', nomeArquivo: nomeCandidato },
    };

    let persistidaNoRepositorio = false;
    if (typeof opcoes.repositorio?.salvarMidia === 'function') {
        await opcoes.repositorio.salvarMidia(persistivel, { signal });
        persistidaNoRepositorio = true;
    }

    const entrada = typeof opcoes.registroMidias?.hidratarMidiaPersistida === 'function'
        ? opcoes.registroMidias.hidratarMidiaPersistida(persistivel)
        : montarEntradaDisponivel({ ...persistivel, id: gerarIdMidiaPadrao('med'), nomesConhecidos: [...persistivel.nomesConhecidos] });

    return { ok: true, hash: hashCalculado, entrada, persistidaNoRepositorio };
}
