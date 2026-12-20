// @ts-check
// Registro de mídias imutáveis do Studio: identidade por SHA-256 dos bytes,
// deduplicação em memória por hash, fila de leitura de um arquivo por vez e guarda de tamanho (ST03a).

import { DISPONIBILIDADE_FONTE } from './projeto.mjs';
import {
    LIMITE_BYTES_ARQUIVO_DECODE,
    LIMITE_BYTES_TRABALHO_PCM,
    VERSAO_CONVERSOR_PCM,
    criarCachePcmLru,
    criarChaveDerivadoPcm,
} from './recursos.mjs';

/**
 * Limite conservador padrão para leitura completa de um arquivo na memória para cálculo de hash.
 * Centralizado a partir de `studio/recursos.mjs` (15 MiB — guarda provisória inicial).
 */
export const LIMITE_BYTES_LEITURA_HASH_PADRAO = LIMITE_BYTES_ARQUIVO_DECODE;

/** Estados possíveis de uma entrada no registro de mídias do Studio. */
export const STATUS_MIDIA = Object.freeze({
    DISPONIVEL: /** @type {const} */ ('disponivel'),
    PENDENTE: /** @type {const} */ ('pendente'),
});

/** Motivos explícitos para uma mídia permanecer pendente de preparação externa. */
export const MOTIVO_PENDENCIA_MIDIA = Object.freeze({
    LIMITE_LEITURA_HASH_EXCEDIDO: /** @type {const} */ ('LIMITE_LEITURA_HASH_EXCEDIDO'),
});

/** Códigos de erro do módulo de mídias do Studio. */
export const CODIGOS_ERRO_MIDIA = Object.freeze({
    ABORTADO: /** @type {const} */ ('ABORTADO'),
    ENTRADA_INVALIDA: /** @type {const} */ ('ENTRADA_INVALIDA'),
    CRYPTO_INDISPONIVEL: /** @type {const} */ ('CRYPTO_INDISPONIVEL'),
    LEITURA_FALHOU: /** @type {const} */ ('LEITURA_FALHOU'),
});

/** Códigos explícitos de falha na religação de mídia por hash. */
export const CODIGOS_RELIGACAO = Object.freeze({
    HASH_INCOMPATIVEL: /** @type {const} */ ('HASH_INCOMPATIVEL'),
    LIMITE_LEITURA_HASH_EXCEDIDO: /** @type {const} */ ('LIMITE_LEITURA_HASH_EXCEDIDO'),
    ENTRADA_INVALIDA: /** @type {const} */ ('ENTRADA_INVALIDA'),
});

/** @typedef {'disponivel' | 'pendente'} StatusMidia */
/** @typedef {'LIMITE_LEITURA_HASH_EXCEDIDO'} MotivoPendenciaMidia */
/** @typedef {'ABORTADO' | 'ENTRADA_INVALIDA' | 'CRYPTO_INDISPONIVEL' | 'LEITURA_FALHOU'} CodigoErroMidia */

/**
 * Limitação explícita associada a uma mídia (ex.: acima do teto, formato não admitido ou metadados desconhecidos).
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
 * Variante PCM derivada armazenada no cache LRU do registro de mídias.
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

/**
 * Entrada de mídia disponível em memória, identificada exclusivamente pelo SHA-256 dos bytes.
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
 * Entrada de mídia acima do limite de leitura para hash: mantida como pendente
 * de preparação externa, sem ler todos os bytes para a memória e sem inventar hash de metadados.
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
 * Resultado devolvido ao registrar uma mídia no registro em memória.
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
 * Opções de criação do registro de mídias em memória.
 * @typedef {Object} OpcoesRegistroMidias
 * @property {number} [limiteBytesLeituraHash]
 * @property {number} [limiteBytesTrabalhoPcm]
 * @property {(prefixo?: string) => string} [gerarId]
 * @property {() => string} [agora]
 * @property {(bytes: Uint8Array, opcoes?: { signal?: AbortSignal }) => Promise<string>} [calcularHash]
 */

/**
 * Opções por operação de registro de mídia.
 * @typedef {Object} OpcoesRegistrarMidia
 * @property {AbortSignal} [signal]
 * @property {number} [limiteBytesLeituraHash]
 */

/**
 * Erro tipado do registro de mídias do Studio.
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
 * Lança erro de aborto caso o `AbortSignal` já esteja cancelado.
 * @param {AbortSignal | undefined} signal
 * @param {string} [mensagem]
 */
export function verificarAbortoMidia(signal, mensagem = 'Operação de mídia cancelada.') {
    if (signal?.aborted) {
        throw new ErroMidiaStudio(CODIGOS_ERRO_MIDIA.ABORTADO, mensagem, signal.reason);
    }
}

