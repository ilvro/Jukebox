// @ts-check
// A composição adaptativa dentro do player: dona da sessão (`sessao.js`), ela se registra como fonte de sessão para os
// comandos globais pararem também o pacote, tem um ganho próprio no mestre para sair em fade sem mexer no volume geral
// (o duck e o volume mestre continuam valendo, e o tap de gravação continua ouvindo o mestre) e informa à mesa online o
// modo que toca, para a política de `compatibilidade.mjs`.

import { criarSessaoAdaptativa } from './sessao.js';
import { registrarFonteDeSessao } from '../mixing/fonte-sessao.mjs';

/** @typedef {import('../studio/integracao.js').ReferenciaAdaptativa} ReferenciaAdaptativa */

const FASES_COM_SOM = new Set(['tocando', 'transicionando', 'encerrando', 'pausado']);

/** @param {number} ms */
const esperarPadrao = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{
 *   abrirSaida: () => { contexto: any, entrada: any },
 *   preparador: ReturnType<typeof import('./preparo.js').criarPreparador>,
 *   agendarRepeticao?: import('./sessao.js').AgendarRepeticao,
 *   esperar?: (ms: number) => Promise<void>,
 *   aoMudar?: () => void,
 *   aoTique?: () => void,
 *   registrarNaMesa?: (s: import('../mesa.js').SessaoAdaptativaNaMesa) => () => void,
 *   aoMudarOuvinte?: (m: ReturnType<typeof import('./compatibilidade.mjs').mudancaDeOuvinte>) => void,
 * }} opcoes
 */
export function criarRuntimeAdaptativo({ abrirSaida, preparador, agendarRepeticao, esperar = esperarPadrao, aoMudar, aoTique, registrarNaMesa, aoMudarOuvinte }) {
    /** @type {{ contexto: any, entrada: any, ganho: any } | null} */
    let saida = null;
    /** O que toca agora: a referência da cena e a faixa da reserva, para "Salvar mix atual". */
    /** @type {{ referencia: ReferenciaAdaptativa, faixaReserva: Record<string, any> | null } | null} */
    let atual = null;
    let tokenFade = 0;
    let descartado = false;

    function abrirSaidaComGanho() {
        const base = abrirSaida();
        if (!saida || saida.contexto !== base.contexto || saida.entrada !== base.entrada) {
            saida?.ganho.disconnect();
            const ganho = base.contexto.createGain();
            ganho.connect(base.entrada);
            saida = { contexto: base.contexto, entrada: base.entrada, ganho };
        }
        return { contexto: saida.contexto, entrada: saida.ganho };
    }

    /** Volta o ganho próprio a 1 agora, desfazendo um fade em curso. */
    function restaurarGanho() {
        if (!saida) return;
        const t = saida.contexto.currentTime;
        saida.ganho.gain.cancelScheduledValues(t);
        saida.ganho.gain.setValueAtTime(1, t);
    }

    const avisar = () => { try { aoMudar?.(); } catch { /* a interface não quebra o áudio */ } };

    const sessao = criarSessaoAdaptativa({
        abrirSaida: abrirSaidaComGanho, preparador, agendarRepeticao, aoTique,
        aoMudar: () => {
            // A música chegou ao fim sozinha (saída) ou o navegador fechou o áudio: nada mais toca.
            if (atual && !FASES_COM_SOM.has(sessao.estado().ativa?.fase ?? 'parado')) atual = null;
            avisar();
        },
    });

    const tocando = () => !descartado && FASES_COM_SOM.has(sessao.estado().ativa?.fase ?? 'parado');

    /**
     * Para o pacote. Com `ms`, desce o ganho próprio até o silêncio e só então para a execução; outro `parar` mais curto
     * ou um `iniciar` no meio vencem.
     * @param {{ ms?: number }} [p]
     * @returns {Promise<void>}
     */
    async function parar({ ms = 0 } = {}) {
        const meu = ++tokenFade;
        if (!tocando()) { atual = null; return; }
        if (ms > 0 && saida) {
            const t = saida.contexto.currentTime;
            const g = saida.ganho.gain;
            g.cancelScheduledValues(t);
            g.setValueAtTime(g.value, t);
            g.linearRampToValueAtTime(0, t + ms / 1000);
            await esperar(ms);
            if (meu !== tokenFade) return;
        }
        sessao.parar();
        atual = null;
        restaurarGanho();
        avisar();
    }

    const soltarFonte = registrarFonteDeSessao({
        id: 'adaptativa',
        tocando,
        parar: (p) => parar(p),
        capturar: () => (atual ? { adaptativa: { ...atual.referencia, modo: 'completo' }, faixa: atual.faixaReserva } : null),
    });

    const modoAtual = () => (atual && tocando() ? /** @type {const} */ ('completo') : null);
    const soltarMesa = registrarNaMesa?.({
        modoAtual,
        escolha: () => atual?.referencia.modo ?? null,
        aoMudarOuvinte: (m) => { try { aoMudarOuvinte?.(m); } catch { /* idem */ } },
    }) ?? (() => {});

    return {
        /** @param {Parameters<ReturnType<typeof criarSessaoAdaptativa>['preparar']>[0]} pedido */
        preparar: (pedido) => sessao.preparar(pedido),
        /**
         * Toca o pacote preparado no lugar do que tocava. Um fade de saída em curso é desfeito.
         * @param {{ referencia: ReferenciaAdaptativa, faixaReserva?: Record<string, any> | null, estadoId?: string }} p
         */
        async iniciar({ referencia, faixaReserva = null, estadoId }) {
            if (descartado) return { ok: /** @type {const} */ (false), codigo: 'DESCARTADA', mensagem: 'A composição foi descartada.' };
            tokenFade += 1;
            restaurarGanho();
            const r = await sessao.iniciar(estadoId ? { estadoId } : {});
            if (r.ok) atual = { referencia, faixaReserva };
            avisar();
            return r;
        },
        parar,
        pausar: () => sessao.pausar(),
        retomar: () => sessao.retomar(),
        /** @param {string} destino @param {{ origem?: 'manual' | 'regra' }} [p] */
        pedirEstado: (destino, p) => sessao.pedirEstado(destino, p),
        agora: () => sessao.agora(),
        cancelar: () => sessao.cancelar(),
        encerrar: () => sessao.encerrar(),
        tocando,
        modoAtual,
        referencia: () => (atual && tocando() ? atual.referencia : null),
        estado: () => sessao.estado(),
        descartar() {
            if (descartado) return;
            descartado = true;
            tokenFade += 1;
            soltarFonte();
            soltarMesa();
            sessao.descartar();
            saida?.ganho.disconnect();
            saida = null;
            atual = null;
        },
    };
}
