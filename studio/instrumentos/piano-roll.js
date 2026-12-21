// @ts-check
// Piano roll (IN11b): visualização, edição de notas e escuta privada de uma partitura do documento.
// Adaptador de UI: geometria e tradução de gestos em `piano-roll-geometria.mjs`, regras de notas em
// `notas-comandos.mjs`. Cada gesto concluído (soltar o mouse, uma tecla, aplicar o formulário) vira UM lote de
// comandos, aplicado como UMA transação e executado pela sessão do Studio (uma entrada de desfazer/refazer).
// Esc durante um arrasto cancela sem aplicar nada e para toda voz de teste.
//
// Sincronia com a timeline: a vista horizontal (zoom e rolagem em quadros), o playhead e a seleção da régua são
// os da timeline (`tempo`); o piano roll fica sob as pistas, com o teclado na coluna dos nomes de pista, então o
// mesmo quadro cai no mesmo x. Zoom/rolagem horizontais feitos aqui mudam a timeline. A seleção de notas é
// própria (é estado de UI, fora do documento); "Marcar na régua" leva o intervalo dela à seleção da régua, que
// é também a frase do loop quando não há notas selecionadas.
//
// Escuta: só o sintetizador de `sintese.js` sobre a escuta PRIVADA do Studio (nunca o player nem
// `mixing/motor.js`). Fechar o painel, ocultar a página, trocar de partitura, desmontar ou abortar o sinal param
// todas as vozes. O loop de frase reagenda a janela a cada volta (pode haver ~50 ms de folga entre voltas).

import { aplicarZoomAncorado, deslocarVista, formatarQuadroComoTempo, janelaVisivel, marcasDaRegua, pixelParaQuadro, quadroParaPixel } from '../geometria.mjs';
import { resumirColunas } from '../picos.mjs';
import { normalizarSelecaoRegua } from '../reproducao.mjs';
import { criarBancoLocal } from './bancos.js';
import { lerExtensaoInstrumentos } from './documento.mjs';
import { CODIGOS_EXPORTACAO_MIDI, exportarMidiDoDocumento } from './midi-exportar.mjs';
import { LIMITES_MIDI } from './midi.mjs';
import { aplicarComandosAsNotas, aplicarComandosNotas, cmd, selecionarNotas } from './notas-comandos.mjs';
import { criarPartituraVazia, criarRevisaoManual, importarMidi } from './revisoes.mjs';
import { ANTECEDENCIA_ESCUTA_SEGUNDOS, criarSintetizador } from './sintese.js';
import { IDS_TIMBRES_REFERENCIA } from './timbres-referencia.mjs';
import {
    LINHA_PX_PADRAO,
    LIMIAR_ARRASTO_PX,
    VELOCIDADE_PADRAO,
    acaoDaTecla,
    alturaNoY,
    alturasVisiveis,
    campoDoErro,
    chaveEstadoPianoRoll,
    comandosDaEdicaoNumerica,
    descreverNota,
    ehTeclaPreta,
    enquadrarAlturas,
    idsNoRetangulo,
    lerEstadoPianoRoll,
    nomeDaAltura,
    normalizarVistaAlturas,
    notaSobPonto,
    passosDaGrade,
    planejarDesenho,
    planejarMover,
    planejarRedimensionar,
    retanguloDaNota,
    rotuloCurtoNota,
    serializarEstadoPianoRoll,
    textoConfianca,
    yDaAltura,
    zoomVertical,
} from './piano-roll-geometria.mjs';

/**
 * @typedef {import('./documento.mjs').Nota} Nota
 * @typedef {import('./documento.mjs').Partitura} Partitura
 * @typedef {import('./notas-comandos.mjs').ComandoNotas} ComandoNotas
 * @typedef {import('../timeline.js').ArgsPainelPianoRoll & {
 *   escuta: ReturnType<typeof import('../escuta.js').criarEscutaPrivada> | null,
 *   baixar?: (bytes: Uint8Array, nome: string) => void,
 * }} OpcoesPianoRoll
 * @typedef {[number, number, number, number]} Rgba
 */

const ALTURA_AREA_PADRAO = 300;
const ALTURA_REGUA = 34;
const DURACAO_NOTA_TESTE_MS = 380;
const ATRASO_PERSISTENCIA_MS = 250;
const FATOR_ZOOM_RODA = 1.15;
const ROTULOS_TIMBRE = /** @type {Record<string, string>} */ ({
    'piano-teste': 'Piano (referência)',
    'caixa-de-musica-teste': 'Caixa de música (referência)',
    'cordas-teste': 'Cordas (referência)',
});
const ATALHOS = [
    ['Clique ou arrasto em área vazia (Lápis)', 'desenha uma nota'],
    ['Arrastar nota / borda direita', 'move / muda a duração'],
    ['Shift+arrasto em área vazia (ou ferramenta Seleção)', 'seleção por retângulo'],
    ['Ctrl+clique ou Shift+clique', 'soma ou tira da seleção'],
    ['Alt+clique numa nota', 'apaga a nota'],
    ['← →', 'move a seleção um passo fino (Shift: passo da régua)'],
    ['↑ ↓', 'transpõe um semitom (Shift: uma oitava)'],
    ['Alt+← →', 'encurta/alonga um passo fino (Shift: passo da régua)'],
    ['+ / −', 'velocidade ±8 ([ e ]: ±1)'],
    ['Delete', 'apaga a seleção'],
    ['Ctrl+D', 'duplica a seleção logo depois dela'],
    ['Ctrl+← →', 'seleciona a nota anterior/seguinte (Shift amplia)'],
    ['Ctrl+A', 'seleciona todas'],
    ['Enter', 'vai para a edição numérica'],
    ['Espaço', 'ouve a seleção (ou a frase) / para'],
    ['Esc', 'cancela o arrasto sem aplicar; sem arrasto, limpa a seleção'],
    ['Roda / Shift+roda / Ctrl+roda / Alt+roda', 'alturas / tempo / zoom do tempo / zoom das alturas'],
];

let contadorIds = 0;

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag @param {string} [classe] @param {string} [texto]
 * @returns {HTMLElementTagNameMap[K]}
 */
function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
}

/** @param {string} texto @param {string} acao @param {string} [titulo] */
function botao(texto, acao, titulo) {
    const b = el('button', 'studio__pr-btn', texto);
    b.type = 'button';
    b.dataset.studioPr = acao;
    if (titulo) b.title = titulo;
    return b;
}

/** @param {string} texto @param {HTMLElement} controle @param {string} [classe] */
function rotulado(texto, controle, classe = 'studio__pr-campo') {
    const id = controle.id || `studio-pr-${++contadorIds}`;
    controle.id = id;
    const l = el('label', classe);
    l.htmlFor = id;
    l.append(el('span', 'studio__pr-campo-rotulo', texto), controle);
    return l;
}

/** @param {string} acao @param {string} texto */
function caixa(acao, texto) {
    const c = el('input');
    c.type = 'checkbox';
    c.dataset.studioPr = acao;
    const l = el('label', 'studio__pr-check');
    l.append(c, ` ${texto}`);
    return { l, c };
}

/** @param {number} pointerId @param {Element} no */
function capturar(no, pointerId) {
    try { no.setPointerCapture(pointerId); } catch { /* sem captura */ }
}

// ---------- Cores (lidas das variáveis do Studio) ----------

