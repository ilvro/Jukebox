// @ts-check
// As cores da forma de onda, derivadas dos tokens do tema da plataforma (sinal, texto e fundo). Pura, para testar sem DOM.

/** @typedef {{ principal: string, pico: string, destaque: string, vazio: string, vazioPico: string, cursor: string }} PaletaDaOnda */

const ARDOSIA = { '--sinal': '#c63f2c', '--texto': '#ece9e2', '--fundo': '#0f1112' };

/** @param {string} v @returns {[number, number, number] | null} */
function lerHex(v) {
    const m = /^#([0-9a-f]{6})$/i.exec(v.trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** @param {[number, number, number]} a @param {[number, number, number]} b @param {number} t 0 = a, 1 = b */
function misturar(a, b, t) {
    const c = a.map((x, i) => Math.round(x + (b[i] - x) * t));
    return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

/** @param {Record<string, string>} tokens `--sinal`, `--texto` e `--fundo` em hex; o que faltar cai no Ardósia. */
export function paletaDaOnda(tokens) {
    const pegar = (/** @type {string} */ nome) => lerHex(tokens[nome] ?? '') ?? /** @type {[number, number, number]} */ (lerHex(ARDOSIA[/** @type {keyof typeof ARDOSIA} */ (nome)]));
    const sinal = pegar('--sinal'), texto = pegar('--texto'), fundo = pegar('--fundo');
    return /** @type {PaletaDaOnda} */ ({
        principal: misturar(sinal, sinal, 0),
        pico: misturar(sinal, fundo, 0.35),
        destaque: misturar(sinal, texto, 0.4),
        vazio: misturar(fundo, texto, 0.2),
        vazioPico: misturar(fundo, texto, 0.3),
        cursor: `rgba(${sinal[0]}, ${sinal[1]}, ${sinal[2]}, 0.4)`,
    });
}

/** O visual clássico: verde-água fixo, sem depender de tokens. */
export const PALETA_CLASSICA = /** @type {PaletaDaOnda} */ ({
    principal: '#14b3ae', pico: '#0d7b77', destaque: '#5ccfc9', vazio: '#333', vazioPico: '#444', cursor: 'rgba(74, 255, 219, 0.3)',
});
