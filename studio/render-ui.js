// @ts-check
// Diálogo de render do Studio (ST11, UI): alvo, intervalo, estimativa de memória, progresso, cancelamento,
// confirmação de clipping, download do WAV e publicação. Um <dialog> no host do Studio, sem listeners
// globais: tudo preso ao diálogo e ao AbortSignal da montagem.

import { criarRenderizador } from './renderizador.js';
import { criarGerenciadorRender } from './render-job.mjs';
import { criarFontesPcmDeMidias } from './transporte.js';
import { fontesNecessarias } from './reproducao.mjs';
import {
    DESTINOS_PUBLICACAO_UI,
    TEXTO_PUBLICAR,
    TEXTO_PUBLICAR_INDISPONIVEL,
    TEXTO_STEMS_SEM_PUBLICACAO,
    TIPOS_ALVO_UI,
    ROTULOS_POLITICA_CAUDA,
    avaliarPublicacao,
    comandoDesativarIncompativeis,
    itensIncompativeis,
    descreverAlvo,
    descreverPendencia,
    interpretarResultadoPublicacao,
    linhasConfirmacaoPublicacao,
    publicacoesDoProjeto,
    validarNomePublicacao,
    iniciarRender,
    montarPedidoRender,
    textoEstimativa,
    textoEtapa,
} from './render-ui.mjs';

/**
 * Baixa bytes como arquivo e revoga a URL temporária.
 * @param {Uint8Array} bytes
 * @param {string} nome
 */
export function baixarWav(bytes, nome) {
    if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') return;
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    const url = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
    try {
        const a = document.createElement('a');
        a.href = url;
        a.download = nome;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
    } finally {
        URL.revokeObjectURL(url);
    }
}

/**
 * @param {string} tag
 * @param {string} [classe]
 * @param {string} [texto]
 */
function el(tag, classe, texto) {
    const n = document.createElement(tag);
    if (classe) n.className = classe;
    if (texto !== undefined) n.textContent = texto;
    return n;
}

/**
 * @param {{
 *   host: HTMLElement,
 *   signal: AbortSignal,
 *   registroMidias: any,
 *   decodificador: { prepararFonte: (p: { hash: string, sampleRateAlvo: number }) => Promise<unknown> },
 *   obterProjeto: () => import('./projeto.mjs').ProjetoStudioV1 | null,
 *   obterSelecaoRegua: () => { inicioFrame: number, fimFrame: number } | null,
 *   obterRevisaoSalva?: () => number | null,
 *   criarContextoOffline?: ((canais: number, quadros: number, taxa: number) => any) | null,
 *   aoMensagem?: (texto: string, erro?: boolean) => void,
 *   baixar?: (bytes: Uint8Array, nome: string) => void,
 *   aplicarComando?: ((comando: Record<string, any>) => { ok: boolean, mensagem?: string }) | null,
 *   obterIntegracao?: (() => Promise<{ integracao: ReturnType<typeof import('./integracao.js').criarIntegracaoBiblioteca>, servico: ReturnType<typeof import('./publicacao.js').criarServicoPublicacoes> }>) | null,
 * }} opcoes
 */
