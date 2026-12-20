// @ts-check
// Jobs de render do Studio (ST11b): revisão congelada, etapas, cancelamento e política de cauda.
// Domínio puro (sem DOM): recebe o renderizador por injeção. A UI de jobs entra junto com a publicação (ST12).
//
// Concorrência (documentada): UM job por vez. `iniciar` com outro job ativo CANCELA o anterior e o novo fica
// `na-fila` até o anterior terminar de fato (o `startRendering` nativo não é abortável; só entra no ar depois
// que ele devolver o controle), então nunca há dois renders alocando memória ao mesmo tempo.
//
// Progresso por etapas, sem percentual: `startRendering` não informa andamento.

import { clonarProjeto } from './projeto.mjs';

export const ESTADOS_JOB = Object.freeze({
    NA_FILA: 'na-fila',
    ESTIMANDO: 'estimando',
    PREPARANDO_FONTES: 'preparando-fontes',
    RENDERIZANDO: 'renderizando',
    ANALISANDO: 'analisando',
    CODIFICANDO: 'codificando',
    CONCLUIDO: 'concluido',
    CANCELADO: 'cancelado',
    ERRO: 'erro',
});

/** Etapas em ordem; `etapaIndice`/`totalEtapas` do snapshot se referem a esta lista. */
export const ETAPAS_JOB = Object.freeze([
    ESTADOS_JOB.NA_FILA,
    ESTADOS_JOB.ESTIMANDO,
    ESTADOS_JOB.PREPARANDO_FONTES,
    ESTADOS_JOB.RENDERIZANDO,
    ESTADOS_JOB.ANALISANDO,
    ESTADOS_JOB.CODIFICANDO,
]);

export const POLITICAS_CAUDA = Object.freeze({
    CORTE_EXATO: 'corte-exato',
    PRESERVAR_CAUDA: 'preservar-cauda',
});

export const POLITICA_CONCORRENCIA = 'cancelar-anterior';

const ESTADOS_FINAIS = new Set([ESTADOS_JOB.CONCLUIDO, ESTADOS_JOB.CANCELADO, ESTADOS_JOB.ERRO]);

/**
 * Quadros de cauda após o fim da seleção. Antes dos efeitos (ST10) não há cauda: sempre 0.
 * @param {import('./projeto.mjs').ProjetoStudioV1} _projeto
 * @param {string} _politica
 * @returns {number}
 */
export function calcularCaudaFrames(_projeto, _politica) {
    return 0;
}

/**
 * @typedef {Object} SnapshotJob
 * @property {string} id
 * @property {number} token
 * @property {string} estado
 * @property {string} etapa Última etapa atingida (igual a `estado` enquanto ativo).
 * @property {number} etapaIndice
 * @property {number} totalEtapas
 * @property {number} revisao Revisão do documento congelada.
 * @property {string} projetoId
 * @property {number} inicioFrame
 * @property {number} fimFrame Fim da seleção pedida (sem cauda).
 * @property {import('./renderizador.js').AlvoRender} alvo
 * @property {string} politicaCauda Pedida.
 * @property {string} politicaEfetiva Aplicada (só `corte-exato` até a ST10).
 * @property {number} caudaFrames
 * @property {unknown} estimativa
 * @property {unknown} sugestao Seleção menor, só quando a decodificação das fontes completas também cabe.
 * @property {{ codigo: string, mensagem: string } | null} erro
 * @property {boolean} aguardandoConfirmacao Clipping detectado: WAV só após confirmação explícita.
 * @property {boolean} resultadoValido `true` apenas depois de `concluido`; cancelamento o invalida.
 */

/**
 * @param {{
 *   renderizador: {
 *     estimar: (p: any) => any,
 *     renderizar: (p: any) => Promise<any>,
 *   },
 *   gerarId?: () => string,
 * }} opcoes
 */
