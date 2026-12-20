// @ts-check
// Liga o catálogo de publicações do Studio à biblioteca (ST12b). Carregado por `import()` dinâmico em ocioso, fora do
// caminho crítico do boot (ver o final de `upload-song.js`): abre o IndexedDB do Studio só aqui e nunca decodifica áudio.

/** Mesmo valor de `NOME_BANCO_STUDIO` (repositorio.js), repetido aqui para não carregar o repositório só para checar. */
export const NOME_BANCO_STUDIO_BOOT = 'jukebox-studio-v1';

/**
 * Checagem barata: o banco do Studio já existe? Abrir um banco inexistente o cria, e quem nunca usou o Studio não deve
 * ganhar um. `false` só quando `indexedDB.databases()` existe e o banco não está na lista; sem a API, `true` (abre normal).
 * @param {{ databases?: () => Promise<Array<{ name?: string }>> } | null | undefined} idb
 * @param {string} [nome]
 */
export async function bancoStudioExiste(idb, nome = NOME_BANCO_STUDIO_BOOT) {
    if (!idb || typeof idb.databases !== 'function') return true;
    try {
        return (await idb.databases()).some((b) => b?.name === nome);
    } catch {
        return true;
    }
}

/** Chave em que a instância única fica exposta ({ integracao, servico }); `integracao-navegador.js` a reutiliza. */
export const CHAVE_CATALOGO_PUBLICADO = '__jukeboxCatalogoPublicado';
/** @type {WeakMap<object, Promise<any>>} */
const emAndamento = new WeakMap();

/**
 * Instância ÚNICA da integração de publicações (serviço, biblioteca, cenas e escuta de `jukeboxMixMudou`/`sceneActivated`/
 * atalhos), criada na primeira chamada e devolvida igual nas seguintes, seja pelo boot do catálogo ou pelo Studio ao publicar
 * pela primeira vez. Não carrega o catálogo (isso é `iniciarCatalogoPublicado`).
 * @param {{ doc?: Document, alvo?: any, repositorio?: any, servico?: any, biblioteca?: any, cenas?: any }} [opcoes]
 * @returns {Promise<{ integracao: ReturnType<typeof import('./integracao.js').criarIntegracaoBiblioteca>, servico: any, repositorio: any }>}
 */
export function obterCatalogoPublicado(opcoes = {}) {
    const alvo = opcoes.alvo ?? globalThis;
    if (alvo[CHAVE_CATALOGO_PUBLICADO]) return Promise.resolve(alvo[CHAVE_CATALOGO_PUBLICADO]);
    const pendente = emAndamento.get(alvo);
    if (pendente) return pendente;
    const promessa = (async () => {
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
        const instancia = { integracao, servico, repositorio };
        alvo[CHAVE_CATALOGO_PUBLICADO] = instancia;
        return instancia;
    })().finally(() => { emAndamento.delete(alvo); });
    emAndamento.set(alvo, promessa);
    return promessa;
}

/**
 * Boot: se o banco do Studio existe, obtém a instância única e carrega o catálogo (sem decodificar áudio).
 * @param {{ doc?: Document, alvo?: any, indexedDB?: any, repositorio?: any, servico?: any, biblioteca?: any, cenas?: any }} [opcoes]
 */
export async function iniciarCatalogoPublicado(opcoes = {}) {
    if (!opcoes.repositorio && !opcoes.servico) {
        const idb = opcoes.indexedDB ?? (typeof indexedDB !== 'undefined' ? indexedDB : null);
        if (!(await bancoStudioExiste(idb))) return { ignorado: true, motivo: 'sem-banco' };
    }
    const { integracao, servico, repositorio } = await obterCatalogoPublicado(opcoes);
    const catalogo = await integracao.carregarCatalogo();
    return { integracao, servico, repositorio, catalogo };
}
