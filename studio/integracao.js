// @ts-check
// Integração das publicações do Studio com a biblioteca do Jukebox (ST12b): faixa, SFX e cena.
//
// Este módulo não conhece DOM, player nem `localStorage`: recebe um adaptador de biblioteca (`biblioteca`, ver
// `biblioteca-navegador.js`) e um de cenas (`cenas`). Garantias:
// - Mídia durável precede cena: a publicação já está no IndexedDB (ST12a) antes de qualquer integração; a integração é
//   uma pendência (`registrarIntegracao`) que pode ser repetida sem duplicar faixa nem cena.
// - Só se anuncia êxito (`integrada: true`, integração marcada `integrada`) depois que a biblioteca E, para cena, o
//   `localStorage` das cenas aceitaram. Se a cena não puder ser gravada, a cena anterior fica como estava, a integração
//   permanece `pendente` e o resultado traz a pendência.
// - Catálogo leve ao iniciar: só manifestos; os Blobs são resolvidos em segundo plano, sem decodificar áudio nem calcular
//   hash. Enquanto a mídia não está pronta a faixa conta como faltante para as cenas (`resolucao-cena.mjs`).
// - Nova versão de uma publicação já na biblioteca só entra após confirmação; se a faixa estiver tocando, vale na próxima
//   ativação (quando parar).

import { montarCena } from '../scene-build.js';

/**
 * @typedef {Object} FaixaBiblioteca
 * @property {string} songId
 * @property {{ publicacaoId: string, versao: number, hash?: string, pronta: boolean, efeitosImpressos?: boolean, versaoPendente?: number }} publicacao
 */

/**
 * @typedef {Object} AdaptadorBiblioteca
 * @property {(publicacaoId: string) => FaixaBiblioteca | null} faixaPorPublicacao
 * @property {(manifesto: import('./publicacao.js').ManifestoPublicacao) => FaixaBiblioteca} registrar Cria o cartão sem áudio e sem efeitos ativos.
 * @property {(songId: string, blob: Blob) => { ok: boolean, emUso: boolean }} definirFonte
 * @property {() => void} notificar Avisa que a lista de faixas mudou (`songsUpdated`).
 */

/**
 * @typedef {Object} AdaptadorCenas
 * @property {(cena: Record<string, any>) => { ok: boolean, motivo?: string }} registrar Grava a cena; em falha, preserva a anterior.
 */

/** @param {string} publicacaoId */
export const idDaCenaPublicada = (publicacaoId) => `studio-cena-${publicacaoId}`;

/**
 * @param {{
 *   servico: ReturnType<typeof import('./publicacao.js').criarServicoPublicacoes>,
 *   biblioteca: AdaptadorBiblioteca,
 *   cenas: AdaptadorCenas,
 *   agora?: () => number,
 * }} opcoes
 */
