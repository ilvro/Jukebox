// @ts-check
// Orquestração de jobs do processador opcional de instrumentos (domínio puro).
// Sem DOM, Web Audio ou I/O direto: o cliente do processador entra por injeção de dependência.

import { serializarCanonico, sha256Hex } from './derivados.mjs';

/**
 * @typedef {'queued' | 'running' | 'cancelling' | 'cancelled' | 'failed' | 'completed' | 'uncertain'} EstadoJob
 */

/**
 * @typedef {'CANCELADO'
 *   | 'CONEXAO_PERDIDA'
 *   | 'PROCESSADOR_PARADO'
 *   | 'RESULTADO_TARDIO_IGNORADO'
 *   | 'RESULTADO_PARCIAL_RECUSADO'
 *   | 'ESTADO_INCERTO'
 *   | 'PEDIDO_INVALIDO'
 *   | 'TRANSICAO_INVALIDA'
 *   | 'JOB_NAO_ENCONTRADO'
 *   | 'ERRO_PROCESSADOR'} CodigoErroJob
 */

/**
 * @typedef {{
 *   code: CodigoErroJob,
 *   message: string,
 *   retryable: boolean,
 *   details?: Record<string, unknown>,
 * }} ErroJob
 */

/**
 * @typedef {{
 *   mediaId: string,
 *   hash: string,
 *   bytes: number,
 * }} MidiaRegistrada
 */

/**
 * @typedef {{
 *   operation: string,
 *   mediaId?: string,
 *   idempotencyKey?: string,
 *   attemptToken?: string,
 *   interval?: { startFrame: number, endFrame: number, sampleRate: number },
 *   tool?: string,
 *   model?: string,
 *   parameters?: Record<string, unknown>,
 *   [chave: string]: unknown,
 * }} PedidoJob
 */

/**
 * @typedef {{
 *   jobId: string,
 *   state?: string,
 *   status?: string,
 * }} RespostaInicioJob
 */

/**
 * @typedef {{
 *   jobId: string,
 *   state?: string,
 *   status?: string,
 *   progress?: number,
 *   error?: unknown,
 * }} RespostaEstadoJob
 */

/**
 * @typedef {{
 *   jobId: string,
 *   state?: string,
 *   status?: string,
 * }} RespostaCancelamentoJob
 */

/**
 * Contrato do cliente do processador opcional (compatível com `docs/instrumentos.md` e `processador.js`).
 * @typedef {{
 *   capacidades: (signal?: AbortSignal) => Promise<any>,
 *   registrarMidia: (blob: any, hash: string, signal?: AbortSignal) => Promise<MidiaRegistrada>,
 *   iniciarJob: (request: any, signal?: AbortSignal) => Promise<RespostaInicioJob>,
 *   estado: (jobId: string, signal?: AbortSignal) => Promise<RespostaEstadoJob>,
 *   cancelar: (jobId: string, signal?: AbortSignal) => Promise<RespostaCancelamentoJob>,
 *   obterResultado: (jobId: string, signal?: AbortSignal) => Promise<any>,
 * }} ClienteProcessador
 */

/**
 * @typedef {{
 *   localJobId: string,
 *   remoteJobId: string | null,
 *   attemptToken: string,
 *   idempotencyKey: string,
 *   request: PedidoJob,
 *   state: EstadoJob,
 *   progress: number,
 *   cancelRequested: boolean,
 *   lateResultIgnored: boolean,
 *   resultRegistered: boolean,
 *   result: any,
 *   error: ErroJob | null,
 *   createdAt: number,
 *   updatedAt: number,
 * }} RegistroJob
 */

/**
 * @typedef {{
 *   version: 1,
 *   maxConcurrent: number,
 *   jobs: RegistroJob[],
 * }} SnapshotFilaJobs
 */

/**
 * @typedef {{
 *   maxConcurrent?: number,
 *   intervaloPollMs?: number,
 *   agora?: () => number,
 *   gerarId?: (prefixo: string) => string,
 *   esperar?: (ms: number) => Promise<void>,
 *   validarResultado?: (resultado: any, job: RegistroJob) => boolean | { ok: boolean, message?: string, details?: Record<string, unknown> },
 *   aoMudarEstado?: (job: RegistroJob, estadoAnterior: EstadoJob | null) => void,
 * }} OpcoesFilaJobs
 */

export const VERSAO_SNAPSHOT_FILA = 1;

export const ESTADOS_JOB = Object.freeze({
    QUEUED: /** @type {EstadoJob} */ ('queued'),
    RUNNING: /** @type {EstadoJob} */ ('running'),
    CANCELLING: /** @type {EstadoJob} */ ('cancelling'),
    CANCELLED: /** @type {EstadoJob} */ ('cancelled'),
    FAILED: /** @type {EstadoJob} */ ('failed'),
    COMPLETED: /** @type {EstadoJob} */ ('completed'),
    UNCERTAIN: /** @type {EstadoJob} */ ('uncertain'),
});

