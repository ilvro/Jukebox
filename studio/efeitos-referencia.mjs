// @ts-check
// Referência em Float64 dos efeitos habilitados (ST10a), sem Web Audio: coeficientes do biquad pela
// especificação (cookbook de Robert Bristow-Johnson, com o Q de lowpass/highpass em dB). Serve a `avaliarMix`
// (comparação do render) e aos testes que verificam a cadeia com impulso e seno.

import { resolverParametros } from './efeitos-catalogo.mjs';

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

/** Biquad em fluxo: um quadro por vez, estado por instância. */
function biquadEmFluxo(/** @type {ReturnType<typeof coeficientesBiquad>} */ c) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    return (/** @type {number} */ x) => {
        const y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
        x2 = x1; x1 = x; y2 = y1; y1 = y;
        return y;
    };
}

/**
 * Eco estéreo: saída = seco * x + úmido * (pan(esq) + pan(dir)), com os dois delays em retorno cruzado
 * (`esq` recebe `x` e o retorno de `dir`; `dir` recebe o retorno de `esq`) e um passa-baixa (Q 0,3 dB) em cada lado.
 * O atraso é arredondado a quadros inteiros, como na fábrica.
 * @param {ArrayLike<number>[]} entrada Dois canais.
 * @param {Record<string, number>} p Parâmetros completos do eco.
 * @param {number} sampleRate
 * @returns {Float64Array[]}
 */
export function referenciaEco(entrada, p, sampleRate) {
    const n = entrada[0].length;
    const d = Math.max(1, Math.round(p.delayTime * sampleRate));
    const coef = coeficientesBiquad('lowpass', p.lowpass, 0.3, sampleRate);
    const toms = [0, 1, 2, 3].map(() => biquadEmFluxo(coef)); // [esq L, esq R, dir L, dir R]
    const ganhoEsq = ganhosDePan(-p.stereoWidth, 2);
    const ganhoDir = ganhosDePan(p.stereoWidth, 2);
    const aplicarPan = (/** @type {ReturnType<typeof ganhosDePan>} */ k, /** @type {number} */ l, /** @type {number} */ r) => [k.ll * l + k.lr * r, k.rl * l + k.rr * r];
    // Entradas dos delays por quadro e canal: u = o que entra em `esq`, v = o que entra em `dir`.
    const u = [new Float64Array(n), new Float64Array(n)];
    const v = [new Float64Array(n), new Float64Array(n)];
    const saida = [new Float64Array(n), new Float64Array(n)];
    for (let i = 0; i < n; i += 1) {
        const yEsq = [i >= d ? u[0][i - d] : 0, i >= d ? u[1][i - d] : 0];
        const yDir = [i >= d ? v[0][i - d] : 0, i >= d ? v[1][i - d] : 0];
        const tEsq = [toms[0](yEsq[0]), toms[1](yEsq[1])];
        const tDir = [toms[2](yDir[0]), toms[3](yDir[1])];
        v[0][i] = p.feedback * tEsq[0];
        v[1][i] = p.feedback * tEsq[1];
        u[0][i] = entrada[0][i] + p.feedback * tDir[0];
        u[1][i] = entrada[1][i] + p.feedback * tDir[1];
        const pe = aplicarPan(ganhoEsq, tEsq[0], tEsq[1]);
        const pd = aplicarPan(ganhoDir, tDir[0], tDir[1]);
        saida[0][i] = p.dry * entrada[0][i] + p.wet * (pe[0] + pd[0]);
        saida[1][i] = p.dry * entrada[1][i] + p.wet * (pe[1] + pd[1]);
    }
    return saida;
}

/**
 * Aplica a cadeia, em ordem, a cada canal (filtros: cascata de dois biquads; eco: `referenciaEco`).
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
        if (e.tipo === 'echo') {
            atual = referenciaEco(atual, p, sampleRate);
            continue;
        }
        const coef = coeficientesBiquad(/** @type {'lowpass' | 'highpass'} */ (e.tipo), p.frequency, p.Q, sampleRate);
        atual = atual.map((c) => filtrarBiquad(filtrarBiquad(c, coef), coef));
    }
    return atual;
}
