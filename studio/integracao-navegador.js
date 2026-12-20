// @ts-check
// Integração real das publicações no navegador para o diálogo de render (ST12b, UI). Monta serviço, adaptador de
// biblioteca e de cenas sobre o repositório do Studio. A instância vem de `obterCatalogoPublicado` (`catalogo-boot.js`), idempotente e
// compartilhada com o boot do catálogo: uma só escuta de `jukeboxMixMudou`/`sceneActivated` e um só estado de trocas pendentes.

/**
 * @param {{ repositorio: any, doc?: Document, signal?: AbortSignal }} opcoes
 * @returns {Promise<{ integracao: ReturnType<typeof import('./integracao.js').criarIntegracaoBiblioteca>, servico: ReturnType<typeof import('./publicacao.js').criarServicoPublicacoes> }>}
 */
export async function criarIntegracaoNavegador(opcoes) {
    // instância única da sessão (a mesma do boot do catálogo); se o boot foi pulado por não haver banco, é criada aqui
    const { obterCatalogoPublicado } = await import('./catalogo-boot.js');
    const { integracao, servico } = await obterCatalogoPublicado({ repositorio: opcoes.repositorio, doc: opcoes.doc });
    return { integracao, servico };
}