export function criarGerenciadorRender(opcoes) {
    const { renderizador } = opcoes;
    let contador = 0;
    const gerarId = opcoes.gerarId ?? (() => `job-${++contador}`);
    let token = 0;
    /** @type {ReturnType<typeof criarJob> | null} */
    let ativo = null;

    /**
     * @param {Record<string, any>} p
     * @param {Promise<unknown>} espera
     */
    function criarJob(p, espera) {
        const congelado = clonarProjeto(p.projeto);
        const politicaCauda = p.politicaCauda ?? POLITICAS_CAUDA.CORTE_EXATO;
        const caudaFrames = calcularCaudaFrames(congelado, politicaCauda);
        const controlador = new AbortController();
        /** @type {Record<string, any>} */
        const s = {
            id: gerarId(),
            token: ++token,
            estado: ESTADOS_JOB.NA_FILA,
            etapa: ESTADOS_JOB.NA_FILA,
            etapaIndice: 0,
            totalEtapas: ETAPAS_JOB.length,
            revisao: congelado.revision,
            projetoId: congelado.id,
            inicioFrame: p.inicioFrame,
            fimFrame: p.fimFrame,
            alvo: p.alvo ?? { tipo: 'mix' },
            politicaCauda,
            politicaEfetiva: POLITICAS_CAUDA.CORTE_EXATO,
            caudaFrames,
            estimativa: null,
            sugestao: null,
            erro: null,
            aguardandoConfirmacao: false,
            resultadoValido: false,
        };
        /** @type {any} */
        let resultado = null;
        let finalizado = false;
        let comprometendo = false;
        /** @type {(v: SnapshotJob) => void} */
        let resolverConcluido = () => {};
        const concluido = /** @type {Promise<SnapshotJob>} */ (new Promise((r) => { resolverConcluido = r; }));

        const snapshot = () => /** @type {SnapshotJob} */ ({ ...s, alvo: { ...s.alvo }, erro: s.erro ? { ...s.erro } : null });
        function notificar() {
            try { p.aoMudar?.(snapshot()); } catch { /* ouvinte de UI não quebra o job */ }
        }
        /** @param {string} estado */
        function mudar(estado) {
            if (finalizado) return;
            s.estado = estado;
            s.etapa = estado;
            const i = ETAPAS_JOB.indexOf(/** @type {any} */ (estado));
            if (i >= 0) s.etapaIndice = i;
            notificar();
        }
        /** @param {string} estado @param {Record<string, any>} [extra] */
        function finalizar(estado, extra = {}) {
            if (finalizado) return;
            finalizado = true;
            Object.assign(s, extra, { estado });
            s.resultadoValido = estado === ESTADOS_JOB.CONCLUIDO;
            if (estado !== ESTADOS_JOB.CONCLUIDO) resultado = null;
            notificar();
            resolverConcluido(snapshot());
        }
        /** @param {{ codigo: string, mensagem: string, [k: string]: any }} f */
        function falhar(f) {
            if (f.codigo === 'CANCELADO') return finalizar(ESTADOS_JOB.CANCELADO);
            finalizar(ESTADOS_JOB.ERRO, { erro: { codigo: f.codigo, mensagem: f.mensagem } });
        }

        function cancelar() {
            if (finalizado || comprometendo) return false;
            controlador.abort();
            finalizar(ESTADOS_JOB.CANCELADO);
            return true;
        }

        const liquidado = (async () => {
            try {
                await espera;
                if (finalizado) return;
                const fimComCauda = p.fimFrame + caudaFrames;
                mudar(ESTADOS_JOB.ESTIMANDO);
                const base = { projeto: congelado, inicioFrame: p.inicioFrame, fimFrame: fimComCauda, alvo: s.alvo, disponibilidade: p.disponibilidade };
                const est = renderizador.estimar(base);
                if (!est.ok) {
                    s.sugestao = est.sugestao ?? null;
                    return falhar(est);
                }
                s.estimativa = est.estimativa;
                if (finalizado) return;

                const r = await renderizador.renderizar({
                    ...base,
                    signal: controlador.signal,
                    aoEtapa: (/** @type {string} */ e) => { if (e !== ESTADOS_JOB.ESTIMANDO) mudar(e); },
                });
                // O render nativo pode terminar depois do cancelamento: a saída é descartada e nada é cadastrado.
                if (finalizado || controlador.signal.aborted) return;
                if (!r.ok) return falhar(r);

                if (r.analise.requerConfirmacao && p.confirmarClipping !== true) {
                    s.aguardandoConfirmacao = true;
                    resultado = { render: r, wav: null };
                } else {
                    mudar(ESTADOS_JOB.CODIFICANDO);
                    const wav = r.gerarWav({ confirmarClipping: p.confirmarClipping === true });
                    if (finalizado || controlador.signal.aborted) return;
                    if (!wav.ok) return falhar(wav);
                    resultado = { render: r, wav: wav.bytes };
                }
                // A partir daqui o cadastro está em curso e o cancelamento deixa de valer.
                comprometendo = true;
                await p.aoConcluir?.(resultado, snapshot());
                finalizar(ESTADOS_JOB.CONCLUIDO);
            } catch (erro) {
                finalizar(ESTADOS_JOB.ERRO, { erro: { codigo: 'FALHA_JOB', mensagem: erro instanceof Error ? erro.message : 'Falha no job de render.' } });
            }
        })();

        return {
            get id() { return s.id; },
            get token() { return s.token; },
            signal: controlador.signal,
            obterEstado: snapshot,
            /** Resultado vivo (float + WAV); `null` se cancelado, com erro ou ainda em andamento. */
            obterResultado: () => (s.resultadoValido || s.aguardandoConfirmacao ? resultado : null),
            cancelar,
            concluido,
            /** Resolve quando o job terminou de fato (inclusive o render nativo pós-cancelamento). */
            liquidado,
            ativo: () => !ESTADOS_FINAIS.has(s.estado),
        };
    }

    /**
     * Cria e inicia um job com a revisão atual congelada. Se houver outro ativo, ele é cancelado (ver cabeçalho).
     * @param {{
     *   projeto: import('./projeto.mjs').ProjetoStudioV1,
     *   inicioFrame: number,
     *   fimFrame: number,
     *   alvo?: import('./renderizador.js').AlvoRender,
     *   politicaCauda?: string,
     *   disponibilidade?: Record<string, string> | Map<string, string>,
     *   confirmarClipping?: boolean,
     *   aoMudar?: (s: SnapshotJob) => void,
     *   aoConcluir?: (resultado: { render: any, wav: Uint8Array | null }, s: SnapshotJob) => void | Promise<void>,
     * }} p
     */
    function iniciar(p) {
        const anterior = ativo;
        anterior?.cancelar();
        const job = criarJob(p, anterior ? anterior.liquidado : Promise.resolve());
        ativo = job;
        job.liquidado.then(() => { if (ativo === job) ativo = null; });
        return job;
    }

    return {
        iniciar,
        obterAtivo: () => (ativo && ativo.ativo() ? ativo : null),
    };
}
