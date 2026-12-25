// @ts-check
// Cliente comum do processador opcional de instrumentos (IN05a).
// Fornece adaptador HTTP loopback autenticado, backend mock determinístico e cliente indisponível.
// Sem vazamento de detalhes de transporte para o domínio e sem montar ArrayBuffer único para mídia grande.

import { sha256Hex } from './derivados.mjs';

export const VERSAO_PROTOCOLO_PROCESSADOR = 1;
export const HEADER_PROTOCOLO = 'X-Jukebox-Protocol';

export const OPERACOES_PERMITIDAS = Object.freeze(['separacao', 'transcricao', 'ecoa-teste']);
export const ESTADOS_JOB = Object.freeze([
    'queued',
    'running',
    'cancelling',
    'cancelled',
    'failed',
    'completed',
]);

export const LIMITE_BYTES_PADRAO = 256 * 1024 * 1024; // 256 MiB
export const LIMITE_DURACAO_SEG_PADRAO = 30 * 60; // 30 min
export const TAMANHO_CHUNK_PADRAO = 1024 * 1024; // 1 MiB

export const CODIGOS_PROCESSADOR = Object.freeze({
    HOST_REMOTO_RECUSADO: 'HOST_REMOTO_RECUSADO',
    URL_INVALIDA: 'URL_INVALIDA',
    TOKEN_INVALIDO: 'TOKEN_INVALIDO',
    OPERACAO_NAO_PERMITIDA: 'OPERACAO_NAO_PERMITIDA',
    CAMPO_PROIBIDO_NO_PEDIDO: 'CAMPO_PROIBIDO_NO_PEDIDO',
    CAMINHO_PROIBIDO_NO_PEDIDO: 'CAMINHO_PROIBIDO_NO_PEDIDO',
    PEDIDO_INVALIDO: 'PEDIDO_INVALIDO',
    HASH_INVALIDO: 'HASH_INVALIDO',
    HASH_DIVERGENTE: 'HASH_DIVERGENTE',
    LIMITE_BYTES_EXCEDIDO: 'LIMITE_BYTES_EXCEDIDO',
    MIDIA_NAO_ENCONTRADA: 'MIDIA_NAO_ENCONTRADA',
    JOB_NAO_ENCONTRADO: 'JOB_NAO_ENCONTRADO',
    JOB_NAO_CONCLUIDO: 'JOB_NAO_CONCLUIDO',
    PROCESSADOR_INDISPONIVEL: 'PROCESSADOR_INDISPONIVEL',
    CANCELADO: 'CANCELADO',
    ERRO_HTTP: 'ERRO_HTTP',
    ERRO_PROTOCOLO: 'ERRO_PROTOCOLO',
});

const REGEX_SHA256 = /^[0-9a-f]{64}$/;
const REGEX_ID_OPACO = /^[A-Za-z0-9._:-]{1,128}$/;
const CHAVES_PROIBIDAS_PEDIDO = new Set([
    'cmd',
    'command',
    'comando',
    'shell',
    'sh',
    'bash',
    'args',
    'argv',
    'exec',
    'spawn',
    'path',
    'filepath',
    'file_path',
    'dir',
    'directory',
    'cwd',
    'caminho',
    'arquivo',
    'url',
    'uri',
    'env',
]);

/**
 * @typedef {Object} ModeloCapacidade
 * @property {string} id
 * @property {string} version
 * @property {string} operation
 * @property {string} sha256
 * @property {string[]} [targets]
 * @property {boolean} [experimental]
 */

/**
 * @typedef {Object} CapacidadesProcessador
 * @property {boolean} available
 * @property {string} [reason]
 * @property {boolean} [manualFallbackAvailable]
 * @property {number} protocolVersion
 * @property {string[]} operations
 * @property {string[]} targets
 * @property {string[]} formats
 * @property {{ maxBytes: number, maxDurationSec: number, chunkBytes: number }} limits
 * @property {{ cpu: boolean, gpu: boolean }} hardware
 * @property {ModeloCapacidade[]} models
 */

/**
 * @typedef {Object} RegistroMidiaResultado
 * @property {string} mediaId
 * @property {string} hash
 * @property {number} bytes
 * @property {boolean} reused
 */

/**
 * @typedef {Object} PedidoJob
 * @property {string} mediaId
 * @property {'separacao' | 'transcricao' | 'ecoa-teste'} operation
 * @property {number} sampleRate
 * @property {{ startFrame: number, endFrame: number }} interval
 * @property {string} tool
 * @property {string} model
 * @property {string} version
 * @property {Record<string, unknown>} [parameters]
 * @property {string} [idempotencyKey]
 * @property {string} [attemptToken]
 */

