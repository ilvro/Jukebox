// @ts-check
// Envelopes de ganho das transições. Domínio puro, em quadros de EXECUÇÃO.
//
// Uma `LinhaDeGanhos` é a sequência de envelopes da execução: o último que começou manda, e depois do fim ele mantém o
// destino. O agendador emite exatamente os vértices desta polilinha, então o valor calculado aqui é o que soa, e uma
// transição pode partir do meio de outra sem salto.

import { ehQuadroValido } from '../studio/tempo.mjs';

/** Segmentos da curva de potência constante (erro máximo da aproximação < 0,0001 do ganho). */
const SEGMENTOS_POTENCIA = 64;

/** @typedef {Record<string, number>} Ganhos Por camada; ausente = silêncio. */
/** @typedef {Readonly<{ deFrame: number, ateFrame: number, curva: 'linear' | 'potencia-constante', de: Ganhos, para: Ganhos }>} Envelope */
/** @typedef {readonly Envelope[]} LinhaDeGanhos */

/**
 * Ganho efetivo de cada camada num estado: matriz x ganho de preparo.
 * @param {{ layers: Array<{ id: string, gain: number }>, states: Array<{ id: string, gains: Ganhos }> }} composicao
 * @param {string} stateId
 * @returns {Ganhos}
 */
export function ganhosDoEstado(composicao, stateId) {
    const estado = composicao.states.find((s) => s.id === stateId);
    if (!estado) throw new RangeError(`Estado inexistente: ${stateId}`);
    return Object.fromEntries(composicao.layers.map((c) => [c.id, (estado.gains[c.id] ?? 0) * c.gain]));
}

/** @param {Ganhos} ganhos @param {number} [quadro] @returns {LinhaDeGanhos} */
export function criarLinha(ganhos, quadro = 0) {
    return Object.freeze([Object.freeze({ deFrame: quadro, ateFrame: quadro, curva: /** @type {const} */ ('linear'), de: { ...ganhos }, para: { ...ganhos } })]);
}

/** Quadros dos vértices do envelope, do início ao fim. @param {Envelope} env @returns {number[]} */
function quadrosDosVertices(env) {
    const duracao = env.ateFrame - env.deFrame;
    if (duracao === 0) return [env.deFrame];
    const n = env.curva === 'linear' ? 1 : Math.min(SEGMENTOS_POTENCIA, duracao);
    return Array.from({ length: n + 1 }, (_, i) => env.deFrame + Math.round((i * duracao) / n));
}

/**
 * Valor exato da curva num vértice. Na potência constante a camada que não muda de ganho fica parada (a forma
 * `de·cos + para·sen` a faria subir 3 dB no meio).
 * @param {Envelope} env @param {string} layerId @param {number} quadro
 */
function valorNoVertice(env, layerId, quadro) {
    const a = env.de[layerId] ?? 0;
    const b = env.para[layerId] ?? 0;
    if (quadro >= env.ateFrame || a === b) return b;
    if (quadro <= env.deFrame) return a;
    const x = (quadro - env.deFrame) / (env.ateFrame - env.deFrame);
    if (env.curva === 'linear') return a + (b - a) * x;
    return Math.hypot(a * Math.cos((x * Math.PI) / 2), b * Math.sin((x * Math.PI) / 2));
}

/** @param {Envelope} env @param {string} layerId @param {number} quadro */
function valorNoEnvelope(env, layerId, quadro) {
    if (env.curva === 'linear' || quadro <= env.deFrame || quadro >= env.ateFrame) return valorNoVertice(env, layerId, quadro);
    const vertices = quadrosDosVertices(env);
    const i = vertices.findIndex((v) => v > quadro);
    const [q0, q1] = [vertices[i - 1], vertices[i]];
    const v0 = valorNoVertice(env, layerId, q0);
    return v0 + ((valorNoVertice(env, layerId, q1) - v0) * (quadro - q0)) / (q1 - q0);
}

/** Índice do envelope que manda em `quadro`. @param {LinhaDeGanhos} linha @param {number} quadro */
function indiceEm(linha, quadro) {
    let i = linha.length - 1;
    while (i > 0 && linha[i].deFrame > quadro) i -= 1;
    return i;
}

