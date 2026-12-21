// @ts-check
// Painel "Troca de instrumento e receitas" no piano roll (IN14a/IN14b na UI).
// Liga a UI do piano roll ao adaptador `criarTrocaInstrumento` (`troca.js`) e ao diagnóstico `diagnosticarRecuperacao`
// (`troca.mjs`). Permite aplicar uma troca (substituir ou dobrar um alvo do projeto) e religar receitas quando o
// banco original não está disponível ou a partitura foi editada. Nunca altera o documento em caso de falha ou
// cancelamento; clipping exige confirmação explícita (sem normalização).

import { lerExtensaoInstrumentos } from './documento.mjs';
import { botao, el, rotulado } from './piano-roll-dom.js';
import { CODIGOS_TROCA_ADAPTADOR, criarTrocaInstrumento } from './troca.js';
import { diagnosticarRecuperacao } from './troca.mjs';

/**
 * @typedef {{
 *   host: HTMLElement,
 *   signal: AbortSignal,
 *   obterProjeto: () => import('../projeto.mjs').ProjetoStudioV1,
 *   obterScoreId: () => string | null,
 *   obterTimbre: () => { id: string, rotulo: string, garantirHash: () => string },
 *   obterSintetizador: () => ReturnType<typeof import('./sintese.js').criarSintetizador> | null,
 *   listarBancos: () => string[],
 *   registroMidias: { registrarMidia: (entrada: { nome: string, mimeType?: string, bytes: Uint8Array, origem?: Record<string, unknown> | null }, opcoes?: { signal?: AbortSignal }) => Promise<{ entrada: { hash: string | null, tamanhoBytes: number }, deduplicada: boolean }> } | null,
 *   sessao: { executar: (comando: Record<string, any>, rotulo?: string) => { ok: true, documento: any } | { ok: false, erro: { codigo: string, mensagem: string } } },
 *   podeEditar: () => boolean,
 *   aoConcluir: (documento: any, mensagem: string) => void,
 * }} OpcoesPainelTroca
 */

