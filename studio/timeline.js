// @ts-check
// Timeline do Studio: biblioteca de fontes, régua e pistas em quadros inteiros, propriedades e mixer.
// Só desenha a janela visível e só lê metadados do documento: nunca decodifica nem analisa áudio
// (picos/forma de onda são a ficha ST05b; comandos de edição, a ST06a).
// A vista (zoom, rolagem, seleção) é guardada por projeto fora do documento musical.

import { alvoEditavel } from '../superficie.mjs';
import {
    QUADROS_POR_PIXEL_PADRAO,
    ajustarVistaAoIntervalo,
    aplicarZoomAncorado,
    centralizarEmQuadro,
    chaveVistaProjeto,
    clipesVisiveis,
    deslocarVista,
    fimDosClipes,
    formatarQuadroComoTempo,
    janelaVisivel,
    lerQuadroDigitado,
    lerVistaPersistida,
    marcasDaRegua,
    normalizarVista,
    passoDaRegua,
    pixelParaQuadro,
    proximoClipeNavegacao,
    quadroParaPixel,
    retanguloDoIntervalo,
    serializarVistaPersistida,
    definirZoomAncorado,
} from './geometria.mjs';
import { fimDoIntervalo } from './tempo.mjs';
import { resumirColunas } from './picos.mjs';
import { montarMixer } from './mixer.js';
import { planejarCrossfade } from './mixer.mjs';
import { escolherIntervaloTocar, normalizarSelecaoRegua } from './reproducao.mjs';
import {
    CAMPOS_EDITAVEIS,
    clipesDoGrupo,
    criarGestoArrasto,
    planejarDividirNoQuadro,
    planejarDuplicar,
    planejarExcluir,
    planejarMoverPorPasso,
    planejarPropriedade,
} from './gestos.mjs';

const LARGURA_PADRAO_PX = 800;
const FATOR_ZOOM_PASSO = 1.5;
const FATOR_ZOOM_RODA = 1.15;
const ATRASO_PERSISTENCIA_MS = 250;

/** @typedef {import('./projeto.mjs').ProjetoStudioV1} Projeto */
/** @typedef {Pick<Storage, 'getItem' | 'setItem'>} Armazenamento */

/**
 * @typedef {Object} OpcoesTimeline
 * @property {HTMLElement} host Contêiner que receberá a timeline.
 * @property {Projeto} projeto Documento em quadros (somente leitura aqui).
 * @property {AbortSignal} signal Desmonta a timeline e seus listeners ao abortar.
 * @property {Armazenamento | null} [armazenamento] Padrão: `localStorage`, se acessível.
 * @property {ReturnType<typeof import('./gestos.mjs').criarSessaoEdicao> | null} [sessao] Edição (ST06b); sem ela a timeline é só de leitura.
 * @property {{
 *   tocar: () => Promise<unknown>, alternar: () => Promise<unknown>, pausar: () => unknown, parar: () => Promise<unknown>,
 *   definirRepetir: (v: boolean) => Promise<unknown>, buscar: (quadro: number) => boolean,
 *   obterEstado: () => { estado: string, posicaoFrame: number, mensagem: string | null },
 *   aoMudarEstado: (fn: (s: any) => void) => () => void, aoMudarPosicao: (fn: (p: number) => void) => () => void,
 * } | null} [reproducao] Controle da prévia (ST07b); sem ele não há botões de reprodução.
 * @property {{ ids: Set<string>, aoMudar: () => void } | null} [solo] Solo de monitoração (fora do documento).
 * @property {{ lerPicos: () => ({ mestre: number, pistas: Record<string, number> } | null) } | null} [medicao] Leitura de pico de amostra do transporte.
 * @property {(() => void) | null} [aoRenderizar] Abre o diálogo de render (ST11, UI); sem ele não há botão "Renderizar…".
 * @property {(() => boolean) | null} [podeEditar] Falso em documento somente leitura.
 * @property {import('./picos.js').ServicoPicos | null} [picos] Serviço de picos (ST05b); sem ele, só placeholder.
 */

/** @returns {Armazenamento | null} */
function armazenamentoPadrao() {
    try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
        return null;
    }
}

/**
 * @param {string} tag
 * @param {string} [classe]
 * @param {string} [texto]
 * @returns {HTMLElement}
 */
function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
}

/**
 * @param {string} texto
 * @param {string} rotuloAria
 * @param {string} acao
 * @returns {HTMLButtonElement}
 */
function botao(texto, rotuloAria, acao) {
    const b = /** @type {HTMLButtonElement} */ (el('button', 'studio__tl-btn', texto));
    b.type = 'button';
    b.setAttribute('aria-label', rotuloAria);
    b.title = rotuloAria;
    b.dataset.studioTl = acao;
    return b;
}

/**
 * Monta a timeline em `host`. Sem listeners globais: tudo usa `signal` e elementos próprios.
 * @param {OpcoesTimeline} opcoes
 */
