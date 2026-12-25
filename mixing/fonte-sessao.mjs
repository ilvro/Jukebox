// @ts-check
// Fontes de sessão: áudio que toca no mestre sem ser uma faixa do player (a composição adaptativa). Os comandos globais
// (parar tudo, fade geral, trocar de música ou de cena, limpar a biblioteca) param também estas fontes. `getMixSources`
// não as enumera: o que vai para a mesa online segue a política de `adaptativa/compatibilidade.mjs`.

/**
 * @typedef {Object} FonteDeSessao
 * @property {string} id
 * @property {() => boolean} tocando Tocando ou pausada: algo que um "parar" precisa calar.
 * @property {(p: { ms: number }) => Promise<void> | void} parar `ms` 0 corta na hora; senão, fade até o silêncio e para.
 * @property {() => CapturaDeSessao | null} [capturar] O que "Salvar mix atual" guarda.
 */

/**
 * @typedef {Object} CapturaDeSessao
 * @property {Record<string, any>} adaptativa Referência ao pacote, como em `cena.adaptativa`.
 * @property {Record<string, any> | null} faixa Faixa da reserva na cena (identidade e loop), para quem não conhece a extensão.
 */

/** @type {Set<FonteDeSessao>} */
const fontes = new Set();

/** @param {FonteDeSessao} fonte @returns {() => void} Desfaz o registro. */
export function registrarFonteDeSessao(fonte) {
    fontes.add(fonte);
    return () => { fontes.delete(fonte); };
}

/** Alguma fonte de sessão está tocando ou pausada. */
export function haFonteDeSessaoTocando() {
    for (const f of fontes) if (seguro(() => f.tocando(), false)) return true;
    return false;
}

/**
 * Para todas as fontes que tocam. Uma que falha não impede as outras.
 * @param {{ ms?: number, exceto?: string }} [p] `exceto`: a fonte que acabou de ser escolhida (troca de cena para ela).
 * @returns {Promise<void>}
 */
export function pararFontesDeSessao({ ms = 0, exceto } = {}) {
    const pendentes = [];
    for (const f of fontes) {
        if (f.id === exceto || !seguro(() => f.tocando(), false)) continue;
        try {
            pendentes.push(Promise.resolve(f.parar({ ms: Math.max(0, Number.isFinite(ms) ? ms : 0) })).catch(avisar));
        } catch (e) { avisar(e); }
    }
    return Promise.all(pendentes).then(() => {});
}

/** @returns {CapturaDeSessao[]} */
export function capturarFontesDeSessao() {
    /** @type {CapturaDeSessao[]} */
    const capturas = [];
    for (const f of fontes) {
        if (!seguro(() => f.tocando(), false)) continue;
        const c = seguro(() => f.capturar?.() ?? null, null);
        if (c) capturas.push(c);
    }
    return capturas;
}

/** Só para os testes. */
export function limparFontesDeSessaoParaTestes() {
    fontes.clear();
}

/** @template T @param {() => T} fn @param {T} padrao @returns {T} */
function seguro(fn, padrao) {
    try { return fn(); } catch (e) { avisar(e); return padrao; }
}

/** @param {unknown} e */
function avisar(e) {
    console.warn('Jukebox: uma fonte de sessão falhou', e);
}
