// @ts-check
// Avaliação de referência da mix (ST08a): soma o plano em Float64, sem Web Audio (testes do grafo e do render).
// Ordem: fonte -> ganho/fade do clipe -> soma da pista -> ganho e pan da pista -> efeitos -> grupos -> mestre (ganho 1).
// O pan segue `StereoPannerNode` (mono: x = (pan + 1) / 2; estéreo: x = pan <= 0 ? pan + 1 : pan).

import { ganhoNoQuadro } from './curvas.mjs';
import { avaliarVertices, verticesDaAutomacao } from './automacao.mjs';
import { aplicarEfeitosReferencia } from './efeitos-referencia.mjs';

/**
 * Ganhos do pan para um barramento de `canais` canais.
 * @param {number} pan Em [-1, 1]; fora disso é limitado.
 * @param {1 | 2} canais
 * @returns {{ ll: number, lr: number, rl: number, rr: number }} saída L = ll·inL + lr·inR; R = rl·inL + rr·inR
 */
export function ganhosDePan(pan, canais) {
    const p = Math.min(1, Math.max(-1, pan));
    if (canais === 1) {
        const x = (p + 1) / 2;
        return { ll: Math.cos((x * Math.PI) / 2), lr: 0, rl: Math.sin((x * Math.PI) / 2), rr: 0 };
    }
    const x = p <= 0 ? p + 1 : p;
    const gl = Math.cos((x * Math.PI) / 2);
    const gr = Math.sin((x * Math.PI) / 2);
    return p <= 0 ? { ll: 1, lr: gl, rl: 0, rr: gr } : { ll: gl, lr: 0, rl: gr, rr: 1 };
}

/**
 * Avalia a mix estéreo do plano.
 * @param {import('./plano-audio.mjs').PlanoAudio} plano
 * @param {(sourceId: string) => ArrayLike<number>[]} obterCanais PCM da fonte (um array por canal), na taxa do projeto.
 * @param {{ deFrame?: number, ateFrame?: number }} [opcoes] Trecho do plano a avaliar (padrão: tudo).
 * @returns {{ canais: [Float64Array, Float64Array], frames: number, picoAmostra: number }}
 */
export function avaliarMix(plano, obterCanais, opcoes = {}) {
    const de = opcoes.deFrame ?? 0;
    const ate = opcoes.ateFrame ?? plano.duracaoFrames;
    const frames = Math.max(0, ate - de);
    const saidaL = new Float64Array(frames);
    const saidaR = new Float64Array(frames);

    for (const pista of plano.pistas) {
        const n = /** @type {1 | 2} */ (pista.canais);
        const somaL = new Float64Array(frames);
        const somaR = n === 2 ? new Float64Array(frames) : null;
        for (const e of plano.eventos) {
            if (e.trackId !== pista.id) continue;
            const ini = Math.max(e.inicioFrame, de);
            const fim = Math.min(e.inicioFrame + e.duracaoFrames, ate);
            if (fim <= ini) continue;
            const pcm = obterCanais(e.sourceId);
            const canalL = pcm[0];
            const canalR = pcm[1] ?? pcm[0];
            for (let f = ini; f < fim; f += 1) {
                const local = f - e.inicioFrame;
                const g = ganhoNoQuadro(e.curva, local);
                const indice = e.offsetFonteFrame + local;
                somaL[f - de] += canalL[indice] * g;
                if (somaR) somaR[f - de] += canalR[indice] * g;
            }
        }
        const ganhoGrupos = pista.grupos.reduce((m, g) => m * g.gain, 1);
        const vGain = verticesDaAutomacao(pista.automacao.gain, pista.gain, 'gain');
        const vPan = verticesDaAutomacao(pista.automacao.pan, pista.pan, 'pan');
        let k = ganhosDePan(pista.pan, n);
        /** @type {Float64Array} */
        let pistaL = new Float64Array(frames);
        /** @type {Float64Array} */
        let pistaR = new Float64Array(frames);
        for (let i = 0; i < frames; i += 1) {
            if (vPan.length > 0) k = ganhosDePan(avaliarVertices(vPan, pista.pan, de + i), n);
            const escala = vGain.length > 0 ? avaliarVertices(vGain, pista.gain, de + i) : pista.gain;
            const l = somaL[i] * escala;
            const r = somaR ? somaR[i] * escala : 0;
            pistaL[i] = k.ll * l + k.lr * r;
            pistaR[i] = k.rl * l + k.rr * r;
        }
        if (pista.efeitos.length > 0) [pistaL, pistaR] = aplicarEfeitosReferencia([pistaL, pistaR], pista.efeitos, plano.sampleRate);
        for (let i = 0; i < frames; i += 1) {
            saidaL[i] += pistaL[i] * ganhoGrupos;
            saidaR[i] += pistaR[i] * ganhoGrupos;
        }
    }

    let pico = 0;
    for (let i = 0; i < frames; i += 1) pico = Math.max(pico, Math.abs(saidaL[i]), Math.abs(saidaR[i]));
    return { canais: [saidaL, saidaR], frames, picoAmostra: pico };
}
