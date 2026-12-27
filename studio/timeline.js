// @ts-check
// Timeline do Studio: fontes, régua e pistas em quadros inteiros, propriedades e mixer.
// Só desenha a janela visível e lê metadados; a vista (zoom, rolagem, seleção) é guardada por
// projeto fora do documento musical.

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
import { valorEfetivo } from './automacao.mjs';
import {
    FAIXA_AUTOMACAO,
    curvaVisivel,
    planejarApagarPontos,
    planejarCriarPonto,
    planejarInterpolacao,
    planejarMoverPontos,
    planejarPropriedadePonto,
    pontosVisiveis,
    valorParaY,
    yParaValor,
} from './automacao-gestos.mjs';
import { resumirColunas } from './picos.mjs';
import { montarMixer } from './mixer.js';
import { marcarControle as M } from './modo.mjs';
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
const ALTURA_AUTOMACAO_PX = 64;
const NS_SVG = 'http://www.w3.org/2000/svg';
const ROTULO_PARAMETRO = { gain: 'Ganho', pan: 'Pan' };

/** @typedef {import('./projeto.mjs').ProjetoStudioV1} Projeto */
/** @typedef {Pick<Storage, 'getItem' | 'setItem'>} Armazenamento */

/**
 * @typedef {Object} OpcoesTimeline
 * @property {HTMLElement} host Contêiner que receberá a timeline.
 * @property {Projeto} projeto Documento em quadros (somente leitura aqui).
 * @property {AbortSignal} signal Desmonta a timeline e seus listeners ao abortar.
 * @property {Armazenamento | null} [armazenamento] Padrão: `localStorage`, se acessível.
 * @property {ReturnType<typeof import('./gestos.mjs').criarSessaoEdicao> | null} [sessao] Sem ela a timeline é só de leitura.
 * @property {{
 *   tocar: () => Promise<unknown>, alternar: () => Promise<unknown>, pausar: () => unknown, parar: () => Promise<unknown>,
 *   definirRepetir: (v: boolean) => Promise<unknown>, buscar: (quadro: number) => boolean,
 *   obterEstado: () => { estado: string, posicaoFrame: number, mensagem: string | null },
 *   aoMudarEstado: (fn: (s: any) => void) => () => void, aoMudarPosicao: (fn: (p: number) => void) => () => void,
 * } | null} [reproducao] Controle da prévia; sem ele não há botões de reprodução.
 * @property {{ ids: Set<string>, aoMudar: () => void } | null} [solo] Solo de monitoração (fora do documento).
 * @property {{ lerPicos: () => ({ mestre: number, pistas: Record<string, number> } | null) } | null} [medicao] Leitura de pico de amostra do transporte.
 * @property {(() => void) | null} [aoRenderizar] Abre o diálogo de render; sem ele não há botão "Renderizar…".
 * @property {(() => boolean) | null} [podeEditar] Falso em documento somente leitura.
 * @property {import('./picos.js').ServicoPicos | null} [picos] Serviço de picos; sem ele, só placeholder.
 * @property {((args: { host: HTMLElement, projeto: Projeto, sessao: ReturnType<typeof import('./gestos.mjs').criarSessaoEdicao> | null, editavel: () => boolean, mensagem: (texto: string, erro?: boolean) => void, aoEditar: (documento: Projeto) => void, signal: AbortSignal }) => ({ atualizarProjeto: (projeto: Projeto) => void } | null)) | null} [painelStems] Fábrica do painel "Stems sincronizados" (IN03b); sem ela não há painel.
 * @property {((args: { host: HTMLElement, projeto: Projeto, sessao: ReturnType<typeof import('./gestos.mjs').criarSessaoEdicao> | null, editavel: () => boolean, mensagem: (texto: string, erro?: boolean) => void, aoEditar: (documento: Projeto) => void, signal: AbortSignal, localizarFonte: (sourceId: string) => void, obterSelecaoRegua: () => ({ inicioFrame: number, fimFrame: number } | null) }) => ({ atualizarProjeto: (projeto: Projeto) => void } | null)) | null} [painelAdaptativa] Fábrica do painel "Música adaptativa" (MA02b); sem ela não há painel.
 * @property {((args: ArgsPainelPianoRoll) => ({ atualizarProjeto: (projeto: Projeto) => void } | null)) | null} [painelPianoRoll] Fábrica do piano roll (IN11b), montado sob as pistas e alinhado à régua; sem ela não há piano roll.
 */

/**
 * Estado de tempo da timeline compartilhado com o piano roll (a mesma vista em quadros).
 * @typedef {{ vista: import('./geometria.mjs').VistaTimeline, larguraPx: number, playhead: number, selecaoRegua: { inicioFrame: number, fimFrame: number } | null }} EstadoTempoTimeline
 */

/**
 * @typedef {Object} ArgsPainelPianoRoll
 * @property {HTMLElement} host
 * @property {Projeto} projeto
 * @property {ReturnType<typeof import('./gestos.mjs').criarSessaoEdicao> | null} sessao
 * @property {() => boolean} editavel
 * @property {(documento: Projeto) => void} aoEditar
 * @property {AbortSignal} signal
 * @property {Armazenamento | null} armazenamento Mesmo armazenamento da vista da timeline.
 * @property {import('./picos.js').ServicoPicos | null} picos
 * @property {{
 *   obter: () => EstadoTempoTimeline,
 *   definirVista: (vista: import('./geometria.mjs').VistaTimeline) => void,
 *   definirPlayhead: (quadro: number) => void,
 *   definirSelecaoRegua: (sel: { inicioFrame: number, fimFrame: number } | null) => void,
 *   aoMudar: (fn: (estado: EstadoTempoTimeline) => void) => () => void,
 * }} tempo Vista horizontal, playhead e seleção da régua da timeline (zoom e rolagem horizontais são os mesmos).
 */

/** Controle do catálogo de cada campo numérico editável das propriedades que não é do avançado. @type {Record<string, string>} */
const CONTROLE_PROPRIEDADE = { gain: 'prop-ganho', fadeIn: 'prop-fade-in', fadeOut: 'prop-fade-out' };

/** @returns {Armazenamento | null} */
function armazenamentoPadrao() {
    try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
        return null;
    }
}

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string} [classe]
 * @param {string} [texto]
 * @returns {HTMLElementTagNameMap[K]}
 */
function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
}

/**
 * Aplica atributos (`aria-*`, `role`…) e `data-studio-tl` a um elemento.
 * @template {HTMLElement} T
 * @param {T} no
 * @param {Record<string, string>} atributos
 * @param {string} [chave]
 * @returns {T}
 */
function marcar(no, atributos, chave) {
    for (const [k, v] of Object.entries(atributos)) no.setAttribute(k, v);
    if (chave) no.dataset.studioTl = chave;
    return no;
}

