// @ts-check
// Curvas de ganho do clipe em quadros (ST07a). Domínio puro: sem DOM, Web Audio ou arredondamento de segundos.
//
// Convenção: uma curva de clipe é avaliada em quadros locais ao EVENTO (0 = primeiro quadro tocado).
// Fades guardam a janela em quadros locais (`inicioFrame` pode ser negativo quando a seleção corta o clipe
// depois do começo da janela), de modo que o recorte seja exato e sem reamostragem.

/** @typedef {'linear' | 'potencia-constante'} TipoCurva */

/**
 * Formas de fade em função do progresso `t` em [0, 1] (entrada: 0 -> 1). A saída usa `forma(1 - t)`.
 * Extensível: novos tipos entram aqui (ex.: crossfade em ST08a).
 * @type {Readonly<Record<string, (t: number) => number>>}
 */
export const FORMAS_CURVA = Object.freeze({
    linear: (t) => t,
    'potencia-constante': (t) => Math.sin((t * Math.PI) / 2),
});

/**
 * @typedef {Object} JanelaFade
 * @property {string} tipo
 * @property {number} inicioFrame Início da janela, em quadros locais ao evento (pode ser negativo).
 * @property {number} duracaoFrames Duração da janela (> 0).
 */

/**
 * @typedef {Object} CurvaClipe
 * @property {number} ganho Ganho linear constante do clipe.
 * @property {JanelaFade | null} fadeIn Sobe de 0 a 1 ao longo da janela.
 * @property {JanelaFade | null} fadeOut Desce de 1 a 0 ao longo da janela (termina no fim do clipe).
 */

/**
 * @param {string} tipo
 * @returns {(t: number) => number}
 */
function forma(tipo) {
    const f = FORMAS_CURVA[tipo];
    if (!f) throw new RangeError(`Tipo de curva desconhecido: ${tipo}`);
    return f;
}

/**
 * Cria a curva de um clipe inteiro (quadro 0 = início do clipe).
 * @param {{ durationFrames: number, gain: number, fadeIn: number, fadeOut: number }} clipe
 * @param {{ tipoFadeIn?: string, tipoFadeOut?: string }} [opcoes]
 * @returns {CurvaClipe}
 */
export function criarCurvaDoClipe(clipe, opcoes = {}) {
    const fadeIn = clipe.fadeIn > 0 ? { tipo: opcoes.tipoFadeIn ?? 'linear', inicioFrame: 0, duracaoFrames: clipe.fadeIn } : null;
    const fadeOut =
        clipe.fadeOut > 0
            ? { tipo: opcoes.tipoFadeOut ?? 'linear', inicioFrame: clipe.durationFrames - clipe.fadeOut, duracaoFrames: clipe.fadeOut }
            : null;
    return { ganho: clipe.gain, fadeIn, fadeOut };
}

/**
 * Recorta a curva para um intervalo: o novo quadro 0 corresponde ao quadro `deslocamentoFrame` da curva original.
 * @param {CurvaClipe} curva
 * @param {number} deslocamentoFrame
 * @returns {CurvaClipe}
 */
export function recortarCurva(curva, deslocamentoFrame) {
    /** @param {JanelaFade | null} j */
    const mover = (j) => (j ? { ...j, inicioFrame: j.inicioFrame - deslocamentoFrame } : null);
    return { ganho: curva.ganho, fadeIn: mover(curva.fadeIn), fadeOut: mover(curva.fadeOut) };
}

/**
 * Ganho linear da curva no quadro `quadro` (local à curva). Aproximação exata em quadros, sem segundos.
 * @param {CurvaClipe} curva
 * @param {number} quadro
 * @returns {number}
 */
export function ganhoNoQuadro(curva, quadro) {
    let g = curva.ganho;
    const ent = curva.fadeIn;
    if (ent) {
        const t = (quadro - ent.inicioFrame) / ent.duracaoFrames;
        g *= t <= 0 ? 0 : t >= 1 ? 1 : forma(ent.tipo)(t);
    }
    const sai = curva.fadeOut;
    if (sai) {
        const t = (quadro - sai.inicioFrame) / sai.duracaoFrames;
        g *= t <= 0 ? 1 : t >= 1 ? 0 : forma(sai.tipo)(1 - t);
    }
    return g;
}
