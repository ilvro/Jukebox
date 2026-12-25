// @ts-check
// Adaptador de execução de separação de instrumentos (IN07b).
// Liga o domínio puro (`separacao.mjs`) ao cliente do processador (`processador.js`),
// à fila de jobs (`jobs.mjs`) e ao cache verificável (`cache.js`).
// Nunca altera a fonte original nem publica automaticamente.

import {
    CODIGOS_SEPARACAO,
    estimarCustoSeparacao,
    planejarAmpliacaoCompleta,
    planejarAmostraSeparacao,
} from './separacao.mjs';
import { CODIGOS_PROCESSADOR } from './processador.js';
import { ESTADOS_JOB } from './jobs.mjs';
import { calcularChaveCacheProcessador, CODIGOS_CACHE } from './cache.js';
import { sha256Hex } from './derivados.mjs';

/** @typedef {import('./processador.js').ClienteProcessador} ClienteProcessador */
/** @typedef {import('./processador.js').CapacidadesProcessador} CapacidadesProcessador */
/** @typedef {import('./processador.js').ModeloCapacidade} ModeloCapacidade */
/** @typedef {import('./processador.js').ResultadoJob} ResultadoJob */
/** @typedef {import('./jobs.mjs').RegistroJob} RegistroJob */
/** @typedef {import('./cache.js').InventarioResultado} InventarioResultado */
/** @typedef {import('./cache.js').EntradaCachePublicada} EntradaCachePublicada */
/** @typedef {import('./separacao.mjs').EspecificacaoModeloSeparacao} EspecificacaoModeloSeparacao */
/** @typedef {import('./separacao.mjs').PoliticaJanelaSeparacao} PoliticaJanelaSeparacao */
/** @typedef {import('./separacao.mjs').PlanoAmostraSeparacao} PlanoAmostraSeparacao */
/** @typedef {import('./separacao.mjs').PlanoAmpliacaoCompleta} PlanoAmpliacaoCompleta */
/** @typedef {import('./separacao.mjs').EstimativaCustoSeparacao} EstimativaCustoSeparacao */
/** @typedef {import('./separacao.mjs').IntervaloSeparacao} IntervaloSeparacao */

/**
 * @typedef {'verificando-capacidades'
 *   | 'planejando'
 *   | 'registrando-midia'
 *   | 'enfileirando'
 *   | 'processando'
 *   | 'validando-cache'
 *   | 'concluido'} EtapaSeparacao
 */

/**
 * @typedef {{
 *   etapa: EtapaSeparacao,
 *   progresso: number,
 *   detalhes?: Record<string, unknown>,
 * }} EventoProgressoSeparacao
 */

/**
 * @typedef {{
 *   id?: string,
 *   blob: Blob,
 *   hash: string,
 *   sampleRate: number,
 *   channels: number,
 *   duracaoFrames: number,
 *   origemProjetoFrame?: number,
 * }} FonteSeparacao
 */

/**
 * @typedef {{
 *   id?: string,
 *   version?: string,
 *   tool?: string,
 *   weightsHash?: string | null,
 *   windowFrames?: number,
 *   overlapFrames?: number,
 *   contextBeforeFrames?: number,
 *   contextAfterFrames?: number,
 *   maxLatencyFrames?: number,
 *   numStems?: number,
 *   fatorTempoCpu?: number,
 *   fatorTempoGpu?: number,
 * }} OpcoesModeloSeparacao
 */

/**
 * @typedef {{
 *   limiteBytesTrabalho?: number,
 *   limiteBytesArquivo?: number,
 *   numStemsSaida?: number,
 * }} OpcoesOrcamentoSeparacao
 */

export const ETAPAS_SEPARACAO = Object.freeze([
    'verificando-capacidades',
    'planejando',
    'registrando-midia',
    'enfileirando',
    'processando',
    'validando-cache',
    'concluido',
]);

export const CODIGOS_EXECUCAO_SEPARACAO = Object.freeze({
    ...CODIGOS_SEPARACAO,
    PROCESSADOR_INDISPONIVEL: CODIGOS_PROCESSADOR.PROCESSADOR_INDISPONIVEL,
    OPERACAO_NAO_SUPORTADA: 'OPERACAO_NAO_SUPORTADA',
    ALVO_NAO_SUPORTADO: 'ALVO_NAO_SUPORTADO',
    MODELO_NAO_ENCONTRADO: 'MODELO_NAO_ENCONTRADO',
    CANCELADO: 'CANCELADO',
    FALHA_CACHE: 'FALHA_CACHE',
    FALHA_JOB: 'FALHA_JOB',
});

const encoderUtf8 = new TextEncoder();

/**
 * Emite evento de progresso de forma segura.
 * @param {((ev: EventoProgressoSeparacao) => void) | undefined} aoProgresso
 * @param {EtapaSeparacao} etapa
 * @param {number} progresso
 * @param {Record<string, unknown>} [detalhes]
 */
function emitirProgresso(aoProgresso, etapa, progresso, detalhes) {
    if (typeof aoProgresso === 'function') {
        aoProgresso({
            etapa,
            progresso: Math.max(0, Math.min(1, progresso)),
            ...(detalhes !== undefined ? { detalhes } : {}),
        });
    }
}

