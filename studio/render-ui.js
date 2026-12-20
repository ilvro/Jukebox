// @ts-check
// Diálogo de render do Studio (ST11, UI): alvo, intervalo, estimativa de memória, progresso por etapas
// em texto, cancelamento, confirmação explícita de clipping e download do WAV. Um <dialog> dentro do
// host do Studio: Escape fecha só o diálogo (o roteador de atalhos ignora Escape com diálogo aberto).
// Sem listeners globais: tudo preso ao diálogo e ao AbortSignal da montagem.

import { criarRenderizador } from './renderizador.js';
import { criarGerenciadorRender } from './render-job.mjs';
import { criarFontesPcmDeMidias } from './transporte.js';
import { fontesNecessarias } from './reproducao.mjs';
import {
    TEXTO_PUBLICAR_INDISPONIVEL,
    TIPOS_ALVO_UI,
    descreverAlvo,
    iniciarRender,
    montarPedidoRender,
    textoEstimativa,
    textoEtapa,
} from './render-ui.mjs';

/**
 * Fábrica real de contexto offline; null quando o navegador não tem OfflineAudioContext.
 * @returns {((canais: number, quadros: number, taxa: number) => any) | null}
 */
export function obterFabricaContextoOffline() {
    const Ctor = /** @type {any} */ (globalThis).OfflineAudioContext ?? /** @type {any} */ (globalThis).webkitOfflineAudioContext;
    if (typeof Ctor !== 'function') return null;
    return (canais, quadros, taxa) => new Ctor(canais, quadros, taxa);
}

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
 * }} opcoes
 */