export function montarTimeline(opcoes) {
    const { host, signal } = opcoes;
    const armazenamento = opcoes.armazenamento === undefined ? armazenamentoPadrao() : opcoes.armazenamento;
    /** @type {Projeto} */
    let projeto = opcoes.projeto;
    let destruida = false;

    /** @type {import('./geometria.mjs').VistaTimeline} */
    let vista = { inicioFrame: 0, quadrosPorPixel: QUADROS_POR_PIXEL_PADRAO };
    /** @type {string | null} */
    let selecionado = null;
    /** @type {Set<string>} Seleção múltipla; sempre contém `selecionado` quando há um. */
    let selecionados = new Set();
    let playhead = 0;
    let deslocarSeguintes = false;
    let snapAtivo = false;
    /** @type {{ gesto: ReturnType<typeof criarGestoArrasto>, ids: string[], x0: number, pointerId: number, iniciado: boolean, previa: { delta: number, ids: string[], recusado: boolean } | null } | null} */
    let gestoAtivo = null;
    let suprimirClique = false;
    /** @type {{ inicioFrame: number, fimFrame: number } | null} Intervalo marcado na régua (fora do documento). */
    let selecaoRegua = null;
    /** @type {{ x0: number, q0: number, pointerId: number, iniciado: boolean } | null} */
    let arrastoRegua = null;
    let propriedadesAbertas = true;
    let mixerAberto = false;
    let scrollPistas = 0;
    let larguraPx = LARGURA_PADRAO_PX;
    /** @type {Map<string, import('./projeto.mjs').ClipeProjeto[]>} */
    let clipesPorPista = new Map();
    /** @type {Map<string, import('./projeto.mjs').FonteProjeto>} */
    let fontesPorId = new Map();
    let focarAposRender = false;
    /** @type {number | null} */
    let quadroPendente = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timerPersistencia = null;
    /** @type {ResizeObserver | null} */
    let observador = null;
    let rafId = 0;
    let rafUsaTimeout = false;

    const picos = opcoes.picos ?? null;
    const sessao = opcoes.sessao ?? null;
    const reproducao = opcoes.reproducao ?? null;
    const editavel = () => Boolean(sessao) && (opcoes.podeEditar ? opcoes.podeEditar() : true);

    host.textContent = '';
    const raiz = el('section', 'studio__timeline');
    raiz.setAttribute('aria-label', 'Timeline do projeto');
    raiz.dataset.studioTimeline = 'raiz';

    // Biblioteca de fontes (à esquerda).
    const biblioteca = el('aside', 'studio__tl-biblioteca');
    biblioteca.setAttribute('aria-label', 'Fontes do projeto');
    const tituloBib = el('h3', 'studio__tl-titulo', 'Fontes');
    const listaFontes = el('ul', 'studio__tl-fontes');
    biblioteca.append(tituloBib, listaFontes);

    // Centro: barra, régua e pistas.
    const centro = el('div', 'studio__tl-centro');
    const barra = el('div', 'studio__tl-barra');
    barra.setAttribute('role', 'toolbar');
    barra.setAttribute('aria-label', 'Navegação da timeline');
    const btnMenos = botao('−', 'Afastar (mais tempo visível)', 'zoom-menos');
    const btnMais = botao('+', 'Aproximar (menos tempo visível)', 'zoom-mais');
    const btnAjustar = botao('Ajustar', 'Ajustar o zoom ao projeto inteiro', 'ajustar');
    const btnInicio = botao('Início', 'Ir ao início do projeto', 'inicio');
    const rotuloQuadro = el('label', 'studio__tl-campo', 'Ir ao quadro ');
    const inputQuadro = /** @type {HTMLInputElement} */ (el('input', 'studio__tl-input'));
    inputQuadro.type = 'text';
    inputQuadro.inputMode = 'numeric';
    inputQuadro.dataset.studioTl = 'quadro';
    inputQuadro.setAttribute('aria-label', 'Ir ao quadro (número inteiro)');
    rotuloQuadro.appendChild(inputQuadro);
    const btnIr = botao('Ir', 'Centralizar a vista no quadro digitado', 'ir-quadro');
    const rotuloZoom = el('label', 'studio__tl-campo', 'Zoom (quadros/px) ');
    const inputZoom = /** @type {HTMLInputElement} */ (el('input', 'studio__tl-input'));
    inputZoom.type = 'text';
    inputZoom.inputMode = 'decimal';
    inputZoom.dataset.studioTl = 'zoom';
    inputZoom.setAttribute('aria-label', 'Zoom em quadros por pixel');
    rotuloZoom.appendChild(inputZoom);
    const btnZoom = botao('Aplicar', 'Aplicar o zoom digitado', 'aplicar-zoom');
    const leituraJanela = el('span', 'studio__tl-leitura');
    leituraJanela.setAttribute('role', 'status');
    leituraJanela.dataset.studioTl = 'janela';
    barra.append(btnMenos, btnMais, btnAjustar, btnInicio, rotuloQuadro, btnIr, rotuloZoom, btnZoom, leituraJanela);

    const quadro = el('div', 'studio__tl-quadro');
    const linhaRegua = el('div', 'studio__tl-linha-regua');
    const cantoRegua = el('div', 'studio__tl-canto', 'Pistas');
    const regua = el('div', 'studio__tl-regua');
    regua.setAttribute('aria-hidden', 'true');
    regua.dataset.studioTl = 'regua';
    linhaRegua.append(cantoRegua, regua);
    const pistas = el('div', 'studio__tl-pistas');
    pistas.tabIndex = 0;
    pistas.setAttribute('role', 'group');
    pistas.setAttribute('aria-label', 'Pistas e clipes. Setas navegam entre clipes, mais e menos mudam o zoom, Page Up e Page Down rolam o tempo.');
    pistas.dataset.studioTl = 'pistas';
    quadro.append(linhaRegua, pistas);
    const barraEdicao = el('div', 'studio__tl-barra studio__tl-barra-edicao');
    barraEdicao.setAttribute('role', 'toolbar');
    barraEdicao.setAttribute('aria-label', 'Edição de clipes');
    const btnDesfazer = botao('Desfazer', 'Desfazer a última edição (Ctrl+Z)', 'desfazer');
    const btnRefazer = botao('Refazer', 'Refazer a edição desfeita (Ctrl+Shift+Z ou Ctrl+Y)', 'refazer');
    const btnRecuar = botao('◀ Passo', 'Mover a seleção um passo da régua para trás (Alt+Seta esquerda)', 'mover-tras');
    const btnAvancar = botao('Passo ▶', 'Mover a seleção um passo da régua para frente (Alt+Seta direita)', 'mover-frente');
    const btnDividir = botao('Dividir', 'Dividir a seleção no playhead (S)', 'dividir');
    const btnDuplicar = botao('Duplicar', 'Duplicar a seleção (Ctrl+D)', 'duplicar');
    const btnExcluir = botao('Excluir', 'Excluir a seleção (Delete)', 'excluir');
    const rotuloCurva = el('label', 'studio__tl-campo', 'Curva ');
    const selCurva = /** @type {HTMLSelectElement} */ (el('select', 'studio__tl-input'));
    selCurva.dataset.studioTl = 'curva-crossfade';
    selCurva.setAttribute('aria-label', 'Curva do crossfade');
    for (const [valor, texto] of [['linear', 'Linear'], ['potencia-constante', 'Potência constante']]) {
        const o = /** @type {HTMLOptionElement} */ (el('option', '', texto));
        o.value = valor;
        selCurva.appendChild(o);
    }
    rotuloCurva.appendChild(selCurva);
    const btnCrossfade = botao('Crossfade', 'Criar crossfade entre os dois clipes selecionados que se sobrepõem na mesma pista', 'crossfade');
    const rotuloSeguintes = el('label', 'studio__tl-campo');
    const chkSeguintes = /** @type {HTMLInputElement} */ (el('input'));
    chkSeguintes.type = 'checkbox';
    chkSeguintes.dataset.studioTl = 'deslocar-seguintes';
    rotuloSeguintes.append(chkSeguintes, ' Deslocar seguintes');
    rotuloSeguintes.title = 'Move também os clipes que vêm depois da edição, nas pistas da seleção.';
    const rotuloSnap = el('label', 'studio__tl-campo');
    const chkSnap = /** @type {HTMLInputElement} */ (el('input'));
    chkSnap.type = 'checkbox';
    chkSnap.dataset.studioTl = 'snap';
    rotuloSnap.append(chkSnap, ' Snap a marcador');
    const rotuloPlayhead = el('label', 'studio__tl-campo', 'Playhead (quadro) ');
    const inputPlayhead = /** @type {HTMLInputElement} */ (el('input', 'studio__tl-input'));
    inputPlayhead.type = 'text';
    inputPlayhead.inputMode = 'numeric';
    inputPlayhead.dataset.studioTl = 'playhead';
    inputPlayhead.setAttribute('aria-label', 'Posição do playhead em quadros');
    inputPlayhead.value = '0';
    rotuloPlayhead.appendChild(inputPlayhead);
    const mensagem = el('span', 'studio__tl-mensagem');
    mensagem.setAttribute('role', 'status');
    mensagem.setAttribute('aria-live', 'polite');
    mensagem.dataset.studioTl = 'mensagem';
    barraEdicao.append(btnDesfazer, btnRefazer, btnRecuar, btnAvancar, btnDividir, btnDuplicar, btnExcluir, rotuloCurva, btnCrossfade, rotuloSeguintes, rotuloSnap, rotuloPlayhead, mensagem);
    const barraTransporte = el('div', 'studio__tl-barra studio__tl-barra-transporte');
    barraTransporte.setAttribute('role', 'toolbar');
    barraTransporte.setAttribute('aria-label', 'Reprodução da prévia');
    const btnTocar = botao('Tocar', 'Tocar a seleção da régua, ou do playhead ao fim (Espaço)', 'tocar');
    const btnParar = botao('Parar', 'Parar a prévia e voltar ao início da seleção', 'parar');
    const rotuloRepetir = el('label', 'studio__tl-campo');
    const chkRepetir = /** @type {HTMLInputElement} */ (el('input'));
    chkRepetir.type = 'checkbox';
    chkRepetir.dataset.studioTl = 'repetir';
    rotuloRepetir.append(chkRepetir, ' Repetir seleção');
    const rotuloSelIni = el('label', 'studio__tl-campo', 'Seleção início ');
    const inputSelIni = /** @type {HTMLInputElement} */ (el('input', 'studio__tl-input'));
    inputSelIni.type = 'text';
    inputSelIni.inputMode = 'numeric';
    inputSelIni.dataset.studioTl = 'selecao-inicio';
    inputSelIni.setAttribute('aria-label', 'Início da seleção em quadros');
    rotuloSelIni.appendChild(inputSelIni);
    const rotuloSelFim = el('label', 'studio__tl-campo', 'fim ');
    const inputSelFim = /** @type {HTMLInputElement} */ (el('input', 'studio__tl-input'));
    inputSelFim.type = 'text';
    inputSelFim.inputMode = 'numeric';
    inputSelFim.dataset.studioTl = 'selecao-fim';
    inputSelFim.setAttribute('aria-label', 'Fim exclusivo da seleção em quadros');
    rotuloSelFim.appendChild(inputSelFim);
    const btnSelAplicar = botao('Marcar', 'Marcar o intervalo digitado na régua', 'selecao-aplicar');
    const btnSelLimpar = botao('Limpar', 'Limpar a seleção da régua', 'selecao-limpar');
    const btnRenderizar = botao('Renderizar…', 'Renderizar o projeto, uma pista, um grupo ou stems em WAV', 'renderizar');
    barraTransporte.append(btnTocar, btnParar, rotuloRepetir, rotuloSelIni, rotuloSelFim, btnSelAplicar, btnSelLimpar);
    barraTransporte.hidden = !reproducao && !opcoes.aoRenderizar;
    if (opcoes.aoRenderizar) barraTransporte.append(btnRenderizar);
    if (!reproducao) for (const n of [btnTocar, btnParar, rotuloRepetir, rotuloSelIni, rotuloSelFim, btnSelAplicar, btnSelLimpar]) n.hidden = true;
    centro.append(barra, barraTransporte, barraEdicao, quadro);
    const linhaPlayhead = el('div', 'studio__tl-playhead');
    linhaPlayhead.setAttribute('aria-hidden', 'true');
    quadro.appendChild(linhaPlayhead);
    const faixaSelecao = el('div', 'studio__tl-selecao-regua');
    faixaSelecao.setAttribute('aria-hidden', 'true');
    faixaSelecao.hidden = true;
    regua.appendChild(faixaSelecao);

    // Lateral: propriedades e mixer recolhíveis.
    const lateral = el('aside', 'studio__tl-lateral');
    const detProps = /** @type {HTMLDetailsElement} */ (el('details', 'studio__tl-painel'));
    detProps.dataset.studioTl = 'propriedades';
    detProps.append(el('summary', 'studio__tl-resumo', 'Propriedades'));
    const corpoProps = el('div', 'studio__tl-painel-corpo');
    detProps.appendChild(corpoProps);
    const detMixer = /** @type {HTMLDetailsElement} */ (el('details', 'studio__tl-painel'));
    detMixer.dataset.studioTl = 'mixer';
    detMixer.append(el('summary', 'studio__tl-resumo', 'Mixer'));
    const corpoMixer = el('div', 'studio__tl-painel-corpo');
    const slotMixer = el('div', 'studio__tl-slot-mixer');
    const slotGrupos = el('div', 'studio__tl-slot-grupos');
    corpoMixer.append(slotMixer, slotGrupos);
    detMixer.appendChild(corpoMixer);
    lateral.append(detProps, detMixer);

    raiz.append(biblioteca, centro, lateral);
    host.appendChild(raiz);

    // ---------- estado derivado ----------

    function recalcularIndices() {
        fontesPorId = new Map(projeto.sources.map((f) => [f.id, f]));
        clipesPorPista = new Map();
        for (const c of projeto.clips) {
            const lista = clipesPorPista.get(c.trackId);
            if (lista) lista.push(c);
            else clipesPorPista.set(c.trackId, [c]);
        }
    }

    function medirLargura() {
        const w = regua.clientWidth;
        if (w > 0) larguraPx = w;
    }

    function agendarPersistencia() {
        if (!armazenamento || destruida) return;
        if (timerPersistencia !== null) clearTimeout(timerPersistencia);
        timerPersistencia = setTimeout(persistirAgora, ATRASO_PERSISTENCIA_MS);
    }

    function persistirAgora() {
        if (timerPersistencia !== null) {
            clearTimeout(timerPersistencia);
            timerPersistencia = null;
        }
        if (!armazenamento) return;
        try {
            armazenamento.setItem(
                chaveVistaProjeto(projeto.id),
                serializarVistaPersistida(vista, {
                    scrollPistas,
                    clipeSelecionado: selecionado,
                    propriedadesAbertas,
                    mixerAberto,
                })
            );
        } catch {
            // Quota ou armazenamento bloqueado: a vista simplesmente não persiste.
        }
    }

    function restaurarVista() {
        let restaurado = null;
        if (armazenamento) {
            try {
                restaurado = lerVistaPersistida(armazenamento.getItem(chaveVistaProjeto(projeto.id)), {
                    clipIds: projeto.clips.map((c) => c.id),
                    larguraPx,
                });
            } catch {
                restaurado = null;
            }
        }
        if (restaurado) {
            vista = restaurado.vista;
            selecionado = restaurado.clipeSelecionado;
            selecionados = new Set(selecionado ? [selecionado] : []);
            scrollPistas = restaurado.scrollPistas;
            propriedadesAbertas = restaurado.propriedadesAbertas;
            mixerAberto = restaurado.mixerAberto;
        } else {
            vista = ajustarVistaAoIntervalo(0, Math.max(1, fimDosClipes(projeto.clips)), larguraPx);
            selecionado = null;
            selecionados = new Set();
            scrollPistas = 0;
        }
        detProps.open = propriedadesAbertas;
        detMixer.open = mixerAberto;
    }

    // ---------- renderização ----------

    function agendarRender() {
        if (destruida || rafId) return;
        if (typeof requestAnimationFrame === 'function') {
            rafUsaTimeout = false;
            rafId = requestAnimationFrame(() => {
                rafId = 0;
                renderizar();
            });
        } else {
            rafUsaTimeout = true;
            rafId = /** @type {any} */ (setTimeout(() => {
                rafId = 0;
                renderizar();
            }, 0));
        }
    }

    /** @param {string} id */
    function nomeFonte(id) {
        return fontesPorId.get(id)?.name ?? 'Fonte desconhecida';
    }

    /** @param {string} id */
    function nomePista(id) {
        return projeto.tracks.find((p) => p.id === id)?.name ?? 'Pista';
    }

    /** @param {import('./projeto.mjs').ClipeProjeto} c */
    function rotuloClipe(c) {
        const taxa = projeto.sampleRate;
        const fonte = fontesPorId.get(c.sourceId);
        const indisponivel = fonte && fonte.availability !== 'disponivel' ? ', fonte indisponível' : '';
        return `Clipe ${nomeFonte(c.sourceId)}, ${nomePista(c.trackId)}, início ${formatarQuadroComoTempo(c.startFrame, taxa)}, ` +
            `duração ${formatarQuadroComoTempo(c.durationFrames, taxa)}${indisponivel}`;
    }

    function renderizarRegua() {
        regua.textContent = '';
        regua.appendChild(faixaSelecao);
        for (const m of marcasDaRegua(vista, larguraPx, projeto.sampleRate)) {
            const marca = el('div', 'studio__tl-marca');
            marca.style.left = `${m.x.toFixed(2)}px`;
            marca.appendChild(el('span', 'studio__tl-marca-rotulo', m.rotulo));
            regua.appendChild(marca);
        }
    }

    /** @param {import('./projeto.mjs').FonteProjeto} f */
    function pedidoDaFonte(f) {
        return {
            hash: f.hash,
            sampleRate: projeto.sampleRate,
            originalFrames: f.originalFrames,
            originalSampleRate: f.originalSampleRate,
            channels: f.channels,
            projectFrames: f.projectFrames,
        };
    }

    const MENSAGENS_ONDA = {
        'na-fila': 'Forma de onda na fila de análise.',
        analisando: 'Analisando a forma de onda…',
        bloqueado: 'Forma de onda indisponível: fonte acima das guardas de memória.',
        indisponivel: 'Forma de onda indisponível: mídia não carregada.',
        erro: 'Falha ao analisar a forma de onda.',
        ausente: 'Forma de onda ainda não analisada.',
    };

    /**
     * Desenha a forma de onda a partir da pirâmide (sem reanalisar) ou marca o placeholder.
     * @param {HTMLCanvasElement} canvas
     * @param {import('./projeto.mjs').ClipeProjeto} c
     * @param {{ x: number, largura: number }} ret
     * @param {import('./picos.js').EstadoPicos} est
     */
    function desenharOnda(canvas, c, ret, est) {
        canvas.dataset.estado = est.estado;
        if (est.estado !== 'pronto' || !est.piramide) {
            canvas.title = est.motivo ?? /** @type {Record<string, string>} */ (MENSAGENS_ONDA)[est.estado] ?? '';
            return;
        }
        const colunas = Math.max(1, Math.min(larguraPx, Math.round(ret.largura - 10)));
        const altura = 36;
        canvas.width = colunas;
        canvas.height = altura;
        canvas.title = 'Forma de onda';
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const quadroNaColuna0 = vista.inicioFrame + (ret.x + 5) * vista.quadrosPorPixel;
        const resumo = resumirColunas(est.piramide, c.sourceOffsetFrame + (quadroNaColuna0 - c.startFrame), vista.quadrosPorPixel, colunas);
        const meio = altura / 2;
        ctx.fillStyle = 'rgba(190, 225, 255, 0.9)';
        for (let i = 0; i < colunas; i += 1) {
            const mx = resumo.max[i];
            const mn = resumo.min[i];
            if (Number.isNaN(mx)) continue;
            const topo = meio - Math.min(1, Math.max(-1, mx)) * meio;
            const base = meio - Math.min(1, Math.max(-1, mn)) * meio;
            ctx.fillRect(i, topo, 1, Math.max(1, base - topo));
        }
    }

    function renderizarClipes() {
        const janela = janelaVisivel(vista, larguraPx);
        const ativo = document.activeElement;
        const idFocado = ativo instanceof HTMLElement && raiz.contains(ativo) ? ativo.dataset.clipeId ?? null : null;
        /** @type {HTMLElement | null} */
        let primeiroVisivel = null;
        /** @type {import('./picos.js').PedidoPicos[]} */
        const pedidosPicos = [];
        const hashesPedidos = new Set();
        const faixas = pistas.querySelectorAll('.studio__tl-faixa');
        faixas.forEach((faixa) => {
            const faixaEl = /** @type {HTMLElement} */ (faixa);
            const idPista = faixaEl.dataset.pistaId ?? '';
            faixaEl.textContent = '';
            for (const c of clipesVisiveis(clipesPorPista.get(idPista) ?? [], janela)) {
                const fim = fimDoIntervalo(c.startFrame, c.durationFrames);
                if (fim === null) continue;
                const ret = retanguloDoIntervalo(c.startFrame, fim, vista, larguraPx);
                if (!ret) continue;
                const fonte = fontesPorId.get(c.sourceId);
                const b = /** @type {HTMLButtonElement} */ (el('button', 'studio__tl-clipe'));
                b.type = 'button';
                b.dataset.clipeId = c.id;
                b.dataset.disponibilidade = fonte?.availability ?? 'desconhecida';
                b.style.left = `${ret.x.toFixed(2)}px`;
                b.style.width = `${Math.max(2, ret.largura).toFixed(2)}px`;
                if (ret.cortadoEsquerda) b.dataset.cortadoEsquerda = '1';
                if (ret.cortadoDireita) b.dataset.cortadoDireita = '1';
                b.setAttribute('aria-label', rotuloClipe(c));
                b.setAttribute('aria-pressed', selecionados.has(c.id) ? 'true' : 'false');
                b.tabIndex = -1;
                if (selecionados.has(c.id)) b.classList.add('studio__tl-clipe--selecionado');
                const onda = /** @type {HTMLCanvasElement} */ (el('canvas', 'studio__tl-onda'));
                onda.setAttribute('aria-hidden', 'true');
                if (picos && fonte && fonte.availability === 'disponivel') {
                    const pedido = pedidoDaFonte(fonte);
                    if (!hashesPedidos.has(fonte.hash)) {
                        hashesPedidos.add(fonte.hash);
                        pedidosPicos.push(pedido);
                    }
                    desenharOnda(onda, c, ret, picos.obterEstado(pedido));
                } else {
                    onda.dataset.estado = 'indisponivel';
                    onda.title = 'Forma de onda indisponível: fonte ausente.';
                }
                b.append(el('span', 'studio__tl-clipe-nome', nomeFonte(c.sourceId)), onda);
                faixaEl.appendChild(b);
                if (!primeiroVisivel) primeiroVisivel = b;
            }
        });
        aplicarPrevia();
        // Só fontes de clipes visíveis entram na fila de análise (uma por vez, sem repetir).
        picos?.definirVisiveis(pedidosPicos);
        // Roving tabindex: selecionado, senão o primeiro visível.
        const alvo = pistas.querySelector(`[data-clipe-id="${CSS.escape(selecionado ?? '')}"]`) ?? pistas.querySelector('.studio__tl-clipe--selecionado') ?? primeiroVisivel;
        if (alvo) /** @type {HTMLElement} */ (alvo).tabIndex = 0;
        const querFocar = focarAposRender ? selecionado : idFocado;
        focarAposRender = false;
        if (querFocar) {
            const e = pistas.querySelector(`[data-clipe-id="${CSS.escape(querFocar)}"]`);
            if (e instanceof HTMLElement) e.focus({ preventScroll: true });
        }
    }

    function renderizarFontes() {
        listaFontes.textContent = '';
        if (projeto.sources.length === 0) {
            listaFontes.appendChild(el('li', 'studio__tl-vazio', 'Nenhuma fonte no projeto.'));
            return;
        }
        for (const f of projeto.sources) {
            const li = el('li', 'studio__tl-fonte');
            li.dataset.disponibilidade = f.availability;
            const nome = el('span', 'studio__tl-fonte-nome', f.name);
            const meta = el('span', 'studio__tl-fonte-meta',
                `${formatarQuadroComoTempo(f.projectFrames, projeto.sampleRate)} · ${f.channels} can. · ${f.originalSampleRate} Hz` +
                (f.availability === 'disponivel' ? '' : ' · indisponível'));
            const usos = (projeto.clips.filter((c) => c.sourceId === f.id)).length;
            const b = botao(`Localizar (${usos})`, `Localizar o primeiro clipe da fonte ${f.name}`, 'localizar-fonte');
            b.disabled = usos === 0;
            b.addEventListener('click', () => {
                const primeiro = projeto.clips
                    .filter((c) => c.sourceId === f.id)
                    .sort((a, c) => a.startFrame - c.startFrame)[0];
                if (primeiro) selecionar(primeiro.id, { focar: true });
            }, { signal });
            li.append(nome, meta, b);
            listaFontes.appendChild(li);
        }
    }

    function renderizarPistas() {
        pistas.textContent = '';
        for (const p of projeto.tracks) {
            const linha = el('div', 'studio__tl-pista');
            const cab = el('div', 'studio__tl-pista-cab', p.name);
            cab.title = p.name;
            const faixa = el('div', 'studio__tl-faixa');
            faixa.dataset.pistaId = p.id;
            linha.append(cab, faixa);
            pistas.appendChild(linha);
        }
        if (projeto.tracks.length === 0) {
            pistas.appendChild(el('p', 'studio__tl-vazio', 'Nenhuma pista no projeto.'));
        }
        pistas.scrollTop = scrollPistas;
    }

    /**
     * Linha numérica das propriedades. Campos editáveis geram o mesmo comando que o resto da edição.
     * @param {HTMLElement} pai
     * @param {string} rotulo
     * @param {string} valor
     * @param {{ campo: string, clipeId: string } | null} [edicao]
     */
    function linhaNumerica(pai, rotulo, valor, edicao = null) {
        const l = el('label', 'studio__tl-propriedade', `${rotulo} `);
        const i = /** @type {HTMLInputElement} */ (el('input', 'studio__tl-input'));
        i.type = 'text';
        i.value = valor;
        i.setAttribute('aria-label', rotulo);
        const podeEditarCampo = Boolean(edicao) && editavel() && selecionados.size === 1;
        i.readOnly = !podeEditarCampo;
        if (edicao && podeEditarCampo) {
            i.dataset.studioCampo = edicao.campo;
            const aplicar = () => {
                if (i.value === valor) return;
                const plano = planejarPropriedade(projeto, edicao.clipeId, edicao.campo, i.value);
                i.setAttribute('aria-invalid', plano.ok ? 'false' : 'true');
                if (!executarPlano(plano, 'Edição de propriedade')) i.value = valor;
            };
            i.addEventListener('change', aplicar, { signal });
            i.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    aplicar();
                }
            }, { signal });
        }
        l.appendChild(i);
        pai.appendChild(l);
    }

    function renderizarPropriedades() {
        corpoProps.textContent = '';
        const c = selecionado ? projeto.clips.find((x) => x.id === selecionado) : null;
        if (!c) {
            corpoProps.appendChild(el('p', 'studio__tl-vazio', 'Nenhum clipe selecionado. Use as setas na área de pistas.'));
        } else {
            const taxa = projeto.sampleRate;
            corpoProps.appendChild(el('p', 'studio__tl-propriedade-titulo', rotuloClipe(c)));
            if (selecionados.size > 1) {
                corpoProps.appendChild(el('p', 'studio__tl-dica', `${selecionados.size} clipes selecionados; os campos abaixo mostram o clipe em foco e só editam com um clipe selecionado.`));
            }
            const fim = fimDoIntervalo(c.startFrame, c.durationFrames);
            /** @type {Record<string, string>} */
            const rotulos = {
                startFrame: 'Início (quadros)',
                durationFrames: 'Duração (quadros)',
                gain: 'Ganho',
                fadeIn: 'Fade in (quadros)',
                fadeOut: 'Fade out (quadros)',
            };
            linhaNumerica(corpoProps, rotulos.startFrame, String(c.startFrame), { campo: 'startFrame', clipeId: c.id });
            linhaNumerica(corpoProps, rotulos.durationFrames, String(c.durationFrames), { campo: 'durationFrames', clipeId: c.id });
            linhaNumerica(corpoProps, 'Fim exclusivo (quadros)', fim === null ? '—' : String(fim));
            linhaNumerica(corpoProps, 'Deslocamento na fonte (quadros)', String(c.sourceOffsetFrame));
            for (const campo of CAMPOS_EDITAVEIS) {
                if (campo === 'startFrame' || campo === 'durationFrames') continue;
                linhaNumerica(corpoProps, rotulos[campo], String(/** @type {any} */ (c)[campo]), { campo, clipeId: c.id });
            }
            corpoProps.appendChild(el('p', 'studio__tl-dica', `Início em ${formatarQuadroComoTempo(c.startFrame, taxa)}.`));
            const ir = botao('Ir ao início do clipe', 'Centralizar a vista no início do clipe selecionado', 'ir-clipe');
            ir.addEventListener('click', () => {
                vista = centralizarEmQuadro(vista, c.startFrame, larguraPx);
                mudouVista();
            }, { signal });
            corpoProps.appendChild(ir);
        }
        if (sessao) corpoProps.appendChild(el('p', 'studio__tl-dica studio__tl-aviso-historico', sessao.aviso));
    }

    /** @type {ReturnType<typeof montarMixer> | null} */
    let mixer = null;

    function renderizarMixer() {
        if (mixer) mixer.atualizarProjeto(projeto);
        else {
            mixer = montarMixer({
                host: slotMixer,
                projeto,
                sessao,
                editavel,
                solo: opcoes.solo ?? { ids: new Set(), aoMudar: () => {} },
                reproducao: reproducao && opcoes.medicao ? { lerPicos: opcoes.medicao.lerPicos, obterEstado: reproducao.obterEstado, aoMudarEstado: reproducao.aoMudarEstado } : null,
                mensagem: mostrarMensagem,
                aoEditar: (doc) => atualizarProjeto(doc),
                signal,
            });
        }
        slotGrupos.textContent = '';
        for (const g of projeto.groups) {
            const b = botao(`Selecionar grupo ${g.name}`, `Selecionar todos os clipes do grupo ${g.name}`, 'selecionar-grupo');
            b.addEventListener('click', () => {
                const ids = clipesDoGrupo(projeto, g.id);
                selecionados = new Set(ids);
                selecionado = ids[0] ?? null;
                mostrarMensagem(ids.length > 0 ? `${ids.length} clipe(s) do grupo ${g.name} selecionados.` : `O grupo ${g.name} não tem clipes.`);
                mudouVista();
            }, { signal });
            slotGrupos.appendChild(b);
        }
    }

    function atualizarBarra() {
        const j = janelaVisivel(vista, larguraPx);
        leituraJanela.textContent =
            `Visível: quadros ${j.inicioFrame} a ${j.fimFrame} (${formatarQuadroComoTempo(j.inicioFrame, projeto.sampleRate)}) · ` +
            `${Number(vista.quadrosPorPixel.toPrecision(4))} quadros/px`;
        if (document.activeElement !== inputZoom) inputZoom.value = String(Number(vista.quadrosPorPixel.toPrecision(4)));
    }

    function renderizar() {
        if (destruida) return;
        medirLargura();
        vista = normalizarVista(vista, larguraPx);
        if (quadroPendente !== null) {
            vista = centralizarEmQuadro(vista, quadroPendente, larguraPx);
            quadroPendente = null;
        }
        renderizarRegua();
        renderizarClipes();
        renderizarPropriedades();
        atualizarBarra();
        atualizarBarraEdicao();
        atualizarSelecaoRegua();
        atualizarBarraTransporte();
        const xPlayhead = quadroParaPixel(playhead, vista);
        linhaPlayhead.hidden = xPlayhead < 0 || xPlayhead > larguraPx;
        linhaPlayhead.style.left = `${(cantoRegua.offsetWidth || 130) + xPlayhead}px`;
    }

    function mudouVista() {
        agendarRender();
        agendarPersistencia();
    }

    // ---------- operações (as mesmas por teclado, botões e campos numéricos) ----------

    /**
     * @param {string | null} id
     * @param {{ focar?: boolean }} [op]
     */
    function selecionar(id, op = {}) {
        selecionado = id && projeto.clips.some((c) => c.id === id) ? id : null;
        selecionados = new Set(selecionado ? [selecionado] : []);
        const c = selecionado ? projeto.clips.find((x) => x.id === selecionado) : null;
        if (c) {
            const j = janelaVisivel(vista, larguraPx);
            const fim = fimDoIntervalo(c.startFrame, c.durationFrames) ?? c.startFrame + 1;
            if (c.startFrame >= j.fimFrame || fim <= j.inicioFrame) quadroPendente = c.startFrame;
        }
        if (op.focar) focarAposRender = true;
        mudouVista();
    }

    /** @param {number} fator */
    function zoomNoCentro(fator) {
        vista = aplicarZoomAncorado(vista, fator, larguraPx / 2, larguraPx);
        mudouVista();
    }

    /** @param {import('./geometria.mjs').DirecaoNavegacao} direcao */
    function navegar(direcao) {
        const id = proximoClipeNavegacao(projeto, selecionado, direcao);
        if (id) selecionar(id, { focar: true });
    }

    /** @param {string} texto @param {boolean} [erro] */
    function mostrarMensagem(texto, erro = false) {
        mensagem.textContent = texto;
        mensagem.dataset.erro = erro ? '1' : '0';
    }

    /** IDs selecionados na ordem do documento. */
    function idsSelecionados() {
        return projeto.clips.filter((c) => selecionados.has(c.id)).map((c) => c.id);
    }

    /**
     * Executa um plano de `gestos.mjs` pela sessão (mesmo caminho do mouse, teclado e campos).
     * @param {{ ok: true, comando: Record<string, any> } | { ok: false, erro: { mensagem: string } }} plano
     * @param {string} rotulo
     * @returns {boolean}
     */
    function executarPlano(plano, rotulo) {
        if (!sessao || !editavel()) {
            mostrarMensagem('Projeto somente leitura: edição indisponível.', true);
            return false;
        }
        if (!plano.ok) {
            mostrarMensagem(plano.erro.mensagem, true);
            return false;
        }
        const r = sessao.executar(plano.comando, rotulo);
        if (!r.ok) {
            mostrarMensagem(r.erro.mensagem, true);
            return false;
        }
        mostrarMensagem(`${rotulo} concluído.`);
        atualizarProjeto(r.documento);
        if (r.criados.length > 0) {
            selecionados = new Set(r.criados);
            selecionado = r.criados[0];
        }
        return true;
    }

    function passoAtual() {
        return passoDaRegua(vista.quadrosPorPixel, projeto.sampleRate);
    }

    function opcoesSeguintes() {
        return {
            deslocarSeguintes,
            snap: snapAtivo ? { ativo: true, toleranciaFrames: Math.round(8 * vista.quadrosPorPixel) } : null,
        };
    }

    /** @param {number} direcao */
    function moverPorPasso(direcao) {
        executarPlano(planejarMoverPorPasso(projeto, idsSelecionados(), direcao, passoAtual(), opcoesSeguintes()), 'Mover');
    }
    function dividirNoPlayhead() {
        executarPlano(planejarDividirNoQuadro(projeto, idsSelecionados(), playhead), 'Dividir');
    }
    function excluirSelecao() {
        if (executarPlano(planejarExcluir(idsSelecionados()), 'Excluir')) {
            selecionados = new Set();
            selecionado = null;
            mudouVista();
        }
    }
    function duplicarSelecao() {
        executarPlano(planejarDuplicar(idsSelecionados()), 'Duplicar');
    }
    function desfazer() {
        if (!sessao) return;
        const r = sessao.desfazer();
        if (r.ok) {
            mostrarMensagem('Edição desfeita.');
            atualizarProjeto(/** @type {any} */ (r).documento);
        } else {
            mostrarMensagem(r.erro.mensagem, true);
        }
    }
    function refazer() {
        if (!sessao) return;
        const r = sessao.refazer();
        if (r.ok) {
            mostrarMensagem('Edição refeita.');
            atualizarProjeto(/** @type {any} */ (r).documento);
        } else {
            mostrarMensagem(r.erro.mensagem, true);
        }
    }

    /** @param {number} quadro */
    function definirPlayhead(quadro) {
        if (!Number.isSafeInteger(quadro) || quadro < 0) return;
        playhead = quadro;
        inputPlayhead.value = String(quadro);
        inputPlayhead.setAttribute('aria-invalid', 'false');
        agendarRender();
    }

    /** Segue a posição da prévia: atualiza só a linha (leve) e rola a vista se o playhead sair dela. */
    function seguirPosicao(/** @type {number} */ quadro) {
        if (!Number.isSafeInteger(quadro) || quadro < 0 || destruida) return;
        playhead = quadro;
        if (document.activeElement !== inputPlayhead) inputPlayhead.value = String(quadro);
        const j = janelaVisivel(vista, larguraPx);
        if (quadro < j.inicioFrame || quadro >= j.fimFrame) {
            vista = normalizarVista({ ...vista, inicioFrame: Math.max(0, quadro - Math.round(larguraPx * 0.1 * vista.quadrosPorPixel)) }, larguraPx);
            mudouVista();
            return;
        }
        linhaPlayhead.hidden = false;
        linhaPlayhead.style.left = `${(cantoRegua.offsetWidth || 130) + quadroParaPixel(quadro, vista)}px`;
    }

    function atualizarSelecaoRegua() {
        if (!selecaoRegua) {
            faixaSelecao.hidden = true;
            return;
        }
        const x0 = Math.max(0, quadroParaPixel(selecaoRegua.inicioFrame, vista));
        const x1 = Math.min(larguraPx, quadroParaPixel(selecaoRegua.fimFrame, vista));
        faixaSelecao.hidden = x1 <= x0;
        faixaSelecao.style.left = `${x0}px`;
        faixaSelecao.style.width = `${Math.max(0, x1 - x0)}px`;
        faixaSelecao.title = `Seleção: quadros ${selecaoRegua.inicioFrame} a ${selecaoRegua.fimFrame}`;
    }

    /** @param {{ inicioFrame: number, fimFrame: number } | null} sel */
    function definirSelecaoRegua(sel) {
        selecaoRegua = sel;
        inputSelIni.value = sel ? String(sel.inicioFrame) : '';
        inputSelFim.value = sel ? String(sel.fimFrame) : '';
        inputSelIni.setAttribute('aria-invalid', 'false');
        inputSelFim.setAttribute('aria-invalid', 'false');
        agendarRender();
    }

    function atualizarBarraTransporte() {
        if (!reproducao) return;
        const st = reproducao.obterEstado();
        const tocando = st.estado === 'tocando';
        btnTocar.textContent = tocando ? 'Pausar' : 'Tocar';
        btnTocar.setAttribute('aria-label', tocando ? 'Pausar a prévia (Espaço)' : 'Tocar a seleção da régua, ou do playhead ao fim (Espaço)');
        btnTocar.disabled = st.estado === 'preparando' || st.estado === 'fechado';
        btnParar.disabled = st.estado === 'parado' || st.estado === 'fechado';
    }

    /** Intervalo que "Tocar" usaria agora (mesma regra para botão, Espaço e teste). */
    function obterIntervaloTocar() {
        const r = escolherIntervaloTocar({ selecao: selecaoRegua, playhead, fimClipes: fimDosClipes(projeto.clips) });
        return r.ok ? { ...r, posicaoFrame: playhead } : r;
    }

    function atualizarBarraEdicao() {
        const pode = editavel();
        const tem = selecionados.size > 0;
        btnDesfazer.disabled = !pode || !sessao?.podeDesfazer();
        btnRefazer.disabled = !pode || !sessao?.podeRefazer();
        for (const b of [btnRecuar, btnAvancar, btnDividir, btnDuplicar, btnExcluir]) b.disabled = !pode || !tem;
        btnCrossfade.disabled = !pode || selecionados.size !== 2;
        selCurva.disabled = !pode;
        chkSeguintes.disabled = !pode;
        chkSnap.disabled = !pode;
        barraEdicao.hidden = !sessao;
    }

    /** Aplica a prévia do arrasto como deslocamento visual; nada é gravado. */
    function aplicarPrevia() {
        pistas.querySelectorAll('.studio__tl-clipe').forEach((n) => {
            const e = /** @type {HTMLElement} */ (n);
            const p = gestoAtivo?.previa;
            const dentro = p && e.dataset.clipeId && p.ids.includes(e.dataset.clipeId);
            e.style.transform = dentro && !p.recusado ? `translateX(${(p.delta / vista.quadrosPorPixel).toFixed(2)}px)` : '';
            e.classList.toggle('studio__tl-clipe--previa', Boolean(dentro));
            e.classList.toggle('studio__tl-clipe--recusado', Boolean(dentro && p.recusado));
        });
    }

    function cancelarGesto() {
        if (!gestoAtivo) return false;
        const eraIniciado = gestoAtivo.iniciado;
        gestoAtivo.gesto.cancelar();
        gestoAtivo = null;
        aplicarPrevia();
        if (eraIniciado) {
            suprimirClique = true;
            mostrarMensagem('Arrasto cancelado: nada foi salvo.');
        }
        return eraIniciado;
    }

    btnDesfazer.addEventListener('click', desfazer, { signal });
    btnRefazer.addEventListener('click', refazer, { signal });
    btnRecuar.addEventListener('click', () => moverPorPasso(-1), { signal });
    btnAvancar.addEventListener('click', () => moverPorPasso(1), { signal });
    btnDividir.addEventListener('click', dividirNoPlayhead, { signal });
    btnDuplicar.addEventListener('click', duplicarSelecao, { signal });
    btnCrossfade.addEventListener('click', () => {
        const curva = selCurva.value === 'potencia-constante' ? 'potencia-constante' : 'linear';
        executarPlano(planejarCrossfade(idsSelecionados(), curva), 'Crossfade');
    }, { signal });
    btnExcluir.addEventListener('click', excluirSelecao, { signal });
    chkSeguintes.addEventListener('change', () => { deslocarSeguintes = chkSeguintes.checked; }, { signal });
    chkSnap.addEventListener('change', () => { snapAtivo = chkSnap.checked; }, { signal });
    function aplicarPlayheadDigitado() {
        const q = lerQuadroDigitado(inputPlayhead.value);
        inputPlayhead.setAttribute('aria-invalid', q === null ? 'true' : 'false');
        if (q !== null) definirPlayhead(q);
    }
    inputPlayhead.addEventListener('change', aplicarPlayheadDigitado, { signal });
    inputPlayhead.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            aplicarPlayheadDigitado();
        }
    }, { signal });
    // Régua: clique move o playhead (e busca na prévia), Shift+clique ou arrasto marca o intervalo.
    regua.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const ret = regua.getBoundingClientRect();
        const q = pixelParaQuadro(e.clientX - ret.left, vista);
        if (e.shiftKey) {
            const sel = normalizarSelecaoRegua(playhead, q);
            definirSelecaoRegua(sel);
            if (!sel) mostrarMensagem('Seleção vazia: escolha um quadro diferente do playhead.', true);
            return;
        }
        arrastoRegua = { x0: e.clientX, q0: q, pointerId: e.pointerId, iniciado: false };
        try { regua.setPointerCapture(e.pointerId); } catch { /* ambiente sem captura */ }
    }, { signal });
    regua.addEventListener('pointermove', (e) => {
        if (!arrastoRegua || arrastoRegua.pointerId !== e.pointerId) return;
        if (!arrastoRegua.iniciado && Math.abs(e.clientX - arrastoRegua.x0) < 4) return;
        arrastoRegua.iniciado = true;
        const ret = regua.getBoundingClientRect();
        definirSelecaoRegua(normalizarSelecaoRegua(arrastoRegua.q0, pixelParaQuadro(e.clientX - ret.left, vista)));
    }, { signal });
    const fimArrastoRegua = (/** @type {PointerEvent} */ e) => {
        const a = arrastoRegua;
        if (!a || a.pointerId !== e.pointerId) return;
        arrastoRegua = null;
        if (!a.iniciado && e.type === 'pointerup') {
            definirPlayhead(a.q0);
            if (reproducao) reproducao.buscar(a.q0);
        }
    };
    regua.addEventListener('pointerup', fimArrastoRegua, { signal });
    regua.addEventListener('pointercancel', () => { arrastoRegua = null; }, { signal });

    function aplicarSelecaoDigitada() {
        const a = lerQuadroDigitado(inputSelIni.value);
        const b = lerQuadroDigitado(inputSelFim.value);
        inputSelIni.setAttribute('aria-invalid', a === null ? 'true' : 'false');
        inputSelFim.setAttribute('aria-invalid', b === null ? 'true' : 'false');
        if (a === null || b === null) {
            mostrarMensagem('Informe início e fim como números inteiros de quadros.', true);
            return;
        }
        const sel = normalizarSelecaoRegua(a, b);
        if (!sel) {
            mostrarMensagem('A seleção precisa ter início diferente do fim.', true);
            return;
        }
        definirSelecaoRegua(sel);
        mostrarMensagem(`Seleção marcada: quadros ${sel.inicioFrame} a ${sel.fimFrame}.`);
    }
    btnSelAplicar.addEventListener('click', aplicarSelecaoDigitada, { signal });
    for (const campo of [inputSelIni, inputSelFim]) {
        campo.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                aplicarSelecaoDigitada();
            }
        }, { signal });
    }
    btnSelLimpar.addEventListener('click', () => {
        definirSelecaoRegua(null);
        mostrarMensagem('Seleção da régua limpa.');
    }, { signal });
    btnTocar.addEventListener('click', () => { void reproducao?.alternar(); }, { signal });
    btnRenderizar.addEventListener('click', () => opcoes.aoRenderizar?.(), { signal });
    btnParar.addEventListener('click', () => { void reproducao?.parar(); }, { signal });
    chkRepetir.addEventListener('change', () => { void reproducao?.definirRepetir(chkRepetir.checked); }, { signal });
    const cancelarPosicao = reproducao ? reproducao.aoMudarPosicao(seguirPosicao) : null;
    const cancelarEstadoReproducao = reproducao ? reproducao.aoMudarEstado(() => agendarRender()) : null;

    btnMenos.addEventListener('click', () => zoomNoCentro(FATOR_ZOOM_PASSO), { signal });
    btnMais.addEventListener('click', () => zoomNoCentro(1 / FATOR_ZOOM_PASSO), { signal });
    btnAjustar.addEventListener('click', () => {
        vista = ajustarVistaAoIntervalo(0, Math.max(1, fimDosClipes(projeto.clips)), larguraPx);
        mudouVista();
    }, { signal });
    btnInicio.addEventListener('click', () => {
        vista = normalizarVista({ ...vista, inicioFrame: 0 }, larguraPx);
        mudouVista();
    }, { signal });

    function irParaQuadroDigitado() {
        const q = lerQuadroDigitado(inputQuadro.value);
        inputQuadro.setAttribute('aria-invalid', q === null ? 'true' : 'false');
        if (q === null) return;
        vista = centralizarEmQuadro(vista, q, larguraPx);
        mudouVista();
    }
    btnIr.addEventListener('click', irParaQuadroDigitado, { signal });
    inputQuadro.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            irParaQuadroDigitado();
        }
    }, { signal });

    function aplicarZoomDigitado() {
        const n = Number(inputZoom.value.trim().replace(',', '.'));
        const ok = Number.isFinite(n) && n > 0;
        inputZoom.setAttribute('aria-invalid', ok ? 'false' : 'true');
        if (!ok) return;
        vista = definirZoomAncorado(vista, n, larguraPx / 2, larguraPx);
        mudouVista();
    }
    btnZoom.addEventListener('click', aplicarZoomDigitado, { signal });
    inputZoom.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            aplicarZoomDigitado();
        }
    }, { signal });

    // Teclado local: ouve só dentro da timeline (nada global); campos editáveis ficam intactos.
    centro.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && gestoAtivo) {
            // Cancela o arrasto sem sair do Studio e sem gravar revisão.
            e.preventDefault();
            e.stopPropagation();
            cancelarGesto();
            return;
        }
        if (e.defaultPrevented || alvoEditavel(/** @type {any} */ (e.target))) return;
        if (sessao && e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
            e.preventDefault();
            moverPorPasso(e.key === 'ArrowRight' ? 1 : -1);
            return;
        }
        if (sessao && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd') {
            e.preventDefault();
            duplicarSelecao();
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        /** @type {Record<string, () => void>} */
        const mapa = {
            ArrowLeft: () => navegar('anterior'),
            ArrowRight: () => navegar('proximo'),
            ArrowUp: () => navegar('acima'),
            ArrowDown: () => navegar('abaixo'),
            '+': () => zoomNoCentro(1 / FATOR_ZOOM_PASSO),
            '=': () => zoomNoCentro(1 / FATOR_ZOOM_PASSO),
            '-': () => zoomNoCentro(FATOR_ZOOM_PASSO),
            PageUp: () => { vista = deslocarVista(vista, -larguraPx * 0.8, larguraPx); mudouVista(); },
            PageDown: () => { vista = deslocarVista(vista, larguraPx * 0.8, larguraPx); mudouVista(); },
            Home: () => { vista = normalizarVista({ ...vista, inicioFrame: 0 }, larguraPx); mudouVista(); },
            End: () => {
                vista = centralizarEmQuadro(vista, fimDosClipes(projeto.clips), larguraPx);
                mudouVista();
            },
            '0': () => btnAjustar.click(),
            s: () => { if (sessao) dividirNoPlayhead(); },
            S: () => { if (sessao) dividirNoPlayhead(); },
            Delete: () => { if (sessao) excluirSelecao(); },
            Backspace: () => { if (sessao) excluirSelecao(); },
            Enter: () => {
                const t = e.target;
                if (t instanceof HTMLElement && t.dataset.clipeId) selecionar(t.dataset.clipeId, { focar: true });
            },
        };
        const acao = mapa[e.key];
        if (!acao) return;
        // Enter/Espaço em botões da barra mantêm o comportamento nativo.
        if (e.key === 'Enter' && !(e.target instanceof HTMLElement && e.target.dataset.clipeId)) return;
        e.preventDefault();
        acao();
    }, { signal });

    // Clique em clipe seleciona; arrasto na área de pistas rola (navegação, não edição).
    pistas.addEventListener('click', (e) => {
        if (suprimirClique) {
            suprimirClique = false;
            return;
        }
        const t = e.target instanceof Element ? e.target.closest('[data-clipe-id]') : null;
        if (!(t instanceof HTMLElement) || !t.dataset.clipeId) return;
        const id = t.dataset.clipeId;
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
            // Alterna o clipe na seleção múltipla.
            if (selecionados.has(id)) selecionados.delete(id);
            else selecionados.add(id);
            selecionado = selecionados.has(id) ? id : ([...selecionados][0] ?? null);
            focarAposRender = true;
            mudouVista();
            return;
        }
        selecionar(id, { focar: true });
    }, { signal });

    pistas.addEventListener('scroll', () => {
        scrollPistas = pistas.scrollTop;
        agendarPersistencia();
    }, { signal });

    pistas.addEventListener('wheel', (e) => {
        if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            const ret = pistas.getBoundingClientRect();
            const ancora = e.clientX - ret.left - cantoRegua.offsetWidth;
            vista = aplicarZoomAncorado(vista, e.deltaY > 0 ? FATOR_ZOOM_RODA : 1 / FATOR_ZOOM_RODA, ancora, larguraPx);
            mudouVista();
        } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
            e.preventDefault();
            vista = deslocarVista(vista, e.deltaX || e.deltaY, larguraPx);
            mudouVista();
        }
    }, { signal, passive: false });

    /** @type {{ x: number, inicio: number, id: number } | null} */
    let arrasto = null;
    pistas.addEventListener('pointerdown', (e) => {
        const noClipe = e.target instanceof Element ? e.target.closest('[data-clipe-id]') : null;
        if (noClipe instanceof HTMLElement && noClipe.dataset.clipeId && e.button === 0 && sessao && editavel() && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
            const id = noClipe.dataset.clipeId;
            const ids = selecionados.has(id) ? idsSelecionados() : [id];
            gestoAtivo = {
                gesto: criarGestoArrasto({
                    projeto,
                    clipeIds: ids,
                    xInicial: e.clientX,
                    quadrosPorPixel: vista.quadrosPorPixel,
                    deslocarSeguintes,
                    snap: snapAtivo ? { ativo: true } : null,
                }),
                ids,
                x0: e.clientX,
                pointerId: e.pointerId,
                iniciado: false,
                previa: null,
            };
            try { pistas.setPointerCapture(e.pointerId); } catch { /* ambiente sem captura */ }
            return;
        }
        if (e.button !== 0 || noClipe) return;
        arrasto = { x: e.clientX, inicio: vista.inicioFrame, id: e.pointerId };
        try { pistas.setPointerCapture(e.pointerId); } catch { /* ambiente sem captura */ }
    }, { signal });
    pistas.addEventListener('pointermove', (e) => {
        if (gestoAtivo && gestoAtivo.pointerId === e.pointerId) {
            if (!gestoAtivo.iniciado && Math.abs(e.clientX - gestoAtivo.x0) < 4) return;
            gestoAtivo.iniciado = true;
            const plano = gestoAtivo.gesto.atualizar(e.clientX);
            if (plano && plano.ok) {
                gestoAtivo.previa = { delta: plano.deltaFrames, ids: [...plano.afetados, ...plano.deslocados], recusado: false };
                mostrarMensagem(`Mover ${plano.deltaFrames >= 0 ? '+' : ''}${plano.deltaFrames} quadros${plano.snap ? ' (snap a marcador)' : ''}. Esc cancela.`);
            } else {
                gestoAtivo.previa = { delta: 0, ids: gestoAtivo.ids, recusado: true };
                if (plano && !plano.ok) mostrarMensagem(plano.erro.mensagem, true);
            }
            aplicarPrevia();
            return;
        }
        if (!arrasto || arrasto.id !== e.pointerId) return;
        const base = { inicioFrame: arrasto.inicio, quadrosPorPixel: vista.quadrosPorPixel };
        vista = deslocarVista(base, arrasto.x - e.clientX, larguraPx);
        mudouVista();
    }, { signal });
    const fimArrasto = () => { arrasto = null; };
    pistas.addEventListener('pointerup', (e) => {
        if (gestoAtivo && gestoAtivo.pointerId === e.pointerId) {
            const g = gestoAtivo;
            gestoAtivo = null;
            if (g.iniciado) {
                suprimirClique = true;
                const plano = g.gesto.confirmar();
                aplicarPrevia();
                if (executarPlano(plano, 'Mover')) {
                    selecionados = new Set(g.ids);
                    selecionado = g.ids[0] ?? null;
                    mudouVista();
                }
            }
            return;
        }
        fimArrasto();
    }, { signal });
    pistas.addEventListener('pointercancel', () => {
        cancelarGesto();
        fimArrasto();
    }, { signal });
    pistas.addEventListener('lostpointercapture', () => {
        if (gestoAtivo) cancelarGesto();
    }, { signal });

    detProps.addEventListener('toggle', () => {
        propriedadesAbertas = detProps.open;
        agendarPersistencia();
    }, { signal });
    detMixer.addEventListener('toggle', () => {
        mixerAberto = detMixer.open;
        agendarPersistencia();
    }, { signal });

    const cancelarPicos = picos ? picos.aoMudar(() => agendarRender()) : null;

    if (typeof ResizeObserver === 'function') {
        observador = new ResizeObserver(() => {
            const antes = larguraPx;
            medirLargura();
            if (larguraPx !== antes) agendarRender();
        });
        observador.observe(regua);
    }

    // ---------- ciclo de vida ----------

    function destruir() {
        if (destruida) return;
        persistirAgora();
        destruida = true;
        if (rafId) {
            if (rafUsaTimeout) clearTimeout(rafId);
            else if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
            rafId = 0;
        }
        observador?.disconnect();
        observador = null;
        cancelarPicos?.();
        cancelarPosicao?.();
        cancelarEstadoReproducao?.();
        host.textContent = '';
    }
    signal.addEventListener('abort', destruir, { once: true });

    /**
     * Troca o documento exibido preservando a vista quando o projeto é o mesmo.
     * @param {Projeto} novo
     */
    function atualizarProjeto(novo) {
        if (destruida) return;
        const mesmo = novo.id === projeto.id;
        projeto = novo;
        recalcularIndices();
        if (!mesmo) {
            medirLargura();
            restaurarVista();
        } else {
            const existentes = new Set(projeto.clips.map((c) => c.id));
            selecionados = new Set([...selecionados].filter((id) => existentes.has(id)));
            if (!selecionado || !existentes.has(selecionado)) selecionado = [...selecionados][0] ?? null;
        }
        renderizarFontes();
        renderizarPistas();
        renderizarMixer();
        agendarRender();
    }

    recalcularIndices();
    medirLargura();
    restaurarVista();
    renderizarFontes();
    renderizarPistas();
    renderizarMixer();
    renderizar();

    return {
        atualizarProjeto,
        destruir,
        /** Estado atual da vista (cópia), para testes e diagnóstico. */
        obterEstado() {
            return {
                vista: { ...vista },
                selecionado,
                larguraPx,
                janela: janelaVisivel(vista, larguraPx),
            };
        },
        desfazer,
        refazer,
        obterIntervaloTocar,
        /** Seleção atual da régua (cópia) ou null. */
        obterSelecaoRegua: () => (selecaoRegua ? { ...selecaoRegua } : null),
        mostrarMensagem,
        definirPlayhead,
        obterPlayhead: () => playhead,
        pixelParaQuadro: (/** @type {number} */ px) => pixelParaQuadro(px, vista),
        quadroParaPixel: (/** @type {number} */ q) => quadroParaPixel(q, vista),
    };
}
