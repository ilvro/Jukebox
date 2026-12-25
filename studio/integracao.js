// @ts-check
// Integração das publicações do Studio com a biblioteca do Jukebox (ST12b): faixa, SFX e cena. Sem DOM, player nem
// `localStorage`: recebe adaptadores de biblioteca e de cenas. Só se anuncia êxito depois que a biblioteca E, para
// cena, o `localStorage` aceitaram; senão a cena anterior fica e a integração permanece `pendente`. O catálogo
// inicial é leve (só manifestos); até a mídia resolver, a faixa conta como faltante para as cenas. Nova versão de
// publicação já na biblioteca exige confirmação e, se a faixa toca, vale quando parar.

import { montarCena } from '../scene-build.js';

/**
 * @typedef {Object} FaixaBiblioteca
 * @property {string} songId
 * @property {{ publicacaoId: string, versao: number, hash?: string, pronta: boolean, efeitosImpressos?: boolean, versaoPendente?: number }} publicacao
 */

/**
 * @typedef {Object} AdaptadorBiblioteca
 * @property {(publicacaoId: string) => FaixaBiblioteca | null} faixaPorPublicacao
 * @property {(manifesto: import('./publicacao.js').ManifestoPublicacao) => FaixaBiblioteca} registrar Cartão sem áudio e sem efeitos.
 * @property {(songId: string, blob: Blob) => { ok: boolean, emUso: boolean }} definirFonte
 * @property {() => void} notificar
 */

/**
 * @typedef {Object} AdaptadorCenas
 * @property {(cena: Record<string, any>) => { ok: boolean, motivo?: string }} registrar
 * @property {(id: string) => Record<string, any> | null} [obter]
 */

/**
 * Referência da cena ao pacote adaptativo. A faixa da cena continua sendo a reserva estéreo (quem não conhece a extensão
 * toca só ela); `modo` é a escolha de quem opera: `completo` toca o pacote, `reserva` toca a faixa.
 * @typedef {{ publicacaoId: string, versao: number, compositionId: string, revision: number, modo: 'completo' | 'reserva' }} ReferenciaAdaptativa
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
    /** Trocas confirmadas à espera de a faixa parar. @type {Map<string, { versao: number, hash: string, blob: Blob }>} */
    const trocasPendentes = new Map();

    /** @param {string} codigo @param {string} mensagem */
    const falha = (codigo, mensagem) => /** @type {const} */ ({ ok: false, codigo, mensagem });

    /**
     * Coloca a mídia de uma versão na faixa da biblioteca (criando o cartão se preciso).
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
     * Executa (ou repete) uma integração registrada, sem duplicar faixa nem cena.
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
            const pacote = manifesto.adaptativa;
            /** @type {ReferenciaAdaptativa | null} */
            const adaptativa = pacote ? {
                publicacaoId: manifesto.publicacaoId, versao: manifesto.versao, compositionId: pacote.compositionId, revision: pacote.revision,
                modo: cenas.obter?.(cenaId)?.adaptativa?.modo === 'reserva' ? 'reserva' : 'completo',
            } : null;
            const cena = montarCena({
                id: cenaId, nome: manifesto.nome, agora: agora(),
                faixas: [{
                    identidade: {
                        songId: colocada.faixa.songId, title: manifesto.nome, originalTitle: manifesto.nome, sourceName: '', presetTitle: '', fileTitle: '',
                        publicacaoId: manifesto.publicacaoId, publicacaoVersao: manifesto.versao,
                    },
                    // A reserva é o loop inteiro: repete sem parar, como a composição.
                    snapshot: pacote ? { regions: [{ start: 0, end: manifesto.quadros / manifesto.sampleRate, active: true, effects: ['loop'], effectSettings: {} }] } : null,
                    volume: 1,
                }],
            });
            if (adaptativa) /** @type {any} */ (cena).adaptativa = adaptativa;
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
     * Depois do render: publica, registra a pendência e tenta integrar. Falha de integração mantém a publicação
     * durável e a pendência registrada.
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

    /** @param {string} integracaoId */
    const confirmarVersao = (integracaoId) => integrar(integracaoId, { confirmarTrocaDeVersao: true });

    /**
     * Registra, sem áudio, as publicações integradas (última versão confirmada) e resolve as mídias em segundo plano.
     * @param {{ signal?: AbortSignal }} [p]
     */
    async function carregarCatalogo(p = {}) {
        const integradas = await servico.listarIntegracoes({ estado: 'integrada' });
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
     * Resolve uma a uma a mídia (sem hash, sem decodificar) e integra as pendências sem conflito de versão.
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

    /** Aplica as trocas que esperavam a faixa parar. */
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

    const listarPendencias = () => servico.listarIntegracoes({ estado: 'pendente' });

    return Object.freeze({ publicarEIntegrar, integrar, confirmarVersao, carregarCatalogo, aplicarTrocasPendentes, listarPendencias });
}
