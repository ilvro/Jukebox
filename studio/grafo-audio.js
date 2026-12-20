// @ts-check
// Grafo de nós Web Audio da prévia do Studio (ST07b). Cada execução possui seus nós e os descarta explicitamente.
// O contexto é injetado (nunca importa mixing/audio-context.js). Instantes saem de funções de quadro absoluto,
// nunca de somas de durações arredondadas.

import { pontosDaCurva, recortarCurva } from './curvas.mjs';

/**
 * Copia o PCM de uma variante (um Float32Array por canal) para um AudioBuffer do contexto.
 * @param {any} ctx
 * @param {{ canais: Float32Array[], sampleRate: number, convertedFrames: number }} variante
 * @returns {any}
 */
export function criarBufferDaVariante(ctx, variante) {
    const buffer = ctx.createBuffer(variante.canais.length, variante.convertedFrames, variante.sampleRate);
    variante.canais.forEach((canal, i) => {
        if (typeof buffer.copyToChannel === 'function') buffer.copyToChannel(canal, i);
        else buffer.getChannelData(i).set(canal);
    });
    return buffer;
}

/**
 * Cria uma execução: o conjunto de nós agendados por uma chamada de tocar/buscar.
 * Depois de `cancelar()`, nada novo é agendado e callbacks de fim de nó viram no-op.
 * @param {any} ctx
 * @param {any} destino
 */
export function criarExecucaoAudio(ctx, destino) {
    let viva = true;
    /** @type {Set<{ fonte: any, ganho: any }>} */
    const nos = new Set();

    /** @param {{ fonte: any, ganho: any }} par */
    function liberar(par) {
        if (!nos.delete(par)) return;
        par.fonte.onended = null;
        try { par.fonte.disconnect(); } catch { /* já desconectado */ }
        try { par.ganho.disconnect(); } catch { /* já desconectado */ }
    }

    /**
     * Agenda os eventos do plano recortados a `[deFrame, ateFrame)` (quadros relativos ao plano).
     * @param {{
     *   plano: import('./plano-audio.mjs').PlanoAudio,
     *   bufferDaFonte: (sourceId: string) => any,
     *   instanteDoQuadro: (frameRelativo: number) => number,
     *   deFrame?: number,
     *   ateFrame?: number,
     *   aoTerminarNo?: () => void,
     * }} p
     * @returns {number} quantidade de nós de fonte agendados
     */
    function agendarEventos({ plano, bufferDaFonte, instanteDoQuadro, deFrame = 0, ateFrame = plano.duracaoFrames, aoTerminarNo }) {
        if (!viva) return 0;
        const taxa = plano.sampleRate;
        let agendados = 0;
        for (const ev of plano.eventos) {
            const ini = Math.max(ev.inicioFrame, deFrame);
            const fim = Math.min(ev.inicioFrame + ev.duracaoFrames, ateFrame);
            if (fim <= ini) continue;
            const corte = ini - ev.inicioFrame;
            const duracao = fim - ini;
            const curva = recortarCurva(ev.curva, corte);
            const escala = ev.pista.gain * ev.pista.grupos.reduce((m, g) => m * g.gain, 1);
            const when = instanteDoQuadro(ini);

            const fonte = ctx.createBufferSource();
            fonte.buffer = bufferDaFonte(ev.sourceId);
            const ganho = ctx.createGain();
            const pontos = pontosDaCurva(curva, duracao, escala);
            ganho.gain.setValueAtTime(pontos[0].valor, when);
            for (let i = 1; i < pontos.length; i += 1) {
                ganho.gain.linearRampToValueAtTime(pontos[i].valor, instanteDoQuadro(ini + pontos[i].frame));
            }
            fonte.connect(ganho);
            ganho.connect(destino);
            const par = { fonte, ganho };
            nos.add(par);
            fonte.onended = () => {
                if (!viva) return;
                liberar(par);
                aoTerminarNo?.();
            };
            fonte.start(when, (ev.offsetFonteFrame + corte) / taxa, duracao / taxa);
            agendados += 1;
        }
        return agendados;
    }

    function cancelar() {
        if (!viva) return;
        viva = false;
        for (const par of [...nos]) {
            const { fonte } = par;
            fonte.onended = null;
            try { fonte.stop(); } catch { /* ainda não iniciada ou já parada */ }
            nos.delete(par);
            try { fonte.disconnect(); } catch { /* já desconectado */ }
            try { par.ganho.disconnect(); } catch { /* já desconectado */ }
        }
    }

    return {
        agendarEventos,
        cancelar,
        nosAtivos: () => nos.size,
        estaViva: () => viva,
    };
}