/**
 * Resolve o modelo de separação nas capacidades declaradas e verifica suporte ao alvo.
 * @param {CapacidadesProcessador} caps
 * @param {string} alvo
 * @param {OpcoesModeloSeparacao | undefined} modeloSolicitado
 * @returns {{ ok: true, modelo: { id: string, version: string, tool: string, weightsHash: string | null } }
 *   | { ok: false, codigo: string, mensagem: string, detalhes?: Record<string, unknown> }}
 */
function verificarCapacidadesEModelo(caps, alvo, modeloSolicitado) {
    if (!caps || caps.available !== true) {
        return {
            ok: false,
            codigo: CODIGOS_EXECUCAO_SEPARACAO.PROCESSADOR_INDISPONIVEL,
            mensagem: caps?.reason ?? 'Processador opcional indisponível.',
        };
    }

    if (!Array.isArray(caps.operations) || !caps.operations.includes('separacao')) {
        return {
            ok: false,
            codigo: CODIGOS_EXECUCAO_SEPARACAO.OPERACAO_NAO_SUPORTADA,
            mensagem: 'O processador não declara suporte à operação "separacao".',
            detalhes: { operacoesSuportadas: caps.operations ?? [] },
        };
    }

    if (typeof alvo !== 'string' || alvo.trim().length === 0) {
        return {
            ok: false,
            codigo: CODIGOS_EXECUCAO_SEPARACAO.PARAMETRO_INVALIDO,
            mensagem: 'Alvo de separação deve ser uma string não vazia.',
        };
    }

    const modelosSeparacao = Array.isArray(caps.models)
        ? caps.models.filter((m) => m.operation === 'separacao')
        : [];

    /** @type {ModeloCapacidade | undefined} */
    let modeloEncontrado;
    if (modeloSolicitado?.id) {
        modeloEncontrado = modelosSeparacao.find(
            (m) => m.id === modeloSolicitado.id && (!modeloSolicitado.version || m.version === modeloSolicitado.version),
        );
        if (!modeloEncontrado) {
            return {
                ok: false,
                codigo: CODIGOS_EXECUCAO_SEPARACAO.MODELO_NAO_ENCONTRADO,
                mensagem: `Modelo de separação "${modeloSolicitado.id}" não encontrado nas capacidades do processador.`,
                detalhes: { modelosDisponiveis: modelosSeparacao.map((m) => m.id) },
            };
        }
    } else {
        modeloEncontrado = modelosSeparacao[0];
    }

    const alvosModelo = Array.isArray(modeloEncontrado?.targets) && modeloEncontrado.targets.length > 0
        ? modeloEncontrado.targets
        : null;
    const alvosGlobais = Array.isArray(caps.targets) ? caps.targets : [];
    const alvosSuportados = alvosModelo ?? alvosGlobais;

    if (!alvosSuportados.includes(alvo)) {
        return {
            ok: false,
            codigo: CODIGOS_EXECUCAO_SEPARACAO.ALVO_NAO_SUPORTADO,
            mensagem: `Alvo "${alvo}" não suportado pelo processador/modelo atual.`,
            detalhes: { alvo, alvosSuportados },
        };
    }

    const id = modeloEncontrado?.id ?? modeloSolicitado?.id ?? 'separador-padrao';
    const version = modeloEncontrado?.version ?? modeloSolicitado?.version ?? '1.0.0';
    const tool = modeloSolicitado?.tool ?? id;
    const weightsHash = modeloEncontrado?.sha256 ?? modeloSolicitado?.weightsHash ?? null;

    return {
        ok: true,
        modelo: { id, version, tool, weightsHash },
    };
}

/**
 * Converte um resultado de job do processador em `InventarioResultado` verificável pelo `cache.js`.
 * @param {any} resultadoJob
 * @param {{
 *   sampleRate: number,
 *   channels: number,
 *   startFrame: number,
 *   endFrame: number,
 *   metadados?: Record<string, unknown>,
 * }} contexto
 * @returns {InventarioResultado}
 */