/**
 * @typedef {Object} ErroEstruturado
 * @property {string} codigo
 * @property {string} mensagem
 * @property {Record<string, unknown>} [detalhes]
 */

/**
 * @typedef {Object} EstadoJob
 * @property {string} jobId
 * @property {'queued' | 'running' | 'cancelling' | 'cancelled' | 'failed' | 'completed'} status
 * @property {number} progress
 * @property {ErroEstruturado | null} error
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * @typedef {Object} SaidaJob
 * @property {string} id
 * @property {string} kind
 * @property {string} format
 * @property {string} sha256
 * @property {number} bytes
 * @property {number} [sampleRate]
 * @property {number} [channels]
 * @property {number} [frames]
 */

/**
 * @typedef {Object} ResultadoJob
 * @property {string} jobId
 * @property {string} mediaId
 * @property {string} operation
 * @property {string} tool
 * @property {string} model
 * @property {string} version
 * @property {number} protocolVersion
 * @property {SaidaJob[]} outputs
 * @property {Record<string, unknown>} metadata
 */

/**
 * @typedef {Object} ClienteProcessador
 * @property {(signal?: AbortSignal) => Promise<CapacidadesProcessador>} capacidades
 * @property {(blob: Blob, hash: string, signal?: AbortSignal) => Promise<RegistroMidiaResultado>} registrarMidia
 * @property {(request: PedidoJob, signal?: AbortSignal) => Promise<{ jobId: string, status: EstadoJob['status'] }>} iniciarJob
 * @property {(jobId: string, signal?: AbortSignal) => Promise<EstadoJob>} estado
 * @property {(jobId: string, signal?: AbortSignal) => Promise<EstadoJob>} cancelar
 * @property {(jobId: string, signal?: AbortSignal) => Promise<ResultadoJob>} obterResultado
 */

export class ErroProcessador extends Error {
    /**
     * @param {string} codigo
     * @param {string} mensagem
     * @param {{ statusHttp?: number, detalhes?: Record<string, unknown> }} [opcoes]
     */
    constructor(codigo, mensagem, opcoes = {}) {
        super(mensagem);
        this.name = 'ErroProcessador';
        this.codigo = codigo;
        this.statusHttp = opcoes.statusHttp;
        this.detalhes = opcoes.detalhes;
    }
}

// ---------------------------------------------------------------------------
// SHA-256 incremental em JS puro (memória O(1) para streaming de Blobs grandes)
// ---------------------------------------------------------------------------

const K_SHA256 = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Cria um hasher SHA-256 incremental que processa chunks sem alocar buffer proporcional ao arquivo.
 */
