// @ts-check
// Estado puro da ligação com a casca da Mesa: o subtítulo do espaço Som e as ações da barra. Sem DOM, para ser testável.

export const ACOES_DA_CASCA = ['gerenciar', 'player', 'cenas', 'atalhos', 'studio', 'ajustes'];

/** @param {number} n @param {string} um @param {string} varios */
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

/** `Cena “Nome” · 2 tocando`, `12 faixas · 2 tocando`, `12 faixas` ou `Studio · 2 tocando`. */
export function montarSubtitulo({ faixas = 0, tocando = 0, cenaAtiva = null, studioAberto = false } = {}) {
    if (studioAberto) return tocando > 0 ? `Studio · ${tocando} tocando` : 'Studio';
    if (cenaAtiva) return tocando > 0 ? `Cena “${cenaAtiva}” · ${tocando} tocando` : `Cena “${cenaAtiva}”`;
    const total = plural(faixas, 'faixa', 'faixas');
    return tocando > 0 ? `${total} · ${tocando} tocando` : total;
}

/** As ações da barra da Mesa, espelhando o cabeçalho avulso. `destaque` marca o que está aberto ou vivo. */
export function montarAcoes({ playerAberto = false, noPlayer = 0, tocando = 0, cenasAbertas = false, cenaAtiva = null, atalhosAbertos = false, menuAberto = false, studioAberto = false } = {}) {
    return [
        { id: 'gerenciar', rotulo: 'Biblioteca', tipo: menuAberto ? 'destaque' : 'normal' },
        { id: 'player', rotulo: noPlayer > 0 ? `Tocando (${noPlayer})` : 'Tocando', tipo: playerAberto || tocando > 0 ? 'destaque' : 'normal' },
        { id: 'cenas', rotulo: 'Cenas', tipo: cenasAbertas || cenaAtiva ? 'destaque' : 'normal' },
        { id: 'atalhos', rotulo: 'Atalhos', tipo: atalhosAbertos ? 'destaque' : 'normal' },
        { id: 'studio', rotulo: 'Studio', tipo: studioAberto ? 'destaque' : 'normal' },
        { id: 'ajustes', rotulo: 'Ajustes', tipo: 'normal' },
    ];
}

/**
 * Despacha um clique da barra para os comandos do Jukebox. `comandos` é `{ player, cenas, atalhos, ajustes, gerenciar }`
 * (funções). Devolve se a ação era conhecida.
 * @param {string} id
 * @param {Record<string, (() => void) | undefined> | null | undefined} comandos
 */
export function atenderAcao(id, comandos) {
    if (!ACOES_DA_CASCA.includes(id) || typeof comandos?.[id] !== 'function') return false;
    comandos[id]();
    return true;
}

/**
 * `aoNavegar`: cena abre o painel de Cenas (se fechado) e toca; efeito toca. `pedidos` traz `pedidoDeCena`, `pedidoDeEfeito`, `abrirCenas`, `cenasAbertas`.
 * @param {{ app?: string, tipo?: string } | null | undefined} ref
 * @param {any} pedidos
 */
export function atenderNavegacao(ref, pedidos) {
    if (ref?.app !== 'jukebox') return null;
    if (ref.tipo === 'cena-sonora') {
        if (!pedidos.cenasAbertas()) pedidos.abrirCenas();
        return pedidos.pedidoDeCena({ ref });
    }
    if (ref.tipo === 'efeito') return pedidos.pedidoDeEfeito({ ref });
    return null;
}