/** @param {OpcoesPainelTroca} opcoes */
export function montarPainelTroca(opcoes) {
    const { host, signal } = opcoes;
    let ocupado = false;
    /** @type {AbortController | null} */
    let ctrlAtual = null;
    /** @type {(() => Promise<void>) | null} */
    let pendenteClipping = null;

    const raiz = el('details', 'studio__pr-troca');
    raiz.dataset.studioPr = 'troca';
    const resumo = el('summary', 'studio__pr-troca-resumo');
    const badge = el('span', 'studio__pr-resumo-info', 'substituir ou dobrar pista · religar banco');
    badge.dataset.studioPr = 'troca-badge';
    resumo.append(el('span', 'studio__pr-interp-titulo', 'Troca de instrumento e receitas'), badge);
    const corpo = el('div', 'studio__pr-troca-corpo');
    raiz.append(resumo, corpo);
    host.appendChild(raiz);

    const selModo = el('select', 'studio__pr-input');
    selModo.dataset.studioPrTroca = 'modo';
    selModo.append(
        new Option('Substituir (silencia o alvo original)', 'substituir'),
        new Option('Dobrar (mantém o alvo original)', 'dobrar'),
    );
    const selAlvo = el('select', 'studio__pr-input');
    selAlvo.dataset.studioPrTroca = 'alvo';
    const btnAplicar = botao('Aplicar troca', 'troca-aplicar', 'Renderiza o timbre atual e cria a pista da receita (uma entrada de desfazer)');
    btnAplicar.classList.add('studio__pr-btn--primario');

    const barra = el('div', 'studio__pr-barra studio__pr-troca-barra');
    barra.append(rotulado('Modo', selModo), rotulado('Alvo', selAlvo), btnAplicar);

    const status = el('p', 'studio__pr-troca-status');
    status.dataset.studioPr = 'troca-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    const boxClip = el('div', 'studio__pr-aviso');
    boxClip.dataset.studioPr = 'troca-clipping';
    boxClip.hidden = true;
    const msgClip = el('p', 'studio__pr-aviso-texto');
    const btnConfirmarClip = botao('Confirmar mesmo com clipping', 'troca-confirmar-clipping');
    const btnCancelarClip = botao('Cancelar', 'troca-cancelar-clipping');
    const acoesClip = el('div', 'studio__pr-aviso-acoes');
    acoesClip.append(btnConfirmarClip, btnCancelarClip);
    boxClip.append(msgClip, acoesClip);

    const tituloReceitas = el('span', 'studio__pr-troca-subtitulo', 'Receitas do projeto');
    const listaReceitas = el('ul', 'studio__pr-troca-receitas');
    listaReceitas.dataset.studioPr = 'troca-receitas';

    corpo.append(barra, status, boxClip, tituloReceitas, listaReceitas);

    /** @param {string} texto @param {boolean} [erro] */
    function definirStatus(texto, erro = false) {
        status.textContent = texto;
        status.dataset.erro = erro ? '1' : '0';
    }

    function limparClipping() {
        pendenteClipping = null;
        boxClip.hidden = true;
        msgClip.textContent = '';
    }

    /** @returns {ReturnType<typeof criarTrocaInstrumento> | null} */
    function obterAdaptador() {
        const sint = opcoes.obterSintetizador();
        if (!sint || !opcoes.registroMidias) return null;
        return criarTrocaInstrumento({
            sintetizador: sint,
            registroMidias: opcoes.registroMidias,
            sessao: opcoes.sessao,
            obterProjeto: opcoes.obterProjeto,
        });
    }

    /** @returns {Array<{ valor: string, rotulo: string, alvo: import('./troca.mjs').AlvoTroca }>} */
    function listarAlvos() {
        const projeto = opcoes.obterProjeto();
        const leitura = lerExtensaoInstrumentos(projeto);
        /** @type {Array<{ valor: string, rotulo: string, alvo: import('./troca.mjs').AlvoTroca }>} */
        const alvos = [];
        if (leitura.estado === 'suportada') {
            for (const g of leitura.dados.groups) {
                for (const m of g.members) {
                    alvos.push({
                        valor: `grupo:${g.id}:${m.sourceId}`,
                        rotulo: `Stem ${m.role} (${g.name || g.id})`,
                        alvo: { grupoId: g.id, sourceId: m.sourceId },
                    });
                }
            }
        }
        const pistasComClipe = new Set(projeto.clips.map((c) => c.trackId));
        for (const t of projeto.tracks) {
            if (!pistasComClipe.has(t.id)) continue;
            alvos.push({
                valor: `pista:${t.id}`,
                rotulo: `Pista: ${t.name || t.id}`,
                alvo: { trackId: t.id },
            });
        }
        return alvos;
    }

    function atualizar() {
        const projeto = opcoes.obterProjeto();
        const scoreId = opcoes.obterScoreId();
        const editavel = opcoes.podeEditar();
        const disponivel = Boolean(opcoes.registroMidias);

        // Popula seletor de alvos preservando escolha anterior quando possível.
        const alvos = listarAlvos();
        const anterior = selAlvo.value;
        selAlvo.replaceChildren();
        if (!alvos.length) {
            selAlvo.appendChild(new Option('Nenhuma pista com clipes', ''));
        } else {
            for (const a of alvos) selAlvo.appendChild(new Option(a.rotulo, a.valor));
            if (alvos.some((a) => a.valor === anterior)) selAlvo.value = anterior;
        }
        selAlvo.disabled = !alvos.length || ocupado;
        selModo.disabled = ocupado;
        btnAplicar.disabled = ocupado || !editavel || !disponivel || !scoreId || !alvos.length;

        // Diagnóstico de recuperação sem banco (IN14b): só receita ativa (não substituída) gera alerta no cabeçalho.
        const leitura = lerExtensaoInstrumentos(projeto);
        const receitas = leitura.estado === 'suportada' ? leitura.dados.recipes : [];
        const substituidas = new Set(receitas.map((r) => r.supersedes).filter(Boolean));
        const diag = diagnosticarRecuperacao(projeto, { bancos: opcoes.listarBancos() });
        const semBancoPorId = new Map(diag.semBanco.map((x) => [x.receitaId, x]));
        const semBancoAtivas = diag.semBanco.filter((x) => !substituidas.has(x.receitaId));
        if (semBancoAtivas.length) {
            badge.textContent = `${semBancoAtivas.length} ${semBancoAtivas.length === 1 ? 'receita sem banco' : 'receitas sem banco'} (áudio preservado)`;
            badge.dataset.alerta = '1';
        } else {
            badge.textContent = 'substituir ou dobrar pista · religar banco';
            badge.dataset.alerta = '0';
        }

        // Lista receitas do projeto.
        const partiturasPorId = new Map((leitura.estado === 'suportada' ? leitura.dados.scores : []).map((s) => [s.id, s]));
        listaReceitas.replaceChildren();
        if (!receitas.length) {
            listaReceitas.appendChild(el('li', 'studio__pr-troca-vazio', 'Nenhuma receita aplicada ainda.'));
            return;
        }
        for (const rec of receitas) {
            const li = el('li', 'studio__pr-troca-item');
            li.dataset.receitaId = rec.id;
            const ausente = semBancoPorId.get(rec.id);
            const part = partiturasPorId.get(rec.scoreId);
            const desatualizada = part !== undefined && part.revision !== rec.scoreRevision;
            const antiga = substituidas.has(rec.id);

            const info = el('div', 'studio__pr-troca-item-info');
            const titulo = el('strong', '', `${rec.instrument.name} (${rec.id})`);
            const detalhe = el('span', 'studio__pr-troca-item-detalhe',
                `Partitura ${rec.scoreId} r${rec.scoreRevision}${desatualizada ? ` (atual r${part?.revision})` : ''}${antiga ? ' · substituída por revisão mais nova' : ''}`);
            info.append(titulo, detalhe);
            if (ausente) {
                const alerta = el('p', 'studio__pr-troca-item-alerta', ausente.mensagem);
                alerta.dataset.studioPr = 'troca-alerta-banco';
                info.appendChild(alerta);
            }
            li.appendChild(info);

            if (!antiga) {
                const btnReligar = botao(ausente ? 'Religar com timbre atual' : 'Ressintetizar', 'troca-religar',
                    'Re-renderiza com o timbre selecionado no piano roll e atualiza os clipes desta receita');
                btnReligar.dataset.receitaId = rec.id;
                btnReligar.disabled = ocupado || !editavel || !disponivel;
                btnReligar.addEventListener('click', () => { void executarReligacao(rec.id, false); }, { signal });
                li.appendChild(btnReligar);
            }
            listaReceitas.appendChild(li);
        }
    }

    /** @param {boolean} confirmarClipping */
    async function executarTroca(confirmarClipping) {
        const adaptador = obterAdaptador();
        const scoreId = opcoes.obterScoreId();
        const alvos = listarAlvos();
        const escolhido = alvos.find((a) => a.valor === selAlvo.value);
        if (!adaptador || !scoreId || !escolhido) {
            definirStatus('Escolha uma partitura e um alvo com clipes antes de aplicar a troca.', true);
            return;
        }
        limparClipping();
        let bankHash;
        const timbre = opcoes.obterTimbre();
        try {
            bankHash = timbre.garantirHash();
        } catch (e) {
            definirStatus(`Timbre indisponível: ${e instanceof Error ? e.message : String(e)}`, true);
            return;
        }
        ocupado = true;
        ctrlAtual?.abort();
        ctrlAtual = new AbortController();
        definirStatus(`Renderizando ${timbre.rotulo}…`);
        atualizar();
        try {
            const modo = selModo.value === 'dobrar' ? 'dobrar' : 'substituir';
            const r = await adaptador.trocar({
                modo,
                scoreId,
                bankHash,
                alvo: escolhido.alvo,
                instrumentoNome: timbre.rotulo,
                confirmarClipping,
                signal: ctrlAtual.signal,
            });
            if (!r.ok) {
                if (r.erro.codigo === CODIGOS_TROCA_ADAPTADOR.CLIPPING_NAO_CONFIRMADO) {
                    msgClip.textContent = r.erro.mensagem;
                    boxClip.hidden = false;
                    pendenteClipping = () => executarTroca(true);
                }
                definirStatus(r.erro.mensagem, true);
                return;
            }
            const acao = modo === 'substituir' ? 'Substituição aplicada' : 'Dobra aplicada';
            const texto = `${acao} (${timbre.rotulo}, receita ${r.receitaId}). Ctrl+Z desfaz.`;
            definirStatus(texto);
            opcoes.aoConcluir(r.documento, texto);
        } finally {
            ocupado = false;
            atualizar();
        }
    }

    /** @param {string} receitaId @param {boolean} confirmarClipping */
    async function executarReligacao(receitaId, confirmarClipping) {
        const adaptador = obterAdaptador();
        if (!adaptador) {
            definirStatus('Religação indisponível sem registro de mídias e sintetizador.', true);
            return;
        }
        limparClipping();
        let bankHash;
        const timbre = opcoes.obterTimbre();
        try {
            bankHash = timbre.garantirHash();
        } catch (e) {
            definirStatus(`Timbre indisponível: ${e instanceof Error ? e.message : String(e)}`, true);
            return;
        }
        ocupado = true;
        ctrlAtual?.abort();
        ctrlAtual = new AbortController();
        definirStatus(`Religando ${receitaId} com ${timbre.rotulo}…`);
        atualizar();
        try {
            const r = await adaptador.religar({
                receitaId,
                bankHash,
                instrumentoNome: timbre.rotulo,
                confirmarClipping,
                signal: ctrlAtual.signal,
            });
            if (!r.ok) {
                if (r.erro.codigo === CODIGOS_TROCA_ADAPTADOR.CLIPPING_NAO_CONFIRMADO) {
                    msgClip.textContent = r.erro.mensagem;
                    boxClip.hidden = false;
                    pendenteClipping = () => executarReligacao(receitaId, true);
                }
                definirStatus(r.erro.mensagem, true);
                return;
            }
            if (r.semMudanca) {
                definirStatus(r.mensagem ?? 'Nenhuma mudança necessária: os clipes já usam esta síntese.');
                return;
            }
            const texto = `Receita ${receitaId} religada (${r.receitaId}, ${timbre.rotulo}). Ctrl+Z desfaz.`;
            definirStatus(texto);
            opcoes.aoConcluir(r.documento, texto);
        } finally {
            ocupado = false;
            atualizar();
        }
    }

    btnAplicar.addEventListener('click', () => { void executarTroca(false); }, { signal });
    btnConfirmarClip.addEventListener('click', () => {
        const fn = pendenteClipping;
        limparClipping();
        if (fn) void fn();
    }, { signal });
    btnCancelarClip.addEventListener('click', () => {
        limparClipping();
        definirStatus('Operação cancelada; o projeto não foi alterado.');
    }, { signal });
    signal.addEventListener('abort', () => { ctrlAtual?.abort(); }, { once: true });

    atualizar();
    return { atualizar, cancelar: () => { ctrlAtual?.abort(); limparClipping(); } };
}