function montarInventarioParaCache(resultadoJob, contexto) {
    const saidasBrutas = Array.isArray(resultadoJob?.outputs) ? resultadoJob.outputs : [];
    const outputs = saidasBrutas.map((/** @type {any} */ item, /** @type {number} */ indice) => {
        if (item?.bytes instanceof Uint8Array && typeof item?.hash === 'string') {
            return {
                id: item.id ?? `saida_${indice}`,
                name: item.name ?? item.id ?? `saida_${indice}`,
                hash: item.hash,
                bytes: item.bytes,
                expectedBytes: item.expectedBytes ?? item.bytes.byteLength,
                sampleRate: item.sampleRate ?? contexto.sampleRate,
                channels: item.channels ?? contexto.channels,
                durationFrames: item.durationFrames ?? item.frames ?? (contexto.endFrame - contexto.startFrame),
                startFrame: contexto.startFrame,
                endFrame: contexto.endFrame,
                format: item.format,
            };
        }

        // Backends de metadados (ex.: `criarClienteProcessadorMock`) retornam `bytes: number` e `sha256`.
        // Serializamos o descritor determinístico para armazenar e validar integridade no cache.
        const descritor = JSON.stringify({
            id: item?.id ?? `saida_${indice}`,
            kind: item?.kind ?? 'audio',
            format: item?.format ?? 'wav-pcm16',
            remoteSha256: item?.sha256 ?? null,
            remoteBytes: typeof item?.bytes === 'number' ? item.bytes : 0,
            sampleRate: item?.sampleRate ?? contexto.sampleRate,
            channels: item?.channels ?? contexto.channels,
            frames: item?.frames ?? (contexto.endFrame - contexto.startFrame),
        });
        const bytes = encoderUtf8.encode(descritor);
        const hash = sha256Hex(bytes);

        return {
            id: item?.id ?? `saida_${indice}`,
            name: item?.id ?? `saida_${indice}`,
            hash,
            bytes,
            expectedBytes: bytes.byteLength,
            sampleRate: item?.sampleRate ?? contexto.sampleRate,
            channels: item?.channels ?? contexto.channels,
            durationFrames: item?.frames ?? (contexto.endFrame - contexto.startFrame),
            startFrame: contexto.startFrame,
            endFrame: contexto.endFrame,
            format: item?.format ?? 'wav-pcm16',
        };
    });

    return {
        outputs,
        sampleRate: contexto.sampleRate,
        channels: contexto.channels,
        startFrame: contexto.startFrame,
        endFrame: contexto.endFrame,
        durationFrames: contexto.endFrame - contexto.startFrame,
        metadados: {
            ...(contexto.metadados ?? {}),
            jobId: resultadoJob?.jobId ?? null,
            mediaId: resultadoJob?.mediaId ?? null,
            remoteOutputs: saidasBrutas,
        },
    };
}

/**
 * Conecta `AbortSignal` ao cancelamento de um job na fila.
 * @param {AbortSignal | undefined} signal
 * @param {ReturnType<typeof import('./jobs.mjs').criarFilaJobs>} fila
 * @param {string} localJobId
 * @returns {() => void}
 */
function vincularCancelamentoSignal(signal, fila, localJobId) {
    if (!signal) return () => {};
    const aoAbortar = () => {
        fila.cancelar(localJobId).catch(() => {});
    };
    if (signal.aborted) {
        aoAbortar();
        return () => {};
    }
    signal.addEventListener('abort', aoAbortar, { once: true });
    return () => {
        signal.removeEventListener('abort', aoAbortar);
    };
}

/**
 * Cria o executor de separação ligando `separacao.mjs`, `processador.js`, `jobs.mjs` e `cache.js`.
 *
 * @param {{
 *   cliente: ClienteProcessador,
 *   fila: ReturnType<typeof import('./jobs.mjs').criarFilaJobs>,
 *   cache?: ReturnType<typeof import('./cache.js').criarCacheResultados> | null,
 * }} dependencias
 */