/** @type {Readonly<Record<string, string>>} */
const ALIASES_MIME = Object.freeze({
    'audio/wave': 'audio/wav',
    'audio/x-wav': 'audio/wav',
    'audio/vnd.wave': 'audio/wav',
    'audio/mp3': 'audio/mpeg',
    'audio/x-mpeg': 'audio/mpeg',
    'audio/mpeg3': 'audio/mpeg',
    'audio/x-mpeg-3': 'audio/mpeg',
    'audio/x-flac': 'audio/flac',
    'audio/x-m4a': 'audio/mp4',
    'audio/m4a': 'audio/mp4',
    'audio/x-aac': 'audio/aac',
});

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
 * Normaliza uma string de MIME removendo parâmetros (ex.: `; codecs=...`) e aliases conhecidos.
 * @param {string | null | undefined} mime
 * @returns {string}
 */
function limparMime(mime) {
    if (typeof mime !== 'string') return '';
    const base = mime.split(';')[0].trim().toLowerCase();
    if (!base) return '';
    return ALIASES_MIME[base] ?? base;
}

/**
 * Detecta o MIME de áudio a partir da assinatura binária (magic bytes) quando reconhecível.
 * Nunca mascara WAV como MP3.
 * @param {Uint8Array | null | undefined} bytes
 * @returns {string | null}
 */
export function detectarMimePorAssinatura(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 4) return null;

    // RIFF....WAVE -> WAV
    if (
        bytes.byteLength >= 12 &&
        bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45
    ) {
        return 'audio/wav';
    }

    // fLaC -> FLAC
    if (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) {
        return 'audio/flac';
    }

    // OggS -> Ogg
    if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
        return 'audio/ogg';
    }

    // ID3 -> MP3
    if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
        return 'audio/mpeg';
    }

    // Frame sync MPEG (11 bits em 1 + versão MPEG != 01 + layer != 00) -> MP3
    if (
        bytes[0] === 0xff &&
        (bytes[1] & 0xe0) === 0xe0 &&
        (bytes[1] & 0x18) !== 0x08 &&
        (bytes[1] & 0x06) !== 0x00
    ) {
        return 'audio/mpeg';
    }

    // ISO BMFF (ftyp) -> MP4/M4A
    if (
        bytes.byteLength >= 12 &&
        bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
    ) {
        return 'audio/mp4';
    }

    // EBML -> WebM
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
        return 'audio/webm';
    }

    return null;
}

/**
 * Infere o MIME de áudio a partir da extensão do nome do arquivo.
 * @param {string | null | undefined} nome
 * @returns {string | null}
 */
export function detectarMimePorNome(nome) {
    if (typeof nome !== 'string' || !nome.trim()) return null;
    const limpo = nome.split(/[?#]/)[0];
    const ultimoPonto = limpo.lastIndexOf('.');
    if (ultimoPonto < 0 || ultimoPonto === limpo.length - 1) return null;
    const extensao = limpo.slice(ultimoPonto + 1).toLowerCase();
    return MIME_POR_EXTENSAO[extensao] ?? null;
}

/**
 * Resolve o MIME real de um áudio combinando assinatura binária, MIME declarado e nome.
 * Quando a assinatura binária é reconhecida (ex.: WAV), ela prevalece sobre declarações incorretas.
 * @param {{ mimeDeclarado?: string | null, nome?: string | null, bytes?: Uint8Array | null }} dados
 * @returns {string}
 */
export function normalizarMimeAudio({ mimeDeclarado = '', nome = '', bytes = null } = {}) {
    const porAssinatura = detectarMimePorAssinatura(bytes);
    if (porAssinatura) return porAssinatura;

    const declarado = limparMime(mimeDeclarado);
    if (declarado && declarado !== 'application/octet-stream') {
        return declarado;
    }

    const porNome = detectarMimePorNome(nome);
    if (porNome) return porNome;

    return declarado || 'application/octet-stream';
}

/**
 * Converte um ArrayBuffer de digest em string hexadecimal minúscula.
 * @param {ArrayBuffer} buffer
 * @returns {string}
 */
function bufferParaHex(buffer) {
    const bytes = new Uint8Array(buffer);
    let hex = '';
    for (let i = 0; i < bytes.length; i += 1) {
        hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
}

/**
 * Calcula o hash SHA-256 (hex lowercase) dos bytes fornecidos, respeitando `AbortSignal`.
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

    const bytes = dados instanceof Uint8Array
        ? new Uint8Array(dados.buffer, dados.byteOffset, dados.byteLength)
        : new Uint8Array(dados);

    // Cria cópia contígua de ArrayBuffer para compatibilidade estrita com BufferSource
    const copiaBuffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(copiaBuffer).set(bytes);

    const digest = await subtle.digest('SHA-256', copiaBuffer);
    verificarAbortoMidia(opcoes.signal);
    return bufferParaHex(digest);
}

/**
 * Cria uma fila sequencial (1 tarefa por vez) com suporte a cancelamento por `AbortSignal`.
 * Tarefas canceladas antes de iniciar são descartadas sem aguardar a fila.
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

        /** @type {Promise<T>} */
        const promessa = new Promise((resolve, reject) => {
            let iniciada = false;
            let finalizada = false;

            const aoAbortar = () => {
                if (finalizada || iniciada) return;
                finalizada = true;
                reject(new ErroMidiaStudio(CODIGOS_ERRO_MIDIA.ABORTADO, 'Leitura cancelada na fila.', signal?.reason));
            };

            if (signal) {
                signal.addEventListener('abort', aoAbortar, { once: true });
            }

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
                    if (signal) {
                        signal.removeEventListener('abort', aoAbortar);
                    }
                }
            });
        });

        return promessa;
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
 * Clona metadados de origem sem manter referências vivas.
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
 * Extrai cópia independente de bytes de um `Uint8Array`, `ArrayBuffer` ou `Blob`.
 * @param {EntradaRegistroMidia} entrada
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<Uint8Array>}
 */
