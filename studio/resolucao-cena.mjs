// @ts-check
// Como uma faixa de cena é achada entre as faixas carregadas (puro; `scenes.js` passa a correspondência legada).
// - Com `publicacaoId` e a publicação no catálogo: resolve só por ela; sem mídia pronta, é FALTANTE (nunca cai num
//   título igual de outra faixa).
// - Com `publicacaoId` fora do catálogo: fallback legado, só entre faixas que não são publicações.
// - Sem `publicacaoId`: legado só entre não publicações; `songId` vale para qualquer faixa.

/**
 * @typedef {Object} DadosPublicacaoFaixa
 * @property {string} publicacaoId
 * @property {number} versao Versão em uso.
 * @property {boolean} pronta Mídia resolvida; a faixa pode tocar.
 * @property {boolean} [efeitosImpressos]
 * @property {number} [versaoPendente] Entra na próxima ativação (a faixa tocava).
 */

/** @param {any} state @returns {DadosPublicacaoFaixa | null} */
export function dadosDePublicacao(state) {
    const p = state?.publicacao;
    return p && typeof p.publicacaoId === 'string' ? p : null;
}

/** @param {any} state */
export function identidadeDePublicacao(state) {
    const p = dadosDePublicacao(state);
    return p ? { publicacaoId: p.publicacaoId, publicacaoVersao: p.versao } : {};
}

/**
 * @template {{ id: string }} E
 * @param {E[]} estados
 * @param {{ songId?: string, publicacaoId?: string }} faixa
 * @param {(estado: E, faixa: any) => boolean} correspondeLegado
 * @returns {E | null}
 */
export function resolverFaixaDeCena(estados, faixa, correspondeLegado) {
    if (typeof faixa?.publicacaoId === 'string' && faixa.publicacaoId) {
        const candidatas = estados.filter((e) => dadosDePublicacao(e)?.publicacaoId === faixa.publicacaoId);
        if (candidatas.length) return candidatas.find((e) => dadosDePublicacao(e)?.pronta) ?? null;
        return estados.find((e) => !dadosDePublicacao(e) && correspondeLegado(e, faixa)) ?? null;
    }
    return estados.find((e) => (faixa?.songId && faixa.songId === e.id) || (!dadosDePublicacao(e) && correspondeLegado(e, faixa))) ?? null;
}
