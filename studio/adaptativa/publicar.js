// @ts-check
// Seção "Publicar para as cenas": compila o pacote, grava canais e reserva estéreo e cria (ou atualiza) a cena no
// Jukebox, pela mesma instância de publicações do diálogo de render. A reserva é escolhida explicitamente: é o que toca
// para quem ouve pela mesa online e para quem não conhece a composição.

import { publicarComposicao } from '../../adaptativa/publicacao.js';
import { campo, criarBotao, el, entrada, seletor } from './ui.js';

/**
 * @param {{
 *   host: HTMLElement,
 *   signal: AbortSignal,
 *   somenteLeitura: () => boolean,
 *   mensagem: (texto: string, erro?: boolean) => void,
 *   obterProjeto: () => any,
 *   decodificar: (hash: string, sampleRate: number, signal?: AbortSignal) => Promise<{ canais: Float32Array[], sampleRate?: number }>,
 *   obterCatalogo?: () => Promise<{ servico: any, integracao: any }>,
 * }} opcoes
 */
export function criarSecaoPublicar(opcoes) {
    const { host, signal } = opcoes;
    const botao = criarBotao(signal);
    const obterCatalogo = opcoes.obterCatalogo ?? (() => import('../catalogo-boot.js').then((m) => m.obterCatalogoPublicado()));
    /** @type {AbortController | null} */
    let emAndamento = null;
    let etapa = '';
    /** Publicações adaptativas deste projeto (para publicar nova versão em vez de outra cena). @type {Array<{ publicacaoId: string, nome: string, versao: number }>} */
    let existentes = [];
    let nome = '';
    let reservaId = '';
    let alvo = 'nova';
    let consultado = '';
    /** @type {{ dados: any, problemas: any[] } | null} */
    let ultimo = null;

    async function consultarExistentes() {
        const projeto = opcoes.obterProjeto();
        if (!projeto || consultado === projeto.id) return;
        consultado = projeto.id;
        try {
            const { servico } = await obterCatalogo();
            const versoes = await servico.listarVersoes({ projectId: projeto.id, destino: 'cena' });
            /** @type {Map<string, { publicacaoId: string, nome: string, versao: number }>} */
            const porId = new Map();
            for (const v of versoes) if (v.adaptativa) porId.set(v.publicacaoId, { publicacaoId: v.publicacaoId, nome: v.nome, versao: v.versao });
            existentes = [...porId.values()];
            if (existentes.length > 0 && alvo === 'nova') alvo = existentes[existentes.length - 1].publicacaoId;
            if (ultimo) renderizar(ultimo.dados, ultimo.problemas);
        } catch { /* sem o banco, só "nova publicação" */ }
    }

    async function publicar() {
        if (emAndamento) return;
        const projeto = opcoes.obterProjeto();
        const controle = new AbortController();
        emAndamento = controle;
        etapa = 'Preparando…';
        if (ultimo) renderizar(ultimo.dados, ultimo.problemas);
        try {
            const { servico, integracao } = await obterCatalogo();
            const r = await publicarComposicao({
                servico, integracao, projeto, nome: nome.trim() || projeto.name || 'Composição', reserva: reservaId ? { stateId: reservaId } : null,
                ...(alvo !== 'nova' ? { publicacaoId: alvo } : {}),
                obterPcm: (hash, taxa, s) => opcoes.decodificar(hash, taxa, s),
                aoEtapa: (texto) => { etapa = texto; if (ultimo) renderizar(ultimo.dados, ultimo.problemas); },
                signal: controle.signal,
            });
            if (!r.ok) {
                opcoes.mensagem(r.cancelado ? 'Publicação cancelada; a versão anterior continua valendo.' : `Não publicada: ${r.mensagem}`, !r.cancelado);
                return;
            }
            consultado = '';
            const v = r.manifesto;
            opcoes.mensagem(r.integrada
                ? `Publicada como a cena “${v.nome}” (versão ${v.versao}). Ela já aparece em Cenas, no Jukebox.`
                : `Publicada (versão ${v.versao}), mas a cena ficou pendente: ${r.pendencia}`, !r.integrada);
        } catch (e) {
            opcoes.mensagem(`Não publicada: ${e instanceof Error ? e.message : String(e)}`, true);
        } finally {
            emAndamento = null;
            etapa = '';
            void consultarExistentes();
            if (ultimo) renderizar(ultimo.dados, ultimo.problemas);
        }
    }

    /**
     * @param {any} dados Composição (`extensions.adaptativa.data`).
     * @param {Array<{ codigo: string, mensagem: string, aviso?: boolean }>} problemas Bloqueios de publicação.
     */
    function renderizar(dados, problemas) {
        ultimo = { dados, problemas };
        host.textContent = '';
        const secao = el('section', 'studio__ad-corpo');
        secao.dataset.studioAdaptativa = 'publicar';
        secao.setAttribute('aria-label', 'Publicar para as cenas');
        secao.appendChild(el('h3', 'studio__ad-subtitulo mc-rot', 'Publicar para as cenas'));
        const projeto = opcoes.obterProjeto();
        if (!nome) nome = projeto?.name ?? '';
        if (!dados.states.some((/** @type {any} */ s) => s.id === reservaId)) reservaId = dados.initialStateId ?? dados.states[0]?.id ?? '';
        void consultarExistentes();

        const bloqueios = problemas.filter((p) => !p.aviso);
        if (bloqueios.length > 0) {
            secao.appendChild(el('p', 'studio__ad-aviso', 'Resolva antes de publicar:'));
            const ul = el('ul', 'studio__ad-lista');
            for (const p of bloqueios) ul.appendChild(el('li', undefined, p.mensagem));
            secao.appendChild(ul);
        }
        secao.appendChild(el('p', 'studio__ad-dica', 'Gera as camadas e uma mistura estéreo de reserva. A cena toca no Jukebox com o Studio fechado; quem ouve pela mesa online recebe a reserva.'));

        const ocupado = emAndamento !== null;
        const ro = opcoes.somenteLeitura() || ocupado;
        const campoNome = entrada(nome, 'Nome da cena');
        campoNome.disabled = ro;
        campoNome.addEventListener('input', () => { nome = campoNome.value; }, { signal });
        campo(secao, 'Nome da cena', campoNome, 'publicar-nome');

        const campoReserva = seletor(dados.states.map((/** @type {any} */ s) => ({ valor: s.id, rotulo: s.name })), reservaId);
        campoReserva.disabled = ro;
        campoReserva.addEventListener('change', () => { reservaId = campoReserva.value; }, { signal });
        campo(secao, 'Estado da reserva estéreo', campoReserva, 'publicar-reserva');

        if (existentes.length > 0) {
            const campoAlvo = seletor([
                ...existentes.map((x) => ({ valor: x.publicacaoId, rotulo: `Nova versão de “${x.nome}” (hoje v${x.versao})` })),
                { valor: 'nova', rotulo: 'Outra cena, separada' },
            ], alvo);
            campoAlvo.disabled = ro;
            campoAlvo.addEventListener('change', () => { alvo = campoAlvo.value; }, { signal });
            campo(secao, 'Publicar como', campoAlvo, 'publicar-alvo');
        }

        const linha = el('div', 'studio__ad-linha');
        botao(linha, ocupado ? 'Publicando…' : 'Publicar', 'publicar', () => { void publicar(); }, ro || bloqueios.length > 0 || !reservaId);
        if (ocupado) botao(linha, 'Cancelar', 'publicar-cancelar', () => emAndamento?.abort());
        secao.appendChild(linha);
        if (ocupado) {
            const p = el('p', 'studio__ad-dica', etapa);
            p.setAttribute('role', 'status');
            secao.appendChild(p);
        }
        host.appendChild(secao);
    }

    signal.addEventListener('abort', () => emAndamento?.abort(), { once: true });
    return { renderizar };
}
