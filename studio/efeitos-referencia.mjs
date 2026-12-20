// @ts-check
// Referência em Float64 dos efeitos habilitados (ST10a), sem Web Audio: coeficientes do biquad pela
// especificação (cookbook de Robert Bristow-Johnson, com o Q de lowpass/highpass em dB). Serve a `avaliarMix`
// (comparação do render) e aos testes que verificam a cadeia com impulso e seno.

import { resolverParametros } from './efeitos-catalogo.mjs';

/**
 * @param {'lowpass' | 'highpass'} tipo
 * @param {number} frequency
 * @param {number} qDb
 * @param {number} sampleRate
 * @returns {{ b0: number, b1: number, b2: number, a1: number, a2: number }}
 */
export function coeficientesBiquad(tipo, frequency, qDb, sampleRate) {
    const nyquist = sampleRate / 2;
    if (frequency >= nyquist) return tipo === 'lowpass' ? { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 } : { b0: 0, b1: 0, b2: 0, a1: 0, a2: 0 };
    const w0 = (2 * Math.PI * frequency) / sampleRate;
    const cos = Math.cos(w0);
    const alfa = Math.sin(w0) / (2 * 10 ** (qDb / 20));
    const a0 = 1 + alfa;
    const [b0, b1] = tipo === 'lowpass' ? [(1 - cos) / 2, 1 - cos] : [(1 + cos) / 2, -(1 + cos)];
    return { b0: b0 / a0, b1: b1 / a0, b2: b0 / a0, a1: (-2 * cos) / a0, a2: (1 - alfa) / a0 };
}

/**
 * Forma direta I, estado inicial zero.
 * @param {ArrayLike<number>} x
 * @param {{ b0: number, b1: number, b2: number, a1: number, a2: number }} c
 * @returns {Float64Array}
 */
export function filtrarBiquad(x, c) {
    const y = new Float64Array(x.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let n = 0; n < x.length; n += 1) {
        const v = c.b0 * x[n] + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
        x2 = x1; x1 = x[n]; y2 = y1; y1 = v;
        y[n] = v;
    }
    return y;
}

/**
 * Aplica a cadeia (cascata de dois biquads por efeito) a cada canal.
 * @param {ArrayLike<number>[]} canais
 * @param {{ tipo: string, parametros: Record<string, number> }[]} efeitos
 * @param {number} sampleRate
 * @returns {Float64Array[]}
 */
export function aplicarEfeitosReferencia(canais, efeitos, sampleRate) {
    /** @type {Float64Array[]} */
    let atual = canais.map((c) => Float64Array.from(c));
    for (const e of efeitos) {
        const p = resolverParametros(e.tipo, e.parametros);
        const coef = coeficientesBiquad(/** @type {'lowpass' | 'highpass'} */ (e.tipo), p.frequency, p.Q, sampleRate);
        atual = atual.map((c) => filtrarBiquad(filtrarBiquad(c, coef), coef));
    }
    return atual;
}