export const CODIGOS_ERRO_JOB = Object.freeze({
    CANCELADO: /** @type {CodigoErroJob} */ ('CANCELADO'),
    CONEXAO_PERDIDA: /** @type {CodigoErroJob} */ ('CONEXAO_PERDIDA'),
    PROCESSADOR_PARADO: /** @type {CodigoErroJob} */ ('PROCESSADOR_PARADO'),
    RESULTADO_TARDIO_IGNORADO: /** @type {CodigoErroJob} */ ('RESULTADO_TARDIO_IGNORADO'),
    RESULTADO_PARCIAL_RECUSADO: /** @type {CodigoErroJob} */ ('RESULTADO_PARCIAL_RECUSADO'),
    ESTADO_INCERTO: /** @type {CodigoErroJob} */ ('ESTADO_INCERTO'),
    PEDIDO_INVALIDO: /** @type {CodigoErroJob} */ ('PEDIDO_INVALIDO'),
    TRANSICAO_INVALIDA: /** @type {CodigoErroJob} */ ('TRANSICAO_INVALIDA'),
    JOB_NAO_ENCONTRADO: /** @type {CodigoErroJob} */ ('JOB_NAO_ENCONTRADO'),
    ERRO_PROCESSADOR: /** @type {CodigoErroJob} */ ('ERRO_PROCESSADOR'),
});

/** @type {Readonly<Record<EstadoJob, readonly EstadoJob[]>>} */
const TRANSICOES_PERMITIDAS = Object.freeze({
    queued: Object.freeze(/** @type {EstadoJob[]} */ (['running', 'cancelling', 'cancelled', 'failed', 'uncertain'])),
    running: Object.freeze(/** @type {EstadoJob[]} */ (['cancelling', 'completed', 'failed', 'cancelled', 'uncertain'])),
    cancelling: Object.freeze(/** @type {EstadoJob[]} */ (['cancelled', 'failed', 'uncertain'])),
    cancelled: Object.freeze(/** @type {EstadoJob[]} */ ([])),
    failed: Object.freeze(/** @type {EstadoJob[]} */ ([])),
    completed: Object.freeze(/** @type {EstadoJob[]} */ ([])),
    uncertain: Object.freeze(/** @type {EstadoJob[]} */ ([])),
});

/** @type {ReadonlySet<EstadoJob>} */
const ESTADOS_TERMINAIS = new Set(['cancelled', 'failed', 'completed', 'uncertain']);

/** @type {ReadonlySet<EstadoJob>} */
const ESTADOS_OCUPANDO_SLOT = new Set(['running', 'cancelling']);

let contadorIdFallback = 0;

/**
 * Gera um identificador opaco sem depender de APIs específicas de ambiente.
 * @param {string} prefixo
 * @returns {string}
 */