async function lerBytesIndependentes(entrada, signal) {
    verificarAbortoMidia(signal);

    if (entrada.bytes instanceof Uint8Array) {
        return new Uint8Array(entrada.bytes);
    }
    if (entrada.bytes instanceof ArrayBuffer) {
        return new Uint8Array(entrada.bytes.slice(0));
    }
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

    throw new ErroMidiaStudio(
        CODIGOS_ERRO_MIDIA.ENTRADA_INVALIDA,
        'Entrada de mídia sem Blob nem bytes legíveis.'
    );
}

/**
 * Determina o tamanho conhecido da mídia ANTES de ler todos os bytes para a memória.
 * @param {EntradaRegistroMidia} entrada
 * @returns {number | null}
 */
function obterTamanhoConhecido(entrada) {
    if (entrada.bytes instanceof Uint8Array) return entrada.bytes.byteLength;
    if (entrada.bytes instanceof ArrayBuffer) return entrada.bytes.byteLength;
    if (entrada.blob && typeof entrada.blob.size === 'number' && Number.isFinite(entrada.blob.size)) {
        return entrada.blob.size;
    }
    if (typeof entrada.tamanhoBytes === 'number' && Number.isFinite(entrada.tamanhoBytes) && entrada.tamanhoBytes >= 0) {
        return entrada.tamanhoBytes;
    }
    return null;
}

/**
 * Registro serializável de mídia preparado para persistência no store `media` do repositório.
 * Nunca mantém referências vivas de UI ou transações abertas.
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

/**
 * Converte uma entrada disponível em memória para o formato persistível no repositório de mídias.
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
        metadadosDeclarados: entrada.metadadosDeclarados ? { ...entrada.metadadosDeclarados } : null,
        metadadosVerificados: entrada.metadadosVerificados ? { ...entrada.metadadosVerificados } : null,
        limitacao: entrada.limitacao ? { ...entrada.limitacao } : null,
        origem: clonarOrigem(entrada.origem),
    };
}

/**
 * Cria um registro de mídias em memória para o Studio.
 * - Identifica mídias disponíveis pelo SHA-256 dos bytes (nunca pelo nome ou metadados).
 * - Deduplica blobs em memória pelo hash (mesmo conteúdo compartilha o mesmo Blob).
 * - Lê e calcula hash em fila sequencial de um arquivo por vez.
 * - Aplica guarda de tamanho ANTES de ler todos os bytes; arquivos acima do limite ficam pendentes.
 *
 * @param {OpcoesRegistroMidias} [opcoes={}]
 */