export function montarDialogoRender(opcoes) {
    const { host, signal, registroMidias } = opcoes;
    const baixar = opcoes.baixar ?? baixarWav;
    const dialogo = /** @type {HTMLDialogElement} */ (el('dialog', 'studio__render mc-dialogo'));
    dialogo.setAttribute('aria-labelledby', 'studio-render-titulo');
    const titulo = el('h2', 'studio__render-titulo mc-dialogo__titulo', 'Renderizar WAV');
    titulo.id = 'studio-render-titulo';

    const selTipo = /** @type {HTMLSelectElement} */ (el('select'));
    for (const [v, r] of [[TIPOS_ALVO_UI.MIX, 'Mix completa'], [TIPOS_ALVO_UI.PISTA, 'Uma pista'], [TIPOS_ALVO_UI.GRUPO, 'Um grupo'], [TIPOS_ALVO_UI.STEMS, 'Stems por pista']]) {
        selTipo.append(new Option(r, v));
    }
    const selAlvo = /** @type {HTMLSelectElement} */ (el('select'));
    const selIntervalo = /** @type {HTMLSelectElement} */ (el('select'));
    selIntervalo.append(new Option('Projeto inteiro', 'projeto'), new Option('Seleção da régua', 'regua'));
    const selCauda = /** @type {HTMLSelectElement} */ (el('select'));
    for (const [v, r] of Object.entries(ROTULOS_POLITICA_CAUDA)) selCauda.append(new Option(r, v));
    /** @param {string} rotulo @param {HTMLElement} controle */
    const campo = (rotulo, controle) => {
        const l = el('label', 'studio__render-campo');
        l.append(el('span', undefined, rotulo), controle);
        return l;
    };
    const campoAlvo = campo('Pista ou grupo', selAlvo);
    const formulario = el('div', 'studio__render-form');
    formulario.append(campo('Alvo', selTipo), campoAlvo, campo('Intervalo', selIntervalo), campo('Cauda', selCauda));

    const estimativa = el('p', 'studio__render-estimativa');
    estimativa.setAttribute('role', 'status');
    const progresso = el('p', 'studio__render-progresso');
    progresso.setAttribute('role', 'status');
    progresso.setAttribute('aria-live', 'polite');
    const aviso = el('p', 'studio__render-aviso');
    aviso.setAttribute('role', 'alert');
    const btnSugestao = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve', 'Usar a seleção sugerida'));
    btnSugestao.type = 'button';
    btnSugestao.hidden = true;

    // Efeitos bloqueados no plano: lista o item (pista, efeito, motivo) e deixa desativar (um passo) ou cancelar.
    const blocoIncompativel = el('section', 'studio__render-incompativel');
    blocoIncompativel.hidden = true;
    blocoIncompativel.setAttribute('role', 'alert');
    const listaIncompativel = el('ul');
    const btnDesativarIncompativeis = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve', 'Desativar esses efeitos'));
    const btnCancelarIncompativeis = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve', 'Cancelar o render'));
    btnDesativarIncompativeis.type = 'button';
    btnCancelarIncompativeis.type = 'button';
    blocoIncompativel.append(el('p', undefined, 'O render não pode incluir estes efeitos:'), listaIncompativel, btnDesativarIncompativeis, btnCancelarIncompativeis);

    const blocoClipping = el('div', 'studio__render-clipping');
    blocoClipping.hidden = true;
    const textoClipping = el('p');
    textoClipping.setAttribute('role', 'alert');
    const btnGerarClipping = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve', 'Gerar WAV com clipping'));
    const btnPularClipping = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve', 'Não gerar'));
    btnGerarClipping.type = 'button';
    btnPularClipping.type = 'button';
    blocoClipping.append(textoClipping, btnGerarClipping, btnPularClipping);

    const resultados = el('div', 'studio__render-resultados');
    const btnRenderizar = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao mc-botao--cheio', 'Renderizar'));
    const btnCancelar = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve', 'Cancelar render'));
    const btnPublicar = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao', TEXTO_PUBLICAR_INDISPONIVEL));
    const btnFechar = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve', 'Fechar'));
    for (const b of [btnRenderizar, btnCancelar, btnPublicar, btnFechar]) b.type = 'button';
    btnPublicar.disabled = true;
    btnPublicar.title = 'Disponível depois de renderizar a mix completa.';
    btnCancelar.hidden = true;
    const acoes = el('div', 'studio__render-acoes mc-dialogo__acoes');
    acoes.append(btnRenderizar, btnCancelar, btnPublicar, btnFechar);

    // Publicação (ST12b): confirmação inline com nome, destino e versão; resultado só com `integrada: true`.
    const blocoPublicar = el('section', 'studio__render-publicar');
    blocoPublicar.hidden = true;
    blocoPublicar.setAttribute('aria-label', 'Publicar na biblioteca');
    const inNome = /** @type {HTMLInputElement} */ (el('input'));
    inNome.type = 'text';
    inNome.maxLength = 120;
    const selDestino = /** @type {HTMLSelectElement} */ (el('select'));
    for (const d of DESTINOS_PUBLICACAO_UI) selDestino.append(new Option(d.rotulo, d.valor));
    const selVersao = /** @type {HTMLSelectElement} */ (el('select'));
    const dlPublicar = el('dl');
    const btnConfirmarPub = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao', 'Confirmar publicação'));
    const btnCancelarPub = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve', 'Cancelar publicação'));
    const btnRepetirPub = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve', 'Tentar integrar de novo'));
    const btnNovaVersao = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve', 'Usar nova versão'));
    for (const b of [btnConfirmarPub, btnCancelarPub, btnRepetirPub, btnNovaVersao]) b.type = 'button';
    btnRepetirPub.hidden = true;
    btnNovaVersao.hidden = true;
    const msgPublicar = el('p', 'studio__render-pub-msg');
    msgPublicar.setAttribute('role', 'status');
    const notaStems = el('p', 'studio__render-nota', TEXTO_STEMS_SEM_PUBLICACAO);
    notaStems.hidden = true;
    blocoPublicar.append(campo('Nome', inNome), campo('Destino', selDestino), campo('Versão', selVersao), dlPublicar, msgPublicar,
        btnConfirmarPub, btnCancelarPub, btnRepetirPub, btnNovaVersao);
    const blocoPendencias = el('section', 'studio__render-pendencias');
    blocoPendencias.hidden = true;
    blocoPendencias.setAttribute('aria-label', 'Publicações pendentes');
    // O papel é o próprio diálogo, então quem rola é o corpo.
    const cabecalho = el('div', 'mc-dialogo__cab');
    cabecalho.append(titulo);
    const corpo = el('div', 'studio__render-corpo mc-dialogo__corpo mc-rolagem');
    corpo.append(formulario, estimativa, btnSugestao, blocoIncompativel, progresso, aviso, blocoClipping, resultados, notaStems, blocoPublicar, blocoPendencias);
    dialogo.append(cabecalho, corpo, acoes);
    host.append(dialogo);

    /** @type {ReturnType<typeof iniciarRender> | null} */
    let execucao = null;
    /** Último WAV entregue e se o render foi de stems (stems não publicam). @type {any} */
    let ultimaEntrada = null;
    let ultimoRenderFoiStems = false;
    /** @type {AbortController | null} */
    let abortPublicacao = null;
    /** @type {string | null} */
    let integracaoPendenteId = null;
    let publicando = false;
    let ocupado = false;
    /** @type {{ inicioFrame: number, fimFrame: number } | null} */
    let sugestaoAtual = null;
    /** @type {{ pistaId: string, efeitoId: string }[]} */
    let itensBloqueados = [];
    /** Seleção menor aceita pelo usuário; vale até ele mudar alvo ou intervalo. @type {{ inicioFrame: number, fimFrame: number } | null} */
    let intervaloForcado = null;
    /** @type {((d: 'gerar' | 'pular') => void) | null} */
    let decidirPendente = null;
    let token = 0;

    /** @returns {ReturnType<typeof criarRenderizador>} */
    function novoRenderizador() {
        const projeto = opcoes.obterProjeto();
        const taxa = projeto?.sampleRate ?? 48000;
        return criarRenderizador({
            criarContextoOffline: opcoes.criarContextoOffline,
            fontesPcm: criarFontesPcmDeMidias(registroMidias, taxa),
            limiteBytesTrabalho: registroMidias.obterLimiteBytesTrabalhoPcm?.(),
        });
    }

    function preencherAlvos() {
        const projeto = opcoes.obterProjeto();
        selAlvo.replaceChildren();
        if (!projeto) return;
        const lista = selTipo.value === TIPOS_ALVO_UI.GRUPO ? projeto.groups : projeto.tracks;
        for (const i of lista) selAlvo.append(new Option(i.name, i.id));
        campoAlvo.hidden = selTipo.value !== TIPOS_ALVO_UI.PISTA && selTipo.value !== TIPOS_ALVO_UI.GRUPO;
    }

    function pedido() {
        const projeto = opcoes.obterProjeto();
        if (!projeto) return { ok: /** @type {const} */ (false), mensagem: 'Abra um projeto para renderizar.' };
        return montarPedidoRender({
            projeto,
            tipo: selTipo.value,
            alvoId: selAlvo.value || null,
            usarSelecao: selIntervalo.value === 'regua',
            selecaoRegua: opcoes.obterSelecaoRegua(),
            intervaloSugerido: intervaloForcado,
            politicaCauda: selCauda.value,
        });
    }

    /** @param {boolean} [manter] */
    function atualizarEstimativa(manter = false) {
        if (!manter) intervaloForcado = null;
        aviso.textContent = '';
        btnSugestao.hidden = true;
        sugestaoAtual = null;
        mostrarIncompativeis([]);
        const projeto = opcoes.obterProjeto();
        const p = pedido();
        if (!projeto || !p.ok) {
            estimativa.textContent = p.ok ? '' : p.mensagem;
            btnRenderizar.disabled = true;
            return;
        }
        const est = novoRenderizador().estimar({ projeto, inicioFrame: p.inicioFrame, fimFrame: p.fimFrame, alvo: p.alvos[0], politicaCauda: p.politicaCauda });
        if (!est.ok && est.codigo === 'PLANO_BLOQUEADO') mostrarIncompativeis(itensIncompativeis(projeto, /** @type {any} */ (est).problemas ?? []));
        const t = textoEstimativa(est, projeto.sampleRate);
        estimativa.textContent = (intervaloForcado ? 'Seleção sugerida aplicada. ' : '') + (p.stems ? `${t.texto} (stems: um por vez, cada um com este orçamento.)` : t.texto);
        sugestaoAtual = t.sugestao;
        btnSugestao.hidden = !t.sugestao;
        btnRenderizar.disabled = !t.ok || ocupado;
    }

    /** @param {ReturnType<typeof itensIncompativeis>} itens */
    function mostrarIncompativeis(itens) {
        itensBloqueados = itens;
        blocoIncompativel.hidden = itens.length === 0;
        listaIncompativel.replaceChildren(...itens.map((i) => el('li', undefined, `${i.pistaNome}: ${i.efeitoNome}. ${i.motivo}`)));
        btnDesativarIncompativeis.hidden = !opcoes.aplicarComando;
    }

    function desativarIncompativeis() {
        const comando = comandoDesativarIncompativeis(itensBloqueados);
        if (!comando || !opcoes.aplicarComando) return;
        const r = opcoes.aplicarComando(comando);
        if (!r.ok) {
            aviso.textContent = r.mensagem ?? 'Não foi possível desativar os efeitos.';
            return;
        }
        atualizarEstimativa();
    }

    /** @param {boolean} v */
    function definirOcupado(v) {
        ocupado = v;
        btnCancelar.hidden = !v;
        for (const c of [selTipo, selAlvo, selIntervalo, selCauda, btnSugestao, btnDesativarIncompativeis]) c.disabled = v;
        btnRenderizar.disabled = v;
    }

    /** @param {{ alvo: any, nome: string, bytes: Uint8Array, resumo: { rotulo: string, valor: string }[] }} e */
    function mostrarResultado(e) {
        ultimaEntrada = e;
        atualizarBotaoPublicar();
        const caixa = el('section', 'studio__render-resultado');
        const dl = el('dl');
        for (const r of e.resumo) dl.append(el('dt', undefined, r.rotulo), el('dd', undefined, r.valor));
        const b = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve', 'Baixar WAV'));
        b.type = 'button';
        b.setAttribute('aria-label', `Baixar ${e.nome}`);
        b.addEventListener('click', () => baixar(e.bytes, e.nome));
        caixa.append(dl, b);
        resultados.append(caixa);
    }

    async function iniciar() {
        if (ocupado) return;
        const projeto = opcoes.obterProjeto();
        const p = pedido();
        if (!projeto || !p.ok) return;
        const meu = ++token;
        resultados.replaceChildren();
        ultimaEntrada = null;
        ultimoRenderFoiStems = p.stems;
        fecharPublicacao();
        atualizarBotaoPublicar();
        blocoClipping.hidden = true;
        aviso.textContent = '';
        definirOcupado(true);
        const renderizador = novoRenderizador();
        const est = renderizador.estimar({ projeto, inicioFrame: p.inicioFrame, fimFrame: p.fimFrame, alvo: p.alvos[0], politicaCauda: p.politicaCauda });
        if (!est.ok) {
            definirOcupado(false);
            atualizarEstimativa(true);
            return;
        }
        // O renderizador só lê PCM já decodificado: decodifica antes só as fontes do intervalo.
        progresso.textContent = 'Preparando as fontes (decodificação)…';
        try {
            for (const f of fontesNecessarias(projeto, p.inicioFrame, p.fimFrame)) {
                if (meu !== token) return;
                if (!registroMidias.obterDerivadoPcm({ hash: f.hash, sampleRate: projeto.sampleRate })) {
                    await opcoes.decodificador.prepararFonte({ hash: f.hash, sampleRateAlvo: projeto.sampleRate });
                }
            }
        } catch (e) {
            if (meu === token) {
                aviso.textContent = `Não foi possível decodificar as fontes: ${e instanceof Error ? e.message : String(e)}`;
                progresso.textContent = '';
                definirOcupado(false);
            }
            return;
        }
        if (meu !== token) return;
        const gerenciador = criarGerenciadorRender({ renderizador });
        execucao = iniciarRender({
            projeto,
            pedido: p,
            gerenciador,
            aoEtapa: (snap, stem) => {
                if (meu === token) progresso.textContent = textoEtapa(snap, p.stems ? stem : null);
            },
            decidirClipping: ({ alvo, analise }) => new Promise((resolver) => {
                textoClipping.textContent = `${descreverAlvo(alvo, projeto)}: ${analise.amostrasClipping} amostra(s) passam de 0 dBFS e seriam cortadas no WAV de 16 bits. Gerar mesmo assim?`;
                blocoClipping.hidden = false;
                decidirPendente = (d) => {
                    decidirPendente = null;
                    blocoClipping.hidden = true;
                    resolver(d);
                };
                btnGerarClipping.focus();
            }),
            aoResultado: (e) => mostrarResultado(e),
            alteracoesNaoSalvas: opcoes.obterRevisaoSalva ? opcoes.obterRevisaoSalva() !== projeto.revision : false,
        });
        const fim = await execucao.concluido;
        execucao = null;
        if (meu !== token) return;
        definirOcupado(false);
        atualizarBotaoPublicar();
        if (fim.cancelado) progresso.textContent = 'Render cancelado.';
        else if (fim.erro) {
            progresso.textContent = '';
            aviso.textContent = fim.erro.mensagem;
        } else {
            progresso.textContent = fim.entregues > 0
                ? `Concluído: ${fim.entregues} arquivo(s) pronto(s) para baixar${fim.pulados ? `; ${fim.pulados} não gerado(s)` : ''}.`
                : 'Nenhum WAV foi gerado.';
        }
        atualizarEstimativa(true);
    }

    function atualizarBotaoPublicar() {
        notaStems.hidden = !(ultimoRenderFoiStems && ultimaEntrada);
        if (!opcoes.obterIntegracao) {
            btnPublicar.textContent = TEXTO_PUBLICAR_INDISPONIVEL;
            btnPublicar.disabled = true;
            return;
        }
        const a = ultimaEntrada ? avaliarPublicacao(ultimaEntrada, ultimoRenderFoiStems) : null;
        btnPublicar.textContent = TEXTO_PUBLICAR;
        btnPublicar.disabled = !a || !a.ok || ocupado || publicando;
        btnPublicar.title = a && !a.ok ? a.motivo : 'Publicar o WAV renderizado na biblioteca do Jukebox';
    }

    function fecharPublicacao() {
        abortPublicacao?.abort();
        abortPublicacao = null;
        publicando = false;
        integracaoPendenteId = null;
        blocoPublicar.hidden = true;
        msgPublicar.textContent = '';
        btnRepetirPub.hidden = true;
        btnNovaVersao.hidden = true;
        btnConfirmarPub.disabled = false;
        btnConfirmarPub.hidden = false;
    }

    function atualizarLinhasPublicar() {
        if (!ultimaEntrada) return;
        const existente = selVersao.value || null;
        dlPublicar.replaceChildren();
        for (const l of linhasConfirmacaoPublicacao({ nome: inNome.value || '—', destino: selDestino.value, publicacaoId: existente, resumo: ultimaEntrada.resumo })) {
            dlPublicar.append(el('dt', undefined, l.rotulo), el('dd', undefined, l.valor));
        }
    }

    async function abrirPublicacao() {
        const projeto = opcoes.obterProjeto();
        if (!projeto || !ultimaEntrada || !opcoes.obterIntegracao) return;
        const a = avaliarPublicacao(ultimaEntrada, ultimoRenderFoiStems);
        if (!a.ok) { msgPublicar.textContent = a.motivo; return; }
        blocoPublicar.hidden = false;
        msgPublicar.textContent = '';
        inNome.value = projeto.name;
        selVersao.replaceChildren(new Option('Nova publicação', ''));
        try {
            const { servico } = await opcoes.obterIntegracao();
            for (const pub of publicacoesDoProjeto(await servico.listarVersoes({ projectId: projeto.id }), projeto.id)) {
                selVersao.append(new Option(`Nova versão de ${pub.nome} (v${pub.versao} → v${pub.versao + 1})`, pub.publicacaoId));
            }
        } catch (e) {
            msgPublicar.textContent = `Não foi possível ler as publicações existentes: ${e instanceof Error ? e.message : String(e)}`;
        }
        atualizarLinhasPublicar();
        inNome.focus();
    }

    /** @param {any} r Retorno de publicarEIntegrar/integrar/confirmarVersao. */
    function mostrarResultadoPublicacao(r) {
        const i = interpretarResultadoPublicacao(r);
        msgPublicar.textContent = i.texto;
        integracaoPendenteId = i.integracaoId;
        btnRepetirPub.hidden = !i.podeRepetir;
        btnNovaVersao.hidden = !i.podeUsarNovaVersao;
        // Publicado (mesmo com pendência): publicar de novo criaria outra versão; só o erro permite tentar de novo.
        btnConfirmarPub.hidden = i.tipo !== 'erro';
        opcoes.aoMensagem?.(i.texto, i.tipo !== 'sucesso');
        void atualizarPendencias();
    }

    async function confirmarPublicacao() {
        const projeto = opcoes.obterProjeto();
        if (!projeto || !ultimaEntrada || !opcoes.obterIntegracao || publicando) return;
        const erroNome = validarNomePublicacao(inNome.value);
        if (erroNome) { msgPublicar.textContent = erroNome; inNome.focus(); return; }
        publicando = true;
        btnConfirmarPub.disabled = true;
        abortPublicacao = new AbortController();
        const sinal = abortPublicacao.signal;
        msgPublicar.textContent = 'Publicando…';
        try {
            const { integracao } = await opcoes.obterIntegracao();
            const r = await integracao.publicarEIntegrar({
                render: ultimaEntrada.render,
                projectId: projeto.id,
                projectRevision: ultimaEntrada.revisao,
                nome: inNome.value.trim(),
                destino: /** @type {'faixa' | 'sfx' | 'cena'} */ (selDestino.value),
                publicacaoId: selVersao.value || undefined,
                confirmarClipping: ultimaEntrada.confirmouClipping === true,
                signal: sinal,
            });
            if (sinal.aborted) return;
            mostrarResultadoPublicacao(r);
        } catch (e) {
            if (!sinal.aborted) msgPublicar.textContent = `A publicação falhou: ${e instanceof Error ? e.message : String(e)}`;
        } finally {
            publicando = false;
            btnConfirmarPub.disabled = false;
            atualizarBotaoPublicar();
        }
    }

    /** @param {'integrar' | 'confirmarVersao'} metodo @param {string | null} id */
    async function repetirIntegracao(metodo, id) {
        if (!id || !opcoes.obterIntegracao) return;
        msgPublicar.textContent = 'Integrando…';
        try {
            const { integracao } = await opcoes.obterIntegracao();
            const r = await integracao[metodo](id);
            mostrarResultadoPublicacao(r);
        } catch (e) {
            msgPublicar.textContent = `A integração falhou: ${e instanceof Error ? e.message : String(e)}`;
        }
    }

    async function atualizarPendencias() {
        blocoPendencias.replaceChildren();
        blocoPendencias.hidden = true;
        if (!opcoes.obterIntegracao) return;
        try {
            const { integracao, servico } = await opcoes.obterIntegracao();
            const pend = await integracao.listarPendencias();
            if (pend.length === 0) return;
            const versoes = await servico.listarVersoes();
            blocoPendencias.append(el('h3', undefined, 'Publicações pendentes'));
            const ul = el('ul');
            for (const i of pend) {
                const li = el('li', undefined, `${descreverPendencia(i, versoes)} `);
                const rep = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve', 'Repetir'));
                const desc = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve', 'Descartar'));
                rep.type = 'button';
                desc.type = 'button';
                rep.addEventListener('click', () => { void integracao.integrar(i.integracaoId).then(atualizarPendencias); }, { signal });
                desc.addEventListener('click', () => { void servico.descartarIntegracao(i.integracaoId).then(atualizarPendencias); }, { signal });
                li.append(rep, desc);
                ul.append(li);
            }
            blocoPendencias.append(ul);
            blocoPendencias.hidden = false;
        } catch {
            // Sem repositório utilizável: o painel simplesmente não aparece.
        }
    }

    function cancelar() {
        decidirPendente?.('pular');
        execucao?.cancelar();
        if (!execucao && ocupado) {
            // Cancelado durante a decodificação das fontes.
            token += 1;
            definirOcupado(false);
            progresso.textContent = 'Render cancelado.';
        }
    }

    function fechar() {
        cancelar();
        token += 1;
        if (dialogo.open) dialogo.close();
    }

    const ouvintes = { signal };
    selTipo.addEventListener('change', () => { preencherAlvos(); atualizarEstimativa(); }, ouvintes);
    selAlvo.addEventListener('change', () => atualizarEstimativa(), ouvintes);
    selIntervalo.addEventListener('change', () => atualizarEstimativa(), ouvintes);
    selCauda.addEventListener('change', () => atualizarEstimativa(), ouvintes);
    btnDesativarIncompativeis.addEventListener('click', desativarIncompativeis, ouvintes);
    btnCancelarIncompativeis.addEventListener('click', () => { mostrarIncompativeis([]); btnRenderizar.disabled = true; }, ouvintes);
    btnSugestao.addEventListener('click', () => {
        intervaloForcado = sugestaoAtual;
        atualizarEstimativa(true);
    }, ouvintes);
    btnRenderizar.addEventListener('click', () => void iniciar(), ouvintes);
    btnCancelar.addEventListener('click', cancelar, ouvintes);
    btnGerarClipping.addEventListener('click', () => decidirPendente?.('gerar'), ouvintes);
    btnPularClipping.addEventListener('click', () => decidirPendente?.('pular'), ouvintes);
    btnPublicar.addEventListener('click', () => void abrirPublicacao(), ouvintes);
    btnConfirmarPub.addEventListener('click', () => void confirmarPublicacao(), ouvintes);
    btnCancelarPub.addEventListener('click', () => { fecharPublicacao(); atualizarBotaoPublicar(); }, ouvintes);
    btnRepetirPub.addEventListener('click', () => void repetirIntegracao('integrar', integracaoPendenteId), ouvintes);
    btnNovaVersao.addEventListener('click', () => void repetirIntegracao('confirmarVersao', integracaoPendenteId), ouvintes);
    inNome.addEventListener('input', atualizarLinhasPublicar, ouvintes);
    selDestino.addEventListener('change', atualizarLinhasPublicar, ouvintes);
    selVersao.addEventListener('change', atualizarLinhasPublicar, ouvintes);
    btnFechar.addEventListener('click', fechar, ouvintes);
    // Escape no <dialog> dispara `cancel` e depois `close`: cancela o job em ambos os casos.
    dialogo.addEventListener('close', () => { cancelar(); token += 1; resultados.replaceChildren(); ultimaEntrada = null; fecharPublicacao(); }, ouvintes);
    signal.addEventListener('abort', () => { cancelar(); dialogo.remove(); }, { once: true });

    return {
        abrir() {
            const projeto = opcoes.obterProjeto();
            if (!projeto) {
                opcoes.aoMensagem?.('Abra um projeto para renderizar.', true);
                return;
            }
            if (!dialogo.open) dialogo.showModal();
            resultados.replaceChildren();
            progresso.textContent = '';
            preencherAlvos();
            atualizarEstimativa();
            ultimaEntrada = null;
            fecharPublicacao();
            atualizarBotaoPublicar();
            void atualizarPendencias();
            selTipo.focus();
        },
        fechar,
        /** Ponto de extensão: a ST12a troca o botão desabilitado por uma ação de publicação. */
        obterBotaoPublicar: () => btnPublicar,
        dialogo,
    };
}