export function criarIntegracaoBiblioteca(opcoes) {
    const { servico, biblioteca, cenas } = opcoes;
    const agora = opcoes.agora ?? (() => Date.now());
    /** Trocas confirmadas à espera de a faixa parar: publicacaoId -> versão e blob. @type {Map<string, { versao: number, hash: string, blob: Blob }>} */
    const trocasPendentes = new Map();

    /** @param {string} codigo @param {string} mensagem */
    const falha = (codigo, mensagem) => /** @type {const} */ ({ ok: false, codigo, mensagem });

    /**
     * Resolve a mídia de uma versão e a coloca na faixa da biblioteca (criando o cartão se preciso).
     * @param {import('./publicacao.js').ManifestoPublicacao} manifesto
     * @param {{ verificarHash: boolean, confirmado: boolean }} p
     * @returns {Promise<{ ok: true, faixa: FaixaBiblioteca, aplicada: boolean } | { ok: false, aguardandoConfirmacao?: boolean, versaoEmUso?: number, motivo: string }>}
     */
    async function colocarNaBiblioteca(manifesto, p) {
        const existente = biblioteca.faixaPorPublicacao(manifesto.publicacaoId);
        if (existente && existente.publicacao.versao !== manifesto.versao && !p.confirmado) {
            return { ok: false, aguardandoConfirmacao: true, versaoEmUso: existente.publicacao.versao, motivo: 'Esta publicação já está na biblioteca em outra versão; confirme a troca de versão.' };
        }
        const midia = await servico.resolver({ publicacaoId: manifesto.publicacaoId, versao: manifesto.versao, comUrl: false, verificarHash: p.verificarHash });
        if (!midia.ok) return { ok: false, motivo: midia.mensagem };
        if (!existente) {
            const faixa = biblioteca.registrar(manifesto);
            const r = biblioteca.definirFonte(faixa.songId, midia.blob);
            faixa.publicacao.versao = manifesto.versao;
            faixa.publicacao.hash = manifesto.hash;
            faixa.publicacao.pronta = r.ok;
            return { ok: true, faixa, aplicada: r.ok };
        }
        if (existente.publicacao.versao === manifesto.versao) {
            if (!existente.publicacao.pronta) {
                const r = biblioteca.definirFonte(existente.songId, midia.blob);
                existente.publicacao.pronta = r.ok;
            }
            return { ok: true, faixa: existente, aplicada: true };
        }
        const r = biblioteca.definirFonte(existente.songId, midia.blob);
        if (r.ok) {
            existente.publicacao.versao = manifesto.versao;
            existente.publicacao.hash = manifesto.hash;
            existente.publicacao.pronta = true;
            delete existente.publicacao.versaoPendente;
            trocasPendentes.delete(manifesto.publicacaoId);
            return { ok: true, faixa: existente, aplicada: true };
        }
        // Tocando: a troca vale na próxima ativação, depois de parar.
        existente.publicacao.versaoPendente = manifesto.versao;
        trocasPendentes.set(manifesto.publicacaoId, { versao: manifesto.versao, hash: manifesto.hash, blob: midia.blob });
        return { ok: true, faixa: existente, aplicada: false };
    }

    /**
     * Executa (ou repete) uma integração registrada. Idempotente: repetir não duplica faixa nem cena.
     * @param {string} integracaoId
     * @param {{ confirmarTrocaDeVersao?: boolean }} [p]
     */
    async function integrar(integracaoId, p = {}) {
        const registro = (await servico.listarIntegracoes()).find((i) => i.integracaoId === integracaoId);
        if (!registro) return falha('NAO_ENCONTRADA', 'Integração não encontrada.');
        const manifesto = (await servico.listarVersoes({ publicacaoId: registro.publicacaoId })).find((m) => m.versao === registro.versao);
        if (!manifesto) return falha('NAO_ENCONTRADA', 'A versão publicada desta integração não existe mais.');
        if (registro.estado === 'descartada') return { ok: true, estado: /** @type {const} */ ('descartada'), integrada: false, manifesto, integracao: registro };
        const colocada = await colocarNaBiblioteca(manifesto, { verificarHash: true, confirmado: p.confirmarTrocaDeVersao === true || registro.estado === 'integrada' });
        if (!colocada.ok) {
            return { ok: true, estado: /** @type {const} */ ('pendente'), integrada: false, manifesto, integracao: registro, aguardandoConfirmacao: colocada.aguardandoConfirmacao === true, versaoEmUso: colocada.versaoEmUso, pendencia: colocada.motivo };
        }
        let cenaId;
        if (registro.destino === 'cena') {
            cenaId = idDaCenaPublicada(manifesto.publicacaoId);
            const cena = montarCena({
                id: cenaId, nome: manifesto.nome, agora: agora(),
                faixas: [{
                    identidade: {
                        songId: colocada.faixa.songId, title: manifesto.nome, originalTitle: manifesto.nome, sourceName: '', presetTitle: '', fileTitle: '',
                        publicacaoId: manifesto.publicacaoId, publicacaoVersao: manifesto.versao,
                    },
                    snapshot: null, volume: 1,
                }],
            });
            const gravada = cenas.registrar(cena);
            if (!gravada.ok) {
                biblioteca.notificar();
                return { ok: true, estado: /** @type {const} */ ('pendente'), integrada: false, manifesto, integracao: registro, pendencia: gravada.motivo ?? 'Não foi possível salvar a cena.' };
            }
        }
        const marcada = await servico.marcarIntegrada(integracaoId, { songId: colocada.faixa.songId, ...(cenaId ? { cenaId } : {}), versaoAplicada: colocada.aplicada });
        biblioteca.notificar();
        if (!marcada.ok) {
            return { ok: true, estado: /** @type {const} */ ('pendente'), integrada: false, manifesto, integracao: registro, pendencia: /** @type {any} */ (marcada).mensagem };
        }
        return { ok: true, estado: /** @type {const} */ ('integrada'), integrada: true, aplicadaAgora: colocada.aplicada, manifesto, integracao: marcada.integracao, ...(cenaId ? { cenaId } : {}) };
    }

    /**
     * Ponto de entrada da UI depois do render: publica (ST12a), registra a integração pendente e tenta integrar.
     * Falha de publicação não deixa nada. Falha de integração deixa a publicação durável e a pendência registrada.
     * @param {Parameters<ReturnType<typeof import('./publicacao.js').criarServicoPublicacoes>['publicar']>[0] & { confirmarTrocaDeVersao?: boolean }} p
     */
    async function publicarEIntegrar(p) {
        const pub = await servico.publicar(p);
        if (!pub.ok) return pub;
        const reg = await servico.registrarIntegracao({ publicacaoId: pub.manifesto.publicacaoId, versao: pub.manifesto.versao, destino: p.destino });
        if (!reg.ok) return { ok: /** @type {const} */ (true), manifesto: pub.manifesto, integrada: false, estado: /** @type {const} */ ('pendente'), pendencia: `Publicado, mas a integração não pôde ser registrada: ${reg.mensagem}` };
        const r = await integrar(reg.integracao.integracaoId, { confirmarTrocaDeVersao: p.confirmarTrocaDeVersao });
        if (!r.ok) return { ok: /** @type {const} */ (true), manifesto: pub.manifesto, integrada: false, estado: /** @type {const} */ ('pendente'), integracao: reg.integracao, pendencia: /** @type {any} */ (r).mensagem };
        return { ...r, manifesto: pub.manifesto };
    }

    /** Confirma a troca de versão de uma integração que aguardava (`aguardandoConfirmacao`). @param {string} integracaoId */
    const confirmarVersao = (integracaoId) => integrar(integracaoId, { confirmarTrocaDeVersao: true });

    /**
     * Catálogo leve ao iniciar: registra, SEM áudio, as publicações já integradas (na última versão confirmada) e
     * resolve as mídias em segundo plano; depois tenta as pendências que não dependem de confirmação.
     * @param {{ signal?: AbortSignal }} [p]
     */
    async function carregarCatalogo(p = {}) {
        const integradas = (await servico.listarIntegracoes({ estado: 'integrada' }));
        /** @type {Map<string, number>} */
        const versaoPorPublicacao = new Map();
        for (const i of integradas) versaoPorPublicacao.set(i.publicacaoId, Math.max(versaoPorPublicacao.get(i.publicacaoId) ?? 0, i.versao));
        const versoes = await servico.listarVersoes();
        /** @type {FaixaBiblioteca[]} */
        const registradas = [];
        for (const [publicacaoId, versao] of versaoPorPublicacao) {
            if (biblioteca.faixaPorPublicacao(publicacaoId)) continue;
            const manifesto = versoes.find((m) => m.publicacaoId === publicacaoId && m.versao === versao);
            if (manifesto) registradas.push(biblioteca.registrar(manifesto));
        }
        if (registradas.length) biblioteca.notificar();
        const midias = resolverMidias(registradas, p);
        return { registradas: registradas.length, midias };
    }

    /**
     * Resolve em segundo plano, uma por vez, a mídia (Blob, sem hash e sem decodificar) das faixas registradas e então
     * integra as pendências sem conflito de versão.
     * @param {FaixaBiblioteca[]} faixas
     * @param {{ signal?: AbortSignal }} p
     */
    async function resolverMidias(faixas, p) {
        let prontas = 0;
        let falhas = 0;
        for (const faixa of faixas) {
            if (p.signal?.aborted) break;
            const r = await servico.resolver({ publicacaoId: faixa.publicacao.publicacaoId, versao: faixa.publicacao.versao, comUrl: false, verificarHash: false, signal: p.signal });
            if (r.ok && biblioteca.definirFonte(faixa.songId, r.blob).ok) {
                faixa.publicacao.pronta = true;
                prontas += 1;
            } else {
                falhas += 1;
            }
        }
        if (faixas.length) biblioteca.notificar();
        const pendentes = await servico.listarIntegracoes({ estado: 'pendente' });
        let integradas = 0;
        for (const i of pendentes) {
            if (p.signal?.aborted) break;
            const r = await integrar(i.integracaoId);
            if (r.ok && r.integrada) integradas += 1;
        }
        return { prontas, falhas, integradas };
    }

    /** Aplica as trocas de versão que esperavam a faixa parar. Chame quando alguma faixa parar ou uma cena for ativada. */
    function aplicarTrocasPendentes() {
        let aplicadas = 0;
        for (const [publicacaoId, troca] of [...trocasPendentes]) {
            const faixa = biblioteca.faixaPorPublicacao(publicacaoId);
            if (!faixa) { trocasPendentes.delete(publicacaoId); continue; }
            if (!biblioteca.definirFonte(faixa.songId, troca.blob).ok) continue;
            faixa.publicacao.versao = troca.versao;
            faixa.publicacao.hash = troca.hash;
            faixa.publicacao.pronta = true;
            delete faixa.publicacao.versaoPendente;
            trocasPendentes.delete(publicacaoId);
            aplicadas += 1;
        }
        return aplicadas;
    }

    /** Integrações pendentes (inclui as que aguardam confirmação de versão). */
    const listarPendencias = () => servico.listarIntegracoes({ estado: 'pendente' });

    return Object.freeze({ publicarEIntegrar, integrar, confirmarVersao, carregarCatalogo, aplicarTrocasPendentes, listarPendencias });
}