export function criarRegistroMidias(opcoes = {}) {
    const limitePadrao =
        typeof opcoes.limiteBytesLeituraHash === 'number' &&
        Number.isFinite(opcoes.limiteBytesLeituraHash) &&
        opcoes.limiteBytesLeituraHash > 0
            ? Math.floor(opcoes.limiteBytesLeituraHash)
            : LIMITE_BYTES_LEITURA_HASH_PADRAO;

    const limiteTrabalhoPcm =
        typeof opcoes.limiteBytesTrabalhoPcm === 'number' &&
        Number.isFinite(opcoes.limiteBytesTrabalhoPcm) &&
        opcoes.limiteBytesTrabalhoPcm > 0
            ? Math.floor(opcoes.limiteBytesTrabalhoPcm)
            : LIMITE_BYTES_TRABALHO_PCM;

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
     * Registra uma mídia no registro em memória, aplicando guarda de tamanho, fila de leitura,
     * SHA-256 dos bytes e deduplicação por hash.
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

        const nome = typeof entrada.nome === 'string' && entrada.nome.trim()
            ? entrada.nome.trim()
            : 'midia-sem-nome';

        const limite =
            typeof opcoesRegistro.limiteBytesLeituraHash === 'number' &&
            Number.isFinite(opcoesRegistro.limiteBytesLeituraHash) &&
            opcoesRegistro.limiteBytesLeituraHash > 0
                ? Math.floor(opcoesRegistro.limiteBytesLeituraHash)
                : limitePadrao;

        const tamanhoConhecido = obterTamanhoConhecido(entrada);

        // Guarda de tamanho ANTES de ler todos os bytes para hash:
        // arquivo acima do limite fica pendente de preparação externa, sem inventar hash de metadados.
        if (tamanhoConhecido !== null && tamanhoConhecido > limite) {
            const mimeType = normalizarMimeAudio({
                mimeDeclarado: entrada.mimeType ?? entrada.blob?.type ?? '',
                nome,
                bytes: null,
            });

            /** @type {EntradaMidiaPendente} */
            const pendente = {
                id: gerarId('med-pend'),
                status: STATUS_MIDIA.PENDENTE,
                disponibilidade: DISPONIBILIDADE_FONTE.PENDENTE,
                hash: null,
                blob: null,
                tamanhoBytes: tamanhoConhecido,
                limiteBytesLeituraHash: limite,
                nome,
                mimeType,
                criadaEm: agora(),
                nomesConhecidos: [nome],
                preparacaoExternaNecessaria: true,
                motivoPendencia: MOTIVO_PENDENCIA_MIDIA.LIMITE_LEITURA_HASH_EXCEDIDO,
                metadadosDeclarados: null,
                metadadosVerificados: null,
                limitacao: {
                    codigo: MOTIVO_PENDENCIA_MIDIA.LIMITE_LEITURA_HASH_EXCEDIDO,
                    mensagem: `Arquivo de ${tamanhoConhecido} bytes excede o limite de ${limite} bytes para leitura e hash em memória.`,
                },
                origem: clonarOrigem(entrada.origem),
            };

            pendentes.set(pendente.id, pendente);
            return {
                entrada: { ...pendente, nomesConhecidos: [...pendente.nomesConhecidos] },
                deduplicada: false,
                nomeImportado: nome,
            };
        }

        return fila.enfileirar(async () => {
            verificarAbortoMidia(signal);

            const bytes = await lerBytesIndependentes(entrada, signal);
            verificarAbortoMidia(signal);

            // Revalida caso o tamanho real só tenha ficado conhecido após a leitura
            if (bytes.byteLength > limite) {
                const mimeType = normalizarMimeAudio({
                    mimeDeclarado: entrada.mimeType ?? entrada.blob?.type ?? '',
                    nome,
                    bytes,
                });

                /** @type {EntradaMidiaPendente} */
                const pendente = {
                    id: gerarId('med-pend'),
                    status: STATUS_MIDIA.PENDENTE,
                    disponibilidade: DISPONIBILIDADE_FONTE.PENDENTE,
                    hash: null,
                    blob: null,
                    tamanhoBytes: bytes.byteLength,
                    limiteBytesLeituraHash: limite,
                    nome,
                    mimeType,
                    criadaEm: agora(),
                    nomesConhecidos: [nome],
                    preparacaoExternaNecessaria: true,
                    motivoPendencia: MOTIVO_PENDENCIA_MIDIA.LIMITE_LEITURA_HASH_EXCEDIDO,
                    metadadosDeclarados: null,
                    metadadosVerificados: null,
                    limitacao: {
                        codigo: MOTIVO_PENDENCIA_MIDIA.LIMITE_LEITURA_HASH_EXCEDIDO,
                        mensagem: `Arquivo de ${bytes.byteLength} bytes excede o limite de ${limite} bytes para leitura e hash em memória.`,
                    },
                    origem: clonarOrigem(entrada.origem),
                };

                pendentes.set(pendente.id, pendente);
                return {
                    entrada: { ...pendente, nomesConhecidos: [...pendente.nomesConhecidos] },
                    deduplicada: false,
                    nomeImportado: nome,
                };
            }

            const hash = await calcularHash(bytes, { signal });
            verificarAbortoMidia(signal);

            const existente = porHash.get(hash);
            if (existente) {
                if (!existente.nomesConhecidos.includes(nome)) {
                    existente.nomesConhecidos.push(nome);
                }
                return {
                    entrada: { ...existente, nomesConhecidos: [...existente.nomesConhecidos] },
                    deduplicada: true,
                    nomeImportado: nome,
                };
            }

            const mimeType = normalizarMimeAudio({
                mimeDeclarado: entrada.mimeType ?? entrada.blob?.type ?? '',
                nome,
                bytes,
            });

            // Cria Blob independente a partir da cópia dos bytes
            const copiaBuffer = new ArrayBuffer(bytes.byteLength);
            new Uint8Array(copiaBuffer).set(bytes);
            const blobIndependente = new Blob([copiaBuffer], { type: mimeType });

            /** @type {EntradaMidiaDisponivel} */
            const novaEntrada = {
                id: gerarId('med'),
                status: STATUS_MIDIA.DISPONIVEL,
                disponibilidade: DISPONIBILIDADE_FONTE.DISPONIVEL,
                hash,
                blob: blobIndependente,
                tamanhoBytes: bytes.byteLength,
                nome,
                mimeType,
                criadaEm: agora(),
                nomesConhecidos: [nome],
                preparacaoExternaNecessaria: false,
                motivoPendencia: null,
                metadadosDeclarados: null,
                metadadosVerificados: null,
                limitacao: null,
                origem: clonarOrigem(entrada.origem),
            };

            porHash.set(hash, novaEntrada);
            return {
                entrada: { ...novaEntrada, nomesConhecidos: [...novaEntrada.nomesConhecidos] },
                deduplicada: false,
                nomeImportado: nome,
            };
        }, signal);
    }

    /**
     * Obtém uma entrada disponível pelo seu hash SHA-256.
     * @param {string} hash
     * @returns {EntradaMidiaDisponivel | null}
     */
    function obterPorHash(hash) {
        const item = porHash.get(hash);
        return item ? { ...item, nomesConhecidos: [...item.nomesConhecidos] } : null;
    }

    /**
     * Verifica se o hash já está registrado em memória.
     * @param {string} hash
     * @returns {boolean}
     */
    function possuiHash(hash) {
        return porHash.has(hash);
    }

    /**
     * Retorna o Blob compartilhado para o hash informado, se existir.
     * @param {string} hash
     * @returns {Blob | null}
     */
    function obterBlobPorHash(hash) {
        return porHash.get(hash)?.blob ?? null;
    }

    /**
     * Obtém uma entrada pendente pelo ID.
     * @param {string} id
     * @returns {EntradaMidiaPendente | null}
     */
    function obterPendente(id) {
        const item = pendentes.get(id);
        return item ? { ...item, nomesConhecidos: [...item.nomesConhecidos] } : null;
    }

    /**
     * Lista todas as mídias disponíveis em memória.
     * @returns {EntradaMidiaDisponivel[]}
     */
    function listarDisponiveis() {
        return [...porHash.values()].map((item) => ({
            ...item,
            nomesConhecidos: [...item.nomesConhecidos],
        }));
    }

    /**
     * Lista todas as mídias pendentes de preparação externa.
     * @returns {EntradaMidiaPendente[]}
     */
    function listarPendentes() {
        return [...pendentes.values()].map((item) => ({
            ...item,
            nomesConhecidos: [...item.nomesConhecidos],
        }));
    }

    /**
     * Quantidade de blobs únicos mantidos em memória.
     * @returns {number}
     */
    function contarBlobs() {
        return porHash.size;
    }

    /**
     * Atualiza metadados declarados, verificados ou limitação explícita de uma mídia disponível por hash.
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
        if (atualizacao.declarados !== undefined) {
            item.metadadosDeclarados = atualizacao.declarados ? { ...atualizacao.declarados } : null;
        }
        if (atualizacao.verificados !== undefined) {
            item.metadadosVerificados = atualizacao.verificados ? { ...atualizacao.verificados } : null;
        }
        if (atualizacao.limitacao !== undefined) {
            item.limitacao = atualizacao.limitacao ? { ...atualizacao.limitacao } : null;
        }
        return { ...item, nomesConhecidos: [...item.nomesConhecidos] };
    }

    /**
     * Obtém uma variante PCM derivada do cache LRU (promovendo-a no LRU).
     * @param {{ hash: string, sampleRate: number, versaoConversor?: string }} chave
     * @returns {VariantePcmDerivada | null}
     */
    function obterDerivadoPcm({ hash, sampleRate, versaoConversor = VERSAO_CONVERSOR_PCM }) {
        const chave = criarChaveDerivadoPcm({ hash, sampleRate, versaoConversor });
        return cachePcm.obter(chave);
    }

    /**
     * Armazena uma variante PCM derivada no cache LRU respeitando orçamento e pins ativos.
     * @param {{
     *   variante: VariantePcmDerivada,
     *   donoPin?: string | null,
     * }} dados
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
     * Pina uma variante PCM derivada para um dono (ex.: transporte ou render).
     * @param {{ hash: string, sampleRate: number, versaoConversor?: string }} chave
     * @param {string} donoId
     * @returns {boolean}
     */
    function pinarDerivadoPcm({ hash, sampleRate, versaoConversor = VERSAO_CONVERSOR_PCM }, donoId) {
        return cachePcm.pinar(criarChaveDerivadoPcm({ hash, sampleRate, versaoConversor }), donoId);
    }

    /**
     * Remove o pin de um dono sobre uma variante PCM derivada.
     * @param {{ hash: string, sampleRate: number, versaoConversor?: string }} chave
     * @param {string} donoId
     * @returns {boolean}
     */
    function despinarDerivadoPcm({ hash, sampleRate, versaoConversor = VERSAO_CONVERSOR_PCM }, donoId) {
        return cachePcm.despinar(criarChaveDerivadoPcm({ hash, sampleRate, versaoConversor }), donoId);
    }

    /**
     * Remove variantes PCM derivadas associadas a um hash.
     * @param {string} hash
     * @param {{ forcar?: boolean }} [opcoesRemocao={}]
     * @returns {number}
     */
    function removerDerivadosPorHash(hash, opcoesRemocao = {}) {
        return cachePcm.removerPorHash(hash, opcoesRemocao);
    }

    /**
     * Retorna resumo de ocupação e pins do cache PCM derivado.
     */
    function obterResumoCachePcm() {
        return cachePcm.obterResumo();
    }

    /**
     * Remove uma mídia disponível pelo hash (e seus derivados não-pinados).
     * @param {string} hash
     * @returns {boolean}
     */
    function removerPorHash(hash) {
        cachePcm.removerPorHash(hash);
        return porHash.delete(hash);
    }

    /**
     * Remove uma mídia pendente pelo ID.
     * @param {string} id
     * @returns {boolean}
     */
    function removerPendente(id) {
        return pendentes.delete(id);
    }

    /**
     * Limpa todas as entradas e derivados PCM em memória do registro.
     */
    function limpar() {
        porHash.clear();
        pendentes.clear();
        cachePcm.limpar();
    }

    /**
     * Prepara, sem abrir transações de banco, as entradas de mídia disponíveis em memória
     * correspondentes aos hashes solicitados (ou todas, se `hashes` for omitido).
     * @param {Iterable<string> | null} [hashes=null]
     * @returns {{ entradas: EntradaMidiaPersistida[], ausentes: string[] }}
     */
    function prepararBlobsParaPersistencia(hashes = null) {
        /** @type {EntradaMidiaPersistida[]} */
        const entradas = [];
        /** @type {string[]} */
        const ausentes = [];

        if (hashes == null) {
            for (const item of porHash.values()) {
                entradas.push(criarEntradaMidiaPersistida(item));
            }
            return { entradas, ausentes };
        }

        /** @type {Set<string>} */
        const vistos = new Set();
        for (const hash of hashes) {
            if (typeof hash !== 'string' || !hash.trim() || vistos.has(hash)) continue;
            vistos.add(hash);
            const item = porHash.get(hash);
            if (!item) {
                ausentes.push(hash);
                continue;
            }
            entradas.push(criarEntradaMidiaPersistida(item));
        }

        return { entradas, ausentes };
    }

    /**
     * Hidrata no registro em memória uma entrada de mídia carregada do repositório persistente.
     * Mantém deduplicação por hash e mescla nomes conhecidos sem re-hashear nem alterar o original.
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

        const hash = registroPersistido.hash;
        const nome = typeof registroPersistido.nome === 'string' && registroPersistido.nome.trim()
            ? registroPersistido.nome.trim()
            : 'midia-sem-nome';
        const nomesRecebidos = Array.isArray(registroPersistido.nomesConhecidos) && registroPersistido.nomesConhecidos.length > 0
            ? registroPersistido.nomesConhecidos.filter((n) => typeof n === 'string' && n.trim().length > 0)
            : [nome];

        const existente = porHash.get(hash);
        if (existente) {
            for (const candidato of nomesRecebidos) {
                if (!existente.nomesConhecidos.includes(candidato)) {
                    existente.nomesConhecidos.push(candidato);
                }
            }
            return { ...existente, nomesConhecidos: [...existente.nomesConhecidos] };
        }

        const tamanhoBytes =
            typeof registroPersistido.tamanhoBytes === 'number' && Number.isFinite(registroPersistido.tamanhoBytes)
                ? registroPersistido.tamanhoBytes
                : (typeof registroPersistido.blob.size === 'number' ? registroPersistido.blob.size : 0);

        const mimeType = normalizarMimeAudio({
            mimeDeclarado: registroPersistido.mimeType ?? registroPersistido.blob.type ?? '',
            nome,
            bytes: null,
        });

        /** @type {EntradaMidiaDisponivel} */
        const hidratada = {
            id: gerarId('med'),
            status: STATUS_MIDIA.DISPONIVEL,
            disponibilidade: DISPONIBILIDADE_FONTE.DISPONIVEL,
            hash,
            blob: registroPersistido.blob,
            tamanhoBytes,
            nome,
            mimeType,
            criadaEm: typeof registroPersistido.criadaEm === 'string' && registroPersistido.criadaEm.trim()
                ? registroPersistido.criadaEm
                : agora(),
            nomesConhecidos: nomesRecebidos.length > 0 ? [...new Set(nomesRecebidos)] : [nome],
            preparacaoExternaNecessaria: false,
            motivoPendencia: null,
            metadadosDeclarados: registroPersistido.metadadosDeclarados ? { ...registroPersistido.metadadosDeclarados } : null,
            metadadosVerificados: registroPersistido.metadadosVerificados ? { ...registroPersistido.metadadosVerificados } : null,
            limitacao: registroPersistido.limitacao ? { ...registroPersistido.limitacao } : null,
            origem: clonarOrigem(registroPersistido.origem),
        };

        porHash.set(hash, hidratada);
        return { ...hidratada, nomesConhecidos: [...hidratada.nomesConhecidos] };
    }

    /**
     * Sincroniza blobs disponíveis em memória com um repositório persistente ANTES de transações
     * de revisão, sem manter transações abertas durante leitura ou hashing.
     * @param {{
     *   obterMidia: (hash: string) => Promise<unknown | null>,
     *   salvarMidia: (entrada: EntradaMidiaPersistida, opcoes?: { signal?: AbortSignal }) => Promise<unknown>,
     * }} repositorio
     * @param {{ hashes?: Iterable<string> | null, signal?: AbortSignal }} [opcoesSinc={}]
     * @returns {Promise<{ preparados: string[], jaPersistidos: string[], ausentes: string[] }>}
     */
    async function sincronizarComRepositorio(repositorio, opcoesSinc = {}) {
        const signal = opcoesSinc.signal;
        verificarAbortoMidia(signal);

        const { entradas, ausentes } = prepararBlobsParaPersistencia(opcoesSinc.hashes ?? null);
        /** @type {string[]} */
        const preparados = [];
        /** @type {string[]} */
        const jaPersistidos = [];

        for (const entrada of entradas) {
            verificarAbortoMidia(signal);
            const existente = await repositorio.obterMidia(entrada.hash);
            verificarAbortoMidia(signal);
            if (existente) {
                jaPersistidos.push(entrada.hash);
                continue;
            }
            await repositorio.salvarMidia(entrada, { signal });
            preparados.push(entrada.hash);
        }

        return { preparados, jaPersistidos, ausentes };
    }

    /**
     * Retorna o limite padrão configurado de leitura para hash.
     * @returns {number}
     */
    function obterLimiteBytesLeituraHash() {
        return limitePadrao;
    }

    /**
     * Retorna o limite padrão configurado de memória de trabalho PCM.
     * @returns {number}
     */
    function obterLimiteBytesTrabalhoPcm() {
        return limiteTrabalhoPcm;
    }

    return Object.freeze({
        registrarMidia,
        obterPorHash,
        possuiHash,
        obterBlobPorHash,
        obterPendente,
        listarDisponiveis,
        listarPendentes,
        contarBlobs,
        atualizarMetadadosPorHash,
        obterDerivadoPcm,
        armazenarDerivadoPcm,
        pinarDerivadoPcm,
        despinarDerivadoPcm,
        removerDerivadosPorHash,
        obterResumoCachePcm,
        removerPorHash,
        removerPendente,
        limpar,
        prepararBlobsParaPersistencia,
        hidratarMidiaPersistida,
        sincronizarComRepositorio,
        obterLimiteBytesLeituraHash,
        obterLimiteBytesTrabalhoPcm,
    });
}