export function criarExecutorSeparacao({ cliente, fila, cache = null }) {
    if (!cliente || typeof cliente.capacidades !== 'function') {
        throw new TypeError('criarExecutorSeparacao exige um cliente de processador válido.');
    }
    if (!fila || typeof fila.enfileirar !== 'function') {
        throw new TypeError('criarExecutorSeparacao exige uma fila de jobs válida.');
    }

    /**
     * Executa a separação de uma amostra (10–30 s ou fonte menor inteira) antes de qualquer
     * processamento do arquivo completo. Reutiliza cache quando disponível e nunca altera
     * a fonte original nem publica automaticamente.
     *
     * @param {{
     *   fonte: FonteSeparacao,
     *   selecao: { startFrame: number, endFrame: number },
     *   modelo?: OpcoesModeloSeparacao,
     *   alvo: string,
     *   aoProgresso?: (ev: EventoProgressoSeparacao) => void,
     *   aoEnfileirar?: (job: RegistroJob) => void,
     *   signal?: AbortSignal,
     *   opcoesOrcamento?: OpcoesOrcamentoSeparacao,
     * }} opcoes
     */
    async function executarAmostra(opcoes) {
        const {
            fonte,
            selecao,
            modelo,
            alvo,
            aoProgresso,
            aoEnfileirar,
            signal,
            opcoesOrcamento = {},
        } = opcoes;

        const baseSegura = {
            publicadoAutomaticamente: false,
            fonteOriginalAlterada: false,
        };

        if (signal?.aborted) {
            return {
                ok: false,
                cancelado: true,
                codigo: CODIGOS_EXECUCAO_SEPARACAO.CANCELADO,
                mensagem: 'Execução da amostra cancelada antes de iniciar.',
                ...baseSegura,
            };
        }

        // 1. Verificar capacidades e alvo suportado
        emitirProgresso(aoProgresso, 'verificando-capacidades', 0.05, { alvo });
        let caps;
        try {
            caps = await cliente.capacidades(signal);
        } catch (err) {
            const cancelado = Boolean(signal?.aborted) || /** @type {any} */ (err)?.codigo === CODIGOS_PROCESSADOR.CANCELADO;
            return {
                ok: false,
                cancelado,
                codigo: cancelado ? CODIGOS_EXECUCAO_SEPARACAO.CANCELADO : CODIGOS_EXECUCAO_SEPARACAO.PROCESSADOR_INDISPONIVEL,
                mensagem: err instanceof Error ? err.message : String(err),
                ...baseSegura,
            };
        }

        const capCheck = verificarCapacidadesEModelo(caps, alvo, modelo);
        if (!capCheck.ok) {
            return {
                ok: false,
                cancelado: false,
                codigo: capCheck.codigo,
                mensagem: capCheck.mensagem,
                detalhes: capCheck.detalhes,
                capacidades: caps,
                ...baseSegura,
            };
        }

        // 2. Planejar amostra, margens de contexto e orçamento ST03
        emitirProgresso(aoProgresso, 'planejando', 0.15, { alvo, modelo: capCheck.modelo.id });
        const planRes = planejarAmostraSeparacao({
            selecao,
            duracaoFonteFrames: fonte.duracaoFrames,
            sampleRate: fonte.sampleRate,
            channels: fonte.channels,
            origemProjetoFrame: fonte.origemProjetoFrame ?? 0,
            modelo: {
                ...modelo,
                id: capCheck.modelo.id,
            },
        });
        if (!planRes.ok) {
            return {
                ok: false,
                cancelado: false,
                codigo: planRes.erro.codigo,
                mensagem: planRes.erro.mensagem,
                erro: planRes.erro,
                ...baseSegura,
            };
        }

        const plano = planRes.plano;
        const estimativa = estimarCustoSeparacao({
            duracaoFrames: plano.janelaComContexto.durationFrames,
            sampleRate: fonte.sampleRate,
            channels: fonte.channels,
            hardware: caps.hardware,
            modelo: { ...modelo, id: capCheck.modelo.id },
            bytesArquivo: fonte.blob?.size,
            numStemsSaida: opcoesOrcamento.numStemsSaida,
            limiteBytesTrabalho: opcoesOrcamento.limiteBytesTrabalho,
            limiteBytesArquivo: opcoesOrcamento.limiteBytesArquivo,
        });

        if (!estimativa.ok) {
            return {
                ok: false,
                cancelado: false,
                codigo: estimativa.erro.codigo,
                mensagem: estimativa.erro.mensagem,
                erro: estimativa.erro,
                plano,
                ...baseSegura,
            };
        }

        if (!estimativa.cabeNoOrcamento) {
            return {
                ok: false,
                cancelado: false,
                codigo: CODIGOS_SEPARACAO.ORCAMENTO_EXCEDIDO,
                mensagem: 'Amostra excede o orçamento ST03 do Studio; escolha um trecho menor.',
                plano,
                estimativa,
                trechoSugeridoFrames: estimativa.trechoSugeridoFrames,
                ...baseSegura,
            };
        }

        const chaveCache = calcularChaveCacheProcessador({
            sourceHash: fonte.hash,
            startFrame: plano.origemIntervalo.startFrame,
            endFrame: plano.origemIntervalo.endFrame,
            sampleRate: fonte.sampleRate,
            contextBeforeFrames: plano.contextBeforeFrames,
            contextAfterFrames: plano.contextAfterFrames,
            operation: 'separacao',
            protocolVersion: String(caps.protocolVersion),
            tool: capCheck.modelo.tool,
            model: capCheck.modelo.id,
            weightsHash: capCheck.modelo.weightsHash,
            parameters: {
                alvo,
                modo: 'amostra',
                version: capCheck.modelo.version,
            },
        });

        // Reutiliza cache se disponível e íntegro
        if (cache) {
            const emCache = cache.obter(chaveCache, {
                revalidar: true,
                esperado: {
                    sampleRate: fonte.sampleRate,
                    startFrame: plano.origemIntervalo.startFrame,
                    endFrame: plano.origemIntervalo.endFrame,
                    toleranciaQuadros: plano.contextBeforeFrames + plano.contextAfterFrames,
                },
            });
            if (emCache) {
                emitirProgresso(aoProgresso, 'validando-cache', 0.9, { cacheHit: true, chaveCache });
                emitirProgresso(aoProgresso, 'concluido', 1, { cacheHit: true, chaveCache });
                return {
                    ok: true,
                    reutilizadoCache: true,
                    deduplicado: false,
                    chaveCache,
                    plano,
                    estimativa,
                    resultado: emCache.inventario,
                    entradaCache: emCache,
                    origemIntervalo: { ...plano.origemIntervalo },
                    projetoIntervalo: { ...plano.projetoIntervalo },
                    alvo,
                    capacidades: caps,
                    ...baseSegura,
                };
            }
        }

        // 3. Registrar mídia
        emitirProgresso(aoProgresso, 'registrando-midia', 0.3, { bytes: fonte.blob?.size ?? 0 });
        let registroMidia;
        try {
            registroMidia = await cliente.registrarMidia(fonte.blob, fonte.hash, signal);
        } catch (err) {
            const cancelado = Boolean(signal?.aborted) || /** @type {any} */ (err)?.codigo === CODIGOS_PROCESSADOR.CANCELADO;
            return {
                ok: false,
                cancelado,
                codigo: cancelado ? CODIGOS_EXECUCAO_SEPARACAO.CANCELADO : (/** @type {any} */ (err)?.codigo ?? CODIGOS_EXECUCAO_SEPARACAO.FALHA_JOB),
                mensagem: err instanceof Error ? err.message : String(err),
                plano,
                estimativa,
                ...baseSegura,
            };
        }

        // 4. Enfileirar job
        emitirProgresso(aoProgresso, 'enfileirando', 0.45, {
            mediaId: registroMidia.mediaId,
            intervalo: plano.janelaComContexto,
        });

        const pedido = {
            mediaId: registroMidia.mediaId,
            operation: /** @type {const} */ ('separacao'),
            sampleRate: fonte.sampleRate,
            interval: {
                startFrame: plano.janelaComContexto.startFrame,
                endFrame: plano.janelaComContexto.endFrame,
                sampleRate: fonte.sampleRate,
            },
            tool: capCheck.modelo.tool,
            model: capCheck.modelo.id,
            version: capCheck.modelo.version,
            parameters: {
                alvo,
                modo: 'amostra',
                origemStartFrame: plano.origemIntervalo.startFrame,
                origemEndFrame: plano.origemIntervalo.endFrame,
                contextBeforeFrames: plano.contextBeforeFrames,
                contextAfterFrames: plano.contextAfterFrames,
            },
            idempotencyKey: chaveCache,
        };

        const { job, deduplicado } = fila.enfileirar(pedido);
        if (typeof aoEnfileirar === 'function') {
            aoEnfileirar(job);
        }
        const desvincularAbort = vincularCancelamentoSignal(signal, fila, job.localJobId);

        // 5. Processar
        emitirProgresso(aoProgresso, 'processando', 0.65, {
            localJobId: job.localJobId,
            deduplicado,
        });

        let jobFinal;
        try {
            jobFinal = await fila.aguardar(job.localJobId);
        } finally {
            desvincularAbort();
        }

        if (jobFinal.state !== ESTADOS_JOB.COMPLETED) {
            return {
                ok: false,
                cancelado: jobFinal.state === ESTADOS_JOB.CANCELLED,
                estadoJob: jobFinal.state,
                codigo: jobFinal.state === ESTADOS_JOB.CANCELLED
                    ? CODIGOS_EXECUCAO_SEPARACAO.CANCELADO
                    : (jobFinal.error?.code ?? CODIGOS_EXECUCAO_SEPARACAO.FALHA_JOB),
                mensagem: jobFinal.error?.message ?? `Job finalizado no estado "${jobFinal.state}".`,
                job: jobFinal,
                plano,
                estimativa,
                ...baseSegura,
            };
        }

        // 6. Validar e publicar no cache
        emitirProgresso(aoProgresso, 'validando-cache', 0.85, { chaveCache });
        /** @type {EntradaCachePublicada | null} */
        let entradaCache = null;

        if (cache) {
            const inventario = montarInventarioParaCache(jobFinal.result, {
                sampleRate: fonte.sampleRate,
                channels: fonte.channels,
                startFrame: plano.origemIntervalo.startFrame,
                endFrame: plano.origemIntervalo.endFrame,
                metadados: {
                    modo: 'amostra',
                    alvo,
                    projetoIntervalo: plano.projetoIntervalo,
                    origemIntervalo: plano.origemIntervalo,
                },
            });
            const stg = cache.prepararStaging(chaveCache, inventario);
            if (!stg.ok) {
                return {
                    ok: false,
                    cancelado: false,
                    codigo: stg.codigo ?? CODIGOS_CACHE.STAGING_INVALIDO,
                    mensagem: stg.mensagem ?? 'Falha ao gravar staging de cache.',
                    job: jobFinal,
                    plano,
                    estimativa,
                    ...baseSegura,
                };
            }
            const pub = cache.publicarStaging(/** @type {string} */ (stg.stagingId), {
                sampleRate: fonte.sampleRate,
                startFrame: plano.origemIntervalo.startFrame,
                endFrame: plano.origemIntervalo.endFrame,
                toleranciaQuadros: plano.contextBeforeFrames + plano.contextAfterFrames,
            });
            if (!pub.ok) {
                return {
                    ok: false,
                    cancelado: false,
                    codigo: /** @type {any} */ (pub).codigo ?? CODIGOS_EXECUCAO_SEPARACAO.FALHA_CACHE,
                    mensagem: /** @type {any} */ (pub).mensagem ?? 'Falha ao validar e publicar resultado no cache.',
                    job: jobFinal,
                    plano,
                    estimativa,
                    ...baseSegura,
                };
            }
            entradaCache = /** @type {any} */ (pub).entrada ?? null;
        }

        // 7. Concluído
        emitirProgresso(aoProgresso, 'concluido', 1, { chaveCache, localJobId: jobFinal.localJobId });

        return {
            ok: true,
            reutilizadoCache: false,
            deduplicado,
            chaveCache,
            job: jobFinal,
            plano,
            estimativa,
            resultado: jobFinal.result,
            entradaCache,
            origemIntervalo: { ...plano.origemIntervalo },
            projetoIntervalo: { ...plano.projetoIntervalo },
            alvo,
            capacidades: caps,
            ...baseSegura,
        };
    }

    /**
     * Amplia a separação para o arquivo completo em janelas sobrepostas.
     * Só executa após escuta/revisão da amostra e autorização explícita, respeitando
     * orçamento ST03, cancelamento e repetição idempotente.
     *
     * @param {{
     *   fonte: FonteSeparacao,
     *   modelo?: OpcoesModeloSeparacao,
     *   alvo: string,
     *   amostraRevisada: boolean,
     *   autorizacaoAmpliar: boolean,
     *   politicaJanela?: PoliticaJanelaSeparacao,
     *   aoProgresso?: (ev: EventoProgressoSeparacao) => void,
     *   aoEnfileirar?: (job: RegistroJob, janela: import('./separacao.mjs').JanelaAmpliacao) => void,
     *   signal?: AbortSignal,
     *   opcoesOrcamento?: OpcoesOrcamentoSeparacao,
     * }} opcoes
     */
    async function ampliarParaArquivoCompleto(opcoes) {
        const {
            fonte,
            modelo,
            alvo,
            amostraRevisada,
            autorizacaoAmpliar,
            politicaJanela = 'hann-overlap-add',
            aoProgresso,
            aoEnfileirar,
            signal,
            opcoesOrcamento = {},
        } = opcoes;

        const baseSegura = {
            publicadoAutomaticamente: false,
            fonteOriginalAlterada: false,
        };

        // Portão obrigatório antes de qualquer acesso ao processador
        if (!amostraRevisada || !autorizacaoAmpliar) {
            return {
                ok: false,
                cancelado: false,
                codigo: CODIGOS_SEPARACAO.AMPLIACAO_SEM_REVISAO,
                mensagem: 'Ampliação para o arquivo completo bloqueada: revise a amostra e autorize explicitamente antes de prosseguir.',
                ...baseSegura,
            };
        }

        if (signal?.aborted) {
            return {
                ok: false,
                cancelado: true,
                codigo: CODIGOS_EXECUCAO_SEPARACAO.CANCELADO,
                mensagem: 'Ampliação cancelada antes de iniciar.',
                ...baseSegura,
            };
        }

        // 1. Verificar capacidades
        emitirProgresso(aoProgresso, 'verificando-capacidades', 0.05, { alvo, modo: 'completo' });
        let caps;
        try {
            caps = await cliente.capacidades(signal);
        } catch (err) {
            const cancelado = Boolean(signal?.aborted) || /** @type {any} */ (err)?.codigo === CODIGOS_PROCESSADOR.CANCELADO;
            return {
                ok: false,
                cancelado,
                codigo: cancelado ? CODIGOS_EXECUCAO_SEPARACAO.CANCELADO : CODIGOS_EXECUCAO_SEPARACAO.PROCESSADOR_INDISPONIVEL,
                mensagem: err instanceof Error ? err.message : String(err),
                ...baseSegura,
            };
        }

        const capCheck = verificarCapacidadesEModelo(caps, alvo, modelo);
        if (!capCheck.ok) {
            return {
                ok: false,
                cancelado: false,
                codigo: capCheck.codigo,
                mensagem: capCheck.mensagem,
                detalhes: capCheck.detalhes,
                capacidades: caps,
                ...baseSegura,
            };
        }

        // 2. Planejar ampliação completa em janelas sobrepostas + checar orçamento ST03
        emitirProgresso(aoProgresso, 'planejando', 0.15, { alvo, modo: 'completo' });
        const planRes = planejarAmpliacaoCompleta({
            duracaoFonteFrames: fonte.duracaoFrames,
            sampleRate: fonte.sampleRate,
            channels: fonte.channels,
            modelo: { ...modelo, id: capCheck.modelo.id },
            amostraRevisada,
            autorizacaoAmpliar,
            hardware: caps.hardware,
            politicaJanela,
            bytesArquivo: fonte.blob?.size,
            numStemsSaida: opcoesOrcamento.numStemsSaida,
            limiteBytesTrabalho: opcoesOrcamento.limiteBytesTrabalho,
            limiteBytesArquivo: opcoesOrcamento.limiteBytesArquivo,
        });

        if (!planRes.ok) {
            return {
                ok: false,
                cancelado: false,
                codigo: planRes.erro.codigo,
                mensagem: planRes.erro.mensagem,
                erro: planRes.erro,
                estimativa: planRes.estimativa,
                trechoSugeridoFrames: planRes.estimativa?.trechoSugeridoFrames ?? null,
                ...baseSegura,
            };
        }

        const plano = planRes.plano;
        const origemProjetoFrame = fonte.origemProjetoFrame ?? 0;
        /** @type {IntervaloSeparacao} */
        const origemIntervalo = {
            startFrame: 0,
            endFrame: fonte.duracaoFrames,
            durationFrames: fonte.duracaoFrames,
        };
        /** @type {IntervaloSeparacao} */
        const projetoIntervalo = {
            startFrame: origemProjetoFrame,
            endFrame: origemProjetoFrame + fonte.duracaoFrames,
            durationFrames: fonte.duracaoFrames,
        };

        const chaveCache = calcularChaveCacheProcessador({
            sourceHash: fonte.hash,
            startFrame: 0,
            endFrame: fonte.duracaoFrames,
            sampleRate: fonte.sampleRate,
            contextBeforeFrames: 0,
            contextAfterFrames: 0,
            operation: 'separacao',
            protocolVersion: String(caps.protocolVersion),
            tool: capCheck.modelo.tool,
            model: capCheck.modelo.id,
            weightsHash: capCheck.modelo.weightsHash,
            parameters: {
                alvo,
                modo: 'completo',
                politicaJanela: plano.politicaJanela,
                windowFrames: plano.windowFrames,
                overlapFrames: plano.overlapFrames,
                version: capCheck.modelo.version,
            },
        });

        if (cache) {
            const emCache = cache.obter(chaveCache, {
                revalidar: true,
                esperado: {
                    sampleRate: fonte.sampleRate,
                    startFrame: 0,
                    endFrame: fonte.duracaoFrames,
                },
            });
            if (emCache) {
                emitirProgresso(aoProgresso, 'validando-cache', 0.9, { cacheHit: true, chaveCache });
                emitirProgresso(aoProgresso, 'concluido', 1, { cacheHit: true, chaveCache });
                return {
                    ok: true,
                    reutilizadoCache: true,
                    chaveCache,
                    plano,
                    estimativa: plano.estimativa,
                    jobs: /** @type {RegistroJob[]} */ ([]),
                    resultadosJanelas: /** @type {any[]} */ ([]),
                    resultado: emCache.inventario,
                    entradaCache: emCache,
                    origemIntervalo,
                    projetoIntervalo,
                    alvo,
                    capacidades: caps,
                    ...baseSegura,
                };
            }
        }

        // 3. Registrar mídia
        emitirProgresso(aoProgresso, 'registrando-midia', 0.25, { bytes: fonte.blob?.size ?? 0 });
        let registroMidia;
        try {
            registroMidia = await cliente.registrarMidia(fonte.blob, fonte.hash, signal);
        } catch (err) {
            const cancelado = Boolean(signal?.aborted) || /** @type {any} */ (err)?.codigo === CODIGOS_PROCESSADOR.CANCELADO;
            return {
                ok: false,
                cancelado,
                codigo: cancelado ? CODIGOS_EXECUCAO_SEPARACAO.CANCELADO : (/** @type {any} */ (err)?.codigo ?? CODIGOS_EXECUCAO_SEPARACAO.FALHA_JOB),
                mensagem: err instanceof Error ? err.message : String(err),
                plano,
                estimativa: plano.estimativa,
                ...baseSegura,
            };
        }

        // 4 e 5. Enfileirar e processar janelas sobrepostas sequencialmente
        /** @type {RegistroJob[]} */
        const jobs = [];
        /** @type {any[]} */
        const resultadosJanelas = [];
        const totalJanelas = plano.janelas.length;

        for (let i = 0; i < totalJanelas; i++) {
            const janela = plano.janelas[i];
            if (signal?.aborted) {
                return {
                    ok: false,
                    cancelado: true,
                    codigo: CODIGOS_EXECUCAO_SEPARACAO.CANCELADO,
                    mensagem: `Ampliação cancelada antes da janela ${i + 1}/${totalJanelas}.`,
                    plano,
                    estimativa: plano.estimativa,
                    jobs,
                    ...baseSegura,
                };
            }

            const progressoBase = 0.3 + (0.55 * i) / totalJanelas;
            emitirProgresso(aoProgresso, 'enfileirando', progressoBase, {
                janelaIndice: janela.indice,
                totalJanelas,
                intervalo: { startFrame: janela.startFrame, endFrame: janela.endFrame },
            });

            const chaveJanela = calcularChaveCacheProcessador({
                sourceHash: fonte.hash,
                startFrame: janela.startFrame,
                endFrame: janela.endFrame,
                sampleRate: fonte.sampleRate,
                contextBeforeFrames: janela.overlapAntesFrames,
                contextAfterFrames: janela.overlapDepoisFrames,
                operation: 'separacao',
                protocolVersion: String(caps.protocolVersion),
                tool: capCheck.modelo.tool,
                model: capCheck.modelo.id,
                weightsHash: capCheck.modelo.weightsHash,
                parameters: {
                    alvo,
                    modo: 'janela',
                    janelaIndice: janela.indice,
                    politicaJanela: plano.politicaJanela,
                    version: capCheck.modelo.version,
                },
            });

            const pedido = {
                mediaId: registroMidia.mediaId,
                operation: /** @type {const} */ ('separacao'),
                sampleRate: fonte.sampleRate,
                interval: {
                    startFrame: janela.startFrame,
                    endFrame: janela.endFrame,
                    sampleRate: fonte.sampleRate,
                },
                tool: capCheck.modelo.tool,
                model: capCheck.modelo.id,
                version: capCheck.modelo.version,
                parameters: {
                    alvo,
                    modo: 'janela',
                    janelaIndice: janela.indice,
                    totalJanelas,
                    politicaJanela: plano.politicaJanela,
                    overlapFrames: plano.overlapFrames,
                },
                idempotencyKey: chaveJanela,
            };

            const { job } = fila.enfileirar(pedido);
            if (typeof aoEnfileirar === 'function') {
                aoEnfileirar(job, janela);
            }
            const desvincularAbort = vincularCancelamentoSignal(signal, fila, job.localJobId);

            emitirProgresso(aoProgresso, 'processando', progressoBase + 0.55 / (2 * totalJanelas), {
                janelaIndice: janela.indice,
                totalJanelas,
                localJobId: job.localJobId,
            });

            let jobFinal;
            try {
                jobFinal = await fila.aguardar(job.localJobId);
            } finally {
                desvincularAbort();
            }

            jobs.push(jobFinal);

            if (jobFinal.state !== ESTADOS_JOB.COMPLETED) {
                return {
                    ok: false,
                    cancelado: jobFinal.state === ESTADOS_JOB.CANCELLED,
                    estadoJob: jobFinal.state,
                    codigo: jobFinal.state === ESTADOS_JOB.CANCELLED
                        ? CODIGOS_EXECUCAO_SEPARACAO.CANCELADO
                        : (jobFinal.error?.code ?? CODIGOS_EXECUCAO_SEPARACAO.FALHA_JOB),
                    mensagem: jobFinal.error?.message ?? `Janela ${i + 1}/${totalJanelas} terminou no estado "${jobFinal.state}".`,
                    plano,
                    estimativa: plano.estimativa,
                    jobs,
                    ...baseSegura,
                };
            }

            resultadosJanelas.push({
                janela,
                job: jobFinal,
                resultado: jobFinal.result,
            });
        }

        // 6. Validar e publicar no cache
        emitirProgresso(aoProgresso, 'validando-cache', 0.9, { chaveCache, totalJanelas });
        /** @type {EntradaCachePublicada | null} */
        let entradaCache = null;

        const resumoCompleto = {
            jobId: jobs[jobs.length - 1]?.remoteJobId ?? null,
            mediaId: registroMidia.mediaId,
            outputs: [
                {
                    id: `separacao_completa_${alvo}`,
                    kind: 'audio-separado',
                    format: 'wav-pcm16',
                    sha256: sha256Hex(JSON.stringify(resultadosJanelas.map((r) => r.resultado?.outputs ?? []))),
                    bytes: resultadosJanelas.reduce(
                        (acc, r) => acc + (Array.isArray(r.resultado?.outputs)
                            ? r.resultado.outputs.reduce((/** @type {number} */ s, /** @type {any} */ o) => s + (typeof o.bytes === 'number' ? o.bytes : 0), 0)
                            : 0),
                        0,
                    ),
                    sampleRate: fonte.sampleRate,
                    channels: fonte.channels,
                    frames: fonte.duracaoFrames,
                },
            ],
        };

        if (cache) {
            const inventario = montarInventarioParaCache(resumoCompleto, {
                sampleRate: fonte.sampleRate,
                channels: fonte.channels,
                startFrame: 0,
                endFrame: fonte.duracaoFrames,
                metadados: {
                    modo: 'completo',
                    alvo,
                    politicaJanela: plano.politicaJanela,
                    totalJanelas,
                    origemIntervalo,
                    projetoIntervalo,
                },
            });
            const stg = cache.prepararStaging(chaveCache, inventario);
            if (!stg.ok) {
                return {
                    ok: false,
                    cancelado: false,
                    codigo: stg.codigo ?? CODIGOS_CACHE.STAGING_INVALIDO,
                    mensagem: stg.mensagem ?? 'Falha ao gravar staging da ampliação no cache.',
                    plano,
                    estimativa: plano.estimativa,
                    jobs,
                    ...baseSegura,
                };
            }
            const pub = cache.publicarStaging(/** @type {string} */ (stg.stagingId), {
                sampleRate: fonte.sampleRate,
                startFrame: 0,
                endFrame: fonte.duracaoFrames,
            });
            if (!pub.ok) {
                return {
                    ok: false,
                    cancelado: false,
                    codigo: /** @type {any} */ (pub).codigo ?? CODIGOS_EXECUCAO_SEPARACAO.FALHA_CACHE,
                    mensagem: /** @type {any} */ (pub).mensagem ?? 'Falha ao publicar ampliação no cache.',
                    plano,
                    estimativa: plano.estimativa,
                    jobs,
                    ...baseSegura,
                };
            }
            entradaCache = /** @type {any} */ (pub).entrada ?? null;
        }

        // 7. Concluído
        emitirProgresso(aoProgresso, 'concluido', 1, { chaveCache, totalJanelas });

        return {
            ok: true,
            reutilizadoCache: false,
            chaveCache,
            plano,
            estimativa: plano.estimativa,
            jobs,
            resultadosJanelas,
            resultado: resumoCompleto,
            entradaCache,
            origemIntervalo,
            projetoIntervalo,
            alvo,
            capacidades: caps,
            ...baseSegura,
        };
    }

    return {
        executarAmostra,
        ampliarParaArquivoCompleto,
        cancelar: (/** @type {string} */ localJobId) => fila.cancelar(localJobId),
        obterEstadoJob: (/** @type {string} */ localJobId) => fila.obterJob(localJobId),
    };
}