function gerarIdOpacoPadrao(prefixo) {
    contadorIdFallback += 1;
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return `${prefixo}_${globalThis.crypto.randomUUID().replace(/-/g, '')}`;
    }
    const aleatorio = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
    return `${prefixo}_${Date.now().toString(36)}_${contadorIdFallback.toString(36)}_${aleatorio}`;
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function esperarPadrao(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

/**
 * Cria um erro estruturado de job.
 * @param {CodigoErroJob} code
 * @param {string} message
 * @param {boolean} retryable
 * @param {Record<string, unknown>} [details]
 * @returns {ErroJob}
 */
export function criarErroJob(code, message, retryable, details) {
    /** @type {ErroJob} */
    const erro = { code, message, retryable };
    if (details !== undefined) erro.details = details;
    return erro;
}

/**
 * Verifica se um valor é um estado oficial de job.
 * @param {unknown} valor
 * @returns {valor is EstadoJob}
 */
export function ehEstadoJob(valor) {
    return typeof valor === 'string' && Object.prototype.hasOwnProperty.call(TRANSICOES_PERMITIDAS, valor);
}

/**
 * Verifica se um estado é terminal.
 * @param {EstadoJob} estado
 * @returns {boolean}
 */
export function ehEstadoTerminal(estado) {
    return ESTADOS_TERMINAIS.has(estado);
}

/**
 * Valida se uma transição de estado é permitida pela máquina de estados.
 * @param {EstadoJob} de
 * @param {EstadoJob} para
 * @returns {boolean}
 */
export function podeTransicionarEstado(de, para) {
    if (!ehEstadoJob(de) || !ehEstadoJob(para)) return false;
    return TRANSICOES_PERMITIDAS[de].includes(para);
}

/**
 * Calcula chave de idempotência determinística para um pedido quando o chamador não fornece uma.
 * @param {PedidoJob} pedido
 * @returns {string}
 */
export function calcularChaveIdempotencia(pedido) {
    if (typeof pedido.idempotencyKey === 'string' && pedido.idempotencyKey.trim().length > 0) {
        return pedido.idempotencyKey.trim();
    }
    const { attemptToken: _ignorado, idempotencyKey: _ignorado2, ...insumos } = pedido;
    return `idem:${sha256Hex(serializarCanonico(insumos))}`;
}

/**
 * Lê o estado remoto aceitando tanto `state` quanto `status` (usado por `processador.js`).
 * @param {{ state?: string, status?: string } | null | undefined} resp
 * @returns {string | undefined}
 */
function lerEstadoRemoto(resp) {
    if (!resp || typeof resp !== 'object') return undefined;
    return typeof resp.state === 'string' ? resp.state : (typeof resp.status === 'string' ? resp.status : undefined);
}

/**
 * Classifica um erro lançado pelo cliente do processador em erro estruturado.
 * @param {unknown} err
 * @returns {ErroJob}
 */
export function classificarErroProcessador(err) {
    if (err && typeof err === 'object') {
        const reg = /** @type {Record<string, unknown>} */ (err);
        if (typeof reg.code === 'string' && Object.values(CODIGOS_ERRO_JOB).includes(/** @type {CodigoErroJob} */ (reg.code))) {
            return criarErroJob(
                /** @type {CodigoErroJob} */ (reg.code),
                typeof reg.message === 'string' ? reg.message : 'Erro no processador.',
                typeof reg.retryable === 'boolean' ? reg.retryable : true,
                reg.details && typeof reg.details === 'object' ? /** @type {Record<string, unknown>} */ (reg.details) : undefined,
            );
        }
        const codigoOrigem = typeof reg.code === 'string' ? reg.code : (typeof reg.codigo === 'string' ? reg.codigo : '');
        const codigoBruto = codigoOrigem.toUpperCase();
        const mensagem = typeof reg.message === 'string' ? reg.message : (typeof reg.mensagem === 'string' ? reg.mensagem : String(err));
        const msgLower = mensagem.toLowerCase();

        if (
            codigoBruto === 'PROCESSADOR_PARADO'
            || codigoBruto === 'PROCESSADOR_INDISPONIVEL'
            || codigoBruto === 'ESRCH'
            || codigoBruto === 'EPIPE'
            || msgLower.includes('parado')
            || msgLower.includes('exited')
            || msgLower.includes('processo auxiliar')
            || msgLower.includes('stopped')
        ) {
            return criarErroJob(CODIGOS_ERRO_JOB.PROCESSADOR_PARADO, mensagem, true, { originalCode: codigoBruto || undefined });
        }

        if (
            codigoBruto === 'ECONNREFUSED'
            || codigoBruto === 'ECONNRESET'
            || codigoBruto === 'ETIMEDOUT'
            || codigoBruto === 'ENOTFOUND'
            || codigoBruto === 'NETWORK_ERROR'
            || reg.name === 'TypeError'
            || msgLower.includes('conex')
            || msgLower.includes('network')
            || msgLower.includes('fetch')
            || msgLower.includes('offline')
            || msgLower.includes('socket')
            || msgLower.includes('timeout')
        ) {
            return criarErroJob(CODIGOS_ERRO_JOB.CONEXAO_PERDIDA, mensagem, true, { originalCode: codigoBruto || undefined });
        }

        return criarErroJob(CODIGOS_ERRO_JOB.ERRO_PROCESSADOR, mensagem, Boolean(reg.retryable), { originalCode: codigoBruto || undefined });
    }

    return criarErroJob(CODIGOS_ERRO_JOB.ERRO_PROCESSADOR, String(err ?? 'Erro desconhecido no processador.'), false);
}

/**
 * Valida se o pedido mínimo de job é bem-formado.
 * @param {unknown} pedido
 * @returns {{ ok: true, pedido: PedidoJob } | { ok: false, erro: ErroJob }}
 */
function validarPedido(pedido) {
    if (!pedido || typeof pedido !== 'object' || Array.isArray(pedido)) {
        return { ok: false, erro: criarErroJob(CODIGOS_ERRO_JOB.PEDIDO_INVALIDO, 'Pedido de job deve ser um objeto.', false) };
    }
    const reg = /** @type {PedidoJob} */ (pedido);
    if (typeof reg.operation !== 'string' || reg.operation.trim().length === 0) {
        return { ok: false, erro: criarErroJob(CODIGOS_ERRO_JOB.PEDIDO_INVALIDO, 'Pedido de job exige campo "operation" não vazio.', false) };
    }
    return { ok: true, pedido: reg };
}

/**
 * Valida se o resultado retornado pelo backend está completo (recusa resultados parciais/incompletos).
 * @param {any} resultado
 * @param {RegistroJob} job
 * @param {OpcoesFilaJobs['validarResultado']} [validadorCustom]
 * @returns {{ ok: true } | { ok: false, erro: ErroJob }}
 */
export function validarResultadoCompleto(resultado, job, validadorCustom) {
    if (!resultado || typeof resultado !== 'object') {
        return {
            ok: false,
            erro: criarErroJob(
                CODIGOS_ERRO_JOB.RESULTADO_PARCIAL_RECUSADO,
                'Resultado ausente ou malformado foi recusado.',
                false,
                { localJobId: job.localJobId },
            ),
        };
    }

    if (resultado.partial === true || resultado.incomplete === true || resultado.complete === false) {
        return {
            ok: false,
            erro: criarErroJob(
                CODIGOS_ERRO_JOB.RESULTADO_PARCIAL_RECUSADO,
                'Resultado parcial ou incompleto foi recusado.',
                false,
                { localJobId: job.localJobId },
            ),
        };
    }

    if (Array.isArray(resultado.outputs)) {
        if (resultado.outputs.length === 0) {
            return {
                ok: false,
                erro: criarErroJob(
                    CODIGOS_ERRO_JOB.RESULTADO_PARCIAL_RECUSADO,
                    'Resultado sem saídas declaradas foi recusado.',
                    false,
                    { localJobId: job.localJobId },
                ),
            };
        }
        if (typeof resultado.expectedOutputs === 'number' && resultado.outputs.length < resultado.expectedOutputs) {
            return {
                ok: false,
                erro: criarErroJob(
                    CODIGOS_ERRO_JOB.RESULTADO_PARCIAL_RECUSADO,
                    'Quantidade de saídas menor que o esperado.',
                    false,
                    { expected: resultado.expectedOutputs, actual: resultado.outputs.length },
                ),
            };
        }
        for (const saida of resultado.outputs) {
            if (!saida || typeof saida !== 'object' || saida.partial === true || saida.complete === false) {
                return {
                    ok: false,
                    erro: criarErroJob(
                        CODIGOS_ERRO_JOB.RESULTADO_PARCIAL_RECUSADO,
                        'Uma das saídas do resultado está parcial ou incompleta.',
                        false,
                        { localJobId: job.localJobId },
                    ),
                };
            }
        }
    }

    if (typeof validadorCustom === 'function') {
        const res = validadorCustom(resultado, job);
        if (res === false) {
            return {
                ok: false,
                erro: criarErroJob(CODIGOS_ERRO_JOB.RESULTADO_PARCIAL_RECUSADO, 'Resultado recusado pelo validador.', false),
            };
        }
        if (res && typeof res === 'object' && res.ok === false) {
            return {
                ok: false,
                erro: criarErroJob(
                    CODIGOS_ERRO_JOB.RESULTADO_PARCIAL_RECUSADO,
                    res.message ?? 'Resultado recusado pelo validador.',
                    false,
                    res.details,
                ),
            };
        }
    }

    return { ok: true };
}

/**
 * Clona um registro de job para impedir mutação externa.
 * @param {RegistroJob} job
 * @returns {RegistroJob}
 */
function clonarJob(job) {
    return structuredClone(job);
}

/**
 * Cria a fila e máquina de estados de jobs do processador opcional.
 * Garante no máximo `maxConcurrent` (padrão 1) job pesado ativo por vez.
 * @param {ClienteProcessador} cliente
 * @param {OpcoesFilaJobs} [opcoes]
 */
export function criarFilaJobs(cliente, opcoes = {}) {
    const maxConcurrent = Math.max(1, Math.floor(opcoes.maxConcurrent ?? 1));
    const intervaloPollMs = Math.max(0, Math.floor(opcoes.intervaloPollMs ?? 25));
    const agora = opcoes.agora ?? (() => Date.now());
    const gerarId = opcoes.gerarId ?? gerarIdOpacoPadrao;
    const esperar = opcoes.esperar ?? esperarPadrao;
    const validarResultado = opcoes.validarResultado;
    const aoMudarEstado = opcoes.aoMudarEstado;

    /** @type {Map<string, RegistroJob>} */
    const jobs = new Map();
    /** @type {string[]} */
    const ordem = [];
    /** @type {Map<string, Promise<RegistroJob>>} */
    const execucoesEmCurso = new Map();

    /**
     * @param {RegistroJob} job
     * @param {EstadoJob} novoEstado
     * @param {Partial<Pick<RegistroJob, 'progress' | 'error' | 'result' | 'remoteJobId' | 'cancelRequested' | 'lateResultIgnored'>>} [patch]
     */
    function transicionar(job, novoEstado, patch = {}) {
        const anterior = job.state;
        if (anterior !== novoEstado) {
            if (!podeTransicionarEstado(anterior, novoEstado)) {
                throw criarErroJob(
                    CODIGOS_ERRO_JOB.TRANSICAO_INVALIDA,
                    `Transição inválida de "${anterior}" para "${novoEstado}".`,
                    false,
                    { localJobId: job.localJobId, from: anterior, to: novoEstado },
                );
            }
            job.state = novoEstado;
        }
        if (patch.progress !== undefined) job.progress = patch.progress;
        if (patch.error !== undefined) job.error = patch.error;
        if (patch.result !== undefined) job.result = patch.result;
        if (patch.remoteJobId !== undefined) job.remoteJobId = patch.remoteJobId;
        if (patch.cancelRequested !== undefined) job.cancelRequested = patch.cancelRequested;
        if (patch.lateResultIgnored !== undefined) job.lateResultIgnored = patch.lateResultIgnored;
        job.updatedAt = agora();
        if (anterior !== novoEstado && typeof aoMudarEstado === 'function') {
            aoMudarEstado(clonarJob(job), anterior);
        }
    }

    /**
     * Conta quantos jobs ocupam slot de execução no momento.
     * @returns {number}
     */
    function contarAtivos() {
        let total = 0;
        for (const job of jobs.values()) {
            if (ESTADOS_OCUPANDO_SLOT.has(job.state)) total += 1;
        }
        return total;
    }

    /**
     * Busca job existente que impeça duplicação para a mesma `idempotencyKey`.
     * @param {string} idempotencyKey
     * @returns {RegistroJob | null}
     */
    function encontrarPorIdempotencia(idempotencyKey) {
        for (let i = ordem.length - 1; i >= 0; i--) {
            const job = jobs.get(ordem[i]);
            if (!job || job.idempotencyKey !== idempotencyKey) continue;
            if (!ehEstadoTerminal(job.state) || job.state === ESTADOS_JOB.COMPLETED || job.state === ESTADOS_JOB.UNCERTAIN) {
                return job;
            }
        }
        return null;
    }

    /**
     * Finaliza um job com rejeição de conclusão tardia após cancelamento.
     * @param {RegistroJob} job
     */
    function rejeitarConclusaoTardia(job) {
        transicionar(job, ESTADOS_JOB.CANCELLED, {
            result: null,
            lateResultIgnored: true,
            error: criarErroJob(
                CODIGOS_ERRO_JOB.RESULTADO_TARDIO_IGNORADO,
                'Conclusão tardia recebida após solicitação de cancelamento foi ignorada.',
                false,
                { localJobId: job.localJobId, remoteJobId: job.remoteJobId },
            ),
        });
    }

    /**
     * Busca e valida resultado de um job concluído no backend.
     * @param {RegistroJob} job
     * @returns {Promise<void>}
     */
    async function coletarEValidarResultado(job) {
        if (job.cancelRequested || job.state === ESTADOS_JOB.CANCELLING) {
            rejeitarConclusaoTardia(job);
            return;
        }
        if (!job.remoteJobId) {
            transicionar(job, ESTADOS_JOB.UNCERTAIN, {
                result: null,
                error: criarErroJob(CODIGOS_ERRO_JOB.ESTADO_INCERTO, 'Job concluído sem remoteJobId conhecido.', false),
            });
            return;
        }

        let resultado;
        try {
            resultado = await cliente.obterResultado(job.remoteJobId);
        } catch (err) {
            const erro = classificarErroProcessador(err);
            if (job.cancelRequested || job.state === ESTADOS_JOB.CANCELLING) {
                transicionar(job, ESTADOS_JOB.CANCELLED, { result: null, error: erro });
            } else {
                transicionar(job, ESTADOS_JOB.UNCERTAIN, { result: null, error: erro });
            }
            return;
        }

        // Re-checa cancelamento caso tenha sido solicitado durante `obterResultado`.
        if (job.cancelRequested || job.state === ESTADOS_JOB.CANCELLING) {
            rejeitarConclusaoTardia(job);
            return;
        }

        const validacao = validarResultadoCompleto(resultado, job, validarResultado);
        if (!validacao.ok) {
            transicionar(job, ESTADOS_JOB.FAILED, {
                result: null,
                error: validacao.erro,
            });
            return;
        }

        transicionar(job, ESTADOS_JOB.COMPLETED, {
            progress: 1,
            result: structuredClone(resultado),
            error: null,
        });
    }

    /**
     * Acompanha um job no backend até atingir estado terminal.
     * @param {RegistroJob} job
     * @returns {Promise<RegistroJob>}
     */
    async function acompanharJobRemoto(job) {
        while (!ehEstadoTerminal(job.state)) {
            if (!job.remoteJobId) break;

            /** @type {RespostaEstadoJob} */
            let resp;
            try {
                resp = await cliente.estado(job.remoteJobId);
            } catch (err) {
                const erro = classificarErroProcessador(err);
                transicionar(job, ESTADOS_JOB.UNCERTAIN, {
                    result: null,
                    error: erro,
                });
                break;
            }

            if (typeof resp?.progress === 'number' && Number.isFinite(resp.progress)) {
                job.progress = Math.max(0, Math.min(1, resp.progress));
                job.updatedAt = agora();
            }

            const estadoRemoto = lerEstadoRemoto(resp);
            if (estadoRemoto === 'completed') {
                await coletarEValidarResultado(job);
                break;
            }
            if (estadoRemoto === 'cancelled') {
                transicionar(job, ESTADOS_JOB.CANCELLED, {
                    result: null,
                    error: job.error ?? criarErroJob(CODIGOS_ERRO_JOB.CANCELADO, 'Job cancelado.', false),
                });
                break;
            }
            if (estadoRemoto === 'failed') {
                const erro = resp?.error
                    ? classificarErroProcessador(resp.error)
                    : criarErroJob(CODIGOS_ERRO_JOB.ERRO_PROCESSADOR, 'Job falhou no processador.', false);
                transicionar(job, ESTADOS_JOB.FAILED, {
                    result: null,
                    error: erro,
                });
                break;
            }
            if (estadoRemoto === 'unknown' || estadoRemoto === 'not_found') {
                transicionar(job, ESTADOS_JOB.UNCERTAIN, {
                    result: null,
                    error: criarErroJob(
                        CODIGOS_ERRO_JOB.ESTADO_INCERTO,
                        'Processador não reconhece o job informado.',
                        false,
                        { remoteJobId: job.remoteJobId },
                    ),
                });
                break;
            }

            if (intervaloPollMs > 0) {
                await esperar(intervaloPollMs);
            } else {
                await Promise.resolve();
            }
        }
        return clonarJob(job);
    }

    /**
     * Executa o ciclo completo de um job a partir da fila.
     * @param {RegistroJob} job
     * @returns {Promise<RegistroJob>}
     */
    function iniciarExecucao(job) {
        const promessa = (async () => {
            try {
                if (job.state === ESTADOS_JOB.QUEUED) {
                    transicionar(job, ESTADOS_JOB.RUNNING, { error: null });
                }

                if (!job.remoteJobId) {
                    /** @type {RespostaInicioJob} */
                    let inicio;
                    try {
                        inicio = await cliente.iniciarJob({
                            ...job.request,
                            idempotencyKey: job.idempotencyKey,
                            attemptToken: job.attemptToken,
                        });
                    } catch (err) {
                        const erro = classificarErroProcessador(err);
                        if (!ehEstadoTerminal(job.state)) {
                            transicionar(job, ESTADOS_JOB.FAILED, {
                                result: null,
                                error: erro,
                            });
                        }
                        return clonarJob(job);
                    }

                    if (!inicio || typeof inicio.jobId !== 'string' || inicio.jobId.length === 0) {
                        transicionar(job, ESTADOS_JOB.FAILED, {
                            result: null,
                            error: criarErroJob(CODIGOS_ERRO_JOB.ERRO_PROCESSADOR, 'Processador não retornou jobId válido.', false),
                        });
                        return clonarJob(job);
                    }

                    job.remoteJobId = inicio.jobId;
                    job.updatedAt = agora();

                    // Se cancelamento foi pedido enquanto `iniciarJob` estava em voo, envia cancelamento agora.
                    if (job.cancelRequested && job.state === ESTADOS_JOB.CANCELLING) {
                        try {
                            const respCancel = await cliente.cancelar(job.remoteJobId);
                            const estadoCancel = lerEstadoRemoto(respCancel);
                            if (estadoCancel === 'completed') {
                                rejeitarConclusaoTardia(job);
                                return clonarJob(job);
                            }
                            if (estadoCancel === 'cancelled') {
                                transicionar(job, ESTADOS_JOB.CANCELLED, {
                                    result: null,
                                    error: criarErroJob(CODIGOS_ERRO_JOB.CANCELADO, 'Job cancelado.', false),
                                });
                                return clonarJob(job);
                            }
                        } catch (err) {
                            transicionar(job, ESTADOS_JOB.UNCERTAIN, {
                                result: null,
                                error: classificarErroProcessador(err),
                            });
                            return clonarJob(job);
                        }
                    }

                    const estadoInicio = lerEstadoRemoto(inicio);
                    if (estadoInicio === 'completed') {
                        await coletarEValidarResultado(job);
                        return clonarJob(job);
                    }
                    if (estadoInicio === 'cancelled') {
                        transicionar(job, ESTADOS_JOB.CANCELLED, {
                            result: null,
                            error: criarErroJob(CODIGOS_ERRO_JOB.CANCELADO, 'Job cancelado.', false),
                        });
                        return clonarJob(job);
                    }
                    if (estadoInicio === 'failed') {
                        transicionar(job, ESTADOS_JOB.FAILED, {
                            result: null,
                            error: criarErroJob(CODIGOS_ERRO_JOB.ERRO_PROCESSADOR, 'Job falhou ao iniciar.', false),
                        });
                        return clonarJob(job);
                    }
                }

                return await acompanharJobRemoto(job);
            } finally {
                execucoesEmCurso.delete(job.localJobId);
                processarProximo();
            }
        })();

        execucoesEmCurso.set(job.localJobId, promessa);
        return promessa;
    }

    /**
     * Promove o próximo job da fila quando há slot disponível.
     */
    function processarProximo() {
        while (contarAtivos() < maxConcurrent) {
            let proximo = null;
            for (const id of ordem) {
                const candidato = jobs.get(id);
                if (candidato && candidato.state === ESTADOS_JOB.QUEUED) {
                    proximo = candidato;
                    break;
                }
            }
            if (!proximo) break;
            iniciarExecucao(proximo);
        }
    }

    /**
     * Enfileira um pedido de job. Respeita idempotência e limite de concorrência.
     * @param {PedidoJob} pedido
     * @returns {{ job: RegistroJob, deduplicado: boolean }}
     */
    function enfileirar(pedido) {
        const validacao = validarPedido(pedido);
        if (!validacao.ok) {
            throw validacao.erro;
        }

        const idempotencyKey = calcularChaveIdempotencia(validacao.pedido);
        const existente = encontrarPorIdempotencia(idempotencyKey);
        if (existente) {
            return { job: clonarJob(existente), deduplicado: true };
        }

        const timestamp = agora();
        /** @type {RegistroJob} */
        const novo = {
            localJobId: gerarId('job'),
            remoteJobId: null,
            attemptToken: gerarId('att'),
            idempotencyKey,
            request: structuredClone(validacao.pedido),
            state: ESTADOS_JOB.QUEUED,
            progress: 0,
            cancelRequested: false,
            lateResultIgnored: false,
            resultRegistered: false,
            result: null,
            error: null,
            createdAt: timestamp,
            updatedAt: timestamp,
        };

        jobs.set(novo.localJobId, novo);
        ordem.push(novo.localJobId);
        if (typeof aoMudarEstado === 'function') {
            aoMudarEstado(clonarJob(novo), null);
        }
        processarProximo();
        return { job: clonarJob(novo), deduplicado: false };
    }

    /**
     * Solicita o cancelamento de um job e reconcilia até estado terminal.
     * @param {string} localJobId
     * @returns {Promise<RegistroJob>}
     */
    async function cancelar(localJobId) {
        const job = jobs.get(localJobId);
        if (!job) {
            throw criarErroJob(CODIGOS_ERRO_JOB.JOB_NAO_ENCONTRADO, `Job "${localJobId}" não encontrado.`, false);
        }

        if (ehEstadoTerminal(job.state)) {
            return clonarJob(job);
        }

        job.cancelRequested = true;

        if (job.state === ESTADOS_JOB.QUEUED) {
            transicionar(job, ESTADOS_JOB.CANCELLED, {
                result: null,
                error: criarErroJob(CODIGOS_ERRO_JOB.CANCELADO, 'Job cancelado antes de iniciar.', false),
            });
            return clonarJob(job);
        }

        if (job.state === ESTADOS_JOB.RUNNING) {
            transicionar(job, ESTADOS_JOB.CANCELLING, { cancelRequested: true });
        }

        if (job.remoteJobId) {
            try {
                const resp = await cliente.cancelar(job.remoteJobId);
                const estadoCancel = lerEstadoRemoto(resp);
                if (estadoCancel === 'completed') {
                    if (!ehEstadoTerminal(job.state)) {
                        rejeitarConclusaoTardia(job);
                    }
                    return clonarJob(job);
                }
                if (estadoCancel === 'cancelled') {
                    if (!ehEstadoTerminal(job.state)) {
                        transicionar(job, ESTADOS_JOB.CANCELLED, {
                            result: null,
                            error: criarErroJob(CODIGOS_ERRO_JOB.CANCELADO, 'Job cancelado.', false),
                        });
                    }
                    return clonarJob(job);
                }
                if (estadoCancel === 'failed') {
                    if (!ehEstadoTerminal(job.state)) {
                        transicionar(job, ESTADOS_JOB.FAILED, {
                            result: null,
                            error: criarErroJob(CODIGOS_ERRO_JOB.ERRO_PROCESSADOR, 'Falha ao cancelar job no processador.', false),
                        });
                    }
                    return clonarJob(job);
                }
            } catch (err) {
                if (!ehEstadoTerminal(job.state)) {
                    transicionar(job, ESTADOS_JOB.UNCERTAIN, {
                        result: null,
                        error: classificarErroProcessador(err),
                    });
                }
                return clonarJob(job);
            }
        }

        const emCurso = execucoesEmCurso.get(localJobId);
        if (emCurso) {
            await emCurso;
        }
        return clonarJob(job);
    }

    /**
     * Aguarda um job atingir estado terminal.
     * @param {string} localJobId
     * @returns {Promise<RegistroJob>}
     */
    async function aguardar(localJobId) {
        const job = jobs.get(localJobId);
        if (!job) {
            throw criarErroJob(CODIGOS_ERRO_JOB.JOB_NAO_ENCONTRADO, `Job "${localJobId}" não encontrado.`, false);
        }
        while (!ehEstadoTerminal(job.state)) {
            const emCurso = execucoesEmCurso.get(localJobId);
            if (emCurso) {
                await emCurso;
            } else {
                // Job ainda está em `queued` esperando outro terminar.
                const ativos = [...execucoesEmCurso.values()];
                if (ativos.length === 0) {
                    processarProximo();
                    if (!execucoesEmCurso.has(localJobId)) break;
                } else {
                    await Promise.race(ativos);
                }
            }
        }
        return clonarJob(job);
    }

    /**
     * Executa `callback` no máximo uma vez para um job concluído, válido e não cancelado.
     * @param {string} localJobId
     * @param {(resultado: any, job: RegistroJob) => void} callback
     * @returns {{ registrado: boolean, motivo?: string, erro?: ErroJob }}
     */
    function registrarResultadoConfirmado(localJobId, callback) {
        const job = jobs.get(localJobId);
        if (!job) {
            return {
                registrado: false,
                motivo: 'nao_encontrado',
                erro: criarErroJob(CODIGOS_ERRO_JOB.JOB_NAO_ENCONTRADO, `Job "${localJobId}" não encontrado.`, false),
            };
        }
        if (job.resultRegistered) {
            return { registrado: false, motivo: 'ja_registrado' };
        }
        if (job.cancelRequested || job.lateResultIgnored || job.state !== ESTADOS_JOB.COMPLETED || job.result === null) {
            return {
                registrado: false,
                motivo: 'estado_invalido',
                erro: job.error ?? criarErroJob(
                    CODIGOS_ERRO_JOB.ESTADO_INCERTO,
                    `Resultado não pode ser registrado no estado "${job.state}".`,
                    false,
                ),
            };
        }

        job.resultRegistered = true;
        job.updatedAt = agora();
        callback(structuredClone(job.result), clonarJob(job));
        return { registrado: true };
    }

    /**
     * Retorna cópia do registro de um job.
     * @param {string} localJobId
     * @returns {RegistroJob | null}
     */
    function obterJob(localJobId) {
        const job = jobs.get(localJobId);
        return job ? clonarJob(job) : null;
    }

    /**
     * Lista todos os jobs na ordem de enfileiramento.
     * @returns {RegistroJob[]}
     */
    function listarJobs() {
        return ordem.map((id) => clonarJob(/** @type {RegistroJob} */ (jobs.get(id))));
    }

    /**
     * Exporta snapshot serializável do estado atual da fila para persistência.
     * @returns {SnapshotFilaJobs}
     */
    function exportarEstadoFila() {
        return {
            version: VERSAO_SNAPSHOT_FILA,
            maxConcurrent,
            jobs: listarJobs(),
        };
    }

    /**
     * Hidrata um registro vindo de snapshot (uso interno da reconciliação).
     * @param {RegistroJob} registro
     */
    function _hidratarJob(registro) {
        const copia = clonarJob(registro);
        jobs.set(copia.localJobId, copia);
        ordem.push(copia.localJobId);
    }

    /**
     * Reconcilia um job hidratado contra o backend após reinício.
     * @param {string} localJobId
     * @returns {Promise<RegistroJob>}
     */
    async function _reconciliarJob(localJobId) {
        const job = jobs.get(localJobId);
        if (!job) {
            throw criarErroJob(CODIGOS_ERRO_JOB.JOB_NAO_ENCONTRADO, `Job "${localJobId}" não encontrado.`, false);
        }
        if (ehEstadoTerminal(job.state)) {
            return clonarJob(job);
        }

        // Job em fila que nunca saiu para o backend:
        if (job.state === ESTADOS_JOB.QUEUED && !job.remoteJobId) {
            if (job.cancelRequested) {
                transicionar(job, ESTADOS_JOB.CANCELLED, {
                    result: null,
                    error: criarErroJob(CODIGOS_ERRO_JOB.CANCELADO, 'Job cancelado antes de iniciar.', false),
                });
            }
            return clonarJob(job);
        }

        // Job em execução/cancelamento sem remoteJobId conhecido: não dá para confirmar estado.
        if (!job.remoteJobId) {
            transicionar(job, ESTADOS_JOB.UNCERTAIN, {
                result: null,
                error: criarErroJob(
                    CODIGOS_ERRO_JOB.ESTADO_INCERTO,
                    'Job ativo sem remoteJobId após reinício; estado classificado como incerto.',
                    false,
                ),
            });
            return clonarJob(job);
        }

        /** @type {RespostaEstadoJob} */
        let resp;
        try {
            resp = await cliente.estado(job.remoteJobId);
        } catch (err) {
            transicionar(job, ESTADOS_JOB.UNCERTAIN, {
                result: null,
                error: criarErroJob(
                    CODIGOS_ERRO_JOB.ESTADO_INCERTO,
                    'Não foi possível consultar o processador após reinício; resultado classificado como incerto.',
                    true,
                    { causa: classificarErroProcessador(err) },
                ),
            });
            return clonarJob(job);
        }

        const estadoRemoto = resp?.state;
        if (estadoRemoto === 'completed') {
            if (job.cancelRequested || job.state === ESTADOS_JOB.CANCELLING) {
                rejeitarConclusaoTardia(job);
            } else {
                await coletarEValidarResultado(job);
            }
            return clonarJob(job);
        }

        if (estadoRemoto === 'cancelled') {
            transicionar(job, ESTADOS_JOB.CANCELLED, {
                result: null,
                error: job.error ?? criarErroJob(CODIGOS_ERRO_JOB.CANCELADO, 'Job cancelado.', false),
            });
            return clonarJob(job);
        }

        if (estadoRemoto === 'failed') {
            const erro = resp?.error
                ? classificarErroProcessador(resp.error)
                : criarErroJob(CODIGOS_ERRO_JOB.ERRO_PROCESSADOR, 'Job falhou no processador.', false);
            transicionar(job, ESTADOS_JOB.FAILED, {
                result: null,
                error: erro,
            });
            return clonarJob(job);
        }

        if (estadoRemoto === 'running' || estadoRemoto === 'queued' || estadoRemoto === 'cancelling') {
            if (job.cancelRequested || job.state === ESTADOS_JOB.CANCELLING) {
                if (job.state === ESTADOS_JOB.RUNNING) {
                    transicionar(job, ESTADOS_JOB.CANCELLING, { cancelRequested: true });
                }
                await cancelar(job.localJobId);
                if (!ehEstadoTerminal(job.state) && !execucoesEmCurso.has(job.localJobId)) {
                    await iniciarExecucao(job);
                }
            } else {
                if (job.state === ESTADOS_JOB.QUEUED) {
                    transicionar(job, ESTADOS_JOB.RUNNING);
                }
                iniciarExecucao(job);
            }
            return clonarJob(job);
        }

        // Qualquer outro estado (unknown, not_found, vazio): nunca presumir sucesso.
        transicionar(job, ESTADOS_JOB.UNCERTAIN, {
            result: null,
            error: criarErroJob(
                CODIGOS_ERRO_JOB.ESTADO_INCERTO,
                'Processador não reconheceu o job após reinício; classificado como incerto.',
                false,
                { remoteJobId: job.remoteJobId, remoteState: estadoRemoto ?? null },
            ),
        });
        return clonarJob(job);
    }

    return {
        enfileirar,
        cancelar,
        aguardar,
        registrarResultadoConfirmado,
        obterJob,
        listarJobs,
        exportarEstadoFila,
        _hidratarJob,
        _reconciliarJob,
        _processarProximo: processarProximo,
    };
}

/**
 * Reconcilia uma fila a partir de um snapshot salvo após reinício da aplicação.
 * Nunca presume sucesso para jobs desconhecidos ou quando o processador está inacessível.
 * @param {SnapshotFilaJobs} snapshot
 * @param {ClienteProcessador} cliente
 * @param {OpcoesFilaJobs} [opcoes]
 */
export async function reconciliarAposReinicio(snapshot, cliente, opcoes = {}) {
    const fila = criarFilaJobs(cliente, {
        ...opcoes,
        maxConcurrent: opcoes.maxConcurrent ?? snapshot?.maxConcurrent ?? 1,
    });

    const lista = Array.isArray(snapshot?.jobs) ? snapshot.jobs : [];
    for (const item of lista) {
        fila._hidratarJob(item);
    }

    /** @type {RegistroJob[]} */
    const reconciliados = [];
    for (const item of lista) {
        const atualizado = await fila._reconciliarJob(item.localJobId);
        reconciliados.push(atualizado);
    }

    fila._processarProximo();
    return { fila, reconciliados };
}
