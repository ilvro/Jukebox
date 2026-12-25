// @ts-check
// Liga o catálogo de publicações do Studio à biblioteca. Carregado por `import()` em ocioso (ver `upload-song.js`).

/** Igual a `NOME_BANCO_STUDIO` (repositorio.js), repetido para não carregar o repositório só para checar. */
export const NOME_BANCO_STUDIO_BOOT = 'jukebox-studio-v1';

/**
 * O banco do Studio já existe? Abrir um inexistente o cria, e quem nunca usou o Studio não deve ganhar um. `false` só
 * quando `indexedDB.databases()` existe e não lista o banco.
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

/** Chave da instância única na `globalThis`. */
export const CHAVE_CATALOGO_PUBLICADO = '__jukeboxCatalogoPublicado';
/** @type {WeakMap<object, Promise<any>>} */
const emAndamento = new WeakMap();

/**
 * Instância ÚNICA da integração (serviço, adaptadores e escutas de eventos), criada na primeira chamada e reutilizada
 * pelo boot e pelo Studio. Não carrega o catálogo.
 * Na página de verdade, liga também as cenas com composição adaptativa (`adaptativa/runtime-navegador.js`).
 * @param {{ doc?: Document, alvo?: any, repositorio?: any, servico?: any, biblioteca?: any, cenas?: any, cenasAdaptativas?: boolean }} [opcoes]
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
        // Abrir um preset limpa a biblioteca inteira; as publicações voltam quando ele termina de carregar.
        let recarregar = false;
        doc.addEventListener('jukeboxSongsCleared', () => { recarregar = true; });
        doc.addEventListener('songsUpdated', () => {
            if (!recarregar || /** @type {any} */ (globalThis).__isLoadingPreset) return;
            recarregar = false;
            void integracao.carregarCatalogo().catch(() => {});
        });
        const instancia = { integracao, servico, repositorio };
        alvo[CHAVE_CATALOGO_PUBLICADO] = instancia;
        const ligarAdaptativas = opcoes.cenasAdaptativas ?? (typeof window !== 'undefined' && window.document === doc);
        if (ligarAdaptativas) {
            void import('../adaptativa/runtime-navegador.js')
                .then((m) => { m.ligarCenasAdaptativas({ servico }); })
                .catch((erro) => console.warn('Jukebox: sem as cenas adaptativas', erro));
        }
        return instancia;
    })().finally(() => { emAndamento.delete(alvo); });
    emAndamento.set(alvo, promessa);
    return promessa;
}

/**
 * Boot: se o banco do Studio existe, obtém a instância e carrega o catálogo.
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
