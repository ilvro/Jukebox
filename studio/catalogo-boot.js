// @ts-check
// Liga o catálogo de publicações do Studio à biblioteca (ST12b). Carregado por `import()` dinâmico em ocioso, fora do
// caminho crítico do boot (ver o final de `upload-song.js`): abre o IndexedDB do Studio só aqui e nunca decodifica áudio.

/**
 * @param {{ doc?: Document, repositorio?: any, servico?: any, biblioteca?: any, cenas?: any }} [opcoes]
 */
export async function iniciarCatalogoPublicado(opcoes = {}) {
    const doc = opcoes.doc ?? document;
    const [{ criarRepositorioStudio }, { criarServicoPublicacoes }, { criarIntegracaoBiblioteca }, nav] = await Promise.all([
        import('./repositorio.js'), import('./publicacao.js'), import('./integracao.js'),
        opcoes.biblioteca && opcoes.cenas ? Promise.resolve(null) : import('./biblioteca-navegador.js'),
    ]);
    const repositorio = opcoes.repositorio ?? criarRepositorioStudio({});
    const servico = opcoes.servico ?? criarServicoPublicacoes({ repositorio });
    const biblioteca = opcoes.biblioteca ?? /** @type {any} */ (nav).criarBibliotecaNavegador({ doc });
    const cenas = opcoes.cenas ?? /** @type {any} */ (nav).criarCenasNavegador();
    const integracao = criarIntegracaoBiblioteca({ servico, biblioteca, cenas });
    const tentarTrocas = () => { integracao.aplicarTrocasPendentes(); };
    doc.addEventListener('jukeboxMixMudou', tentarTrocas);
    doc.addEventListener('sceneActivated', tentarTrocas);
    doc.addEventListener('jukeboxAtalhoMudou', (/** @type {any} */ e) => { if (e.detail?.songId) biblioteca.lembrarAtalho?.(e.detail.songId); });
    const catalogo = await integracao.carregarCatalogo();
    return { integracao, servico, repositorio, catalogo };
}
