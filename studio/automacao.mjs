// @ts-check
// Automação de pista (ST09a): pontos em quadros absolutos e a ÚNICA função que define o valor efetivo de um
// parâmetro em qualquer quadro. Prévia (inclusive após busca), render e referência de mix usam o mesmo cálculo.
// A automação substitui o valor base da pista (`gain`/`pan`); ganho de clipe e de grupo seguem multiplicativos.

import { ehQuadroValido } from './tempo.mjs';

export const PARAMETROS_AUTOMACAO = Object.freeze(['gain', 'pan']);
export const INTERPOLACOES_AUTOMACAO = Object.freeze(['degrau', 'linear']);

/** Rampa técnica de um degrau de ganho: 5 ms a 48 kHz. */
export const RAMPA_TECNICA_FRAMES = 240;

/**
 * Ponto do documento (`pista.automation`). A interpolação rege o trecho que PARTE deste ponto até o próximo:
 * `linear` interpola; `degrau` mantém o valor até o próximo ponto. Antes do primeiro ponto vale o valor base.
 * @typedef {Object} PontoAutomacao
 * @property {'gain' | 'pan'} parametro
 * @property {number} frame Quadro absoluto do projeto (>= 0); único por parâmetro.
 * @property {number} valor `gain` >= 0 (linear); `pan` em [-1, 1].
 * @property {'degrau' | 'linear'} interpolacao
 *
 * @typedef {{ frame: number, valor: number }} Vertice
 */

/** @param {unknown} v @param {'gain' | 'pan'} parametro */
export function ehValorAutomacaoValido(v, parametro) {
    return typeof v === 'number' && Number.isFinite(v) && (parametro === 'gain' ? v >= 0 : v >= -1 && v <= 1);
}

/**
 * Problemas estruturais de uma lista de pontos: `{ indice, campo, mensagem, duplicado? }`.
 * @param {unknown} pontos
 * @returns {{ indice: number, campo: string, mensagem: string, duplicado?: boolean }[]}
 */
export function problemasDePontos(pontos) {
    if (!Array.isArray(pontos)) return [];
    /** @type {{ indice: number, campo: string, mensagem: string, duplicado?: boolean }[]} */
    const problemas = [];
    const vistos = new Set();
    pontos.forEach((p, indice) => {
        if (typeof p !== 'object' || p === null || Array.isArray(p)) {
            problemas.push({ indice, campo: '', mensagem: 'Ponto de automação deve ser um objeto.' });
            return;
        }
        const parametroOk = PARAMETROS_AUTOMACAO.includes(p.parametro);
        if (!parametroOk) problemas.push({ indice, campo: 'parametro', mensagem: `parametro deve ser: ${PARAMETROS_AUTOMACAO.join(', ')}.` });
        if (!ehQuadroValido(p.frame)) problemas.push({ indice, campo: 'frame', mensagem: 'frame deve ser um inteiro seguro >= 0.' });
        if (parametroOk && !ehValorAutomacaoValido(p.valor, p.parametro)) {
            problemas.push({ indice, campo: 'valor', mensagem: p.parametro === 'gain' ? 'valor do ganho deve ser finito e >= 0.' : 'valor do pan deve estar em [-1, 1].' });
        }
        if (!INTERPOLACOES_AUTOMACAO.includes(p.interpolacao)) problemas.push({ indice, campo: 'interpolacao', mensagem: `interpolacao deve ser: ${INTERPOLACOES_AUTOMACAO.join(', ')}.` });
        if (parametroOk && ehQuadroValido(p.frame)) {
            const chave = `${p.parametro}@${p.frame}`;
            if (vistos.has(chave)) problemas.push({ indice, campo: 'frame', mensagem: `Já existe ponto de ${p.parametro} no quadro ${p.frame}.`, duplicado: true });
            vistos.add(chave);
        }
    });
    return problemas;
}

/**
 * Pontos de um parâmetro, ordenados por quadro.
 * @param {readonly PontoAutomacao[]} pontos
 * @param {'gain' | 'pan'} parametro
 * @returns {PontoAutomacao[]}
 */
export function pontosDoParametro(pontos, parametro) {
    return pontos.filter((p) => p.parametro === parametro).sort((a, b) => a.frame - b.frame);
}

/**
 * Vértices da curva linear por trechos equivalente aos pontos (quadros na mesma origem dos pontos).
 * Dois vértices no mesmo quadro formam um salto (só no pan: o degrau de ganho vira rampa técnica de até
 * `RAMPA_TECNICA_FRAMES`, limitada ao próximo ponto). Antes do primeiro vértice vale `base`.
 * @param {readonly PontoAutomacao[]} ordenados Pontos de UM parâmetro, ordenados.
 * @param {number} base
 * @param {'gain' | 'pan'} parametro
 * @returns {Vertice[]}
 */
export function verticesDaAutomacao(ordenados, base, parametro) {
    /** @type {Vertice[]} */
    const v = [];
    ordenados.forEach((p, k) => {
        const anterior = k === 0 ? base : ordenados[k - 1].valor;
        if (k > 0 && ordenados[k - 1].interpolacao === 'linear') {
            v.push({ frame: p.frame, valor: p.valor });
            return;
        }
        const proximo = ordenados[k + 1];
        const rampa = parametro === 'gain' ? Math.min(RAMPA_TECNICA_FRAMES, proximo ? proximo.frame - p.frame : Infinity) : 0;
        v.push({ frame: p.frame, valor: anterior }, { frame: p.frame + rampa, valor: p.valor });
    });
    return v.filter((x, i) => i === 0 || x.frame !== v[i - 1].frame || x.valor !== v[i - 1].valor);
}

/**
 * Valor da curva de `vertices` no quadro (zero ou um vértice: base ou constante).
 * @param {readonly Vertice[]} vertices
 * @param {number} base
 * @param {number} frame
 * @returns {number}
 */
export function avaliarVertices(vertices, base, frame) {
    let i = -1;
    for (let k = 0; k < vertices.length && vertices[k].frame <= frame; k += 1) i = k;
    if (i < 0) return base;
    const a = vertices[i];
    const b = vertices[i + 1];
    if (!b) return a.valor;
    return a.valor + ((b.valor - a.valor) * (frame - a.frame)) / (b.frame - a.frame);
}

/**
 * Valor efetivo do parâmetro da pista no quadro: a função única de prévia, busca e render.
 * @param {readonly PontoAutomacao[]} pontos `pista.automation` (qualquer ordem, vários parâmetros).
 * @param {'gain' | 'pan'} parametro
 * @param {number} base Valor base da pista (`gain` ou `pan`).
 * @param {number} frame
 * @returns {number}
 */
export function valorEfetivo(pontos, parametro, base, frame) {
    return avaliarVertices(verticesDaAutomacao(pontosDoParametro(pontos, parametro), base, parametro), base, frame);
}
