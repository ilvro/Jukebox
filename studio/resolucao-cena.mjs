// @ts-check
// Como uma faixa de cena é achada entre as faixas carregadas quando há publicações do Studio (ST12b).
// Puro, sem DOM: `scenes.js` passa a correspondência legada (por título/arquivo) e este módulo decide a precedência.
//
// Regras:
// - A faixa de cena com `publicacaoId` resolve pela publicação, e só por ela, enquanto a publicação estiver no
//   catálogo carregado. Se a mídia ainda não foi resolvida em segundo plano, a faixa conta como FALTANTE (nunca
//   cai num título igual de outra faixa).
// - Publicação que não está no catálogo (ex.: cena importada de outro navegador) cai no fallback legado, mas só
//   entre faixas que NÃO são publicações.
// - Faixa de cena sem `publicacaoId` (cenas antigas) usa a correspondência legada só entre faixas que não são
//   publicações; uma publicação nunca assume a identidade de uma faixa legada por ter o mesmo nome. O ID de sessão
//   (`songId`) continua valendo para qualquer faixa.

/**
 * @typedef {Object} DadosPublicacaoFaixa
 * @property {string} publicacaoId
 * @property {number} versao Versão em uso na biblioteca (a confirmada pelo usuário).
 * @property {boolean} pronta A mídia já foi resolvida do banco e a faixa pode tocar.
 * @property {boolean} [efeitosImpressos] Os efeitos do Studio já estão no WAV; os do Jukebox começam desativados.
 * @property {number} [versaoPendente] Versão confirmada que entra na próxima ativação (faixa estava tocando).
 */

/** @param {any} state @returns {DadosPublicacaoFaixa | null} */
export function dadosDePublicacao(state) {
    const p = state?.publicacao;
    return p && typeof p.publicacaoId === 'string' ? p : null;
}

/** Campos de identidade que entram na faixa da cena (`scene-build.js` espalha a identidade). @param {any} state */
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