/**
 * @param {string} texto
 * @param {string} rotuloAria
 * @param {string} acao
 * @returns {HTMLButtonElement}
 */
function botao(texto, rotuloAria, acao) {
    const b = marcar(el('button', 'mc-botao-leve studio__tl-btn', texto), { 'aria-label': rotuloAria }, acao);
    b.type = 'button';
    b.title = rotuloAria;
    return b;
}

/**
 * Campo de texto da barra (`data-studio-tl=chave`).
 * @param {string} chave
 * @param {string} rotuloAria
 * @param {'numeric' | 'decimal'} modo
 */
function entradaTexto(chave, rotuloAria, modo) {
    const i = marcar(el('input', 'studio__tl-input'), { 'aria-label': rotuloAria }, chave);
    i.type = 'text';
    i.inputMode = modo;
    return i;
}

/**
 * Checkbox com rótulo.
 * @param {string} chave
 * @param {string} texto
 * @returns {{ rotulo: HTMLLabelElement, chk: HTMLInputElement }}
 */
function caixaMarcacao(chave, texto) {
    const chk = marcar(el('input'), {}, chave);
    chk.type = 'checkbox';
    const rotulo = el('label', 'studio__tl-campo');
    rotulo.append(chk, ` ${texto}`);
    return { rotulo, chk };
}

/**
 * @param {string} texto
 * @param {HTMLElement} controle
 */
function rotuloCampo(texto, controle) {
    const r = el('label', 'studio__tl-campo', texto);
    r.appendChild(controle);
    return r;
}

/** @param {string} rotuloAria @param {HTMLElement[]} filhos @param {string} [classeExtra] */
function barraFerramentas(rotuloAria, filhos, classeExtra = '') {
    const b = marcar(el('div', `studio__tl-barra mc-barra ${classeExtra}`.trim()), { role: 'toolbar', 'aria-label': rotuloAria });
    b.append(...filhos);
    return b;
}

/** Executa `fn` ao pressionar Enter no campo. @param {HTMLElement} campo @param {() => void} fn @param {AbortSignal} signal */
function aoEnter(campo, fn, signal) {
    campo.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        fn();
    }, { signal });
}

