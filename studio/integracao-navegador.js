// @ts-check
// Integração real das publicações no navegador para o diálogo de render (ST12b, UI). Monta serviço, adaptador de
// biblioteca e de cenas sobre o repositório do Studio. Se o boot do catálogo (`catalogo-boot.js`) publicar a sua instância
// em `globalThis.__jukeboxCatalogoPublicado` ({ integracao, servico }), ela é reutilizada para não duplicar o estado de
// trocas de versão pendentes; caso contrário cria uma própria, ligada ao `signal` da montagem.

/**
 * @param {{ repositorio: any, doc?: Document, signal?: AbortSignal }} opcoes
 * @returns {Promise<{ integracao: ReturnType<typeof import('./integracao.js').criarIntegracaoBiblioteca>, servico: ReturnType<typeof import('./publicacao.js').criarServicoPublicacoes> }>}
 */
export async function criarIntegracaoNavegador(opcoes) {
    const compartilhada = /** @type {any} */ (globalThis).__jukeboxCatalogoPublicado;
    if (compartilhada?.integracao && compartilhada?.servico) return compartilhada;
    const doc = opcoes.doc ?? document;
    const [{ criarServicoPublicacoes }, { criarIntegracaoBiblioteca }, nav] = await Promise.all([
        import('./publicacao.js'), import('./integracao.js'), import('./biblioteca-navegador.js'),
    ]);
    const servico = criarServicoPublicacoes({ repositorio: opcoes.repositorio });
    const biblioteca = nav.criarBibliotecaNavegador({ doc });
    const integracao = criarIntegracaoBiblioteca({ servico, biblioteca, cenas: nav.criarCenasNavegador() });
    const tentarTrocas = () => { integracao.aplicarTrocasPendentes(); };
    const o = { signal: opcoes.signal };
    doc.addEventListener('jukeboxMixMudou', tentarTrocas, o);
    doc.addEventListener('sceneActivated', tentarTrocas, o);
    return { integracao, servico };
}
