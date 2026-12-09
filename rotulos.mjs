// @ts-check
// Rótulos em português das tags e gêneros. As chaves em inglês são o dado gravado (presets, cartões, filtros) e não mudam;
// só o texto exibido passa por aqui.

/** @type {Record<string, string>} */
/** @type {Record<string, string>} */
export const ROTULOS_DE_GENERO = {
    ambient: 'ambiente',
    investigation: 'investigação',
    event: 'evento',
    battle: 'batalha',
    emotional: 'emocional',
    fun: 'diversão',
    hopeful: 'esperança',
    mystery: 'mistério',
    suspense: 'suspense',
    horror: 'terror',
    sfx: 'efeitos',
};

/** Rótulo exibido de uma tag ou gênero; chaves desconhecidas (criadas pelo usuário) ficam como estão. @param {string} chave */
export function rotuloDoGenero(chave) {
    return ROTULOS_DE_GENERO[chave] ?? chave;
}
