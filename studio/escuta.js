// @ts-check
// Ciclo de vida do contexto privado de áudio da prévia: nunca toca em mixing/audio-context.js,
// então a saída fica isolada da sessão e da gravação.

import { getAllSongStates } from '../song-state.mjs';

/** @typedef {'indisponivel' | 'ociosa' | 'aguardando-confirmacao' | 'preparando' | 'pronta' | 'parada' | 'fechada'} EstadoEscuta */

/**
 * @typedef {Object} ResumoSessaoAtiva
 * @property {boolean} ativa
 * @property {number} faixasTocando
 */

/**
 * @typedef {Object} NoGanhoPrivado
 * @property {{ value: number }} gain
 * @property {(destino: unknown) => void} connect
 * @property {() => void} [disconnect]
 */

/**
 * @typedef {Object} ContextoAudioPrivado
 * @property {string} state
 * @property {unknown} destination
 * @property {() => NoGanhoPrivado} createGain
 * @property {() => Promise<void> | void} [resume]
 * @property {() => Promise<void> | void} [suspend]
 * @property {() => Promise<void> | void} [close]
 */

/**
 * @typedef {Object} SnapshotEscuta
 * @property {EstadoEscuta} estado
 * @property {boolean} suportado
 * @property {boolean} temContexto
 * @property {boolean} fechada
 * @property {boolean} sessaoAtiva
 * @property {number} faixasSessao
 * @property {number} geracao
 * @property {string | null} mensagem
 */

/**
 * @typedef {Object} OpcoesEscutaPrivada
 * @property {(() => ContextoAudioPrivado) | null} [criarContexto]
 * @property {() => ResumoSessaoAtiva} [detectarSessaoAtiva]
 * @property {boolean} [suportado]
 */

const RECUSA_FECHADA = Object.freeze({ ok: /** @type {const} */ (false), motivo: 'escuta-fechada' });

export const MENSAGEM_AUDIO_INDISPONIVEL =
    'A prévia de áudio está indisponível neste ambiente porque o navegador não oferece suporte a Web Audio (AudioContext). O editor continua acessível normalmente.';

/**
 * Inspeciona (somente leitura) estados de faixas (`getAllSongStates`) ou fontes de mix (`getMixSources`).
 * @param {readonly any[]} itens
 * @returns {ResumoSessaoAtiva}
 */
export function inspecionarSessaoAtiva(itens) {
    if (!Array.isArray(itens) || itens.length === 0) {
        return { ativa: false, faixasTocando: 0 };
    }
    const idsContados = new Set();
    let semId = 0;

    for (const item of itens) {
        if (!item || typeof item !== 'object') continue;
        const estado = item.state && typeof item.state === 'object' ? item.state : item;
        const audio = item.audio ?? estado.audio ?? null;
        const tocandoPorEstado = estado.status === 'playing';
        const audioPausado = Boolean(audio && typeof audio.paused === 'boolean' && audio.paused);
        if (!tocandoPorEstado || audioPausado) continue;

        const id = item.songId ?? estado.id ?? null;
        if (id != null) {
            idsContados.add(id);
        } else {
            semId += 1;
        }
    }

    const faixasTocando = idsContados.size + semId;
    return { ativa: faixasTocando > 0, faixasTocando };
}

/** @returns {ResumoSessaoAtiva} */
function detectarSessaoBibliotecaAtiva() {
    try {
        return inspecionarSessaoAtiva(getAllSongStates());
    } catch {
        return { ativa: false, faixasTocando: 0 };
    }
}

/**
 * @returns {(new (options?: AudioContextOptions) => ContextoAudioPrivado) | null}
 */
function obterConstrutorAudioContext() {
    const g = /** @type {any} */ (globalThis);
    const Ctor = g?.AudioContext || g?.webkitAudioContext || null;
    return typeof Ctor === 'function' ? Ctor : null;
}

/**
 * Executa e esvazia um conjunto de descartáveis, isolando falhas individuais.
 * @param {Set<() => void>} conjunto
 */
function executarDescartaveis(conjunto) {
    const copia = [...conjunto];
    conjunto.clear();
    for (const fn of copia) {
        try {
            fn();
        } catch (erro) {
            console.warn('[Studio/Escuta] Erro ao executar descartável:', erro);
        }
    }
}

/**
 * Controlador da escuta privada: abrir o editor não cria contexto; com sessão ativa exige
 * confirmação explícita (nunca para nem reduz a sessão); `fechar()` é idempotente e invalida
 * qualquer retomada tardia.
 * @param {OpcoesEscutaPrivada} [opcoes={}]
 */