export function criarSha256Incremental() {
    const h = new Uint32Array([
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]);
    const w = new Uint32Array(64);
    const bloco = new Uint8Array(64);
    const vistaBloco = new DataView(bloco.buffer);
    let preenchido = 0;
    let totalBytes = 0;
    let finalizado = false;

    const comprimir = () => {
        for (let i = 0; i < 16; i++) w[i] = vistaBloco.getUint32(i * 4, false);
        for (let i = 16; i < 64; i++) {
            const x = w[i - 15];
            const y = w[i - 2];
            const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
            const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let [a, b, c, d, e, f, g, hh] = h;
        for (let i = 0; i < 64; i++) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
            const ch = (e & f) ^ (~e & g);
            const t1 = (hh + S1 + ch + K_SHA256[i] + w[i]) >>> 0;
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const t2 = (S0 + maj) >>> 0;
            hh = g; g = f; f = e; e = (d + t1) >>> 0;
            d = c; c = b; b = a; a = (t1 + t2) >>> 0;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d;
        h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
    };

    return {
        /** @param {Uint8Array} chunk */
        update(chunk) {
            if (finalizado) throw new Error('Hasher SHA-256 já finalizado.');
            totalBytes += chunk.length;
            let pos = 0;
            while (pos < chunk.length) {
                const falta = 64 - preenchido;
                const copiar = Math.min(falta, chunk.length - pos);
                bloco.set(chunk.subarray(pos, pos + copiar), preenchido);
                preenchido += copiar;
                pos += copiar;
                if (preenchido === 64) {
                    comprimir();
                    preenchido = 0;
                }
            }
        },
        digestHex() {
            if (finalizado) {
                return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
            }
            finalizado = true;
            bloco[preenchido++] = 0x80;
            if (preenchido > 56) {
                bloco.fill(0, preenchido, 64);
                comprimir();
                preenchido = 0;
            }
            bloco.fill(0, preenchido, 56);
            vistaBloco.setUint32(56, Math.floor(totalBytes / 0x20000000), false);
            vistaBloco.setUint32(60, (totalBytes << 3) >>> 0, false);
            comprimir();
            return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
        },
    };
}

// ---------------------------------------------------------------------------
// Validações de transporte e payload
// ---------------------------------------------------------------------------

/**
 * Verifica se a URL aponta estritamente para host loopback HTTP local.
 * Recusa qualquer host remoto, protocolo diferente de http ou credenciais embutidas na URL.
 * @param {string} baseUrl
 * @returns {{ ok: boolean, url: URL | null, codigo?: string, mensagem?: string }}
 */
export function validarUrlLoopback(baseUrl) {
    if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
        return { ok: false, url: null, codigo: CODIGOS_PROCESSADOR.URL_INVALIDA, mensagem: 'URL base ausente.' };
    }
    let parsed;
    try {
        parsed = new URL(baseUrl);
    } catch {
        return { ok: false, url: null, codigo: CODIGOS_PROCESSADOR.URL_INVALIDA, mensagem: 'URL base inválida.' };
    }
    if (parsed.protocol !== 'http:') {
        return {
            ok: false,
            url: null,
            codigo: CODIGOS_PROCESSADOR.HOST_REMOTO_RECUSADO,
            mensagem: `Protocolo recusado (${parsed.protocol}); apenas http:// em loopback é permitido.`,
        };
    }
    if (parsed.username || parsed.password) {
        return {
            ok: false,
            url: null,
            codigo: CODIGOS_PROCESSADOR.URL_INVALIDA,
            mensagem: 'Credenciais na URL não são permitidas; use cabeçalho Bearer.',
        };
    }
    const host = parsed.hostname.toLowerCase();
    const ehLoopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
    if (!ehLoopback) {
        return {
            ok: false,
            url: null,
            codigo: CODIGOS_PROCESSADOR.HOST_REMOTO_RECUSADO,
            mensagem: `Host remoto recusado (${parsed.hostname}); nenhum áudio pode sair de loopback local.`,
        };
    }
    return { ok: true, url: parsed };
}

/**
 * @param {string} texto
 * @returns {boolean}
 */