/** @param {HTMLElement} no @param {number} pointerId */
function capturarPonteiro(no, pointerId) {
    try { no.setPointerCapture(pointerId); } catch { /* ambiente sem captura */ }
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
    /** @type {'gain' | 'pan' | null} Parâmetro cuja lane de automação aparece em cada pista. */
    let paramAuto = null;
    /** @type {{ pistaId: string, parametro: 'gain' | 'pan', frames: Set<number> } | null} Pontos selecionados (uma lane por vez). */
    let selPontos = null;
    /** @type {{ pistaId: string, parametro: 'gain' | 'pan', frame: number } | null} */
    let focarPonto = null;
    /** @type {{ pistaId: string, parametro: 'gain' | 'pan', frames: number[], x0: number, y0: number, pointerId: number, iniciado: boolean, dx: number, dy: number } | null} */
    let gestoPonto = null;

    const picos = opcoes.picos ?? null;
    const sessao = opcoes.sessao ?? null;
    const reproducao = opcoes.reproducao ?? null;
    const editavel = () => Boolean(sessao) && (opcoes.podeEditar ? opcoes.podeEditar() : true);

    host.textContent = '';
    const raiz = marcar(el('section', 'studio__timeline'), { 'aria-label': 'Timeline do projeto' }, 'raiz');

    // Biblioteca de fontes (à esquerda).
    const biblioteca = marcar(el('aside', 'studio__tl-biblioteca mc-papel mc-papel--leve'), { 'aria-label': 'Fontes do projeto' });
    const listaFontes = el('ul', 'studio__tl-fontes mc-rolagem');
    M(biblioteca, 'painel-audios');
    biblioteca.append(el('h3', 'studio__tl-titulo mc-rot', 'Áudios'), listaFontes);

    // Centro: barras, régua e pistas.
    const btnMenos = M(botao('−', 'Afastar (mais tempo visível)', 'zoom-menos'), 'zoom-menos');
    const btnMais = M(botao('+', 'Aproximar (menos tempo visível)', 'zoom-mais'), 'zoom-mais');
    const btnAjustar = M(botao('Ajustar', 'Ajustar o zoom ao projeto inteiro', 'ajustar'), 'zoom-ajustar');
    const btnInicio = M(botao('Início', 'Ir ao início do projeto', 'inicio'), 'inicio');
    const inputQuadro = entradaTexto('quadro', 'Ir ao quadro (número inteiro)', 'numeric');
    const btnIr = M(botao('Ir', 'Centralizar a vista no quadro digitado', 'ir-quadro'), 'ir-quadro-botao');
    const inputZoom = entradaTexto('zoom', 'Zoom em quadros por pixel', 'decimal');
    const btnZoom = M(botao('Aplicar', 'Aplicar o zoom digitado', 'aplicar-zoom'), 'zoom-aplicar');
    const selParamAuto = marcar(el('select', 'studio__tl-input'), { 'aria-label': 'Parâmetro da automação de pista' }, 'automacao-parametro');
    for (const [valor, texto] of [['', 'Nenhuma'], ['gain', 'Ganho'], ['pan', 'Pan']]) {
        const o = el('option', '', texto);
        o.value = valor;
        selParamAuto.appendChild(o);
    }
    const leituraJanela = M(marcar(el('span', 'studio__tl-leitura'), { role: 'status' }, 'janela'), 'janela-leitura');
    const barra = barraFerramentas('Navegação da timeline', [
        btnMenos, btnMais, btnAjustar, btnInicio,
        M(rotuloCampo('Ir ao quadro ', inputQuadro), 'ir-quadro'), btnIr,
        M(rotuloCampo('Zoom (quadros/px) ', inputZoom), 'zoom-valor'), btnZoom,
        M(rotuloCampo('Automação de pista ', selParamAuto), 'automacao-seletor'),
        leituraJanela,
    ]);

    const cantoRegua = el('div', 'studio__tl-canto', 'Pistas');
    const regua = marcar(el('div', 'studio__tl-regua'), { 'aria-hidden': 'true' }, 'regua');
    const linhaRegua = el('div', 'studio__tl-linha-regua');
    linhaRegua.append(cantoRegua, regua);
    const pistas = marcar(el('div', 'studio__tl-pistas'), {
        role: 'group',
        'aria-label': 'Pistas e clipes. Setas navegam entre clipes, mais e menos mudam o zoom, Page Up e Page Down rolam o tempo.',
    }, 'pistas');
    pistas.tabIndex = 0;
    const linhaPlayhead = marcar(el('div', 'studio__tl-playhead'), { 'aria-hidden': 'true' });
    const quadro = el('div', 'studio__tl-quadro');
    quadro.append(linhaRegua, pistas, linhaPlayhead);
    const faixaSelecao = marcar(el('div', 'studio__tl-selecao-regua'), { 'aria-hidden': 'true' });
    faixaSelecao.hidden = true;
    regua.appendChild(faixaSelecao);

    const btnDesfazer = M(botao('Desfazer', 'Desfazer (Ctrl+Z). O histórico vale até fechar o projeto.', 'desfazer'), 'desfazer');
    const btnRefazer = M(botao('Refazer', 'Refazer a edição desfeita (Ctrl+Shift+Z ou Ctrl+Y)', 'refazer'), 'refazer');
    const btnRecuar = M(botao('◀ Passo', 'Mover a seleção um passo da régua para trás (Alt+Seta esquerda)', 'mover-tras'), 'passo-tras');
    const btnAvancar = M(botao('Passo ▶', 'Mover a seleção um passo da régua para frente (Alt+Seta direita)', 'mover-frente'), 'passo-frente');
    const btnDividir = M(botao('Dividir', 'Dividir a seleção no playhead (S)', 'dividir'), 'dividir');
    const btnDuplicar = M(botao('Duplicar', 'Duplicar a seleção (Ctrl+D)', 'duplicar'), 'duplicar');
    const btnExcluir = M(botao('Excluir', 'Excluir a seleção (Delete)', 'excluir'), 'excluir');
    btnExcluir.classList.add('mc-botao-leve--perigo');
    const selCurva = marcar(el('select', 'studio__tl-input'), { 'aria-label': 'Curva do crossfade' }, 'curva-crossfade');
    for (const [valor, texto] of [['linear', 'Linear'], ['potencia-constante', 'Potência constante']]) {
        const o = el('option', '', texto);
        o.value = valor;
        selCurva.appendChild(o);
    }
    const btnCrossfade = M(botao('Crossfade', 'Criar crossfade entre os dois clipes selecionados que se sobrepõem na mesma pista', 'crossfade'), 'crossfade');
    const { rotulo: rotuloSeguintes, chk: chkSeguintes } = caixaMarcacao('deslocar-seguintes', 'Deslocar seguintes');
    M(rotuloSeguintes, 'deslocar-seguintes');
    rotuloSeguintes.title = 'Move também os clipes que vêm depois da edição, nas pistas da seleção.';
    const { rotulo: rotuloSnap, chk: chkSnap } = caixaMarcacao('snap', 'Snap a marcador');
    M(rotuloSnap, 'snap');
    const inputPlayhead = entradaTexto('playhead', 'Posição do playhead em quadros', 'numeric');
    inputPlayhead.value = '0';
    const mensagem = M(marcar(el('span', 'studio__tl-mensagem'), { role: 'status', 'aria-live': 'polite' }, 'mensagem'), 'mensagem-edicao');
    const barraEdicao = barraFerramentas('Edição de clipes', [
        btnDesfazer, btnRefazer, btnRecuar, btnAvancar, btnDividir, btnDuplicar, btnExcluir,
        M(rotuloCampo('Curva ', selCurva), 'curva-crossfade'), btnCrossfade, rotuloSeguintes, rotuloSnap,
        M(rotuloCampo('Playhead (quadro) ', inputPlayhead), 'playhead'), mensagem,
    ], 'studio__tl-barra-edicao');

    const btnPonto = botao('Ponto no playhead', 'Criar ponto de automação no playhead, na pista do ponto ou clipe selecionado', 'ponto-criar');
    const inputPontoFrame = entradaTexto('ponto-frame', 'Quadro ou tempo do ponto de automação (ex.: 4800, 1.5s, 0:02.5)', 'numeric');
    const inputPontoValor = entradaTexto('ponto-valor', 'Valor do ponto de automação (ganho linear ou dB; pan de -1 a 1)', 'decimal');
    const selPontoInterp = marcar(el('select', 'studio__tl-input'), { 'aria-label': 'Interpolação do ponto de automação' }, 'ponto-interpolacao');
    for (const [valor, texto] of [['linear', 'Linear'], ['degrau', 'Degrau']]) {
        const o = el('option', '', texto);
        o.value = valor;
        selPontoInterp.appendChild(o);
    }
    const btnPontoApagar = botao('Apagar ponto', 'Apagar os pontos de automação selecionados (Delete)', 'ponto-apagar');
    const barraAutomacao = barraFerramentas('Automação de pista (não é fade de clipe)', [
        el('strong', 'studio__tl-auto-titulo', 'Automação de pista'),
        btnPonto,
        rotuloCampo('Quadro/tempo ', inputPontoFrame),
        rotuloCampo('Valor ', inputPontoValor),
        rotuloCampo('Interpolação ', selPontoInterp),
        btnPontoApagar,
    ], 'studio__tl-barra-automacao');
    M(barraAutomacao, 'barra-automacao');
    barraAutomacao.hidden = true;

    const btnTocar = M(botao('Tocar', 'Tocar a seleção da régua, ou do playhead ao fim (Espaço)', 'tocar'), 'tocar');
    btnTocar.className = 'mc-botao studio__tl-btn';
    const btnParar = M(botao('Parar', 'Parar a prévia e voltar ao início da seleção', 'parar'), 'parar');
    const { rotulo: rotuloRepetir, chk: chkRepetir } = caixaMarcacao('repetir', 'Repetir seleção');
    M(rotuloRepetir, 'repetir');
    const inputSelIni = entradaTexto('selecao-inicio', 'Início da seleção em quadros', 'numeric');
    const inputSelFim = entradaTexto('selecao-fim', 'Fim exclusivo da seleção em quadros', 'numeric');
    const btnSelAplicar = M(botao('Marcar', 'Marcar o intervalo digitado na régua', 'selecao-aplicar'), 'selecao-marcar');
    const btnSelLimpar = M(botao('Limpar', 'Limpar a seleção da régua', 'selecao-limpar'), 'selecao-limpar');
    const btnRenderizar = M(botao('Gerar áudio…', 'Renderizar o projeto, uma pista, um grupo ou stems em WAV', 'renderizar'), 'gerar-audio');
    const controlesReproducao = [btnTocar, btnParar, rotuloRepetir, M(rotuloCampo('Seleção início ', inputSelIni), 'selecao-inicio'), M(rotuloCampo('fim ', inputSelFim), 'selecao-fim'), btnSelAplicar, btnSelLimpar];
    const barraTransporte = barraFerramentas('Reprodução da prévia', controlesReproducao, 'studio__tl-barra-transporte');
    barraTransporte.hidden = !reproducao && !opcoes.aoRenderizar;
    if (opcoes.aoRenderizar) barraTransporte.append(btnRenderizar);
    if (!reproducao) for (const n of controlesReproducao) n.hidden = true;

    const slotPianoRoll = el('div', 'studio__tl-slot-piano-roll');
    M(slotPianoRoll, 'piano-roll');
    slotPianoRoll.hidden = !opcoes.painelPianoRoll;
    const centro = el('div', 'studio__tl-centro mc-papel');
    centro.append(barra, barraTransporte, barraEdicao, barraAutomacao, quadro, slotPianoRoll);

    // Lateral: propriedades e mixer recolhíveis.
    const corpoProps = el('div', 'studio__tl-painel-corpo');
    const detProps = marcar(el('details', 'studio__tl-painel'), {}, 'propriedades');
    detProps.append(el('summary', 'studio__tl-resumo mc-rot', 'Propriedades'), corpoProps);
    const slotMixer = el('div', 'studio__tl-slot-mixer');
    const slotGrupos = el('div', 'studio__tl-slot-grupos');
    const corpoMixer = el('div', 'studio__tl-painel-corpo');
    corpoMixer.append(slotMixer, slotGrupos);
    const detMixer = marcar(el('details', 'studio__tl-painel'), {}, 'mixer');
    detMixer.append(el('summary', 'studio__tl-resumo mc-rot', 'Mixer'), corpoMixer);
    const slotStems = el('div', 'studio__tl-slot-stems');
    const detStems = marcar(el('details', 'studio__tl-painel'), {}, 'stems');
    detStems.append(el('summary', 'studio__tl-resumo mc-rot', 'Faixas separadas'), slotStems);
    detStems.hidden = !opcoes.painelStems;
    const slotAdaptativa = el('div', 'studio__tl-slot-adaptativa');
    const detAdaptativa = marcar(el('details', 'studio__tl-painel'), {}, 'adaptativa');
    detAdaptativa.append(el('summary', 'studio__tl-resumo mc-rot', 'Música adaptativa'), slotAdaptativa);
    detAdaptativa.hidden = !opcoes.painelAdaptativa;
    const lateral = el('aside', 'studio__tl-lateral mc-rolagem');
    for (const det of [detProps, detMixer, detStems, detAdaptativa]) {
        // O papel fica por fora do <details>: dentro dele, a camada desenhada sumiria com a seção fechada.
        const secao = el('div', 'studio__tl-secao mc-papel mc-papel--leve');
        secao.hidden = det.hidden;
        if (det === detStems) M(secao, 'secao-stems');
        else if (det === detAdaptativa) M(secao, 'secao-adaptativa');
        secao.append(det);
        lateral.append(secao);
    }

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
            // quota ou armazenamento bloqueado: a vista não persiste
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
        'na-fila': 'Desenhando a onda…',
        analisando: 'Desenhando a onda…',
        bloqueado: 'Áudio longo demais para mostrar a onda.',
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
        ctx.fillStyle = getComputedStyle(raiz).color;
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

    /** Valor base da pista para o parâmetro (o que vale antes do primeiro ponto). */
    function baseDaPista(/** @type {import('./projeto.mjs').PistaProjeto} */ pista, /** @type {'gain' | 'pan'} */ parametro) {
        return parametro === 'gain' ? pista.gain : pista.pan;
    }

    /** @param {string} pistaId @param {'gain' | 'pan'} parametro @param {number} frame */
    function pontoSelecionado(pistaId, parametro, frame) {
        return Boolean(selPontos && selPontos.pistaId === pistaId && selPontos.parametro === parametro && selPontos.frames.has(frame));
    }

    function renderizarAutomacao() {
        const ativo = document.activeElement;
        const eraFocado = ativo instanceof HTMLElement && pistas.contains(ativo) && ativo.dataset.pontoFrame !== undefined
            ? { pistaId: ativo.dataset.pistaId ?? '', parametro: /** @type {'gain' | 'pan'} */ (ativo.dataset.parametro), frame: Number(ativo.dataset.pontoFrame) }
            : null;
        const querFocar = focarPonto ?? eraFocado;
        focarPonto = null;
        const janela = janelaVisivel(vista, larguraPx);
        pistas.querySelectorAll('.studio__tl-pista-auto').forEach((n) => {
            const linha = /** @type {HTMLElement} */ (n);
            const lane = /** @type {HTMLElement} */ (linha.querySelector('.studio__tl-auto'));
            lane.textContent = '';
            linha.hidden = !paramAuto;
            const pista = projeto.tracks.find((t) => t.id === lane.dataset.pistaId);
            if (!paramAuto || !pista) return;
            const parametro = paramAuto;
            const cab = /** @type {HTMLElement} */ (linha.firstElementChild);
            cab.textContent = `Automação · ${ROTULO_PARAMETRO[parametro]}`;
            cab.title = `Automação de pista (${ROTULO_PARAMETRO[parametro]}) de ${pista.name}`;
            const base = baseDaPista(pista, parametro);
            const svg = document.createElementNS(NS_SVG, 'svg');
            svg.setAttribute('class', 'studio__tl-auto-svg');
            svg.setAttribute('width', String(larguraPx));
            svg.setAttribute('height', String(ALTURA_AUTOMACAO_PX));
            svg.setAttribute('aria-hidden', 'true');
            const yBase = valorParaY(parametro, base, ALTURA_AUTOMACAO_PX);
            const linhaBase = document.createElementNS(NS_SVG, 'line');
            linhaBase.setAttribute('class', 'studio__tl-auto-base');
            linhaBase.setAttribute('x1', '0');
            linhaBase.setAttribute('x2', String(larguraPx));
            linhaBase.setAttribute('y1', yBase.toFixed(2));
            linhaBase.setAttribute('y2', yBase.toFixed(2));
            const curva = document.createElementNS(NS_SVG, 'polyline');
            curva.setAttribute('class', 'studio__tl-auto-curva');
            curva.setAttribute('points', curvaVisivel(pista.automation, parametro, base, janela)
                .map((v) => `${quadroParaPixel(v.frame, vista).toFixed(2)},${valorParaY(parametro, v.valor, ALTURA_AUTOMACAO_PX).toFixed(2)}`)
                .join(' '));
            svg.append(linhaBase, curva);
            lane.appendChild(svg);
            let primeiro = true;
            for (const pt of pontosVisiveis(pista.automation, parametro, janela)) {
                const sel = pontoSelecionado(pista.id, parametro, pt.frame);
                const b = el('button', 'studio__tl-ponto' + (sel ? ' studio__tl-ponto--selecionado' : ''));
                b.type = 'button';
                b.dataset.pontoFrame = String(pt.frame);
                b.dataset.pistaId = pista.id;
                b.dataset.parametro = parametro;
                b.dataset.interpolacao = pt.interpolacao;
                b.style.left = `${quadroParaPixel(pt.frame, vista).toFixed(2)}px`;
                b.style.top = `${valorParaY(parametro, pt.valor, ALTURA_AUTOMACAO_PX).toFixed(2)}px`;
                b.setAttribute('aria-label', `Ponto de automação de ${ROTULO_PARAMETRO[parametro].toLowerCase()} da pista ${pista.name}, quadro ${pt.frame} (${formatarQuadroComoTempo(pt.frame, projeto.sampleRate)}), valor ${pt.valor}, interpolação ${pt.interpolacao}`);
                b.setAttribute('aria-pressed', sel ? 'true' : 'false');
                b.tabIndex = sel || (primeiro && !selPontos) ? 0 : -1;
                primeiro = false;
                lane.appendChild(b);
            }
        });
        aplicarPreviaPonto();
        if (querFocar) {
            const alvo = pistas.querySelector(`[data-ponto-frame="${querFocar.frame}"][data-pista-id="${CSS.escape(querFocar.pistaId)}"][data-parametro="${querFocar.parametro}"]`);
            if (alvo instanceof HTMLElement) alvo.focus({ preventScroll: true });
        }
    }

    /** Desloca visualmente os pontos arrastados; nada é gravado até soltar. */
    function aplicarPreviaPonto() {
        pistas.querySelectorAll('[data-ponto-frame]').forEach((n) => {
            const b = /** @type {HTMLElement} */ (n);
            const g = gestoPonto;
            const dentro = g && g.iniciado && b.dataset.pistaId === g.pistaId && b.dataset.parametro === g.parametro && g.frames.includes(Number(b.dataset.pontoFrame));
            b.style.transform = dentro ? `translate(calc(-50% + ${g.dx}px), calc(-50% + ${g.dy}px))` : '';
        });
    }

    /** Pista de destino de um ponto novo: a do ponto ou clipe selecionado, senão a primeira. */
    function pistaAlvoAutomacao() {
        if (selPontos) return selPontos.pistaId;
        const clipe = selecionado ? projeto.clips.find((c) => c.id === selecionado) : null;
        return clipe?.trackId ?? projeto.tracks[0]?.id ?? null;
    }

    function atualizarBarraAutomacao() {
        barraAutomacao.hidden = !sessao || !paramAuto;
        if (barraAutomacao.hidden) return;
        const pode = editavel();
        const unico = selPontos && selPontos.frames.size === 1 ? [...selPontos.frames][0] : null;
        const pista = selPontos ? projeto.tracks.find((t) => t.id === selPontos?.pistaId) : null;
        const pt = unico !== null && pista ? pista.automation.find((p) => p.parametro === selPontos?.parametro && p.frame === unico) : null;
        btnPonto.disabled = !pode;
        btnPontoApagar.disabled = !pode || !selPontos;
        inputPontoFrame.disabled = !pode || !pt;
        inputPontoValor.disabled = !pode || !pt;
        selPontoInterp.disabled = !pode;
        if (document.activeElement !== inputPontoFrame) inputPontoFrame.value = pt ? String(pt.frame) : '';
        if (document.activeElement !== inputPontoValor) inputPontoValor.value = pt ? String(pt.valor) : '';
        if (pt) selPontoInterp.value = pt.interpolacao;
    }

    function renderizarFontes() {
        listaFontes.textContent = '';
        if (projeto.sources.length === 0) {
            listaFontes.appendChild(el('li', 'studio__tl-vazio', 'Nenhum áudio ainda.'));
            return;
        }
        for (const f of projeto.sources) {
            const li = el('li', 'studio__tl-fonte');
            li.dataset.disponibilidade = f.availability;
            const nome = el('span', 'studio__tl-fonte-nome', f.name);
            const meta = el('span', 'studio__tl-fonte-meta',
                `${formatarQuadroComoTempo(f.projectFrames, projeto.sampleRate)} · ${f.channels === 1 ? 'mono' : 'estéreo'}` +
                (f.availability === 'disponivel' ? '' : ' · arquivo não encontrado'));
            const usos = (projeto.clips.filter((c) => c.sourceId === f.id)).length;
            const b = botao('Ir até o clipe', `Localizar o primeiro clipe da fonte ${f.name}`, 'localizar-fonte');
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
            const lane = el('div', 'studio__tl-auto');
            lane.dataset.pistaId = p.id;
            const linhaAuto = el('div', 'studio__tl-pista studio__tl-pista-auto');
            linhaAuto.hidden = true;
            M(linhaAuto, 'lane-automacao');
            linhaAuto.append(el('div', 'studio__tl-pista-cab'), lane);
            pistas.append(linha, linhaAuto);
        }
        if (projeto.tracks.length === 0) {
            pistas.appendChild(el('p', 'studio__tl-vazio', 'Nenhuma pista ainda.'));
        }
        pistas.scrollTop = scrollPistas;
    }

    /**
     * Linha numérica das propriedades; campos editáveis geram o mesmo comando que o resto da edição.
     * @param {HTMLElement} pai
     * @param {string} rotulo
     * @param {string} valor
     * @param {{ campo: string, clipeId: string } | null} [edicao]
     * @param {string} [controle] Id do controle no catálogo de `modo.mjs`.
     */
    function linhaNumerica(pai, rotulo, valor, edicao = null, controle = '') {
        const l = el('label', 'studio__tl-propriedade', `${rotulo} `);
        if (controle) M(l, controle);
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
            aoEnter(i, aplicar, signal);
        }
        l.appendChild(i);
        pai.appendChild(l);
    }

    function renderizarPropriedades() {
        corpoProps.textContent = '';
        const c = selecionado ? projeto.clips.find((x) => x.id === selecionado) : null;
        if (!c) {
            corpoProps.appendChild(el('p', 'studio__tl-vazio', 'Selecione um clipe.'));
        } else {
            const taxa = projeto.sampleRate;
            corpoProps.appendChild(el('p', 'studio__tl-propriedade-titulo', rotuloClipe(c)));
            if (selecionados.size > 1) {
                corpoProps.appendChild(el('p', 'studio__tl-dica', `${selecionados.size} clipes selecionados. Para editar os valores, deixe só um.`));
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
            linhaNumerica(corpoProps, rotulos.startFrame, String(c.startFrame), { campo: 'startFrame', clipeId: c.id }, 'prop-inicio');
            linhaNumerica(corpoProps, rotulos.durationFrames, String(c.durationFrames), { campo: 'durationFrames', clipeId: c.id }, 'prop-duracao');
            linhaNumerica(corpoProps, 'Fim exclusivo (quadros)', fim === null ? '—' : String(fim), null, 'prop-fim');
            linhaNumerica(corpoProps, 'Deslocamento na fonte (quadros)', String(c.sourceOffsetFrame), null, 'prop-deslocamento-fonte');
            for (const campo of CAMPOS_EDITAVEIS) {
                if (campo === 'startFrame' || campo === 'durationFrames') continue;
                linhaNumerica(corpoProps, rotulos[campo], String(/** @type {any} */ (c)[campo]), { campo, clipeId: c.id }, CONTROLE_PROPRIEDADE[campo]);
            }
            corpoProps.appendChild(M(el('p', 'studio__tl-dica', `Início em ${formatarQuadroComoTempo(c.startFrame, taxa)}.`), 'prop-inicio-em'));
            const ir = botao('Ir ao início do clipe', 'Centralizar a vista no início do clipe selecionado', 'ir-clipe');
            ir.addEventListener('click', () => {
                vista = centralizarEmQuadro(vista, c.startFrame, larguraPx);
                mudouVista();
            }, { signal });
            corpoProps.appendChild(ir);
        }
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

    /** @type {{ atualizarProjeto: (projeto: Projeto) => void } | null} */
    let painelStems = null;

    function renderizarStems() {
        if (!opcoes.painelStems) return;
        if (painelStems) painelStems.atualizarProjeto(projeto);
        else painelStems = opcoes.painelStems({ host: slotStems, projeto, sessao, editavel, mensagem: mostrarMensagem, aoEditar: (doc) => atualizarProjeto(doc), signal });
    }

    /** @type {{ atualizarProjeto: (projeto: Projeto) => void } | null} */
    let painelAdaptativa = null;

    /** Seleciona os clipes da fonte e leva a vista ao primeiro (o mais cedo). */
    function localizarFonte(/** @type {string} */ sourceId) {
        const clipes = projeto.clips.filter((c) => c.sourceId === sourceId);
        if (clipes.length === 0) {
            mostrarMensagem('A fonte não tem clipes na timeline.');
            return;
        }
        const primeiro = clipes.reduce((a, c) => (c.startFrame < a.startFrame ? c : a));
        selecionados = new Set(clipes.map((c) => c.id));
        selecionado = primeiro.id;
        vista = centralizarEmQuadro(vista, primeiro.startFrame, larguraPx);
        mostrarMensagem(`${clipes.length} clipe(s) da fonte selecionados.`);
        mudouVista();
    }

    function renderizarAdaptativa() {
        if (!opcoes.painelAdaptativa) return;
        if (painelAdaptativa) painelAdaptativa.atualizarProjeto(projeto);
        else painelAdaptativa = opcoes.painelAdaptativa({ host: slotAdaptativa, projeto, sessao, editavel, mensagem: mostrarMensagem, aoEditar: (doc) => atualizarProjeto(doc), signal, localizarFonte, obterSelecaoRegua: () => (selecaoRegua ? { ...selecaoRegua } : null) });
    }

    /** @type {{ atualizarProjeto: (projeto: Projeto) => void } | null} */
    let painelPianoRoll = null;
    /** @type {Set<(estado: EstadoTempoTimeline) => void>} */
    const ouvintesTempo = new Set();
    /** @returns {EstadoTempoTimeline} */
    const estadoTempo = () => ({ vista: { ...vista }, larguraPx, playhead, selecaoRegua: selecaoRegua ? { ...selecaoRegua } : null });
    function notificarTempo() {
        if (ouvintesTempo.size === 0) return;
        const estado = estadoTempo();
        for (const fn of [...ouvintesTempo]) fn(estado);
    }

    function renderizarPianoRoll() {
        if (!opcoes.painelPianoRoll) return;
        if (painelPianoRoll) {
            painelPianoRoll.atualizarProjeto(projeto);
            return;
        }
        painelPianoRoll = opcoes.painelPianoRoll({
            host: slotPianoRoll, projeto, sessao, editavel, aoEditar: (doc) => atualizarProjeto(doc), signal, armazenamento, picos,
            tempo: {
                obter: estadoTempo,
                definirVista: (v) => { vista = normalizarVista(v, larguraPx); mudouVista(); },
                definirPlayhead: (q) => { definirPlayhead(q); if (reproducao) reproducao.buscar(q); },
                definirSelecaoRegua: (sel) => definirSelecaoRegua(sel),
                aoMudar: (fn) => { ouvintesTempo.add(fn); return () => { ouvintesTempo.delete(fn); }; },
            },
        });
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
        renderizarAutomacao();
        renderizarPropriedades();
        atualizarBarra();
        atualizarBarraAutomacao();
        atualizarBarraEdicao();
        atualizarSelecaoRegua();
        atualizarBarraTransporte();
        const xPlayhead = quadroParaPixel(playhead, vista);
        linhaPlayhead.hidden = xPlayhead < 0 || xPlayhead > larguraPx;
        posicionarPlayhead(xPlayhead);
        notificarTempo();
    }

    /** @param {number} x Posição em px dentro da faixa. */
    function posicionarPlayhead(x) {
        linhaPlayhead.style.left = `${(cantoRegua.offsetWidth || 130) + x}px`;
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
        selPontos = null;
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
            mostrarMensagem('Este projeto não pode ser alterado.', true);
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
    /** @param {'desfazer' | 'refazer'} sentido */
    function percorrerHistorico(sentido) {
        if (!sessao) return;
        const r = sessao[sentido]();
        if (r.ok) {
            mostrarMensagem(sentido === 'desfazer' ? 'Edição desfeita.' : 'Edição refeita.');
            atualizarProjeto(/** @type {any} */ (r).documento);
        } else {
            mostrarMensagem(r.erro.mensagem, true);
        }
    }
    const desfazer = () => percorrerHistorico('desfazer');
    const refazer = () => percorrerHistorico('refazer');

    /** @param {{ pistaId: string, parametro: 'gain' | 'pan', frames: number[] }} alvo */
    function selecionarPontos(alvo) {
        selPontos = alvo.frames.length > 0 ? { pistaId: alvo.pistaId, parametro: alvo.parametro, frames: new Set(alvo.frames) } : null;
        mudouVista();
    }

    /** Marcadores e playhead, os alvos do snap de pontos. */
    function alvosSnapAutomacao() {
        return snapAtivo ? [playhead, ...projeto.markers.map((m) => m.frame)] : null;
    }

    /**
     * Cria um ponto e o seleciona (mouse, botão e teclado passam por aqui).
     * @param {string} pistaId @param {'gain' | 'pan'} parametro @param {number} frame @param {number} valor
     */
    function criarPontoAutomacao(pistaId, parametro, frame, valor) {
        const plano = planejarCriarPonto(projeto, { pistaId, parametro, frame, valor, interpolacao: /** @type {'linear' | 'degrau'} */ (selPontoInterp.value) });
        if (!executarPlano(plano, 'Criar ponto de automação')) return;
        focarPonto = { pistaId, parametro, frame };
        selecionarPontos({ pistaId, parametro, frames: [frame] });
    }

    function criarPontoNoPlayhead() {
        const pista = projeto.tracks.find((t) => t.id === pistaAlvoAutomacao());
        if (!pista || !paramAuto) return;
        const valor = Math.round(valorEfetivo(pista.automation, paramAuto, baseDaPista(pista, paramAuto), playhead) * 1000) / 1000;
        criarPontoAutomacao(pista.id, paramAuto, playhead, valor);
    }

    /** @param {number} deltaFrames @param {number} deltaValor */
    function moverPontosSelecionados(deltaFrames, deltaValor) {
        if (!selPontos) return;
        const { pistaId, parametro } = selPontos;
        const plano = planejarMoverPontos(projeto, {
            pistaId, parametro, frames: [...selPontos.frames], deltaFrames, deltaValor,
            snapAlvos: alvosSnapAutomacao(), toleranciaFrames: Math.round(8 * vista.quadrosPorPixel),
        });
        if (!executarPlano(plano, 'Mover pontos de automação') || !plano.ok) return;
        focarPonto = { pistaId, parametro, frame: plano.frames[0] };
        selecionarPontos({ pistaId, parametro, frames: plano.frames });
    }

    function apagarPontosSelecionados() {
        if (!selPontos) return;
        if (executarPlano(planejarApagarPontos(projeto, selPontos.pistaId, selPontos.parametro, [...selPontos.frames]), 'Apagar pontos de automação')) {
            selecionarPontos({ pistaId: selPontos.pistaId, parametro: selPontos.parametro, frames: [] });
        }
    }

    /** @param {'frame' | 'valor'} campo @param {HTMLInputElement} input */
    function editarPontoNumerico(campo, input) {
        if (!selPontos || selPontos.frames.size !== 1) return;
        const { pistaId, parametro } = selPontos;
        const frame = [...selPontos.frames][0];
        const plano = planejarPropriedadePonto(projeto, { pistaId, parametro, frame }, campo, input.value);
        input.setAttribute('aria-invalid', plano.ok ? 'false' : 'true');
        if (!executarPlano(plano, 'Edição de ponto de automação')) return;
        if (plano.ok && campo === 'frame') selecionarPontos({ pistaId, parametro, frames: [aplicarFrameNovo(plano)] });
    }

    /** Quadro final do ponto movido por edição numérica. @param {{ comando: Record<string, any> }} plano */
    function aplicarFrameNovo(plano) {
        const cmds = plano.comando.tipo === 'lote' ? plano.comando.comandos : [plano.comando];
        return cmds[cmds.length - 1].frame;
    }

    /** @param {HTMLElement} alvo */
    function pontoDoElemento(alvo) {
        return { pistaId: alvo.dataset.pistaId ?? '', parametro: /** @type {'gain' | 'pan'} */ (alvo.dataset.parametro), frame: Number(alvo.dataset.pontoFrame) };
    }

    /**
     * Teclas num ponto focado: setas movem (Shift = passo da régua / 5x), Delete apaga, Enter alterna a seleção.
     * @param {KeyboardEvent} e @param {HTMLElement} alvo
     * @returns {boolean} tratada
     */
    function teclaDePonto(e, alvo) {
        if (e.ctrlKey || e.metaKey || e.altKey) return false;
        const ponto = pontoDoElemento(alvo);
        const mesmaLane = selPontos && selPontos.pistaId === ponto.pistaId && selPontos.parametro === ponto.parametro;
        if (!mesmaLane || !selPontos?.frames.has(ponto.frame)) selPontos = { pistaId: ponto.pistaId, parametro: ponto.parametro, frames: new Set([ponto.frame]) };
        const passoValor = (e.shiftKey ? 5 : 1) * 0.05;
        /** @type {Record<string, () => void>} */
        const mapa = {
            ArrowLeft: () => moverPontosSelecionados(-(e.shiftKey ? passoAtual() : 1), 0),
            ArrowRight: () => moverPontosSelecionados(e.shiftKey ? passoAtual() : 1, 0),
            ArrowUp: () => moverPontosSelecionados(0, passoValor),
            ArrowDown: () => moverPontosSelecionados(0, -passoValor),
            Delete: apagarPontosSelecionados,
            Backspace: apagarPontosSelecionados,
        };
        const acao = mapa[e.key];
        if (!acao) return false;
        e.preventDefault();
        if (!sessao || !editavel()) mostrarMensagem('Este projeto não pode ser alterado.', true);
        else acao();
        return true;
    }

    /** @param {number} dx @param {number} dy */
    function planoDoGestoPonto(dx, dy) {
        const g = /** @type {NonNullable<typeof gestoPonto>} */ (gestoPonto);
        const { min, max } = FAIXA_AUTOMACAO[g.parametro];
        return planejarMoverPontos(projeto, {
            pistaId: g.pistaId, parametro: g.parametro, frames: g.frames,
            deltaFrames: dx * vista.quadrosPorPixel, deltaValor: (-dy / ALTURA_AUTOMACAO_PX) * (max - min),
            snapAlvos: alvosSnapAutomacao(), toleranciaFrames: Math.round(8 * vista.quadrosPorPixel),
        });
    }

    function cancelarGestoPonto() {
        if (!gestoPonto) return false;
        const eraIniciado = gestoPonto.iniciado;
        gestoPonto = null;
        aplicarPreviaPonto();
        if (eraIniciado) {
            suprimirClique = true;
            mostrarMensagem('Arrasto cancelado: nada foi salvo.');
        }
        return eraIniciado;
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
        posicionarPlayhead(quadroParaPixel(quadro, vista));
        notificarTempo();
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
    aoEnter(inputPlayhead, aplicarPlayheadDigitado, signal);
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
        capturarPonteiro(regua, e.pointerId);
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
    aoEnter(inputSelIni, aplicarSelecaoDigitada, signal);
    aoEnter(inputSelFim, aplicarSelecaoDigitada, signal);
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
    aoEnter(inputQuadro, irParaQuadroDigitado, signal);

    function aplicarZoomDigitado() {
        const n = Number(inputZoom.value.trim().replace(',', '.'));
        const ok = Number.isFinite(n) && n > 0;
        inputZoom.setAttribute('aria-invalid', ok ? 'false' : 'true');
        if (!ok) return;
        vista = definirZoomAncorado(vista, n, larguraPx / 2, larguraPx);
        mudouVista();
    }
    btnZoom.addEventListener('click', aplicarZoomDigitado, { signal });
    aoEnter(inputZoom, aplicarZoomDigitado, signal);

    selParamAuto.addEventListener('change', () => {
        paramAuto = selParamAuto.value === 'gain' || selParamAuto.value === 'pan' ? selParamAuto.value : null;
        selPontos = null;
        mudouVista();
    }, { signal });
    btnPonto.addEventListener('click', criarPontoNoPlayhead, { signal });
    btnPontoApagar.addEventListener('click', apagarPontosSelecionados, { signal });
    inputPontoFrame.addEventListener('change', () => editarPontoNumerico('frame', inputPontoFrame), { signal });
    aoEnter(inputPontoFrame, () => editarPontoNumerico('frame', inputPontoFrame), signal);
    inputPontoValor.addEventListener('change', () => editarPontoNumerico('valor', inputPontoValor), { signal });
    aoEnter(inputPontoValor, () => editarPontoNumerico('valor', inputPontoValor), signal);
    selPontoInterp.addEventListener('change', () => {
        if (!selPontos) return;
        executarPlano(planejarInterpolacao(projeto, selPontos.pistaId, selPontos.parametro, [...selPontos.frames], selPontoInterp.value), 'Interpolação do ponto');
    }, { signal });

    // Teclado local: ouve só dentro da timeline (nada global); campos editáveis ficam intactos.
    centro.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && (gestoAtivo || gestoPonto)) {
            // Cancela o arrasto sem sair do Studio e sem gravar revisão.
            e.preventDefault();
            e.stopPropagation();
            cancelarGesto();
            cancelarGestoPonto();
            return;
        }
        if (e.defaultPrevented || alvoEditavel(/** @type {any} */ (e.target))) return;
        if (e.target instanceof HTMLElement && e.target.dataset.pontoFrame !== undefined && teclaDePonto(e, e.target)) return;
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

    // O ponteiro só é capturado quando o arrasto começa: capturar no `pointerdown` faria o `click` e o `dblclick`
    // chegarem em `pistas`, e não no clipe ou na faixa sob o cursor.
    /** @type {{ x: number, inicio: number, id: number, iniciado: boolean } | null} */
    let arrasto = null;
    pistas.addEventListener('pointerdown', (e) => {
        const noPonto = e.target instanceof Element ? e.target.closest('[data-ponto-frame]') : null;
        if (noPonto instanceof HTMLElement && e.button === 0) {
            const ponto = pontoDoElemento(noPonto);
            const mesma = selPontos && selPontos.pistaId === ponto.pistaId && selPontos.parametro === ponto.parametro;
            if (e.ctrlKey || e.metaKey || e.shiftKey) {
                const frames = new Set(mesma ? selPontos?.frames : []);
                if (frames.has(ponto.frame)) frames.delete(ponto.frame);
                else frames.add(ponto.frame);
                focarPonto = ponto;
                selecionarPontos({ pistaId: ponto.pistaId, parametro: ponto.parametro, frames: [...frames] });
                return;
            }
            if (!mesma || !selPontos?.frames.has(ponto.frame)) selecionarPontos({ pistaId: ponto.pistaId, parametro: ponto.parametro, frames: [ponto.frame] });
            if (sessao && editavel()) {
                gestoPonto = {
                    pistaId: ponto.pistaId, parametro: ponto.parametro, frames: [...(selPontos?.frames ?? [ponto.frame])],
                    x0: e.clientX, y0: e.clientY, pointerId: e.pointerId, iniciado: false, dx: 0, dy: 0,
                };
            }
            return;
        }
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
            return;
        }
        if (e.button !== 0 || noClipe) return;
        arrasto = { x: e.clientX, inicio: vista.inicioFrame, id: e.pointerId, iniciado: false };
    }, { signal });
    pistas.addEventListener('pointermove', (e) => {
        if (gestoPonto && gestoPonto.pointerId === e.pointerId) {
            const g = gestoPonto;
            if (!g.iniciado && Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < 4) return;
            if (!g.iniciado) capturarPonteiro(pistas, e.pointerId);
            g.iniciado = true;
            g.dx = e.clientX - g.x0;
            g.dy = e.clientY - g.y0;
            aplicarPreviaPonto();
            return;
        }
        if (gestoAtivo && gestoAtivo.pointerId === e.pointerId) {
            if (!gestoAtivo.iniciado && Math.abs(e.clientX - gestoAtivo.x0) < 4) return;
            if (!gestoAtivo.iniciado) capturarPonteiro(pistas, e.pointerId);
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
        if (!arrasto.iniciado) {
            if (Math.abs(e.clientX - arrasto.x) < 4) return;
            capturarPonteiro(pistas, e.pointerId);
            arrasto.iniciado = true;
        }
        const base = { inicioFrame: arrasto.inicio, quadrosPorPixel: vista.quadrosPorPixel };
        vista = deslocarVista(base, arrasto.x - e.clientX, larguraPx);
        mudouVista();
    }, { signal });
    const fimArrasto = () => { arrasto = null; };
    // Sem captura ainda (menos de 4 px), soltar fora das pistas não chega aqui: o gesto parado termina na saída.
    pistas.addEventListener('pointerleave', () => {
        if (gestoAtivo && !gestoAtivo.iniciado) gestoAtivo = null;
        if (gestoPonto && !gestoPonto.iniciado) gestoPonto = null;
        if (arrasto && !arrasto.iniciado) fimArrasto();
    }, { signal });
    pistas.addEventListener('pointerup', (e) => {
        if (gestoPonto && gestoPonto.pointerId === e.pointerId) {
            const g = gestoPonto;
            if (g.iniciado) {
                const plano = planoDoGestoPonto(g.dx, g.dy);
                gestoPonto = null;
                aplicarPreviaPonto();
                suprimirClique = true;
                if (executarPlano(plano, 'Mover pontos de automação') && plano.ok) {
                    focarPonto = { pistaId: g.pistaId, parametro: g.parametro, frame: plano.frames[0] };
                    selecionarPontos({ pistaId: g.pistaId, parametro: g.parametro, frames: plano.frames });
                }
            } else {
                gestoPonto = null;
            }
            return;
        }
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
        cancelarGestoPonto();
        fimArrasto();
    }, { signal });
    pistas.addEventListener('lostpointercapture', () => {
        if (gestoAtivo) cancelarGesto();
        if (gestoPonto) cancelarGestoPonto();
    }, { signal });

    // Duplo clique numa lane cria um ponto sob o cursor.
    pistas.addEventListener('dblclick', (e) => {
        const lane = e.target instanceof Element ? e.target.closest('.studio__tl-auto') : null;
        if (!(lane instanceof HTMLElement) || !paramAuto || !sessao || !editavel() || (e.target instanceof Element && e.target.closest('[data-ponto-frame]'))) return;
        const ret = lane.getBoundingClientRect();
        criarPontoAutomacao(lane.dataset.pistaId ?? '', paramAuto, pixelParaQuadro(e.clientX - ret.left, vista), yParaValor(paramAuto, e.clientY - ret.top, ALTURA_AUTOMACAO_PX));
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
        ouvintesTempo.clear();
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
        renderizarStems();
        renderizarAdaptativa();
        renderizarPianoRoll();
        agendarRender();
    }

    recalcularIndices();
    medirLargura();
    restaurarVista();
    renderizarFontes();
    renderizarPistas();
    renderizarMixer();
    renderizarStems();
    renderizarAdaptativa();
    renderizarPianoRoll();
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