export function criarEscutaPrivada(opcoes = {}) {
    const fabrica = opcoes.criarContexto !== undefined
        ? opcoes.criarContexto
        : (() => {
            const Ctor = obterConstrutorAudioContext();
            if (!Ctor) return null;
            return () => new Ctor({ latencyHint: 'interactive' });
        })();

    const suportado = typeof opcoes.suportado === 'boolean'
        ? opcoes.suportado && typeof fabrica === 'function'
        : typeof fabrica === 'function';

    const detectarSessao = typeof opcoes.detectarSessaoAtiva === 'function'
        ? opcoes.detectarSessaoAtiva
        : detectarSessaoBibliotecaAtiva;

    /** @type {EstadoEscuta} */
    let estado = suportado ? 'ociosa' : 'indisponivel';
    /** @type {ContextoAudioPrivado | null} */
    let contexto = null;
    /** @type {NoGanhoPrivado | null} */
    let mestrePrivado = null;
    let fechada = false;
    let geracao = 0;
    /** @type {string | null} */
    let mensagem = suportado ? null : MENSAGEM_AUDIO_INDISPONIVEL;
    /** @type {ResumoSessaoAtiva} */
    let ultimaSessao = { ativa: false, faixasTocando: 0 };

    /** @type {Set<() => void>} */
    const descartaveisExecucao = new Set();
    /** @type {Set<() => void>} */
    const descartaveisCiclo = new Set();
    /** @type {Set<(snapshot: SnapshotEscuta) => void>} */
    const ouvintes = new Set();

    /** @returns {SnapshotEscuta} */
    function obterEstado() {
        return {
            estado,
            suportado,
            temContexto: contexto !== null,
            fechada,
            sessaoAtiva: ultimaSessao.ativa,
            faixasSessao: ultimaSessao.faixasTocando,
            geracao,
            mensagem,
        };
    }

    function notificar() {
        const snap = obterEstado();
        for (const fn of [...ouvintes]) {
            try {
                fn(snap);
            } catch {
                // ouvinte de UI não quebra o ciclo de áudio
            }
        }
    }

    /** @param {ContextoAudioPrivado | null} ctx */
    async function encerrarContextoSeguro(ctx) {
        if (!ctx || ctx.state === 'closed' || typeof ctx.close !== 'function') return;
        try {
            await ctx.close();
        } catch {
            // contexto já encerrado
        }
    }

    /**
     * Registra limpeza para a execução atual (`'execucao'`) ou o fechamento do Studio (`'ciclo'`).
     * @param {() => void} fn
     * @param {'execucao' | 'ciclo'} [escopo='execucao']
     * @returns {() => void}
     */
    function registrarDescartavel(fn, escopo = 'execucao') {
        if (typeof fn !== 'function') return () => {};
        if (fechada) {
            try { fn(); } catch { /* ignora */ }
            return () => {};
        }
        const alvo = escopo === 'ciclo' ? descartaveisCiclo : descartaveisExecucao;
        alvo.add(fn);
        return () => {
            alvo.delete(fn);
        };
    }

    /**
     * @param {{ confirmarSimultaneo?: ((sessao: ResumoSessaoAtiva) => boolean | Promise<boolean>) | null, permitirSimultaneo?: boolean }} [params={}]
     * @returns {Promise<{ ok: true, contexto: ContextoAudioPrivado, destino: NoGanhoPrivado, geracao: number, simultaneo: boolean } | { ok: false, motivo: string, mensagem?: string, sessao?: ResumoSessaoAtiva }>}
     */
    async function iniciar(params = {}) {
        if (fechada) return RECUSA_FECHADA;
        if (!suportado || typeof fabrica !== 'function') {
            estado = 'indisponivel';
            mensagem = MENSAGEM_AUDIO_INDISPONIVEL;
            notificar();
            return { ok: false, motivo: 'audio-indisponivel', mensagem: MENSAGEM_AUDIO_INDISPONIVEL };
        }

        const token = geracao;
        const sessao = detectarSessao();
        ultimaSessao = sessao;

        if (sessao.ativa && params.permitirSimultaneo !== true) {
            if (typeof params.confirmarSimultaneo !== 'function') {
                estado = 'aguardando-confirmacao';
                mensagem = 'Há áudio tocando na biblioteca. Escolha entre cancelar ou ouvir simultaneamente.';
                notificar();
                return { ok: false, motivo: 'confirmacao-necessaria', sessao };
            }

            const estadoAnterior = contexto ? 'parada' : 'ociosa';
            estado = 'aguardando-confirmacao';
            mensagem = 'Aguardando confirmação para ouvir junto com a sessão ativa.';
            notificar();

            let confirmado = false;
            try {
                confirmado = Boolean(await params.confirmarSimultaneo(sessao));
            } catch {
                confirmado = false;
            }

            if (fechada || token !== geracao) return RECUSA_FECHADA;

            if (!confirmado) {
                estado = estadoAnterior;
                mensagem = null;
                notificar();
                return { ok: false, motivo: 'cancelado-pelo-usuario', sessao };
            }
        }

        estado = 'preparando';
        mensagem = null;
        notificar();

        /** @type {ContextoAudioPrivado | null} */
        let contextoCriadoAgora = null;
        try {
            if (!contexto || contexto.state === 'closed') {
                contextoCriadoAgora = fabrica();
                if (!contextoCriadoAgora) {
                    throw new Error('Fábrica de AudioContext retornou vazio');
                }
                const ganho = contextoCriadoAgora.createGain();
                ganho.gain.value = 1;
                ganho.connect(contextoCriadoAgora.destination);
                contexto = contextoCriadoAgora;
                mestrePrivado = ganho;
            }

            if (contexto.state === 'suspended' && typeof contexto.resume === 'function') {
                await contexto.resume();
            }
        } catch (erro) {
            if (contextoCriadoAgora) {
                await encerrarContextoSeguro(contextoCriadoAgora);
                if (contexto === contextoCriadoAgora) {
                    contexto = null;
                    mestrePrivado = null;
                }
            }
            if (fechada || token !== geracao) return RECUSA_FECHADA;
            estado = 'ociosa';
            mensagem = 'Não foi possível iniciar a saída privada de áudio.';
            notificar();
            return {
                ok: false,
                motivo: 'erro-inicializacao',
                mensagem: erro instanceof Error ? erro.message : mensagem,
            };
        }

        if (fechada || token !== geracao) {
            await encerrarContextoSeguro(contextoCriadoAgora);
            return RECUSA_FECHADA;
        }

        estado = 'pronta';
        mensagem = sessao.ativa ? 'Ouvindo em saída privada junto com a sessão.' : null;
        notificar();

        return {
            ok: true,
            contexto: /** @type {ContextoAudioPrivado} */ (contexto),
            destino: /** @type {NoGanhoPrivado} */ (mestrePrivado),
            geracao: token,
            simultaneo: sessao.ativa,
        };
    }

    function cancelarConfirmacao() {
        if (fechada || estado !== 'aguardando-confirmacao') return false;
        estado = contexto ? 'parada' : 'ociosa';
        mensagem = null;
        notificar();
        return true;
    }

    /** Para os descartáveis da execução atual e suspende o contexto privado (se existir). */
    async function parar() {
        executarDescartaveis(descartaveisExecucao);
        if (fechada) return false;

        const token = geracao;
        const ctx = contexto;
        if (ctx && ctx.state === 'running' && typeof ctx.suspend === 'function') {
            try {
                await ctx.suspend();
            } catch {
                // contexto já parado/fechado
            }
        }

        if (fechada || token !== geracao) return false;

        estado = contexto ? 'parada' : (suportado ? 'ociosa' : 'indisponivel');
        mensagem = suportado ? null : MENSAGEM_AUDIO_INDISPONIVEL;
        notificar();
        return true;
    }

    /** Fecha definitivamente (só o contexto do Studio) e invalida retomadas tardias. Idempotente. */
    async function fechar() {
        if (fechada) return false;
        fechada = true;
        geracao += 1;

        executarDescartaveis(descartaveisExecucao);
        executarDescartaveis(descartaveisCiclo);

        const ganho = mestrePrivado;
        const ctx = contexto;
        mestrePrivado = null;
        contexto = null;

        if (ganho && typeof ganho.disconnect === 'function') {
            try {
                ganho.disconnect();
            } catch {
                // já desconectado
            }
        }

        await encerrarContextoSeguro(ctx);

        estado = 'fechada';
        mensagem = null;
        notificar();
        return true;
    }

    /**
     * @param {(snapshot: SnapshotEscuta) => void} ouvinte
     * @returns {() => void}
     */
    function aoMudarEstado(ouvinte) {
        ouvintes.add(ouvinte);
        return () => {
            ouvintes.delete(ouvinte);
        };
    }

    return {
        iniciar,
        parar,
        fechar,
        cancelarConfirmacao,
        registrarDescartavel,
        obterEstado,
        aoMudarEstado,
        /** @returns {ContextoAudioPrivado | null} */
        obterContexto: () => (fechada ? null : contexto),
        /** @returns {NoGanhoPrivado | null} */
        obterDestino: () => (fechada ? null : mestrePrivado),
    };
}