export function montarDialogoRender(opcoes) {
    const { host, signal, registroMidias } = opcoes;
    const baixar = opcoes.baixar ?? baixarWav;
    const dialogo = /** @type {HTMLDialogElement} */ (el('dialog', 'studio__render'));
    dialogo.setAttribute('aria-labelledby', 'studio-render-titulo');
    const titulo = el('h2', 'studio__render-titulo', 'Renderizar WAV');
    titulo.id = 'studio-render-titulo';

    const selTipo = /** @type {HTMLSelectElement} */ (el('select'));
    for (const [v, r] of [[TIPOS_ALVO_UI.MIX, 'Mix completa'], [TIPOS_ALVO_UI.PISTA, 'Uma pista'], [TIPOS_ALVO_UI.GRUPO, 'Um grupo'], [TIPOS_ALVO_UI.STEMS, 'Stems por pista']]) {
        selTipo.append(new Option(r, v));
    }
    const selAlvo = /** @type {HTMLSelectElement} */ (el('select'));
    const selIntervalo = /** @type {HTMLSelectElement} */ (el('select'));
    selIntervalo.append(new Option('Projeto inteiro', 'projeto'), new Option('Seleção da régua', 'regua'));
    /** @param {string} rotulo @param {HTMLElement} controle */
    const campo = (rotulo, controle) => {
        const l = el('label', 'studio__render-campo');
        l.append(el('span', undefined, rotulo), controle);
        return l;
    };
    const campoAlvo = campo('Pista ou grupo', selAlvo);
    const formulario = el('div', 'studio__render-form');
    formulario.append(campo('Alvo', selTipo), campoAlvo, campo('Intervalo', selIntervalo));

    const estimativa = el('p', 'studio__render-estimativa');
    estimativa.setAttribute('role', 'status');
    const progresso = el('p', 'studio__render-progresso');
    progresso.setAttribute('role', 'status');
    progresso.setAttribute('aria-live', 'polite');
    const aviso = el('p', 'studio__render-aviso');
    aviso.setAttribute('role', 'alert');
    const btnSugestao = /** @type {HTMLButtonElement} */ (el('button', undefined, 'Usar a seleção sugerida'));
    btnSugestao.type = 'button';
    btnSugestao.hidden = true;

    const blocoClipping = el('div', 'studio__render-clipping');
    blocoClipping.hidden = true;
    const textoClipping = el('p');
    textoClipping.setAttribute('role', 'alert');
    const btnGerarClipping = /** @type {HTMLButtonElement} */ (el('button', undefined, 'Gerar WAV com clipping'));
    const btnPularClipping = /** @type {HTMLButtonElement} */ (el('button', undefined, 'Não gerar'));
    btnGerarClipping.type = 'button';
    btnPularClipping.type = 'button';
    blocoClipping.append(textoClipping, btnGerarClipping, btnPularClipping);

    const resultados = el('div', 'studio__render-resultados');
    const btnRenderizar = /** @type {HTMLButtonElement} */ (el('button', undefined, 'Renderizar'));
    const btnCancelar = /** @type {HTMLButtonElement} */ (el('button', undefined, 'Cancelar render'));
    const btnPublicar = /** @type {HTMLButtonElement} */ (el('button', undefined, TEXTO_PUBLICAR_INDISPONIVEL));
    const btnFechar = /** @type {HTMLButtonElement} */ (el('button', undefined, 'Fechar'));
    for (const b of [btnRenderizar, btnCancelar, btnPublicar, btnFechar]) b.type = 'button';
    btnPublicar.disabled = true;
    btnPublicar.title = 'Publicação do áudio renderizado: disponível em breve.';
    btnCancelar.hidden = true;
    const acoes = el('div', 'studio__render-acoes');
    acoes.append(btnRenderizar, btnCancelar, btnPublicar, btnFechar);
    dialogo.append(titulo, formulario, estimativa, btnSugestao, progresso, aviso, blocoClipping, resultados, acoes);
    host.append(dialogo);

    /** @type {ReturnType<typeof iniciarRender> | null} */
    let execucao = null;
    let ocupado = false;
    /** @type {{ inicioFrame: number, fimFrame: number } | null} */
    let sugestaoAtual = null;
    /** Seleção menor aceita pelo usuário; vale até ele mudar alvo ou intervalo. @type {{ inicioFrame: number, fimFrame: number } | null} */
    let intervaloForcado = null;
    /** @type {((d: 'gerar' | 'pular') => void) | null} */
    let decidirPendente = null;
    let token = 0;

    /** @returns {ReturnType<typeof criarRenderizador>} */
    function novoRenderizador() {
        const projeto = opcoes.obterProjeto();
        const taxa = projeto?.sampleRate ?? 48000;
        const fabrica = opcoes.criarContextoOffline === undefined ? obterFabricaContextoOffline() : opcoes.criarContextoOffline;
        return criarRenderizador({
            criarContextoOffline: fabrica,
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
        });
    }

    /** @param {boolean} [manter] */
    function atualizarEstimativa(manter = false) {
        if (!manter) intervaloForcado = null;
        aviso.textContent = '';
        btnSugestao.hidden = true;
        sugestaoAtual = null;
        const projeto = opcoes.obterProjeto();
        const p = pedido();
        if (!projeto || !p.ok) {
            estimativa.textContent = p.ok ? '' : p.mensagem;
            btnRenderizar.disabled = true;
            return;
        }
        const est = novoRenderizador().estimar({ projeto, inicioFrame: p.inicioFrame, fimFrame: p.fimFrame, alvo: p.alvos[0] });
        const t = textoEstimativa(est, projeto.sampleRate);
        estimativa.textContent = (intervaloForcado ? 'Seleção sugerida aplicada. ' : '') + (p.stems ? `${t.texto} (stems: um por vez, cada um com este orçamento.)` : t.texto);
        sugestaoAtual = t.sugestao;
        btnSugestao.hidden = !t.sugestao;
        btnRenderizar.disabled = !t.ok || ocupado;
    }

    /** @param {boolean} v */
    function definirOcupado(v) {
        ocupado = v;
        btnCancelar.hidden = !v;
        for (const c of [selTipo, selAlvo, selIntervalo, btnSugestao]) c.disabled = v;
        btnRenderizar.disabled = v;
    }

    /** @param {{ alvo: any, nome: string, bytes: Uint8Array, resumo: { rotulo: string, valor: string }[] }} e */
    function mostrarResultado(e) {
        const caixa = el('section', 'studio__render-resultado');
        const dl = el('dl');
        for (const r of e.resumo) dl.append(el('dt', undefined, r.rotulo), el('dd', undefined, r.valor));
        const b = /** @type {HTMLButtonElement} */ (el('button', undefined, 'Baixar WAV'));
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
        blocoClipping.hidden = true;
        aviso.textContent = '';
        definirOcupado(true);
        const renderizador = novoRenderizador();
        const est = renderizador.estimar({ projeto, inicioFrame: p.inicioFrame, fimFrame: p.fimFrame, alvo: p.alvos[0] });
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
    btnSugestao.addEventListener('click', () => {
        intervaloForcado = sugestaoAtual;
        atualizarEstimativa(true);
    }, ouvintes);
    btnRenderizar.addEventListener('click', () => void iniciar(), ouvintes);
    btnCancelar.addEventListener('click', cancelar, ouvintes);
    btnGerarClipping.addEventListener('click', () => decidirPendente?.('gerar'), ouvintes);
    btnPularClipping.addEventListener('click', () => decidirPendente?.('pular'), ouvintes);
    btnFechar.addEventListener('click', fechar, ouvintes);
    // Escape no <dialog> dispara `cancel` e depois `close`: cancela o job em ambos os casos.
    dialogo.addEventListener('close', () => { cancelar(); token += 1; resultados.replaceChildren(); }, ouvintes);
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
            selTipo.focus();
        },
        fechar,
        /** Ponto de extensão: a ST12a troca o botão desabilitado por uma ação de publicação. */
        obterBotaoPublicar: () => btnPublicar,
        dialogo,
    };
}