/**
 * Religa bytes candidatos a uma mídia ausente validando estritamente o hash SHA-256 dos bytes.
 * Nunca aceita correspondência apenas pelo nome do arquivo:
 * - Mesmo nome + bytes diferentes => rejeitado com `HASH_INCOMPATIVEL` sem gravar nem sobrescrever.
 * - Nome diferente + mesmos bytes => aceito, hidratado em `registroMidias` e persistido em `repositorio` (se fornecido).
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
    if (!hashEsperado) {
        return {
            ok: false,
            codigo: CODIGOS_RELIGACAO.ENTRADA_INVALIDA,
            hashEsperado: '',
            hashCalculado: null,
            nomeCandidato: opcoes?.nome ?? '',
            mensagem: 'hashEsperado inválido para religação de mídia.',
        };
    }

    const origem = opcoes.arquivoOuBytes;
    /** @type {EntradaRegistroMidia} */
    let entradaNormalizada;
    if (origem instanceof Uint8Array || origem instanceof ArrayBuffer) {
        entradaNormalizada = {
            nome: opcoes.nome || 'midia-religada',
            mimeType: opcoes.mimeType,
            bytes: origem,
        };
    } else if (typeof Blob !== 'undefined' && origem instanceof Blob) {
        const nomeArquivo = typeof (/** @type {any} */ (origem)).name === 'string'
            ? /** @type {any} */ (origem).name
            : (opcoes.nome || 'midia-religada');
        entradaNormalizada = {
            nome: nomeArquivo,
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
        return {
            ok: false,
            codigo: CODIGOS_RELIGACAO.ENTRADA_INVALIDA,
            hashEsperado,
            hashCalculado: null,
            nomeCandidato: opcoes.nome ?? '',
            mensagem: 'Candidato de religação sem Blob nem bytes legíveis.',
        };
    }

    const nomeCandidato = entradaNormalizada.nome || 'midia-religada';
    const limite =
        typeof opcoes.limiteBytesLeituraHash === 'number' &&
        Number.isFinite(opcoes.limiteBytesLeituraHash) &&
        opcoes.limiteBytesLeituraHash > 0
            ? Math.floor(opcoes.limiteBytesLeituraHash)
            : (opcoes.registroMidias?.obterLimiteBytesLeituraHash?.() ?? LIMITE_BYTES_LEITURA_HASH_PADRAO);

    const tamanhoConhecido = obterTamanhoConhecido(entradaNormalizada);
    if (tamanhoConhecido !== null && tamanhoConhecido > limite) {
        return {
            ok: false,
            codigo: CODIGOS_RELIGACAO.LIMITE_LEITURA_HASH_EXCEDIDO,
            hashEsperado,
            hashCalculado: null,
            nomeCandidato,
            mensagem: `Arquivo "${nomeCandidato}" (${tamanhoConhecido} bytes) excede o limite de ${limite} bytes para verificação de hash.`,
        };
    }

    const bytes = await lerBytesIndependentes(entradaNormalizada, signal);
    verificarAbortoMidia(signal);

    if (bytes.byteLength > limite) {
        return {
            ok: false,
            codigo: CODIGOS_RELIGACAO.LIMITE_LEITURA_HASH_EXCEDIDO,
            hashEsperado,
            hashCalculado: null,
            nomeCandidato,
            mensagem: `Arquivo "${nomeCandidato}" (${bytes.byteLength} bytes) excede o limite de ${limite} bytes para verificação de hash.`,
        };
    }

    const calcularHash = typeof opcoes.calcularHash === 'function' ? opcoes.calcularHash : calcularSha256Bytes;
    const hashCalculado = (await calcularHash(bytes, { signal })).trim().toLowerCase();
    verificarAbortoMidia(signal);

    if (hashCalculado !== hashEsperado) {
        return {
            ok: false,
            codigo: CODIGOS_RELIGACAO.HASH_INCOMPATIVEL,
            hashEsperado,
            hashCalculado,
            nomeCandidato,
            mensagem: `O arquivo "${nomeCandidato}" tem conteúdo diferente do esperado (hash ${hashCalculado.slice(0, 12)} ≠ ${hashEsperado.slice(0, 12)}).`,
        };
    }

    const mimeType = normalizarMimeAudio({
        mimeDeclarado: entradaNormalizada.mimeType ?? entradaNormalizada.blob?.type ?? '',
        nome: nomeCandidato,
        bytes,
    });
    const copiaBuffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(copiaBuffer).set(bytes);
    const blobIndependente = new Blob([copiaBuffer], { type: mimeType });

    /** @type {EntradaMidiaPersistida} */
    const persistivel = {
        hash: hashCalculado,
        blob: blobIndependente,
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
    if (opcoes.repositorio && typeof opcoes.repositorio.salvarMidia === 'function') {
        await opcoes.repositorio.salvarMidia(persistivel, { signal });
        persistidaNoRepositorio = true;
    }

    /** @type {EntradaMidiaDisponivel} */
    let entrada;
    if (opcoes.registroMidias && typeof opcoes.registroMidias.hidratarMidiaPersistida === 'function') {
        entrada = opcoes.registroMidias.hidratarMidiaPersistida(persistivel);
    } else {
        entrada = {
            id: gerarIdMidiaPadrao('med'),
            status: STATUS_MIDIA.DISPONIVEL,
            disponibilidade: DISPONIBILIDADE_FONTE.DISPONIVEL,
            hash: persistivel.hash,
            blob: persistivel.blob,
            tamanhoBytes: persistivel.tamanhoBytes,
            nome: persistivel.nome,
            mimeType: persistivel.mimeType,
            criadaEm: persistivel.criadaEm,
            nomesConhecidos: [...persistivel.nomesConhecidos],
            preparacaoExternaNecessaria: false,
            motivoPendencia: null,
            metadadosDeclarados: null,
            metadadosVerificados: null,
            limitacao: null,
            origem: persistivel.origem,
        };
    }

    return {
        ok: true,
        hash: hashCalculado,
        entrada,
        persistidaNoRepositorio,
    };
}