/** Ganho efetivo da camada em qualquer quadro. @param {LinhaDeGanhos} linha @param {string} layerId @param {number} quadro */
export function ganhoEfetivo(linha, layerId, quadro) {
    return valorNoEnvelope(linha[indiceEm(linha, quadro)], layerId, quadro);
}

/**
 * Acrescenta uma transição a partir de `deFrame`, descartando o que começaria nesse quadro ou depois. Ela parte dos
 * ganhos efetivos naquele instante, mesmo no meio de outro fade.
 * @param {LinhaDeGanhos} linha
 * @param {{ deFrame: number, duracaoFrames: number, curva: 'linear' | 'potencia-constante', para: Ganhos }} transicao
 * @returns {LinhaDeGanhos}
 */
export function acrescentarTransicao(linha, { deFrame, duracaoFrames, curva, para }) {
    if (!ehQuadroValido(deFrame) || !ehQuadroValido(duracaoFrames) || duracaoFrames < 1) throw new RangeError('A transição exige quadro inicial >= 0 e duração >= 1 quadro.');
    const base = cortarLinha(linha, deFrame);
    const ids = new Set([...base.flatMap((e) => [...Object.keys(e.de), ...Object.keys(e.para)]), ...Object.keys(para)]);
    const de = Object.fromEntries([...ids].map((id) => [id, ganhoEfetivo(base, id, deFrame)]));
    return Object.freeze([...base, Object.freeze({ deFrame, ateFrame: deFrame + duracaoFrames, curva, de, para: { ...para } })]);
}

/** Remove os envelopes que começam em `quadro` ou depois (o primeiro sempre fica). @param {LinhaDeGanhos} linha @param {number} quadro @returns {LinhaDeGanhos} */
export function cortarLinha(linha, quadro) {
    return linha.filter((e, i) => i === 0 || e.deFrame < quadro);
}

/** Descarta os envelopes já superados em `quadro`. @param {LinhaDeGanhos} linha @param {number} quadro @returns {LinhaDeGanhos} */
export function podarLinha(linha, quadro) {
    const i = indiceEm(linha, quadro);
    return i === 0 ? linha : linha.slice(i);
}

/**
 * Vértices da camada depois de `quadro`, para rampas lineares sucessivas a partir de `ganhoEfetivo(linha, id, quadro)`.
 * @param {LinhaDeGanhos} linha @param {string} layerId @param {number} quadro
 * @returns {Array<{ quadro: number, valor: number }>}
 */
export function verticesDesde(linha, layerId, quadro) {
    /** @type {Array<{ quadro: number, valor: number }>} */
    const saida = [];
    for (let i = indiceEm(linha, quadro); i < linha.length; i += 1) {
        const env = linha[i];
        const limite = linha[i + 1]?.deFrame ?? Infinity;
        const parado = (env.de[layerId] ?? 0) === (env.para[layerId] ?? 0);
        const quadros = parado ? [env.deFrame, env.ateFrame] : quadrosDosVertices(env);
        for (const q of quadros) if (q > quadro && q < limite) saida.push({ quadro: q, valor: valorNoVertice(env, layerId, q) });
        // Se a próxima transição interrompe esta, o ponto de corte vira vértice com o valor em que ela parte.
        if (limite < env.ateFrame && limite > quadro) saida.push({ quadro: limite, valor: valorNoEnvelope(env, layerId, limite) });
    }
    return saida.filter((v, i) => i === 0 || v.quadro > saida[i - 1].quadro);
}

/**
 * Maior pico possível da soma durante a passagem, supondo que os picos de todas as camadas coincidam (limite superior:
 * acima de 1 pode haver clipping; até 1 não há). Camada sem pico medido conta como 1.
 * @param {{ de: Ganhos, para: Ganhos, curva: 'linear' | 'potencia-constante' }} passagem
 * @param {Record<string, number | undefined>} picos
 */
export function picoPotencial({ de, para, curva }, picos) {
    const ids = [...new Set([...Object.keys(de), ...Object.keys(para)])];
    /** @type {Envelope} */
    const env = { deFrame: 0, ateFrame: SEGMENTOS_POTENCIA, curva, de, para };
    return Math.max(...quadrosDosVertices(env).map((q) => ids.reduce((soma, id) => soma + valorNoVertice(env, id, q) * (picos[id] ?? 1), 0)));
}
