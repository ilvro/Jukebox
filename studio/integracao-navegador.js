// @ts-check
// Integração das publicações no navegador para o diálogo de render: reutiliza a instância única de
// `obterCatalogoPublicado` (`catalogo-boot.js`), a mesma do boot do catálogo.

/**
 * @param {{ repositorio: any, doc?: Document, signal?: AbortSignal }} opcoes
 * @returns {Promise<{ integracao: ReturnType<typeof import('./integracao.js').criarIntegracaoBiblioteca>, servico: ReturnType<typeof import('./publicacao.js').criarServicoPublicacoes> }>}
 */
export async function criarIntegracaoNavegador(opcoes) {
    const { obterCatalogoPublicado } = await import('./catalogo-boot.js');
    const { integracao, servico } = await obterCatalogoPublicado({ repositorio: opcoes.repositorio, doc: opcoes.doc });
    return { integracao, servico };
}