/** @param {string} texto @returns {Rgba | null} */
function lerCor(texto) {
    const m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/.exec(texto);
    if (!m) return null;
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
    return [Number(m[1]), Number(m[2]), Number(m[3]), a];
}
/** @param {Rgba} c @param {number} [alfa] */
const css = (c, alfa = c[3]) => `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${Math.max(0, Math.min(1, alfa)).toFixed(3)})`;
/** Mistura opaca `a`→`b` em `t`. @param {Rgba} a @param {Rgba} b @param {number} t @returns {Rgba} */
const misturar = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1];
/** @param {Rgba} c */
const luminancia = (c) => (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
/** Compõe uma cor translúcida sobre um fundo opaco. @param {Rgba} c @param {Rgba} fundo @returns {Rgba} */
const compor = (c, fundo) => misturar(fundo, [c[0], c[1], c[2], 1], c[3]);

/**
 * @param {OpcoesPianoRoll} opcoes
 */
export function montarPianoRoll(opcoes) {
    const { host, signal } = opcoes;
    const sessao = opcoes.sessao;
    const armazenamento = opcoes.armazenamento;
    const picos = opcoes.picos;
    let projeto = opcoes.projeto;
    let destruido = false;
    let tempo = opcoes.tempo.obter();

    // ---------- estado de UI (fora do documento) ----------
    /** @type {string | null} */
    let scoreId = null;
    /** @type {Set<string>} */
    let selecao = new Set();
    /** @type {string | null} */
    let foco = null;
    /** @type {'lapis' | 'selecao'} */
    let ferramenta = 'lapis';
    let grade = false;
    let timbre = IDS_TIMBRES_REFERENCIA[0];
    /** @type {string | null} */
    let ondaTrackId = null;
    let aberto = false;
    let va = { topo: 84, linhaPx: LINHA_PX_PADRAO };
    let enquadrarPendente = false;
    /** @type {number | null} */
    let duracaoPadrao = null;
    /** @type {{ x: number, y: number } | null} */
    let ponteiro = null;
    /**
     * @type {null | {
     *   tipo: 'mover' | 'redimensionar' | 'desenhar' | 'retangulo', pointerId: number, x0: number, y0: number, x: number, y: number,
     *   iniciado: boolean, ids: string[], ancora: string | null, base: Set<string>, alturaOuvida: number | null,
     *   plano: { comandos: ComandoNotas[], rotulo: string } | null,
     * }}
     */
    let gesto = null;
    /** @type {{ inicio: number, fim: number, notas: string[] | null, repetir: boolean, t0: number | null, sr: number, ctrl: AbortController } | null} */
    let frase = null;
    let rafId = 0;
    let rafFrase = 0;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timerPersistir = null;

    // ---------- DOM ----------
    const raiz = el('section', 'studio__pr');
    raiz.dataset.studioPr = 'raiz';
    raiz.setAttribute('aria-label', 'Piano roll');
    const sonda = el('span', 'studio__pr-sonda');
    sonda.setAttribute('aria-hidden', 'true');
    const painel = el('details', 'studio__pr-painel');
    const resumo = el('summary', 'studio__pr-resumo');
    const resumoTitulo = el('span', 'studio__pr-resumo-titulo', 'Piano roll');
    const resumoInfo = el('span', 'studio__pr-resumo-info');
    resumo.append(resumoTitulo, resumoInfo);
    const corpo = el('div', 'studio__pr-corpo');
    painel.append(resumo, corpo);
    raiz.append(sonda, painel);
    host.appendChild(raiz);

    // Barra 1: partitura, ferramenta, grade e vista.
    const selPartitura = el('select', 'studio__pr-input');
    selPartitura.dataset.studioPr = 'partitura';
    const btnNova = botao('Nova', 'nova', 'Criar uma partitura manual vazia');
    const entradaMidi = el('input');
    entradaMidi.type = 'file';
    entradaMidi.accept = '.mid,.midi,audio/midi,audio/x-midi';
    entradaMidi.hidden = true;
    entradaMidi.dataset.studioPr = 'arquivo-midi';
    const btnImportar = botao('Importar MIDI…', 'importar', 'Importar um arquivo MIDI como nova partitura (o tick 0 do arquivo fica no playhead)');
    const btnExportar = botao('Exportar MIDI…', 'exportar', 'Exportar a partitura ativa como arquivo MIDI');
    const btnRevisao = botao('Criar revisão manual', 'revisao', 'A partitura inferida bruta é somente leitura: crie uma cópia manual para corrigir');
    const btnLapis = botao('✎ Lápis', 'lapis', 'Ferramenta Lápis: clique ou arraste em área vazia para desenhar');
    const btnSelecao = botao('⬚ Seleção', 'selecao', 'Ferramenta Seleção: arraste em área vazia para selecionar por retângulo');
    const grupoFerramenta = el('div', 'studio__pr-segmentado');
    grupoFerramenta.setAttribute('role', 'group');
    grupoFerramenta.setAttribute('aria-label', 'Ferramenta');
    grupoFerramenta.append(btnLapis, btnSelecao);
    const btnApagar = botao('Apagar', 'apagar', 'Apagar as notas selecionadas (Delete)');
    const { l: rotGrade, c: chkGrade } = caixa('grade', 'Encaixar na grade');
    rotGrade.title = 'Encaixa início e fim no passo fino da grade (linhas leves)';
    const selOnda = el('select', 'studio__pr-input');
    selOnda.dataset.studioPr = 'onda';
    const btnAltMenos = botao('−', 'zoom-v-menos', 'Afastar as alturas (linhas mais baixas; Alt+roda)');
    const btnAltMais = botao('+', 'zoom-v-mais', 'Aproximar as alturas (linhas mais altas; Alt+roda)');
    const btnEnquadrar = botao('Enquadrar', 'enquadrar', 'Enquadrar verticalmente as notas da partitura');
    const grupoAlturas = el('div', 'studio__pr-segmentado');
    grupoAlturas.setAttribute('role', 'group');
    grupoAlturas.setAttribute('aria-label', 'Zoom vertical (alturas)');
    grupoAlturas.append(el('span', 'studio__pr-segmentado-rotulo', 'Alturas'), btnAltMenos, btnAltMais, btnEnquadrar);
    const barra1 = el('div', 'studio__pr-barra');
    barra1.setAttribute('role', 'toolbar');
    barra1.setAttribute('aria-label', 'Partitura e edição');
    barra1.append(
        rotulado('Partitura', selPartitura), btnNova, btnImportar, entradaMidi, btnExportar, btnRevisao,
        el('span', 'studio__pr-sep'), grupoFerramenta, btnApagar, rotGrade,
        el('span', 'studio__pr-sep'), grupoAlturas, rotulado('Onda de fundo', selOnda),
    );

    // Barra 2: escuta privada.
    const selTimbre = el('select', 'studio__pr-input');
    selTimbre.dataset.studioPr = 'timbre';
    for (const id of IDS_TIMBRES_REFERENCIA) selTimbre.appendChild(new Option(ROTULOS_TIMBRE[id] ?? id, id));
    const btnOuvir = botao('▶ Ouvir', 'ouvir', 'Ouvir a seleção; sem seleção, a frase marcada na régua ou a janela visível (Espaço)');
    const btnParar = botao('■ Parar', 'parar', 'Parar todas as vozes de teste');
    const { l: rotRepetir, c: chkRepetir } = caixa('repetir', 'Repetir frase');
    const { l: rotOuvirEdicao, c: chkOuvirEdicao } = caixa('ouvir-edicao', 'Ouvir ao editar');
    chkOuvirEdicao.checked = true;
    const btnMarcar = botao('Marcar na régua', 'marcar-regua', 'Levar o intervalo das notas selecionadas para a seleção da régua da timeline (frase do loop)');
    const status = el('span', 'studio__pr-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.dataset.studioPr = 'status';
    const barra2 = el('div', 'studio__pr-barra studio__pr-barra--escuta');
    barra2.setAttribute('role', 'toolbar');
    barra2.setAttribute('aria-label', 'Escuta privada das notas');
    barra2.append(rotulado('Timbre', selTimbre), btnOuvir, btnParar, rotRepetir, rotOuvirEdicao, btnMarcar, status);

    // Aviso (somente leitura, inferida, exportação bloqueada).
    const aviso = el('div', 'studio__pr-aviso');
    aviso.dataset.studioPr = 'aviso';
    aviso.hidden = true;

    // Grade: canto | régua / teclado | notas.
    const idAtalhos = `studio-pr-atalhos-${++contadorIds}`;
    const canto = el('div', 'studio__pr-canto');
    const cantoNome = el('strong', 'studio__pr-canto-nome', '—');
    const cantoInfo = el('span', 'studio__pr-canto-info', 'altura');
    canto.append(cantoNome, cantoInfo);
    const cvRegua = el('canvas', 'studio__pr-regua');
    cvRegua.dataset.studioPr = 'regua';
    cvRegua.title = 'Régua: clique move o playhead; arraste para marcar a frase (seleção da régua)';
    const cvTeclado = el('canvas', 'studio__pr-teclado');
    cvTeclado.dataset.studioPr = 'teclado';
    cvTeclado.title = 'Clique numa tecla para ouvi-la; duplo clique seleciona todas as notas dessa altura';
    const cvNotas = el('canvas', 'studio__pr-notas');
    cvNotas.dataset.studioPr = 'notas';
    cvNotas.tabIndex = 0;
    cvNotas.setAttribute('role', 'application');
    cvNotas.setAttribute('aria-roledescription', 'piano roll');
    cvNotas.setAttribute('aria-describedby', idAtalhos);
    const area = el('div', 'studio__pr-area');
    area.append(cvNotas);
    const grelha = el('div', 'studio__pr-grelha');
    const caixaTeclado = el('div', 'studio__pr-teclado-caixa');
    caixaTeclado.append(cvTeclado);
    grelha.append(canto, cvRegua, caixaTeclado, area);
    const info = el('div', 'studio__pr-info');
    info.dataset.studioPr = 'info';
    info.setAttribute('aria-hidden', 'true');

    // Edição numérica.
    const form = el('form', 'studio__pr-form');
    form.dataset.studioPr = 'form';
    form.setAttribute('aria-label', 'Nota selecionada: edição numérica');
    form.noValidate = true;
    const tituloForm = el('span', 'studio__pr-form-titulo', 'Nenhuma nota selecionada');
    tituloForm.id = `studio-pr-form-titulo-${++contadorIds}`;
    tituloForm.setAttribute('aria-live', 'polite');
    /** @param {string} campo @param {string} dica */
    const campoNumero = (campo, dica) => {
        const i = el('input', 'studio__pr-input studio__pr-input--num');
        i.type = 'text';
        i.dataset.studioPrCampo = campo;
        i.title = dica;
        i.autocomplete = 'off';
        return i;
    };
    const inInicio = campoNumero('inicio', 'Quadros, segundos (1.5s), ms (250ms) ou m:ss.mmm');
    inInicio.inputMode = 'decimal';
    const inDuracao = campoNumero('duracao', 'Quadros, segundos (0.5s), ms (250ms) ou m:ss.mmm');
    inDuracao.inputMode = 'decimal';
    const inAltura = campoNumero('altura', 'Número MIDI (60) ou nome (C4, F#3, Bb2)');
    const inVelocidade = campoNumero('velocidade', 'Inteiro de 1 a 127');
    inVelocidade.inputMode = 'numeric';
    const inCanal = campoNumero('canal', 'Inteiro de 0 a 15');
    inCanal.inputMode = 'numeric';
    const confianca = el('output', 'studio__pr-confianca');
    confianca.dataset.studioPr = 'confianca';
    const btnAplicar = el('button', 'studio__pr-btn studio__pr-btn--primario', 'Aplicar');
    btnAplicar.type = 'submit';
    btnAplicar.dataset.studioPr = 'aplicar';
    const erroForm = el('p', 'studio__pr-form-erro');
    erroForm.id = `studio-pr-form-erro-${++contadorIds}`;
    erroForm.setAttribute('role', 'alert');
    /** @type {Record<string, HTMLInputElement>} */
    const campos = { inicio: inInicio, duracao: inDuracao, altura: inAltura, velocidade: inVelocidade, canal: inCanal };
    const linhaForm = el('div', 'studio__pr-form-linha');
    linhaForm.append(
        rotulado('Início', inInicio), rotulado('Duração', inDuracao), rotulado('Altura', inAltura),
        rotulado('Velocidade', inVelocidade), rotulado('Canal (0–15)', inCanal),
        rotulado('Confiança', confianca), btnAplicar,
    );
    form.append(tituloForm, linhaForm, erroForm);

    // Atalhos.
    const atalhos = el('details', 'studio__pr-atalhos');
    const listaAtalhos = el('dl', 'studio__pr-atalhos-lista');
    listaAtalhos.id = idAtalhos;
    for (const [tecla, efeito] of ATALHOS) listaAtalhos.append(el('dt', '', tecla), el('dd', '', efeito));
    atalhos.append(el('summary', 'studio__pr-atalhos-resumo', 'Atalhos do piano roll'), listaAtalhos);

    corpo.append(barra1, barra2, aviso, grelha, info, form, atalhos);

    // ---------- leitura do documento ----------

    function leitura() {
        return lerExtensaoInstrumentos(projeto);
    }
    /** @returns {Partitura[]} */
    function partituras() {
        const l = leitura();
        return l.estado === 'suportada' ? l.dados.scores : [];
    }
    /** @returns {Partitura | null} */
    function partituraAtiva() {
        return partituras().find((p) => p.id === scoreId) ?? null;
    }
    function notasAtivas() {
        return partituraAtiva()?.notes ?? [];
    }
    const taxa = () => partituraAtiva()?.sampleRate ?? projeto.sampleRate;
    const podeEditarDocumento = () => Boolean(sessao) && opcoes.editavel() && leitura().estado !== 'futura' && leitura().estado !== 'invalida';
    const podeEditarNotas = () => podeEditarDocumento() && Boolean(partituraAtiva()) && partituraAtiva()?.origin !== 'inferida';

    /** @param {string} texto @param {boolean} [erro] */
    function mensagem(texto, erro = false) {
        status.textContent = texto;
        status.dataset.erro = erro ? '1' : '0';
    }

    // ---------- persistência da vista ----------

    function persistirAgora() {
        if (timerPersistir !== null) { clearTimeout(timerPersistir); timerPersistir = null; }
        if (!armazenamento) return;
        try {
            armazenamento.setItem(chaveEstadoPianoRoll(projeto.id), serializarEstadoPianoRoll({ scoreId, linhaPx: va.linhaPx, topo: va.topo, aberto, timbre, ondaTrackId, grade, ferramenta }));
        } catch { /* quota/bloqueio: a vista não persiste */ }
    }
    function agendarPersistencia() {
        if (!armazenamento || destruido) return;
        if (timerPersistir !== null) clearTimeout(timerPersistir);
        timerPersistir = setTimeout(persistirAgora, ATRASO_PERSISTENCIA_MS);
    }

    /** Pista cuja onda aparece por padrão: a da fonte da tomada que originou a partitura. */
    function pistaDeReferencia() {
        const p = partituraAtiva();
        const l = leitura();
        if (!p?.sourceTakeId || l.estado !== 'suportada') return null;
        const tomada = l.dados.takes.find((t) => t.id === p.sourceTakeId);
        const clipe = tomada ? projeto.clips.find((c) => c.sourceId === tomada.sourceId) : null;
        return clipe?.trackId ?? null;
    }

    function restaurar() {
        let est = null;
        if (armazenamento) {
            try {
                est = lerEstadoPianoRoll(armazenamento.getItem(chaveEstadoPianoRoll(projeto.id)), { scoreIds: partituras().map((p) => p.id), trackIds: projeto.tracks.map((t) => t.id) });
            } catch { est = null; }
        }
        const lista = partituras();
        scoreId = est?.scoreId ?? (lista.find((p) => p.origin !== 'inferida') ?? lista[0])?.id ?? null;
        aberto = est ? est.aberto : lista.length > 0;
        timbre = est && IDS_TIMBRES_REFERENCIA.includes(est.timbre) ? est.timbre : IDS_TIMBRES_REFERENCIA[0];
        grade = est?.grade ?? false;
        ferramenta = est?.ferramenta ?? 'lapis';
        ondaTrackId = est ? est.ondaTrackId : pistaDeReferencia();
        va = { topo: est?.topo ?? 84, linhaPx: est?.linhaPx ?? LINHA_PX_PADRAO };
        enquadrarPendente = !est;
        selecao = new Set();
        foco = null;
    }

    /** ID legível e livre entre tomadas, partituras e receitas (os UUIDs não cabem na lista). @param {string} base */
    function idLivre(base) {
        const l = leitura();
        const usados = new Set(l.estado === 'suportada' ? [...l.dados.takes, ...l.dados.scores, ...l.dados.recipes].map((x) => x.id) : []);
        const raizId = base.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'partitura';
        if (!usados.has(raizId)) return raizId;
        for (let k = 2; ; k += 1) if (!usados.has(`${raizId}-${k}`)) return `${raizId}-${k}`;
    }

    // ---------- execução pela sessão ----------

    /**
     * @param {{ ok: true, direta: any } | { ok: false, erro: { mensagem: string, codigo?: string } }} r
     * @param {string} rotulo
     * @returns {boolean}
     */
    function executarResultado(r, rotulo) {
        if (!sessao || !opcoes.editavel()) {
            mensagem('Projeto somente leitura: as notas não podem ser alteradas.', true);
            return false;
        }
        if (!r.ok) {
            mensagem(r.erro.mensagem, true);
            return false;
        }
        const e = sessao.executar(r.direta, rotulo);
        if (!e.ok) {
            mensagem(e.erro.mensagem, true);
            return false;
        }
        opcoes.aoEditar(e.documento);
        return true;
    }

    /**
     * Um lote = uma transação = uma entrada de histórico.
     * @param {ComandoNotas[]} comandos @param {string} rotulo
     * @returns {{ criadas: string[] } | null}
     */
    function executarComandos(comandos, rotulo) {
        const p = partituraAtiva();
        if (!p || !scoreId) { mensagem('Escolha ou crie uma partitura.', true); return null; }
        if (p.origin === 'inferida') {
            mensagem('A partitura inferida bruta é somente leitura: use "Criar revisão manual" e edite a cópia.', true);
            return null;
        }
        const r = aplicarComandosNotas(projeto, scoreId, comandos);
        if (!executarResultado(r, rotulo) || !r.ok) return null;
        mensagem(`${rotulo}: concluído.`);
        return { criadas: r.criadas };
    }

    // ---------- escuta privada ----------

    /** @type {ReturnType<typeof criarSintetizador> | null} */
    let sint = null;
    /** @type {ReturnType<typeof criarBancoLocal> | null} */
    let banco = null;
    /** @type {Map<string, string>} */
    const hashesTimbre = new Map();
    let ctrlNotas = new AbortController();

    function obterSintetizador() {
        if (!opcoes.escuta) return null;
        if (!sint) {
            banco = criarBancoLocal();
            sint = criarSintetizador({ banco, escuta: opcoes.escuta });
        }
        return sint;
    }
    /** Registra o timbre de referência sob demanda (gera as amostras uma vez). */
    function hashDoTimbre() {
        const h = hashesTimbre.get(timbre);
        if (h) return h;
        const r = /** @type {NonNullable<typeof banco>} */ (banco).registrarTimbreReferencia(timbre);
        if (!r.ok) throw new Error(r.mensagem);
        hashesTimbre.set(timbre, r.bankHash);
        return r.bankHash;
    }
    /** @returns {Promise<{ ok: true } | { ok: false, mensagem: string }>} */
    async function garantirEscuta() {
        const esc = opcoes.escuta;
        if (!esc) return { ok: false, mensagem: 'A escuta privada não está disponível aqui.' };
        if (esc.obterEstado().estado === 'pronta') return { ok: true };
        const r = await esc.iniciar();
        if (r.ok) return { ok: true };
        if (r.motivo === 'confirmacao-necessaria') return { ok: false, mensagem: 'Há áudio tocando na biblioteca: confirme a escuta simultânea no aviso do Studio e tente de novo.' };
        return { ok: false, mensagem: r.mensagem ?? `Escuta indisponível (${r.motivo}).` };
    }

    /**
     * Nota de teste. `sempre`: toca mesmo com "Ouvir ao editar" desligado (clique no teclado).
     * @param {number} pitch @param {number} [velocity] @param {number} [channel] @param {boolean} [sempre]
     */
    async function ouvirNota(pitch, velocity = VELOCIDADE_PADRAO, channel = 0, sempre = false) {
        if (!sempre && !chkOuvirEdicao.checked) return;
        const s = obterSintetizador();
        if (!s) return;
        const sinal = ctrlNotas.signal;
        const e = await garantirEscuta();
        if (!e.ok) { mensagem(e.mensagem, true); return; }
        if (sinal.aborted || destruido) return;
        let bankHash;
        try { bankHash = hashDoTimbre(); } catch (erro) { mensagem(`Timbre indisponível: ${erro instanceof Error ? erro.message : String(erro)}`, true); return; }
        const r = await s.ouvirNota({ bankHash, pitch, velocity, channel, duracaoMs: DURACAO_NOTA_TESTE_MS, signal: sinal });
        if (!r.ok && r.codigo !== 'CANCELADO' && !sinal.aborted) mensagem(r.mensagem, true);
    }

    function pararFrase() {
        if (!frase) return;
        frase.ctrl.abort();
        frase = null;
        if (rafFrase) { cancelAnimationFrame(rafFrase); rafFrase = 0; }
        atualizarBotoesEscuta();
        agendar();
    }

    /** Para todas as vozes de teste (notas e frase). */
    function pararEscuta() {
        ctrlNotas.abort();
        ctrlNotas = new AbortController();
        pararFrase();
        sint?.pararTudo();
    }

    /** Janela e notas da escuta: seleção; senão a frase da régua; senão a janela visível. */
    function janelaDaFrase() {
        const notas = notasAtivas();
        const sel = notas.filter((n) => selecao.has(n.id));
        if (sel.length > 0) {
            return { inicio: Math.min(...sel.map((n) => n.startFrame)), fim: Math.max(...sel.map((n) => n.startFrame + n.durationFrames)), notas: sel.map((n) => n.id), origem: 'seleção' };
        }
        if (tempo.selecaoRegua) return { inicio: tempo.selecaoRegua.inicioFrame, fim: tempo.selecaoRegua.fimFrame, notas: null, origem: 'frase da régua' };
        const j = janelaVisivel(tempo.vista, tempo.larguraPx);
        return { inicio: j.inicioFrame, fim: j.fimFrame, notas: null, origem: 'janela visível' };
    }

    async function voltaDaFrase() {
        const f = frase;
        const s = obterSintetizador();
        const p = partituraAtiva();
        if (!f || !s || !p) return;
        f.t0 = null;
        const e = await garantirEscuta();
        if (frase !== f) return;
        if (!e.ok) { mensagem(e.mensagem, true); pararFrase(); return; }
        let bankHash;
        try { bankHash = hashDoTimbre(); } catch (erro) { mensagem(`Timbre indisponível: ${erro instanceof Error ? erro.message : String(erro)}`, true); pararFrase(); return; }
        const ids = f.notas ? new Set(f.notas) : null;
        // O plano valida a partitura isolada: referências a tomada/partitura de origem ficariam soltas.
        const { sourceTakeId: _t, derivedFromScoreId: _d, ...semReferencias } = p;
        /** @type {Partitura} */
        const parte = { ...semReferencias, notes: ids ? p.notes.filter((n) => ids.has(n.id)) : p.notes };
        const r = await s.ouvir({ partitura: parte, bankHash, inicioFrame: f.inicio, fimFrame: f.fim, signal: f.ctrl.signal });
        if (frase !== f) return;
        if (!r.ok) { mensagem(r.mensagem, true); pararFrase(); return; }
        if (r.vozes === 0 && !f.repetir) { mensagem('Nenhuma nota começa nesse intervalo.', true); pararFrase(); return; }
        const ctx = /** @type {any} */ (opcoes.escuta?.obterContexto());
        f.t0 = (ctx?.currentTime ?? 0) + ANTECEDENCIA_ESCUTA_SEGUNDOS;
        f.sr = parte.sampleRate;
        if (!rafFrase) rafFrase = requestAnimationFrame(animarFrase);
    }

    function quadroDaFrase() {
        if (!frase || frase.t0 === null) return null;
        const ctx = /** @type {any} */ (opcoes.escuta?.obterContexto());
        if (!ctx) return null;
        return frase.inicio + Math.max(0, ctx.currentTime - frase.t0) * frase.sr;
    }

    function animarFrase() {
        rafFrase = 0;
        if (!frase || destruido) return;
        const q = quadroDaFrase();
        if (q !== null && q >= frase.fim) {
            if (frase.repetir && frase.fim - frase.inicio >= frase.sr * 0.1) void voltaDaFrase();
            else { frase = null; atualizarBotoesEscuta(); agendar(); return; }
        }
        desenhar();
        rafFrase = requestAnimationFrame(animarFrase);
    }

    function alternarOuvir() {
        if (frase) { pararEscuta(); mensagem('Escuta parada.'); return; }
        if (!partituraAtiva()) { mensagem('Escolha ou crie uma partitura.', true); return; }
        if (!obterSintetizador()) { mensagem('A escuta privada não está disponível aqui.', true); return; }
        const j = janelaDaFrase();
        if (!(j.fim > j.inicio)) { mensagem('Intervalo vazio.', true); return; }
        frase = { inicio: j.inicio, fim: j.fim, notas: j.notas, repetir: chkRepetir.checked, t0: null, sr: taxa(), ctrl: new AbortController() };
        mensagem(`Ouvindo a ${j.origem} (${formatarQuadroComoTempo(j.inicio, taxa())} a ${formatarQuadroComoTempo(j.fim, taxa())})${frase.repetir ? ', em loop' : ''}.`);
        atualizarBotoesEscuta();
        void voltaDaFrase();
    }

    function atualizarBotoesEscuta() {
        btnOuvir.textContent = frase ? '■ Parar frase' : '▶ Ouvir';
        btnOuvir.setAttribute('aria-pressed', frase ? 'true' : 'false');
    }

    // ---------- cores ----------

    /** @type {Record<string, Rgba>} */
    let paleta = {};
    let paletaSuja = true;
    function lerPaleta() {
        /** @param {string} nome @param {Rgba} padrao @returns {Rgba} */
        const ler = (nome, padrao) => {
            sonda.style.color = '';
            sonda.style.color = `var(${nome})`;
            return lerCor(getComputedStyle(sonda).color) ?? padrao;
        };
        const fundo = ler('--pr-fundo', [18, 20, 26, 1]);
        const superficie = ler('--pr-superficie', [24, 27, 34, 1]);
        const texto = ler('--pr-texto', [238, 241, 247, 1]);
        const escuro = luminancia(fundo) < 0.5;
        const fundoOpaco = fundo[3] < 1 ? compor(fundo, escuro ? [0, 0, 0, 1] : [255, 255, 255, 1]) : fundo;
        const superficieOpaca = compor(superficie, fundoOpaco);
        paleta = {
            fundo: fundoOpaco,
            superficie: superficieOpaca,
            texto,
            borda: compor(ler('--pr-borda', [255, 255, 255, 0.12]), fundoOpaco),
            nota: ler('--pr-nota', [110, 193, 228, 1]),
            inferida: ler('--pr-nota-inferida', [224, 160, 48, 1]),
            selecao: ler('--pr-selecao', [122, 183, 255, 1]),
            playhead: ler('--pr-playhead', [255, 122, 89, 1]),
            onda: ler('--pr-onda', texto),
            erro: ler('--pr-erro', [255, 110, 96, 1]),
            linhaBranca: escuro ? misturar(fundoOpaco, texto, 0.055) : fundoOpaco,
            linhaPreta: escuro ? fundoOpaco : misturar(fundoOpaco, texto, 0.06),
            gradeFina: misturar(fundoOpaco, texto, escuro ? 0.07 : 0.08),
            gradeGrossa: misturar(fundoOpaco, texto, escuro ? 0.16 : 0.2),
            oitava: misturar(fundoOpaco, texto, escuro ? 0.22 : 0.28),
            teclaBranca: escuro ? [222, 226, 234, 1] : [252, 252, 253, 1],
            teclaPreta: escuro ? [28, 31, 38, 1] : [40, 43, 50, 1],
            escuro: [escuro ? 1 : 0, 0, 0, 1],
        };
        paletaSuja = false;
    }

    // ---------- canvas ----------

    let dpr = 1;
    let larguraNotas = 0;
    let alturaNotas = ALTURA_AREA_PADRAO;

    /** @param {HTMLCanvasElement} cv @param {number} w @param {number} h */
    function ajustarCanvas(cv, w, h) {
        const W = Math.max(1, Math.round(w * dpr));
        const H = Math.max(1, Math.round(h * dpr));
        if (cv.width !== W) cv.width = W;
        if (cv.height !== H) cv.height = H;
        const ctx = cv.getContext('2d');
        if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        return ctx;
    }

    function medir() {
        dpr = Math.max(1, Math.min(3, globalThis.devicePixelRatio || 1));
        larguraNotas = Math.max(1, cvNotas.clientWidth || tempo.larguraPx);
        alturaNotas = Math.max(40, area.clientHeight || ALTURA_AREA_PADRAO);
        va = normalizarVistaAlturas(va, alturaNotas);
    }

    function agendar() {
        if (destruido || rafId || !aberto) return;
        rafId = requestAnimationFrame(() => { rafId = 0; desenhar(); });
    }

    /** Notas a desenhar: a prévia do gesto (pura, pelo mesmo comando) ou as do documento. */
    function notasParaDesenhar() {
        const notas = notasAtivas();
        if (!gesto || !gesto.iniciado || !gesto.plano || gesto.tipo === 'retangulo') return { notas, recusado: false, criadas: /** @type {string[]} */ ([]) };
        const r = aplicarComandosAsNotas(notas, gesto.plano.comandos);
        if (!r.ok) return { notas, recusado: true, criadas: [] };
        return { notas: r.notas, recusado: false, criadas: r.criadas };
    }

    function desenhar() {
        if (destruido || !aberto) return;
        if (paletaSuja) lerPaleta();
        medir();
        if (enquadrarPendente && area.clientHeight > 0) {
            enquadrarPendente = false;
            enquadrar(false);
        }
        desenharRegua();
        desenharTeclado();
        desenharNotas();
        atualizarCanto();
    }

    function desenharRegua() {
        const w = larguraNotas;
        const ctx = ajustarCanvas(cvRegua, w, ALTURA_REGUA);
        if (!ctx) return;
        const P = paleta;
        const { vista } = tempo;
        const sr = taxa();
        ctx.fillStyle = css(P.superficie);
        ctx.fillRect(0, 0, w, ALTURA_REGUA);
        const sel = tempo.selecaoRegua;
        if (sel) {
            const x0 = Math.max(0, quadroParaPixel(sel.inicioFrame, vista));
            const x1 = Math.min(w, quadroParaPixel(sel.fimFrame, vista));
            if (x1 > x0) {
                ctx.fillStyle = css(P.selecao, 0.25);
                ctx.fillRect(x0, 0, x1 - x0, ALTURA_REGUA);
            }
        }
        const { fino } = passosDaGrade(vista.quadrosPorPixel, sr);
        const j = janelaVisivel(vista, tempo.larguraPx);
        ctx.strokeStyle = css(P.gradeGrossa);
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let q = Math.ceil(j.inicioFrame / fino) * fino, n = 0; q < j.fimFrame && n < 2000; q += fino, n += 1) {
            const x = Math.round(quadroParaPixel(q, vista)) + 0.5;
            ctx.moveTo(x, ALTURA_REGUA - 5);
            ctx.lineTo(x, ALTURA_REGUA);
        }
        ctx.stroke();
        ctx.strokeStyle = css(P.oitava);
        ctx.beginPath();
        for (const m of marcasDaRegua(vista, tempo.larguraPx, sr)) {
            const x = Math.round(m.x) + 0.5;
            ctx.moveTo(x, 0);
            ctx.lineTo(x, ALTURA_REGUA);
        }
        ctx.stroke();
        ctx.textBaseline = 'top';
        for (const m of marcasDaRegua(vista, tempo.larguraPx, sr)) {
            ctx.fillStyle = css(P.texto, 0.92);
            ctx.font = '600 11px system-ui, sans-serif';
            ctx.fillText(m.rotulo, m.x + 4, 4);
            ctx.fillStyle = css(P.texto, 0.55);
            ctx.font = '10px system-ui, sans-serif';
            ctx.fillText(`q ${m.frame.toLocaleString('pt-BR')}`, m.x + 4, 18);
        }
        desenharPlayheads(ctx, ALTURA_REGUA, true);
        ctx.fillStyle = css(P.borda);
        ctx.fillRect(0, ALTURA_REGUA - 1, w, 1);
    }

    /** @param {CanvasRenderingContext2D} ctx @param {number} h @param {boolean} regua */
    function desenharPlayheads(ctx, h, regua) {
        const P = paleta;
        const xTl = quadroParaPixel(tempo.playhead, tempo.vista);
        if (xTl >= -1 && xTl <= larguraNotas + 1) {
            ctx.strokeStyle = css(P.playhead, regua ? 0.9 : 0.55);
            ctx.lineWidth = 1;
            ctx.setLineDash(regua ? [] : [4, 4]);
            ctx.beginPath();
            ctx.moveTo(Math.round(xTl) + 0.5, 0);
            ctx.lineTo(Math.round(xTl) + 0.5, h);
            ctx.stroke();
            ctx.setLineDash([]);
        }
        const qf = quadroDaFrase();
        if (qf !== null) {
            const x = quadroParaPixel(qf, tempo.vista);
            if (x >= -2 && x <= larguraNotas + 2) {
                ctx.fillStyle = css(P.selecao);
                ctx.fillRect(Math.round(x) - 1, 0, 2, h);
                if (regua) {
                    ctx.beginPath();
                    ctx.moveTo(x - 6, 0);
                    ctx.lineTo(x + 6, 0);
                    ctx.lineTo(x, 8);
                    ctx.closePath();
                    ctx.fill();
                }
            }
        }
    }

    /** Alturas das notas selecionadas (destacadas no teclado). */
    function alturasSelecionadas() {
        return new Set(notasAtivas().filter((n) => selecao.has(n.id)).map((n) => n.pitch));
    }

    function desenharTeclado() {
        const w = cvTeclado.clientWidth || 130;
        const h = alturaNotas;
        const ctx = ajustarCanvas(cvTeclado, w, h);
        if (!ctx) return;
        const P = paleta;
        const { min, max } = alturasVisiveis(va, h);
        const destaque = alturasSelecionadas();
        const sobre = ponteiro && !gesto ? alturaNoY(ponteiro.y, va) : null;
        ctx.fillStyle = css(P.teclaBranca);
        ctx.fillRect(0, 0, w, h);
        const largPreta = Math.round(w * 0.6);
        ctx.font = `${Math.min(11, Math.max(8, va.linhaPx - 3))}px system-ui, sans-serif`;
        ctx.textBaseline = 'middle';
        for (let p = min; p <= max; p += 1) {
            const y = yDaAltura(p, va);
            const preta = ehTeclaPreta(p);
            const realce = destaque.has(p) ? 0.55 : p === sobre ? 0.28 : 0;
            if (preta) {
                ctx.fillStyle = css(realce ? misturar(P.teclaPreta, P.selecao, realce) : P.teclaPreta);
                ctx.fillRect(0, y + 1, largPreta, va.linhaPx - 2);
            } else if (realce) {
                ctx.fillStyle = css(misturar(P.teclaBranca, P.selecao, realce * 0.7));
                ctx.fillRect(0, y, w, va.linhaPx);
            }
            const cls = p % 12;
            // Divisória: inteira entre E/F e B/C; só na parte branca nas demais.
            ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
            if (cls === 0 || cls === 5) ctx.fillRect(0, y + va.linhaPx - 1, w, 1);
            else if (!preta) ctx.fillRect(largPreta, y + va.linhaPx - 1, w - largPreta, 1);
            const mostrarNome = cls === 0 || (va.linhaPx >= 13 && !preta) || destaque.has(p) || p === sobre;
            if (mostrarNome && va.linhaPx >= 8) {
                ctx.fillStyle = preta ? 'rgba(255, 255, 255, 0.9)' : cls === 0 ? 'rgba(20, 22, 28, 0.92)' : 'rgba(20, 22, 28, 0.55)';
                if (cls === 0) ctx.font = `600 ${Math.min(11, Math.max(8, va.linhaPx - 3))}px system-ui, sans-serif`;
                ctx.textAlign = preta ? 'left' : 'right';
                ctx.fillText(nomeDaAltura(p, { ascii: true }), preta ? 4 : w - 6, y + va.linhaPx / 2 + 0.5);
                ctx.font = `${Math.min(11, Math.max(8, va.linhaPx - 3))}px system-ui, sans-serif`;
            }
        }
        ctx.textAlign = 'left';
        ctx.fillStyle = css(P.borda);
        ctx.fillRect(w - 1, 0, 1, h);
    }

    /** @type {CanvasPattern | null} */
    let hachuraCache = null;
    let hachuraDpr = 0;
    /** Listras diagonais para notas de confiança baixa. @param {CanvasRenderingContext2D} ctx */
    function padraoHachura(ctx) {
        if (hachuraCache && hachuraDpr === dpr && !paletaSuja) return hachuraCache;
        const c = document.createElement('canvas');
        const t = Math.round(6 * dpr);
        c.width = t;
        c.height = t;
        const g = c.getContext('2d');
        if (!g) return null;
        g.strokeStyle = 'rgba(0, 0, 0, 0.28)';
        g.lineWidth = Math.max(1, dpr * 1.2);
        g.beginPath();
        g.moveTo(-1, t + 1);
        g.lineTo(t + 1, -1);
        g.stroke();
        hachuraCache = ctx.createPattern(c, 'repeat');
        hachuraCache?.setTransform(new DOMMatrix([1 / dpr, 0, 0, 1 / dpr, 0, 0]));
        hachuraDpr = dpr;
        return hachuraCache;
    }

    function desenharOnda(/** @type {CanvasRenderingContext2D} */ ctx) {
        if (!picos || !ondaTrackId) return;
        const P = paleta;
        const { vista } = tempo;
        const j = janelaVisivel(vista, tempo.larguraPx);
        const fontes = new Map(projeto.sources.map((f) => [f.id, f]));
        const meio = alturaNotas / 2;
        const amp = alturaNotas * 0.42;
        ctx.fillStyle = css(P.onda, P.escuro[0] === 1 ? 0.13 : 0.16);
        for (const c of projeto.clips) {
            if (c.trackId !== ondaTrackId) continue;
            const fim = c.startFrame + c.durationFrames;
            if (fim <= j.inicioFrame || c.startFrame >= j.fimFrame) continue;
            const f = fontes.get(c.sourceId);
            if (!f || f.availability !== 'disponivel') continue;
            const est = picos.obterEstado({ hash: f.hash, sampleRate: projeto.sampleRate, originalFrames: f.originalFrames, originalSampleRate: f.originalSampleRate, channels: f.channels, projectFrames: f.projectFrames });
            if (est.estado !== 'pronto' || !est.piramide) continue;
            const x0 = Math.max(0, Math.floor(quadroParaPixel(c.startFrame, vista)));
            const x1 = Math.min(larguraNotas, Math.ceil(quadroParaPixel(fim, vista)));
            const colunas = x1 - x0;
            if (colunas <= 0) continue;
            const q0 = vista.inicioFrame + x0 * vista.quadrosPorPixel;
            const r = resumirColunas(est.piramide, c.sourceOffsetFrame + (q0 - c.startFrame), vista.quadrosPorPixel, colunas);
            for (let i = 0; i < colunas; i += 1) {
                const mx = r.max[i];
                const mn = r.min[i];
                if (Number.isNaN(mx)) continue;
                const topo = meio - Math.min(1, Math.max(-1, mx)) * amp;
                const base = meio - Math.min(1, Math.max(-1, mn)) * amp;
                ctx.fillRect(x0 + i, topo, 1, Math.max(1, base - topo));
            }
        }
    }

    function desenharNotas() {
        const w = larguraNotas;
        const h = alturaNotas;
        const ctx = ajustarCanvas(cvNotas, w, h);
        if (!ctx) return;
        const P = paleta;
        const { vista } = tempo;
        const sr = taxa();
        const { min, max } = alturasVisiveis(va, h);
        ctx.fillStyle = css(P.linhaBranca);
        ctx.fillRect(0, 0, w, h);
        // Linhas das alturas: faixas das teclas pretas, divisórias e oitavas (entre B e C).
        for (let p = min; p <= max; p += 1) {
            const y = yDaAltura(p, va);
            if (ehTeclaPreta(p)) {
                ctx.fillStyle = css(P.linhaPreta);
                ctx.fillRect(0, y, w, va.linhaPx);
            }
            if (p % 12 === 0) {
                ctx.fillStyle = css(P.oitava);
                ctx.fillRect(0, Math.round(y + va.linhaPx) - 1, w, 1);
            } else if (va.linhaPx >= 9 && (p % 12 === 5)) {
                ctx.fillStyle = css(P.gradeFina);
                ctx.fillRect(0, Math.round(y + va.linhaPx) - 1, w, 1);
            }
        }
        if (ponteiro && !gesto && podeEditarNotas() && ferramenta === 'lapis') {
            ctx.fillStyle = css(P.selecao, 0.07);
            ctx.fillRect(0, yDaAltura(alturaNoY(ponteiro.y, va), va), w, va.linhaPx);
        }
        desenharOnda(ctx);
        // Grade de tempo: passo fino (leve) e passo da régua (forte).
        const { fino } = passosDaGrade(vista.quadrosPorPixel, sr);
        const j = janelaVisivel(vista, tempo.larguraPx);
        ctx.fillStyle = css(P.gradeFina);
        for (let q = Math.ceil(j.inicioFrame / fino) * fino, n = 0; q < j.fimFrame && n < 2000; q += fino, n += 1) {
            ctx.fillRect(Math.round(quadroParaPixel(q, vista)), 0, 1, h);
        }
        ctx.fillStyle = css(P.gradeGrossa);
        for (const m of marcasDaRegua(vista, tempo.larguraPx, sr)) ctx.fillRect(Math.round(m.x), 0, 1, h);
        const sel = tempo.selecaoRegua;
        if (sel) {
            const x0 = quadroParaPixel(sel.inicioFrame, vista);
            const x1 = quadroParaPixel(sel.fimFrame, vista);
            ctx.fillStyle = css(P.selecao, 0.08);
            ctx.fillRect(x0, 0, x1 - x0, h);
            ctx.fillStyle = css(P.selecao, 0.5);
            ctx.fillRect(Math.round(x0), 0, 1, h);
            ctx.fillRect(Math.round(x1) - 1, 0, 1, h);
        }

        // Notas: não selecionadas primeiro; seleção (e prévia) por cima.
        const { notas, recusado, criadas } = notasParaDesenhar();
        const destacadas = new Set([...selecao, ...criadas]);
        const visiveis = notas.filter((n) => n.pitch >= min && n.pitch <= max && n.startFrame < j.fimFrame && n.startFrame + n.durationFrames > j.inicioFrame);
        const ordem = [...visiveis.filter((n) => !destacadas.has(n.id)), ...visiveis.filter((n) => destacadas.has(n.id))];
        const emGesto = gesto && gesto.iniciado && gesto.tipo !== 'retangulo';
        const escuro = P.escuro[0] === 1;
        const hachura = padraoHachura(ctx);
        const tamFonte = Math.min(11, Math.max(8, va.linhaPx - 4));
        ctx.textBaseline = 'middle';
        for (const n of ordem) {
            const r = retanguloDaNota(n, vista, va);
            const x = Math.max(-4, r.x);
            const wN = Math.max(2, Math.min(w + 4, r.x + r.w) - x);
            const y = r.y + 1;
            const hN = Math.max(2, r.h - 2);
            const inferida = n.origin === 'inferida';
            const base = inferida ? P.inferida : P.nota;
            const marcada = destacadas.has(n.id);
            // Intensidade pela velocidade: pp fica perto do fundo, ff na cor cheia.
            const forca = 0.38 + 0.62 * (n.velocity / 127);
            let fill = misturar(P.fundo, base, forca);
            if (marcada) fill = misturar(fill, escuro ? [255, 255, 255, 1] : base, 0.22);
            const raio = Math.min(3, hN / 3, wN / 3);
            if (marcada) {
                ctx.save();
                ctx.shadowColor = css(P.selecao, 0.75);
                ctx.shadowBlur = 8;
            }
            ctx.fillStyle = css(fill, emGesto && marcada ? 0.9 : 1);
            ctx.beginPath();
            ctx.roundRect(x, y, wN, hN, raio);
            ctx.fill();
            if (marcada) ctx.restore();
            // Confiança baixa (< 60%): hachura, além do texto.
            if (n.confidence !== undefined && n.confidence < 0.6 && hachura) {
                ctx.fillStyle = hachura;
                ctx.beginPath();
                ctx.roundRect(x, y, wN, hN, raio);
                ctx.fill();
            }
            // Brilho no topo e traço de velocidade na base, proporcional.
            if (hN >= 6 && wN >= 6) {
                ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
                ctx.fillRect(x + raio, y + 1, wN - 2 * raio, 1);
                ctx.fillStyle = css(misturar(base, [0, 0, 0, 1], 0.55), 0.6);
                ctx.fillRect(x + 1, y + hN - 2, Math.max(1, (wN - 2) * (n.velocity / 127)), 2);
            }
            ctx.lineWidth = marcada ? 2 : 1;
            ctx.strokeStyle = recusado && marcada ? css(P.erro) : marcada ? css(P.selecao) : css(misturar(base, [0, 0, 0, 1], escuro ? 0.5 : 0.35));
            if (inferida && !marcada) ctx.setLineDash([4, 2]);
            ctx.beginPath();
            ctx.roundRect(x + (marcada ? 1 : 0.5), y + (marcada ? 1 : 0.5), wN - (marcada ? 2 : 1), hN - (marcada ? 2 : 1), raio);
            ctx.stroke();
            ctx.setLineDash([]);
            // Rótulo: nome e confiança (texto, além da cor).
            if (hN >= 9 && wN >= 22) {
                const rotulo = rotuloCurtoNota(n);
                ctx.font = `600 ${tamFonte}px system-ui, sans-serif`;
                ctx.save();
                ctx.beginPath();
                ctx.rect(x + 3, y, wN - 6, hN);
                ctx.clip();
                ctx.fillStyle = luminancia(fill) > 0.5 ? 'rgba(10, 14, 22, 0.88)' : 'rgba(255, 255, 255, 0.95)';
                ctx.fillText(rotulo, Math.max(x, 0) + 4, y + hN / 2 + 0.5);
                ctx.restore();
            }
        }
        if (gesto && gesto.tipo === 'retangulo' && gesto.iniciado) {
            const x0 = Math.min(gesto.x0, gesto.x);
            const y0 = Math.min(gesto.y0, gesto.y);
            ctx.fillStyle = css(P.selecao, 0.12);
            ctx.fillRect(x0, y0, Math.abs(gesto.x - gesto.x0), Math.abs(gesto.y - gesto.y0));
            ctx.strokeStyle = css(P.selecao, 0.9);
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 3]);
            ctx.strokeRect(x0 + 0.5, y0 + 0.5, Math.abs(gesto.x - gesto.x0), Math.abs(gesto.y - gesto.y0));
            ctx.setLineDash([]);
        }
        desenharPlayheads(ctx, h, false);
        if (!partituraAtiva()) {
            ctx.fillStyle = css(P.texto, 0.7);
            ctx.font = '13px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(partituras().length ? 'Escolha uma partitura.' : 'Sem partituras: crie uma vazia ou importe um MIDI.', w / 2, h / 2);
            ctx.textAlign = 'left';
        }
    }

    function atualizarCanto() {
        const p = ponteiro ? alturaNoY(ponteiro.y, va) : null;
        cantoNome.textContent = p === null ? '—' : nomeDaAltura(p);
        cantoInfo.textContent = p === null ? 'altura' : `MIDI ${p}`;
    }

    // ---------- barras, formulário e avisos ----------

    function renderizarControles() {
        const lista = partituras();
        const l = leitura();
        selPartitura.textContent = '';
        if (lista.length === 0) selPartitura.appendChild(new Option('— nenhuma —', ''));
        for (const p of lista) {
            const tipo = p.origin === 'inferida' ? 'inferida (bruta)' : p.derivedFromScoreId ? `revisão de ${p.derivedFromScoreId}` : 'manual';
            selPartitura.appendChild(new Option(`${p.id} · ${tipo} · ${p.notes.length} nota${p.notes.length === 1 ? '' : 's'}`, p.id));
        }
        selPartitura.value = scoreId ?? '';
        selPartitura.disabled = lista.length === 0;
        const p = partituraAtiva();
        const docEditavel = podeEditarDocumento();
        btnNova.disabled = !docEditavel;
        btnImportar.disabled = !docEditavel;
        btnExportar.disabled = !p;
        btnRevisao.disabled = !docEditavel || !p;
        btnRevisao.hidden = !p || p.origin !== 'inferida';
        const edita = podeEditarNotas();
        btnLapis.disabled = !edita;
        btnLapis.setAttribute('aria-pressed', ferramenta === 'lapis' && edita ? 'true' : 'false');
        btnSelecao.setAttribute('aria-pressed', ferramenta === 'selecao' || !edita ? 'true' : 'false');
        btnApagar.disabled = !edita || selecao.size === 0;
        chkGrade.checked = grade;
        selTimbre.value = timbre;
        btnMarcar.disabled = selecao.size === 0;
        const escutaOk = Boolean(opcoes.escuta);
        btnOuvir.disabled = !escutaOk || !p;
        btnParar.disabled = !escutaOk;
        selOnda.textContent = '';
        selOnda.appendChild(new Option('Nenhuma', ''));
        for (const t of projeto.tracks) selOnda.appendChild(new Option(t.name, t.id));
        selOnda.value = ondaTrackId ?? '';
        selOnda.disabled = !picos;
        cvNotas.dataset.ferramenta = edita ? ferramenta : 'selecao';
        cvNotas.setAttribute('aria-label', p
            ? `Notas da partitura ${p.id}: ${p.notes.length} notas${edita ? '' : ', somente leitura'}. Use as teclas descritas em Atalhos do piano roll.`
            : 'Piano roll sem partitura ativa.');
        resumoInfo.textContent = p ? ` · ${p.id} · ${p.notes.length} nota${p.notes.length === 1 ? '' : 's'}${p.origin === 'inferida' ? ' · inferida (somente leitura)' : ''}` : (lista.length ? ' · escolha uma partitura' : ' · sem partituras');

        // Aviso de modo (não sobrescreve o aviso de exportação aberto).
        if (aviso.dataset.tipo !== 'exportacao') {
            /** @type {string | null} */
            let texto = null;
            if (l.estado === 'futura') texto = 'A extensão de instrumentos é de uma versão futura: somente leitura.';
            else if (l.estado === 'invalida') texto = `A extensão de instrumentos está inválida: ${l.problemas[0].mensagem}`;
            else if (!sessao || !opcoes.editavel()) texto = 'Somente leitura: dá para ver, ouvir e exportar, mas não editar.';
            else if (p?.origin === 'inferida') texto = `"${p.id}" é a inferência bruta do modelo e fica intacta. Para corrigir, crie uma revisão manual (uma cópia editável).`;
            aviso.hidden = !texto;
            aviso.dataset.tipo = texto ? 'modo' : '';
            aviso.textContent = texto ?? '';
            if (texto && p?.origin === 'inferida' && docEditavel) {
                const b = botao('Criar revisão manual', 'revisao-aviso');
                b.classList.add('studio__pr-btn--primario');
                b.addEventListener('click', criarRevisao, { signal });
                aviso.append(' ', b);
            }
        }
        renderizarFormulario();
    }

    function renderizarFormulario() {
        const notas = notasAtivas().filter((n) => selecao.has(n.id));
        const edita = podeEditarNotas();
        const um = notas.length === 1 ? notas[0] : null;
        const sr = taxa();
        if (notas.length === 0) tituloForm.textContent = 'Nenhuma nota selecionada';
        else if (um) tituloForm.textContent = `Nota ${um.id}: ${descreverNota(um, sr)}`;
        else tituloForm.textContent = `${notas.length} notas selecionadas: duração e velocidade valem para todas`;
        const ativo = document.activeElement;
        /** @param {HTMLInputElement} i @param {string} v @param {boolean} habilitado */
        const por = (i, v, habilitado) => {
            if (ativo !== i) i.value = v;
            i.disabled = notas.length === 0;
            i.readOnly = !habilitado;
            i.setAttribute('aria-invalid', 'false');
        };
        const mesmo = (/** @type {(n: Nota) => number} */ f) => (notas.length > 0 && notas.every((n) => f(n) === f(notas[0])) ? String(f(notas[0])) : '');
        por(inInicio, um ? String(um.startFrame) : '', edita && Boolean(um));
        por(inDuracao, mesmo((n) => n.durationFrames), edita);
        por(inAltura, um ? String(um.pitch) : mesmo((n) => n.pitch), edita && Boolean(um));
        por(inVelocidade, mesmo((n) => n.velocity), edita);
        por(inCanal, um ? String(um.channel) : mesmo((n) => n.channel), edita && Boolean(um));
        inAltura.title = um ? `${nomeDaAltura(um.pitch, { ascii: true })} — número MIDI (60) ou nome (C4, F#3, Bb2)` : 'Número MIDI (60) ou nome (C4, F#3, Bb2)';
        confianca.textContent = um ? textoConfianca(um) : notas.length > 1 ? `${notas.filter((n) => n.origin === 'inferida').length} inferida(s)` : '—';
        confianca.dataset.inferida = um?.origin === 'inferida' ? '1' : '0';
        btnAplicar.disabled = !edita || notas.length === 0;
        erroForm.textContent = '';
        for (const i of Object.values(campos)) i.removeAttribute('aria-describedby');
    }

    /** @param {string | null} campo @param {string} texto */
    function erroNoFormulario(campo, texto) {
        erroForm.textContent = texto;
        const i = campo ? campos[campo] : null;
        if (i) {
            i.setAttribute('aria-invalid', 'true');
            i.setAttribute('aria-describedby', erroForm.id);
            i.focus();
        }
        mensagem(texto, true);
    }

    function aplicarFormulario() {
        const notas = notasAtivas().filter((n) => selecao.has(n.id));
        if (notas.length === 0) return;
        if (!podeEditarNotas()) { mensagem(partituraAtiva()?.origin === 'inferida' ? 'A partitura inferida bruta é somente leitura: crie uma revisão manual.' : 'Projeto somente leitura.', true); return; }
        for (const i of Object.values(campos)) i.setAttribute('aria-invalid', 'false');
        /** @type {ComandoNotas[]} */
        let comandos = [];
        if (notas.length === 1) {
            const r = comandosDaEdicaoNumerica(notas[0], { inicio: inInicio.value, duracao: inDuracao.value, altura: inAltura.value, velocidade: inVelocidade.value, canal: inCanal.value }, taxa());
            if (!r.ok) { erroNoFormulario(r.campo, r.mensagem); return; }
            comandos = r.comandos;
        } else {
            const ids = notas.map((n) => n.id);
            /** @type {{ durationFrames?: number, velocity?: number }} */
            const ed = {};
            if (inDuracao.value.trim() !== '') {
                const r = comandosDaEdicaoNumerica(notas[0], { duracao: inDuracao.value }, taxa());
                if (!r.ok) { erroNoFormulario(r.campo, r.mensagem); return; }
                const c = /** @type {any} */ (r.comandos[0]);
                ed.durationFrames = c ? c.durationFrames : notas[0].durationFrames;
            }
            if (inVelocidade.value.trim() !== '') {
                const v = /^-?\d+$/.test(inVelocidade.value.trim()) ? Number(inVelocidade.value.trim()) : NaN;
                if (!Number.isSafeInteger(v)) { erroNoFormulario('velocidade', 'Velocidade: use um número inteiro de 1 a 127.'); return; }
                ed.velocity = v;
            }
            if (Object.keys(ed).length > 0) comandos = [cmd.editar(ids, ed)];
        }
        if (comandos.length === 0) { mensagem('Nada mudou.'); return; }
        const p = partituraAtiva();
        if (!p || !scoreId) return;
        const prev = aplicarComandosNotas(projeto, scoreId, comandos);
        if (!prev.ok) {
            erroNoFormulario(campoDoErro(prev.erro.codigo), prev.erro.mensagem);
            return;
        }
        if (executarResultado(prev, 'Editar nota')) {
            mensagem('Edição numérica aplicada.');
            const n = notasAtivas().find((x) => x.id === notas[0].id);
            if (n && notas.length === 1) void ouvirNota(n.pitch, n.velocity, n.channel);
        }
    }

    function fecharAvisoExportacao() {
        if (aviso.dataset.tipo !== 'exportacao') return;
        aviso.dataset.tipo = '';
        aviso.removeAttribute('role');
        aviso.removeAttribute('aria-labelledby');
        renderizarControles();
    }

    /** @param {Uint8Array} bytes @param {string} nome */
    function baixar(bytes, nome) {
        if (opcoes.baixar) { opcoes.baixar(bytes, nome); return; }
        const url = URL.createObjectURL(new Blob([/** @type {BlobPart} */ (bytes)], { type: 'audio/midi' }));
        const a = el('a');
        a.href = url;
        a.download = nome;
        a.hidden = true;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
    }

    /** @param {boolean} simplificar */
    function exportar(simplificar) {
        const p = partituraAtiva();
        if (!p || !scoreId) return;
        const r = exportarMidiDoDocumento(projeto, scoreId, simplificar ? { simplificar: true } : {});
        if (r.ok) {
            baixar(r.bytes, `${scoreId}.mid`);
            fecharAvisoExportacao();
            const s = r.simplificacoes.length;
            mensagem(`MIDI exportado: ${r.resumo.notas} notas${s ? `, ${s} simplificação(ões) aplicada(s)` : ''}${r.avisos.length ? `, ${r.avisos.length} aviso(s)` : ''}.`);
            return;
        }
        const bloqueada = r.erro.codigo === CODIGOS_EXPORTACAO_MIDI.EXPORTACAO_BLOQUEADA;
        aviso.textContent = '';
        aviso.hidden = false;
        aviso.dataset.tipo = 'exportacao';
        aviso.setAttribute('role', 'alertdialog');
        const titulo = el('strong', 'studio__pr-aviso-titulo', bloqueada ? 'Exportação MIDI bloqueada' : 'Não foi possível exportar');
        titulo.id = `studio-pr-aviso-titulo-${++contadorIds}`;
        aviso.setAttribute('aria-labelledby', titulo.id);
        const lista = el('ul', 'studio__pr-aviso-lista');
        lista.dataset.studioPr = 'bloqueios';
        for (const b of r.bloqueios) {
            const acao = b.acao === 'omitido' ? 'será omitido' : 'será ajustado';
            lista.appendChild(el('li', '', bloqueada ? `${b.mensagem} (${acao} ao simplificar)` : b.mensagem));
        }
        const acoes = el('div', 'studio__pr-aviso-acoes');
        if (bloqueada) {
            const s = botao('Exportar simplificando', 'exportar-simplificar', 'Aplica as simplificações listadas só no arquivo; a partitura não muda');
            s.classList.add('studio__pr-btn--primario');
            s.addEventListener('click', () => exportar(true), { signal });
            acoes.append(s);
        }
        const c = botao(bloqueada ? 'Cancelar' : 'Fechar', 'exportar-cancelar');
        c.addEventListener('click', () => { fecharAvisoExportacao(); btnExportar.focus(); }, { signal });
        acoes.append(c);
        aviso.append(titulo, el('p', 'studio__pr-aviso-texto', bloqueada ? `${r.erro.mensagem}` : r.erro.mensagem), lista, acoes);
        mensagem(bloqueada ? 'Exportação bloqueada: veja a lista e escolha simplificar ou cancelar.' : r.erro.mensagem, true);
        /** @type {HTMLElement} */ (acoes.firstElementChild).focus();
    }

    function criarRevisao() {
        const p = partituraAtiva();
        if (!p) return;
        const r = criarRevisaoManual(projeto, p.id, { id: idLivre(`${p.id}-revisao`) });
        if (executarResultado(r, 'Criar revisão manual') && r.ok) {
            pararEscuta();
            scoreId = r.scoreId;
            selecao = new Set();
            mensagem(`Revisão manual "${r.scoreId}" criada a partir de "${p.id}": edite a cópia; a inferência bruta fica intacta.`);
            agendarPersistencia();
            renderizarControles();
            agendar();
        }
    }

    // ---------- seleção e vista ----------

    /** @param {Iterable<string>} ids @param {string | null} [novoFoco] */
    function selecionar(ids, novoFoco) {
        selecao = new Set(ids);
        foco = novoFoco !== undefined ? novoFoco : ([...selecao][0] ?? null);
        renderizarControles();
        agendar();
    }

    /** Rola o tempo/alturas para mostrar a nota, se ela estiver fora. @param {string} id */
    function revelar(id) {
        const n = notasAtivas().find((x) => x.id === id);
        if (!n) return;
        const { vista, larguraPx } = tempo;
        const j = janelaVisivel(vista, larguraPx);
        if (n.startFrame < j.inicioFrame || n.startFrame >= j.fimFrame) {
            opcoes.tempo.definirVista({ ...vista, inicioFrame: Math.max(0, n.startFrame - Math.round(larguraPx * 0.15 * vista.quadrosPorPixel)) });
        }
        const { min, max } = alturasVisiveis(va, alturaNotas);
        if (n.pitch <= min || n.pitch >= max) {
            va = enquadrarAlturas(va, n.pitch, n.pitch, alturaNotas);
            agendarPersistencia();
        }
    }

    /** @param {boolean} anunciar */
    function enquadrar(anunciar) {
        const notas = notasAtivas();
        if (notas.length === 0) {
            va = normalizarVistaAlturas({ ...va, topo: 72 + alturaNotas / va.linhaPx / 2 }, alturaNotas);
        } else {
            va = enquadrarAlturas(va, Math.min(...notas.map((n) => n.pitch)), Math.max(...notas.map((n) => n.pitch)), alturaNotas);
        }
        if (anunciar) mensagem('Alturas enquadradas.');
        agendarPersistencia();
        agendar();
    }

    // ---------- ponteiro na área de notas ----------

    /** @param {PointerEvent | MouseEvent} e */
    function pos(e) {
        const r = cvNotas.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    function grelhaPasso() {
        return grade ? passosDaGrade(tempo.vista.quadrosPorPixel, taxa()).fino : 0;
    }

    function atualizarPlanoGesto() {
        const g = gesto;
        if (!g || !g.iniciado) return;
        const notas = notasAtivas();
        const dx = g.x - g.x0;
        const dy = g.y - g.y0;
        if (g.tipo === 'retangulo') {
            const dentro = idsNoRetangulo(notas, { x0: g.x0, y0: g.y0, x1: g.x, y1: g.y }, tempo.vista, va);
            selecao = new Set([...g.base, ...dentro]);
            return;
        }
        const alvos = notas.filter((n) => g.ids.includes(n.id));
        const ancora = notas.find((n) => n.id === g.ancora) ?? alvos[0];
        if (g.tipo === 'mover') {
            const pl = ancora ? planejarMover(alvos, ancora, dx, dy, tempo.vista, va, { grade: grelhaPasso() }) : null;
            g.plano = pl;
            const altura = ancora ? ancora.pitch + (pl?.deltaPitch ?? 0) : null;
            if (altura !== null && altura !== g.alturaOuvida) {
                g.alturaOuvida = altura;
                void ouvirNota(altura, ancora?.velocity, ancora?.channel);
            }
            mensagem(pl ? `Mover ${pl.deltaFrames >= 0 ? '+' : ''}${pl.deltaFrames} quadros, ${pl.deltaPitch >= 0 ? '+' : ''}${pl.deltaPitch} semitons. Esc cancela.` : 'Mover: sem mudança. Esc cancela.');
        } else if (g.tipo === 'redimensionar') {
            const pl = ancora ? planejarRedimensionar(alvos, ancora, dx, tempo.vista, { grade: grelhaPasso() }) : null;
            g.plano = pl;
            mensagem(pl ? `Duração ${pl.deltaDurationFrames >= 0 ? '+' : ''}${pl.deltaDurationFrames} quadros. Esc cancela.` : 'Duração: sem mudança. Esc cancela.');
        } else if (g.tipo === 'desenhar') {
            const pl = planejarDesenho({ x0: g.x0, y0: g.y0, x1: g.x }, tempo.vista, va, { grade: grelhaPasso(), duracaoPadrao: duracaoDeDesenho(), ...padraoDeDesenho() });
            g.plano = pl;
            mensagem(`Nova nota ${nomeDaAltura(pl.nota.pitch)}: ${pl.nota.durationFrames} quadros (${formatarQuadroComoTempo(pl.nota.durationFrames, taxa())}). Esc cancela.`);
        }
    }

    function duracaoDeDesenho() {
        return duracaoPadrao ?? passosDaGrade(tempo.vista.quadrosPorPixel, taxa()).grosso;
    }
    function padraoDeDesenho() {
        const ref = notasAtivas().find((n) => n.id === foco);
        return { velocity: ref?.velocity ?? VELOCIDADE_PADRAO, channel: ref?.channel ?? 0 };
    }

    /** Cancela o gesto em curso sem aplicar nada e sem deixar voz tocando. */
    function cancelarGesto() {
        if (!gesto) return false;
        const g = gesto;
        gesto = null;
        try { cvNotas.releasePointerCapture(g.pointerId); } catch { /* já solta */ }
        if (g.tipo === 'retangulo') selecao = new Set(g.base);
        pararEscuta();
        mensagem('Gesto cancelado: nada foi alterado.');
        renderizarControles();
        agendar();
        return true;
    }

    function concluirGesto() {
        const g = gesto;
        gesto = null;
        if (!g) return;
        if (g.tipo === 'retangulo') {
            if (!g.iniciado && !g.base.size) selecao = new Set();
            foco = [...selecao][0] ?? null;
            if (g.iniciado) mensagem(`${selecao.size} nota(s) selecionada(s).`);
            renderizarControles();
            agendar();
            return;
        }
        if (g.tipo === 'desenhar') {
            g.iniciado = true;
            atualizarPlanoGesto();
        }
        const plano = g.plano;
        if (!g.iniciado || !plano) { agendar(); return; }
        const r = executarComandos(plano.comandos, plano.rotulo);
        if (r) {
            if (g.tipo === 'desenhar' && r.criadas.length) {
                const n = notasAtivas().find((x) => x.id === r.criadas[0]);
                if (n && Math.abs(g.x - g.x0) >= LIMIAR_ARRASTO_PX) duracaoPadrao = n.durationFrames;
                selecionar(r.criadas, r.criadas[0]);
            } else if (g.tipo === 'redimensionar') {
                const n = notasAtivas().find((x) => x.id === g.ancora);
                if (n) duracaoPadrao = n.durationFrames;
            }
        }
        renderizarControles();
        agendar();
    }

    cvNotas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !partituraAtiva()) return;
        cvNotas.focus({ preventScroll: true });
        const { x, y } = pos(e);
        const notas = notasAtivas();
        const alvo = notaSobPonto(notas, x, y, tempo.vista, va, { prioridade: selecao });
        const edita = podeEditarNotas();
        const aditivo = e.shiftKey || e.ctrlKey || e.metaKey;
        /** @param {'mover' | 'redimensionar' | 'desenhar' | 'retangulo'} tipo @param {string[]} ids @param {string | null} ancora */
        const iniciar = (tipo, ids, ancora) => {
            gesto = { tipo, pointerId: e.pointerId, x0: x, y0: y, x, y, iniciado: false, ids, ancora, base: new Set(aditivo ? selecao : []), alturaOuvida: null, plano: null };
            capturar(cvNotas, e.pointerId);
        };
        if (alvo) {
            const n = /** @type {Nota} */ (notas.find((k) => k.id === alvo.id));
            if (e.altKey && edita) {
                executarComandos([cmd.apagar([n.id])], 'Apagar nota');
                selecao.delete(n.id);
                renderizarControles();
                return;
            }
            if (e.ctrlKey || e.metaKey || e.shiftKey) {
                const s = new Set(selecao);
                if (s.has(n.id)) s.delete(n.id); else s.add(n.id);
                selecionar(s, s.has(n.id) ? n.id : foco);
                return;
            }
            if (!selecao.has(n.id)) selecionar([n.id], n.id);
            else { foco = n.id; renderizarFormulario(); }
            void ouvirNota(n.pitch, n.velocity, n.channel);
            if (!edita) return;
            const ids = notas.filter((k) => selecao.has(k.id)).map((k) => k.id);
            iniciar(alvo.zona === 'borda' ? 'redimensionar' : 'mover', ids, n.id);
            if (gesto) gesto.alturaOuvida = n.pitch;
            return;
        }
        if (edita && ferramenta === 'lapis' && !aditivo) {
            iniciar('desenhar', [], null);
            const p = alturaNoY(y, va);
            if (gesto) gesto.alturaOuvida = p;
            void ouvirNota(p, padraoDeDesenho().velocity, padraoDeDesenho().channel);
            return;
        }
        iniciar('retangulo', [], null);
    }, { signal });

    cvNotas.addEventListener('pointermove', (e) => {
        const p = pos(e);
        ponteiro = p;
        if (gesto && gesto.pointerId === e.pointerId) {
            gesto.x = p.x;
            gesto.y = p.y;
            if (!gesto.iniciado && Math.hypot(p.x - gesto.x0, p.y - gesto.y0) < LIMIAR_ARRASTO_PX) return;
            gesto.iniciado = true;
            atualizarPlanoGesto();
            agendar();
            return;
        }
        const alvo = partituraAtiva() ? notaSobPonto(notasAtivas(), p.x, p.y, tempo.vista, va, { prioridade: selecao }) : null;
        const n = alvo ? notasAtivas().find((k) => k.id === alvo.id) : null;
        const edita = podeEditarNotas();
        cvNotas.style.cursor = alvo ? (edita ? (alvo.zona === 'borda' ? 'ew-resize' : 'grab') : 'pointer') : (edita && ferramenta === 'lapis' ? 'crosshair' : 'default');
        cvNotas.title = n ? descreverNota(n, taxa()) : '';
        const q = pixelParaQuadro(p.x, tempo.vista);
        info.textContent = n
            ? descreverNota(n, taxa())
            : `${nomeDaAltura(alturaNoY(p.y, va))} (${alturaNoY(p.y, va)}) · ${formatarQuadroComoTempo(q, taxa())} · quadro ${q}`;
        agendar();
    }, { signal });

    cvNotas.addEventListener('pointerleave', () => {
        if (gesto) return;
        ponteiro = null;
        info.textContent = '';
        agendar();
    }, { signal });

    cvNotas.addEventListener('pointerup', (e) => {
        if (!gesto || gesto.pointerId !== e.pointerId) return;
        concluirGesto();
    }, { signal });
    cvNotas.addEventListener('pointercancel', () => { cancelarGesto(); }, { signal });
    cvNotas.addEventListener('lostpointercapture', () => { if (gesto) cancelarGesto(); }, { signal });
    cvNotas.addEventListener('dblclick', (e) => {
        const { x, y } = pos(e);
        const alvo = notaSobPonto(notasAtivas(), x, y, tempo.vista, va, { prioridade: selecao });
        if (alvo) { selecionar([alvo.id], alvo.id); inInicio.focus(); inInicio.select(); }
    }, { signal });

    /** @param {WheelEvent} e @param {boolean} soAlturas */
    function rodar(e, soAlturas) {
        const { x, y } = pos(e);
        if (!soAlturas && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            opcoes.tempo.definirVista(aplicarZoomAncorado(tempo.vista, e.deltaY > 0 ? FATOR_ZOOM_RODA : 1 / FATOR_ZOOM_RODA, x, tempo.larguraPx));
            return;
        }
        if (e.altKey) {
            e.preventDefault();
            va = zoomVertical(va, va.linhaPx * (e.deltaY > 0 ? 1 / 1.12 : 1.12), y, alturaNotas);
        } else if (!soAlturas && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
            e.preventDefault();
            opcoes.tempo.definirVista(deslocarVista(tempo.vista, e.deltaX || e.deltaY, tempo.larguraPx));
            return;
        } else {
            e.preventDefault();
            const linhas = e.deltaMode === 1 ? e.deltaY : e.deltaY / va.linhaPx;
            va = normalizarVistaAlturas({ ...va, topo: va.topo - linhas }, alturaNotas);
        }
        agendarPersistencia();
        agendar();
    }
    cvNotas.addEventListener('wheel', (e) => rodar(e, false), { signal, passive: false });
    cvTeclado.addEventListener('wheel', (e) => rodar(e, true), { signal, passive: false });

    // Teclado lateral: clique ouve a altura; duplo clique seleciona as notas dela.
    cvTeclado.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const r = cvTeclado.getBoundingClientRect();
        void ouvirNota(alturaNoY(e.clientY - r.top, va), VELOCIDADE_PADRAO, 0, true);
    }, { signal });
    cvTeclado.addEventListener('dblclick', (e) => {
        const r = cvTeclado.getBoundingClientRect();
        const p = alturaNoY(e.clientY - r.top, va);
        const ids = selecionarNotas(notasAtivas(), { pitchMin: p, pitchMax: p });
        selecionar(ids, ids[0] ?? null);
        mensagem(`${ids.length} nota(s) ${nomeDaAltura(p)} selecionada(s).`);
    }, { signal });
    cvTeclado.addEventListener('pointermove', (e) => {
        const r = cvTeclado.getBoundingClientRect();
        ponteiro = { x: -1, y: e.clientY - r.top };
        agendar();
    }, { signal });

    // Régua própria: clique move o playhead da timeline; arrasto marca a seleção da régua (frase do loop).
    /** @type {{ q0: number, x0: number, pointerId: number, iniciado: boolean } | null} */
    let arrastoRegua = null;
    cvRegua.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const r = cvRegua.getBoundingClientRect();
        const q = pixelParaQuadro(e.clientX - r.left, tempo.vista);
        if (e.shiftKey) { opcoes.tempo.definirSelecaoRegua(normalizarSelecaoRegua(tempo.playhead, q)); return; }
        arrastoRegua = { q0: q, x0: e.clientX, pointerId: e.pointerId, iniciado: false };
        capturar(cvRegua, e.pointerId);
    }, { signal });
    cvRegua.addEventListener('pointermove', (e) => {
        const a = arrastoRegua;
        if (!a || a.pointerId !== e.pointerId) return;
        if (!a.iniciado && Math.abs(e.clientX - a.x0) < 4) return;
        a.iniciado = true;
        const r = cvRegua.getBoundingClientRect();
        opcoes.tempo.definirSelecaoRegua(normalizarSelecaoRegua(a.q0, pixelParaQuadro(e.clientX - r.left, tempo.vista)));
    }, { signal });
    cvRegua.addEventListener('pointerup', (e) => {
        const a = arrastoRegua;
        arrastoRegua = null;
        if (a && a.pointerId === e.pointerId && !a.iniciado) opcoes.tempo.definirPlayhead(a.q0);
    }, { signal });
    cvRegua.addEventListener('pointercancel', () => { arrastoRegua = null; }, { signal });
    cvRegua.addEventListener('wheel', (e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const r = cvRegua.getBoundingClientRect();
        opcoes.tempo.definirVista(aplicarZoomAncorado(tempo.vista, e.deltaY > 0 ? FATOR_ZOOM_RODA : 1 / FATOR_ZOOM_RODA, e.clientX - r.left, tempo.larguraPx));
    }, { signal, passive: false });

    // ---------- teclado ----------

    /** @param {KeyboardEvent} e */
    function teclaNasNotas(e) {
        if (e.key === 'Escape') {
            if (gesto) { cancelarGesto(); return true; }
            if (selecao.size > 0) { selecionar([], null); mensagem('Seleção limpa.'); return true; }
            return false;
        }
        if (gesto) return true; // durante o arrasto, só Esc conta
        if (e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) { if (!e.repeat) alternarOuvir(); return true; }
        if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (selecao.size === 0) return false;
            (selecao.size === 1 ? inInicio : inVelocidade).focus();
            return true;
        }
        const notas = notasAtivas();
        const acao = acaoDaTecla(e, { notas, selecao, foco, passos: passosDaGrade(tempo.vista.quadrosPorPixel, taxa()) });
        if (!acao) return false;
        if (acao.tipo === 'aviso') { mensagem(acao.mensagem, true); return true; }
        if (acao.tipo === 'selecionar') {
            selecionar(acao.ids, acao.foco);
            if (acao.foco) {
                revelar(acao.foco);
                const n = notasAtivas().find((x) => x.id === acao.foco);
                if (n) mensagem(descreverNota(n, taxa()));
            }
            return true;
        }
        if (!podeEditarNotas()) {
            mensagem(partituraAtiva()?.origin === 'inferida' ? 'A partitura inferida bruta é somente leitura: use "Criar revisão manual".' : 'Projeto somente leitura: edição indisponível.', true);
            return true;
        }
        const r = executarComandos(acao.comandos, acao.rotulo);
        if (r && acao.selecionarCriadas && r.criadas.length) selecionar(r.criadas, r.criadas[0]);
        if (r && acao.rotulo !== 'Apagar notas') {
            const n = notasAtivas().find((x) => x.id === (foco ?? [...selecao][0]));
            if (n && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) void ouvirNota(n.pitch, n.velocity, n.channel);
            if (foco) revelar(foco);
        }
        if (r && acao.rotulo === 'Apagar notas') selecionar([], null);
        return true;
    }

    // Teclas dentro do piano roll não vazam para a timeline (setas, S, Delete...) nem para o Studio (Esc sai),
    // exceto desfazer/refazer, que o editor trata.
    raiz.addEventListener('keydown', (e) => {
        const historico = (e.ctrlKey || e.metaKey) && !e.altKey && ['z', 'y'].includes(e.key.toLowerCase());
        if (historico) return;
        if (e.target === cvNotas) {
            if (teclaNasNotas(e)) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
        }
        if (e.key === 'Escape' && gesto) {
            e.preventDefault();
            e.stopPropagation();
            cancelarGesto();
            return;
        }
        if (e.key === 'Escape') return; // sem gesto, Esc segue o padrão do Studio
        e.stopPropagation();
    }, { signal });

    // ---------- controles ----------

    painel.addEventListener('toggle', () => {
        aberto = painel.open;
        if (!aberto) pararEscuta();
        agendarPersistencia();
        if (aberto) { renderizarControles(); agendar(); }
    }, { signal });
    selPartitura.addEventListener('change', () => {
        pararEscuta();
        scoreId = selPartitura.value || null;
        selecao = new Set();
        foco = null;
        enquadrarPendente = true;
        agendarPersistencia();
        renderizarControles();
        agendar();
    }, { signal });
    btnNova.addEventListener('click', () => {
        const r = criarPartituraVazia(projeto, { id: idLivre('partitura-1') });
        if (executarResultado(r, 'Nova partitura') && r.ok) {
            pararEscuta();
            scoreId = r.scoreId;
            selecao = new Set();
            ferramenta = 'lapis';
            mensagem(`Partitura vazia "${r.scoreId}" criada. Desenhe com o Lápis.`);
            agendarPersistencia();
            renderizarControles();
            agendar();
        }
    }, { signal });
    btnImportar.addEventListener('click', () => entradaMidi.click(), { signal });
    entradaMidi.addEventListener('change', async () => {
        const arquivo = entradaMidi.files?.[0];
        entradaMidi.value = '';
        if (!arquivo) return;
        if (arquivo.size > LIMITES_MIDI.bytesArquivo) {
            mensagem(`"${arquivo.name}" tem ${arquivo.size} bytes, acima do limite de ${LIMITES_MIDI.bytesArquivo} para MIDI.`, true);
            return;
        }
        let bytes;
        try { bytes = new Uint8Array(await arquivo.arrayBuffer()); } catch (erro) { mensagem(`Não foi possível ler "${arquivo.name}": ${erro instanceof Error ? erro.message : String(erro)}`, true); return; }
        if (destruido) return;
        const r = importarMidi(projeto, bytes, { ancora: 'tick-zero', quadroAncora: tempo.playhead, id: idLivre(`midi-${arquivo.name.replace(/\.midi?$/i, '')}`) });
        if (executarResultado(r, 'Importar MIDI') && r.ok) {
            pararEscuta();
            scoreId = r.scoreId;
            selecao = new Set();
            enquadrarPendente = true;
            mensagem(`"${arquivo.name}" importado como "${r.scoreId}": ${r.resumo.notas} notas, tick 0 no quadro ${tempo.playhead}${r.avisos.length ? `; ${r.avisos.length} aviso(s): ${r.avisos[0].mensagem}` : ''}.`);
            agendarPersistencia();
            renderizarControles();
            agendar();
        }
    }, { signal });
    btnExportar.addEventListener('click', () => exportar(false), { signal });
    btnRevisao.addEventListener('click', criarRevisao, { signal });
    btnLapis.addEventListener('click', () => { ferramenta = 'lapis'; agendarPersistencia(); renderizarControles(); cvNotas.focus(); }, { signal });
    btnSelecao.addEventListener('click', () => { ferramenta = 'selecao'; agendarPersistencia(); renderizarControles(); cvNotas.focus(); }, { signal });
    btnApagar.addEventListener('click', () => {
        const ids = notasAtivas().filter((n) => selecao.has(n.id)).map((n) => n.id);
        if (ids.length && executarComandos([cmd.apagar(ids)], 'Apagar notas')) selecionar([], null);
    }, { signal });
    chkGrade.addEventListener('change', () => { grade = chkGrade.checked; agendarPersistencia(); }, { signal });
    selOnda.addEventListener('change', () => { ondaTrackId = selOnda.value || null; agendarPersistencia(); agendar(); }, { signal });
    btnAltMenos.addEventListener('click', () => { va = zoomVertical(va, va.linhaPx / 1.25, alturaNotas / 2, alturaNotas); agendarPersistencia(); agendar(); }, { signal });
    btnAltMais.addEventListener('click', () => { va = zoomVertical(va, va.linhaPx * 1.25, alturaNotas / 2, alturaNotas); agendarPersistencia(); agendar(); }, { signal });
    btnEnquadrar.addEventListener('click', () => enquadrar(true), { signal });
    selTimbre.addEventListener('change', () => {
        timbre = selTimbre.value;
        pararEscuta();
        agendarPersistencia();
        mensagem(`Timbre: ${ROTULOS_TIMBRE[timbre] ?? timbre}. Timbres de referência são de teste, não instrumentos realistas.`);
    }, { signal });
    btnOuvir.addEventListener('click', alternarOuvir, { signal });
    btnParar.addEventListener('click', () => { pararEscuta(); mensagem('Escuta parada.'); }, { signal });
    chkRepetir.addEventListener('change', () => { if (frase) frase.repetir = chkRepetir.checked; }, { signal });
    btnMarcar.addEventListener('click', () => {
        const sel = notasAtivas().filter((n) => selecao.has(n.id));
        if (sel.length === 0) return;
        const faixa = normalizarSelecaoRegua(Math.min(...sel.map((n) => n.startFrame)), Math.max(...sel.map((n) => n.startFrame + n.durationFrames)));
        opcoes.tempo.definirSelecaoRegua(faixa);
        if (faixa) mensagem(`Frase marcada na régua: quadros ${faixa.inicioFrame} a ${faixa.fimFrame}.`);
    }, { signal });
    form.addEventListener('submit', (e) => { e.preventDefault(); aplicarFormulario(); }, { signal });
    form.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && document.activeElement instanceof HTMLInputElement) {
            e.preventDefault();
            e.stopPropagation();
            renderizarFormulario();
            cvNotas.focus();
        }
    }, { signal });

    // ---------- sincronia, tema e ciclo de vida ----------

    const cancelarTempo = opcoes.tempo.aoMudar((est) => {
        tempo = est;
        if (aberto && !destruido && !rafId) desenhar();
    });
    const cancelarPicos = picos ? picos.aoMudar(() => { if (ondaTrackId) agendar(); }) : null;
    /** @type {ResizeObserver | null} */
    let observador = null;
    if (typeof ResizeObserver === 'function') {
        observador = new ResizeObserver(() => agendar());
        observador.observe(area);
        observador.observe(cvRegua);
    }
    /** @type {MutationObserver | null} */
    let observadorTema = null;
    if (typeof MutationObserver === 'function') {
        observadorTema = new MutationObserver(() => { paletaSuja = true; agendar(); });
        observadorTema.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-tema', 'data-claro', 'data-aparencia'] });
        const studio = host.closest('.studio');
        if (studio) observadorTema.observe(studio, { attributes: true, attributeFilter: ['style', 'class'] });
    }
    const aoVisibilidade = () => { if (document.hidden) pararEscuta(); };
    document.addEventListener('visibilitychange', aoVisibilidade, { signal });

    function destruir() {
        if (destruido) return;
        persistirAgora();
        pararEscuta();
        destruido = true;
        if (rafId) cancelAnimationFrame(rafId);
        rafId = 0;
        cancelarTempo();
        cancelarPicos?.();
        observador?.disconnect();
        observadorTema?.disconnect();
        banco?.limparTudo();
        raiz.remove();
    }
    signal.addEventListener('abort', destruir, { once: true });

    /** @param {import('../projeto.mjs').ProjetoStudioV1} novo */
    function atualizarProjeto(novo) {
        if (destruido) return;
        const mesmo = novo.id === projeto.id;
        if (!mesmo) persistirAgora();
        projeto = novo;
        if (!mesmo) {
            pararEscuta();
            restaurar();
            painel.open = aberto;
        } else {
            if (scoreId && !partituraAtiva()) {
                pararEscuta();
                const lista = partituras();
                scoreId = (lista.find((p) => p.origin !== 'inferida') ?? lista[0])?.id ?? null;
                selecao = new Set();
            }
            if (!scoreId && partituras().length > 0) scoreId = partituras()[0].id;
            const existentes = new Set(notasAtivas().map((n) => n.id));
            selecao = new Set([...selecao].filter((id) => existentes.has(id)));
            if (foco && !existentes.has(foco)) foco = [...selecao][0] ?? null;
            if (ondaTrackId && !projeto.tracks.some((t) => t.id === ondaTrackId)) ondaTrackId = null;
        }
        tempo = opcoes.tempo.obter();
        renderizarControles();
        agendar();
    }

    restaurar();
    painel.open = aberto;
    atualizarBotoesEscuta();
    renderizarControles();
    agendar();

    return {
        atualizarProjeto,
        destruir,
        /** Estado para testes e diagnóstico (cópias). */
        obterEstado() {
            return {
                scoreId,
                selecao: [...selecao],
                foco,
                ferramenta,
                vistaAlturas: { ...va },
                aberto,
                timbre,
                gesto: gesto ? gesto.tipo : null,
                tocandoFrase: Boolean(frase),
                vozesAtivas: sint?.quantidadeVozesAtivas() ?? 0,
            };
        },
        /** Coordenadas (px no canvas de notas) do centro de uma nota, para testes. @param {string} id */
        centroDaNota(id) {
            const n = notasAtivas().find((x) => x.id === id);
            if (!n) return null;
            const r = retanguloDaNota(n, tempo.vista, va);
            return { x: r.x + r.w / 2, y: r.y + r.h / 2, direita: r.x + r.w - 2 };
        },
        /** Y (px) do centro da linha de uma altura. @param {number} pitch */
        yDaAltura: (pitch) => yDaAltura(pitch, va) + va.linhaPx / 2,
        xDoQuadro: (/** @type {number} */ q) => quadroParaPixel(q, tempo.vista),
        pararEscuta,
    };
}