function pareceCaminhoOuShell(texto) {
    if (texto.startsWith('/') || texto.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(texto)) return true;
    if (texto.includes('..') || texto.includes('file://')) return true;
    if (/[;&|`$<>]/.test(texto)) return true;
    return false;
}

/**
 * Inspeciona recursivamente um objeto de pedido/parâmetros procurando chaves proibidas ou caminhos.
 * @param {unknown} valor
 * @param {string} trilha
 * @param {number} profundidade
 */
function inspecionarValorPedido(valor, trilha, profundidade) {
    if (profundidade > 6) {
        throw new ErroProcessador(
            CODIGOS_PROCESSADOR.PEDIDO_INVALIDO,
            `Profundidade excessiva no pedido em ${trilha}.`
        );
    }
    if (valor === null || typeof valor === 'number' || typeof valor === 'boolean') return;
    if (typeof valor === 'string') {
        if (pareceCaminhoOuShell(valor)) {
            throw new ErroProcessador(
                CODIGOS_PROCESSADOR.CAMINHO_PROIBIDO_NO_PEDIDO,
                `Valor suspeito de caminho ou comando de shell rejeitado em ${trilha}.`,
                { detalhes: { campo: trilha } }
            );
        }
        return;
    }
    if (Array.isArray(valor)) {
        for (let i = 0; i < valor.length; i++) {
            inspecionarValorPedido(valor[i], `${trilha}[${i}]`, profundidade + 1);
        }
        return;
    }
    if (typeof valor === 'object') {
        const reg = /** @type {Record<string, unknown>} */ (valor);
        for (const chave of Object.keys(reg)) {
            if (CHAVES_PROIBIDAS_PEDIDO.has(chave.toLowerCase())) {
                throw new ErroProcessador(
                    CODIGOS_PROCESSADOR.CAMPO_PROIBIDO_NO_PEDIDO,
                    `Campo proibido de comando/caminho no pedido: ${trilha}.${chave}.`,
                    { detalhes: { campo: `${trilha}.${chave}` } }
                );
            }
            inspecionarValorPedido(reg[chave], `${trilha}.${chave}`, profundidade + 1);
        }
        return;
    }
    throw new ErroProcessador(
        CODIGOS_PROCESSADOR.PEDIDO_INVALIDO,
        `Tipo de dado não permitido em ${trilha}.`
    );
}

/**
 * Valida pedido de job conforme contrato IN05a: apenas IDs opacos, operação da allowlist,
 * intervalo na taxa declarada, ferramenta/modelo/versão e parâmetros permitidos.
 * @param {unknown} request
 * @returns {PedidoJob}
 */
export function validarPedidoJob(request) {
    if (typeof request !== 'object' || request === null || Array.isArray(request)) {
        throw new ErroProcessador(CODIGOS_PROCESSADOR.PEDIDO_INVALIDO, 'Pedido de job deve ser um objeto.');
    }

    inspecionarValorPedido(request, 'request', 0);

    const req = /** @type {Record<string, any>} */ (request);

    if (typeof req.mediaId !== 'string' || !REGEX_ID_OPACO.test(req.mediaId)) {
        throw new ErroProcessador(CODIGOS_PROCESSADOR.PEDIDO_INVALIDO, 'mediaId deve ser um ID opaco válido.');
    }
    if (typeof req.operation !== 'string' || !OPERACOES_PERMITIDAS.includes(req.operation)) {
        throw new ErroProcessador(
            CODIGOS_PROCESSADOR.OPERACAO_NAO_PERMITIDA,
            `Operação não permitida: ${String(req.operation)}.`,
            { detalhes: { permitidas: [...OPERACOES_PERMITIDAS] } }
        );
    }
    if (!Number.isSafeInteger(req.sampleRate) || req.sampleRate < 8000 || req.sampleRate > 384000) {
        throw new ErroProcessador(CODIGOS_PROCESSADOR.PEDIDO_INVALIDO, 'sampleRate inválido.');
    }
    if (
        typeof req.interval !== 'object' ||
        req.interval === null ||
        !Number.isSafeInteger(req.interval.startFrame) ||
        !Number.isSafeInteger(req.interval.endFrame) ||
        req.interval.startFrame < 0 ||
        req.interval.endFrame <= req.interval.startFrame
    ) {
        throw new ErroProcessador(
            CODIGOS_PROCESSADOR.PEDIDO_INVALIDO,
            'interval deve conter startFrame >= 0 e endFrame > startFrame.'
        );
    }
    for (const campo of ['tool', 'model', 'version']) {
        if (typeof req[campo] !== 'string' || !REGEX_ID_OPACO.test(req[campo])) {
            throw new ErroProcessador(
                CODIGOS_PROCESSADOR.PEDIDO_INVALIDO,
                `Campo ${campo} deve ser identificador simples sem caminhos.`
            );
        }
    }
    if (req.parameters !== undefined) {
        if (typeof req.parameters !== 'object' || req.parameters === null || Array.isArray(req.parameters)) {
            throw new ErroProcessador(CODIGOS_PROCESSADOR.PEDIDO_INVALIDO, 'parameters deve ser um objeto simples.');
        }
    }

    /** @type {PedidoJob} */
    const validado = {
        mediaId: req.mediaId,
        operation: /** @type {PedidoJob['operation']} */ (req.operation),
        sampleRate: req.sampleRate,
        interval: {
            startFrame: req.interval.startFrame,
            endFrame: req.interval.endFrame,
        },
        tool: req.tool,
        model: req.model,
        version: req.version,
        parameters: req.parameters ? { ...req.parameters } : {},
    };
    if (typeof req.idempotencyKey === 'string' && REGEX_ID_OPACO.test(req.idempotencyKey)) {
        validado.idempotencyKey = req.idempotencyKey;
    }
    if (typeof req.attemptToken === 'string' && REGEX_ID_OPACO.test(req.attemptToken)) {
        validado.attemptToken = req.attemptToken;
    }
    return validado;
}

/**
 * @param {AbortSignal | undefined} signal
 */
function verificarAbortado(signal) {
    if (signal?.aborted) {
        throw new ErroProcessador(CODIGOS_PROCESSADOR.CANCELADO, 'Operação cancelada via AbortSignal.');
    }
}

/**
 * @param {string} hash
 */
function validarHashObrigatorio(hash) {
    if (typeof hash !== 'string' || !REGEX_SHA256.test(hash)) {
        throw new ErroProcessador(
            CODIGOS_PROCESSADOR.HASH_INVALIDO,
            'Hash SHA-256 inválido (esperados 64 caracteres hexadecimais minúsculos).'
        );
    }
}

// ---------------------------------------------------------------------------
// Fábrica 1: Cliente indisponível (sem processador instalado)
// ---------------------------------------------------------------------------

/**
 * Representa ambiente sem processador instalado; capacidades reportam `available: false`
 * sem quebrar o fluxo manual (importação de stems/MIDI, piano roll e síntese básica).
 * @param {string} [motivo]
 * @returns {ClienteProcessador}
 */
export function criarClienteIndisponivel(motivo = 'Processador opcional não instalado neste ambiente.') {
    const recusar = () => Promise.reject(new ErroProcessador(CODIGOS_PROCESSADOR.PROCESSADOR_INDISPONIVEL, motivo));
    return {
        async capacidades(signal) {
            verificarAbortado(signal);
            return {
                available: false,
                reason: motivo,
                manualFallbackAvailable: true,
                protocolVersion: VERSAO_PROTOCOLO_PROCESSADOR,
                operations: [],
                targets: [],
                formats: [],
                limits: {
                    maxBytes: 0,
                    maxDurationSec: 0,
                    chunkBytes: TAMANHO_CHUNK_PADRAO,
                },
                hardware: { cpu: false, gpu: false },
                models: [],
            };
        },
        registrarMidia: recusar,
        iniciarJob: recusar,
        estado: recusar,
        cancelar: recusar,
        obterResultado: recusar,
    };
}

// ---------------------------------------------------------------------------
// Fábrica 2: Cliente Mock determinístico em memória (IN05a)
// ---------------------------------------------------------------------------

/**
 * Backend fictício determinístico em memória para testar o contrato sem instalar modelo.
 * Lê Blobs em chunks via `blob.slice()` sem materializar o arquivo completo em um único buffer.
 * @param {{
 *   protocolVersion?: number,
 *   operations?: string[],
 *   targets?: string[],
 *   formats?: string[],
 *   limits?: { maxBytes?: number, maxDurationSec?: number, chunkBytes?: number },
 *   hardware?: { cpu?: boolean, gpu?: boolean },
 *   models?: ModeloCapacidade[],
 *   atrasoMs?: number,
 *   falharOperacao?: { codigo: string, mensagem: string } | null,
 * }} [opcoes]
 * @returns {ClienteProcessador & { estatisticas: () => { midiasRegistradas: number, totalChunksLidos: number, maiorChunkBytes: number } }}
 */
export function criarClienteProcessadorMock(opcoes = {}) {
    const chunkBytes = opcoes.limits?.chunkBytes ?? TAMANHO_CHUNK_PADRAO;
    const maxBytes = opcoes.limits?.maxBytes ?? LIMITE_BYTES_PADRAO;
    const maxDurationSec = opcoes.limits?.maxDurationSec ?? LIMITE_DURACAO_SEG_PADRAO;
    const atrasoMs = opcoes.atrasoMs ?? 0;
    const protocolVersion = opcoes.protocolVersion ?? VERSAO_PROTOCOLO_PROCESSADOR;
    const models = opcoes.models ?? [
        {
            id: 'mock-ecoa',
            version: '0.1.0',
            operation: 'ecoa-teste',
            sha256: sha256Hex('mock-ecoa:0.1.0'),
            targets: ['teste'],
            experimental: true,
        },
    ];

    /** @type {Map<string, { mediaId: string, hash: string, bytes: number }>} */
    const midiasPorHash = new Map();
    /** @type {Map<string, { mediaId: string, hash: string, bytes: number }>} */
    const midiasPorId = new Map();
    /**
     * @type {Map<string, {
     *   estado: EstadoJob,
     *   pedido: PedidoJob,
     *   resultado: ResultadoJob | null,
     *   timer: ReturnType<typeof setTimeout> | null,
     * }>}
     */
    const jobs = new Map();

    let seqMidia = 0;
    let seqJob = 0;
    let totalChunksLidos = 0;
    let maiorChunkBytes = 0;

    return {
        estatisticas() {
            return {
                midiasRegistradas: midiasPorId.size,
                totalChunksLidos,
                maiorChunkBytes,
            };
        },

        async capacidades(signal) {
            verificarAbortado(signal);
            return {
                available: true,
                manualFallbackAvailable: true,
                protocolVersion,
                operations: opcoes.operations ? [...opcoes.operations] : [...OPERACOES_PERMITIDAS],
                targets: opcoes.targets ? [...opcoes.targets] : ['teste'],
                formats: opcoes.formats ? [...opcoes.formats] : ['wav-pcm16', 'json-notas'],
                limits: { maxBytes, maxDurationSec, chunkBytes },
                hardware: {
                    cpu: opcoes.hardware?.cpu ?? true,
                    gpu: opcoes.hardware?.gpu ?? false,
                },
                models: models.map((m) => ({ ...m })),
            };
        },

        async registrarMidia(blob, hash, signal) {
            verificarAbortado(signal);
            validarHashObrigatorio(hash);
            if (!(blob instanceof Blob)) {
                throw new ErroProcessador(CODIGOS_PROCESSADOR.PEDIDO_INVALIDO, 'Mídia deve ser um Blob.');
            }
            if (blob.size > maxBytes) {
                throw new ErroProcessador(
                    CODIGOS_PROCESSADOR.LIMITE_BYTES_EXCEDIDO,
                    `Mídia excede limite de ${maxBytes} bytes (${blob.size} bytes).`
                );
            }

            const existente = midiasPorHash.get(hash);
            if (existente && existente.bytes === blob.size) {
                return { mediaId: existente.mediaId, hash, bytes: blob.size, reused: true };
            }

            const hasher = criarSha256Incremental();
            for (let offset = 0; offset < blob.size; offset += chunkBytes) {
                verificarAbortado(signal);
                const fim = Math.min(offset + chunkBytes, blob.size);
                const fatia = blob.slice(offset, fim);
                const bytes = new Uint8Array(await fatia.arrayBuffer());
                hasher.update(bytes);
                totalChunksLidos += 1;
                if (bytes.byteLength > maiorChunkBytes) maiorChunkBytes = bytes.byteLength;
            }

            const calculado = hasher.digestHex();
            if (calculado !== hash) {
                throw new ErroProcessador(
                    CODIGOS_PROCESSADOR.HASH_DIVERGENTE,
                    'Hash SHA-256 da mídia não confere com o declarado.',
                    { detalhes: { esperado: hash, calculado } }
                );
            }

            const mediaId = `med_${++seqMidia}_${hash.slice(0, 12)}`;
            const registro = { mediaId, hash, bytes: blob.size };
            midiasPorHash.set(hash, registro);
            midiasPorId.set(mediaId, registro);
            return { mediaId, hash, bytes: blob.size, reused: false };
        },

        async iniciarJob(request, signal) {
            verificarAbortado(signal);
            const pedido = validarPedidoJob(request);
            if (!midiasPorId.has(pedido.mediaId)) {
                throw new ErroProcessador(
                    CODIGOS_PROCESSADOR.MIDIA_NAO_ENCONTRADA,
                    `Mídia não registrada: ${pedido.mediaId}.`
                );
            }

            const jobId = `job_${++seqJob}_${pedido.operation}`;
            const agora = new Date().toISOString();
            /** @type {EstadoJob} */
            const estadoInicial = {
                jobId,
                status: 'queued',
                progress: 0,
                error: null,
                createdAt: agora,
                updatedAt: agora,
            };

            const entrada = {
                estado: estadoInicial,
                pedido,
                resultado: /** @type {ResultadoJob | null} */ (null),
                timer: /** @type {ReturnType<typeof setTimeout> | null} */ (null),
            };
            jobs.set(jobId, entrada);

            const concluir = () => {
                entrada.timer = null;
                if (entrada.estado.status === 'cancelling' || entrada.estado.status === 'cancelled') {
                    entrada.estado.status = 'cancelled';
                    entrada.estado.updatedAt = new Date().toISOString();
                    return;
                }
                if (opcoes.falharOperacao) {
                    entrada.estado.status = 'failed';
                    entrada.estado.error = {
                        codigo: opcoes.falharOperacao.codigo,
                        mensagem: opcoes.falharOperacao.mensagem,
                    };
                    entrada.estado.updatedAt = new Date().toISOString();
                    return;
                }
                const midia = midiasPorId.get(pedido.mediaId);
                const frames = pedido.interval.endFrame - pedido.interval.startFrame;
                const saidaHash = sha256Hex(`${midia?.hash}:${pedido.operation}:${pedido.model}:${pedido.version}:${frames}`);
                entrada.resultado = {
                    jobId,
                    mediaId: pedido.mediaId,
                    operation: pedido.operation,
                    tool: pedido.tool,
                    model: pedido.model,
                    version: pedido.version,
                    protocolVersion,
                    outputs: [
                        {
                            id: 'saida_principal',
                            kind: pedido.operation === 'transcricao' ? 'notas' : 'audio-mock',
                            format: pedido.operation === 'transcricao' ? 'json-notas' : 'wav-pcm16',
                            sha256: saidaHash,
                            bytes: Math.max(64, frames * 4),
                            sampleRate: pedido.sampleRate,
                            channels: 2,
                            frames,
                        },
                    ],
                    metadata: {
                        mock: true,
                        sourceHash: midia?.hash ?? null,
                        interval: pedido.interval,
                    },
                };
                entrada.estado.status = 'completed';
                entrada.estado.progress = 1;
                entrada.estado.updatedAt = new Date().toISOString();
            };

            if (atrasoMs <= 0) {
                entrada.estado.status = 'running';
                concluir();
            } else {
                entrada.estado.status = 'running';
                entrada.estado.progress = 0.25;
                entrada.timer = setTimeout(concluir, atrasoMs);
            }

            return { jobId, status: entrada.estado.status };
        },

        async estado(jobId, signal) {
            verificarAbortado(signal);
            const entrada = jobs.get(jobId);
            if (!entrada) {
                throw new ErroProcessador(CODIGOS_PROCESSADOR.JOB_NAO_ENCONTRADO, `Job não encontrado: ${jobId}.`);
            }
            return { ...entrada.estado };
        },

        async cancelar(jobId, signal) {
            verificarAbortado(signal);
            const entrada = jobs.get(jobId);
            if (!entrada) {
                throw new ErroProcessador(CODIGOS_PROCESSADOR.JOB_NAO_ENCONTRADO, `Job não encontrado: ${jobId}.`);
            }
            if (entrada.estado.status === 'queued' || entrada.estado.status === 'running') {
                if (entrada.timer) {
                    clearTimeout(entrada.timer);
                    entrada.timer = null;
                }
                entrada.estado.status = 'cancelled';
                entrada.estado.updatedAt = new Date().toISOString();
            }
            return { ...entrada.estado };
        },

        async obterResultado(jobId, signal) {
            verificarAbortado(signal);
            const entrada = jobs.get(jobId);
            if (!entrada) {
                throw new ErroProcessador(CODIGOS_PROCESSADOR.JOB_NAO_ENCONTRADO, `Job não encontrado: ${jobId}.`);
            }
            if (entrada.estado.status !== 'completed' || !entrada.resultado) {
                throw new ErroProcessador(
                    CODIGOS_PROCESSADOR.JOB_NAO_CONCLUIDO,
                    `Job ${jobId} não está concluído (estado atual: ${entrada.estado.status}).`
                );
            }
            return structuredClone(entrada.resultado);
        },
    };
}

// ---------------------------------------------------------------------------
// Fábrica 3: Cliente HTTP loopback autenticado (IN05a)
// ---------------------------------------------------------------------------

/**
 * Cliente HTTP autenticado que fala exclusivamente com o serviço loopback local (`127.0.0.1`,
 * `localhost` ou `[::1]`). Recusa qualquer host remoto na construção.
 * @param {{
 *   baseUrl: string,
 *   token: string,
 *   fetchImpl?: typeof fetch,
 *   chunkBytes?: number,
 *   maxBytes?: number,
 *   origin?: string,
 * }} config
 * @returns {ClienteProcessador}
 */
export function criarClienteProcessadorHttp(config) {
    const validacaoUrl = validarUrlLoopback(config?.baseUrl);
    if (!validacaoUrl.ok || !validacaoUrl.url) {
        throw new ErroProcessador(
            validacaoUrl.codigo ?? CODIGOS_PROCESSADOR.URL_INVALIDA,
            validacaoUrl.mensagem ?? 'URL inválida.'
        );
    }
    if (typeof config?.token !== 'string' || config.token.trim().length < 8) {
        throw new ErroProcessador(
            CODIGOS_PROCESSADOR.TOKEN_INVALIDO,
            'Token de sessão Bearer obrigatório (mínimo 8 caracteres).'
        );
    }

    const base = validacaoUrl.url.origin;
    const token = config.token.trim();
    const fetchFn = config.fetchImpl ?? globalThis.fetch;
    const chunkBytes = config.chunkBytes ?? TAMANHO_CHUNK_PADRAO;
    const maxBytes = config.maxBytes ?? LIMITE_BYTES_PADRAO;
    const originHeader = config.origin;

    /**
     * @param {string} caminho
     * @param {RequestInit & { extraHeaders?: Record<string, string> }} [init]
     */
    async function requisitarJson(caminho, init = {}) {
        /** @type {Record<string, string>} */
        const headers = {
            Authorization: `Bearer ${token}`,
            [HEADER_PROTOCOLO]: String(VERSAO_PROTOCOLO_PROCESSADOR),
            ...(init.extraHeaders ?? {}),
        };
        if (originHeader) headers.Origin = originHeader;

        const resp = await fetchFn(`${base}${caminho}`, {
            ...init,
            headers,
        });

        let corpo = null;
        const texto = await resp.text();
        if (texto) {
            try {
                corpo = JSON.parse(texto);
            } catch {
                corpo = { mensagem: texto };
            }
        }

        if (!resp.ok) {
            const codigo = typeof corpo?.codigo === 'string' ? corpo.codigo : CODIGOS_PROCESSADOR.ERRO_HTTP;
            const mensagem = typeof corpo?.mensagem === 'string'
                ? corpo.mensagem
                : `Erro HTTP ${resp.status} em ${caminho}.`;
            throw new ErroProcessador(codigo, mensagem, {
                statusHttp: resp.status,
                detalhes: typeof corpo?.detalhes === 'object' ? corpo.detalhes : undefined,
            });
        }
        return corpo;
    }

    return {
        async capacidades(signal) {
            verificarAbortado(signal);
            const dados = await requisitarJson('/v1/capacidades', { method: 'GET', signal });
            if (dados?.protocolVersion !== VERSAO_PROTOCOLO_PROCESSADOR) {
                throw new ErroProcessador(
                    CODIGOS_PROCESSADOR.ERRO_PROTOCOLO,
                    `Versão de protocolo incompatível: ${String(dados?.protocolVersion)}.`
                );
            }
            return dados;
        },

        async registrarMidia(blob, hash, signal) {
            verificarAbortado(signal);
            validarHashObrigatorio(hash);
            if (!(blob instanceof Blob)) {
                throw new ErroProcessador(CODIGOS_PROCESSADOR.PEDIDO_INVALIDO, 'Mídia deve ser um Blob.');
            }
            if (blob.size > maxBytes) {
                throw new ErroProcessador(
                    CODIGOS_PROCESSADOR.LIMITE_BYTES_EXCEDIDO,
                    `Mídia excede limite de ${maxBytes} bytes (${blob.size} bytes).`
                );
            }

            const inicio = await requisitarJson('/v1/midias/iniciar', {
                method: 'POST',
                signal,
                extraHeaders: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    hash,
                    bytes: blob.size,
                    mimeType: blob.type || 'application/octet-stream',
                }),
            });

            if (inicio?.reused && typeof inicio.mediaId === 'string') {
                return {
                    mediaId: inicio.mediaId,
                    hash: inicio.hash,
                    bytes: inicio.bytes,
                    reused: true,
                };
            }

            const uploadId = inicio?.uploadId;
            if (typeof uploadId !== 'string' || !REGEX_ID_OPACO.test(uploadId)) {
                throw new ErroProcessador(CODIGOS_PROCESSADOR.ERRO_PROTOCOLO, 'Servidor não retornou uploadId válido.');
            }

            for (let offset = 0; offset < blob.size; offset += chunkBytes) {
                verificarAbortado(signal);
                const fim = Math.min(offset + chunkBytes, blob.size);
                const fatia = blob.slice(offset, fim);
                const buffer = await fatia.arrayBuffer();
                await requisitarJson(`/v1/midias/${encodeURIComponent(uploadId)}/chunk?offset=${offset}`, {
                    method: 'PUT',
                    signal,
                    extraHeaders: { 'Content-Type': 'application/octet-stream' },
                    body: buffer,
                });
            }

            const fimUpload = await requisitarJson(`/v1/midias/${encodeURIComponent(uploadId)}/concluir`, {
                method: 'POST',
                signal,
            });
            return {
                mediaId: fimUpload.mediaId,
                hash: fimUpload.hash,
                bytes: fimUpload.bytes,
                reused: Boolean(fimUpload.reused),
            };
        },

        async iniciarJob(request, signal) {
            verificarAbortado(signal);
            const pedido = validarPedidoJob(request);
            return requisitarJson('/v1/jobs', {
                method: 'POST',
                signal,
                extraHeaders: { 'Content-Type': 'application/json' },
                body: JSON.stringify(pedido),
            });
        },

        async estado(jobId, signal) {
            verificarAbortado(signal);
            if (typeof jobId !== 'string' || !REGEX_ID_OPACO.test(jobId)) {
                throw new ErroProcessador(CODIGOS_PROCESSADOR.PEDIDO_INVALIDO, 'jobId inválido.');
            }
            return requisitarJson(`/v1/jobs/${encodeURIComponent(jobId)}`, { method: 'GET', signal });
        },

        async cancelar(jobId, signal) {
            verificarAbortado(signal);
            if (typeof jobId !== 'string' || !REGEX_ID_OPACO.test(jobId)) {
                throw new ErroProcessador(CODIGOS_PROCESSADOR.PEDIDO_INVALIDO, 'jobId inválido.');
            }
            return requisitarJson(`/v1/jobs/${encodeURIComponent(jobId)}/cancelar`, { method: 'POST', signal });
        },

        async obterResultado(jobId, signal) {
            verificarAbortado(signal);
            if (typeof jobId !== 'string' || !REGEX_ID_OPACO.test(jobId)) {
                throw new ErroProcessador(CODIGOS_PROCESSADOR.PEDIDO_INVALIDO, 'jobId inválido.');
            }
            return requisitarJson(`/v1/jobs/${encodeURIComponent(jobId)}/resultado`, { method: 'GET', signal });
        },
    };
}
