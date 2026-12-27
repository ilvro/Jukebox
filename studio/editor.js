// @ts-check
// Montagem e desmontagem da superfície do Studio (carregado por import() ao entrar no Studio).

import {
    SUPERFICIE_BIBLIOTECA,
    SUPERFICIE_STUDIO,
    alvoEditavel,
    decidirAtalhoStudio,
    entrarNoStudio,
    voltarParaBiblioteca,
} from '../superficie.mjs';
import { criarEscutaPrivada } from './escuta.js';
import {
    CLASSIFICACAO_DOCUMENTO,
    carregarDocumentoProtegido,
    criarClipe,
    criarFonte,
    criarPista,
    criarProjeto,
    exportarBytesProtegidos,
    extrairResumoInspecao,
} from './projeto.mjs';
import { getOrderedSongStates, getSongState } from '../song-state.mjs';
import {
    CANAL_SINCRONIZACAO_STUDIO,
    criarRepositorioStudio,
} from './repositorio.js';
import {
    ACAO_SAIDA,
    ESTADO_SALVAMENTO,
    criarControladorSalvamento,
} from './salvamento.js';
import { criarRegistroMidias } from './midias.js';
import { montarTimeline } from './timeline.js';
import { criarServicoPicos } from './picos.js';
import { criarSessaoEdicao, interpretarAtalhoHistorico } from './gestos.mjs';
import { criarDecodificadorStudio } from './decodificacao.js';
import { criarFontesPcmDeMidias, criarTransporte } from './transporte.js';
import { montarPainelStems } from './instrumentos/comparacao.js';
import { montarPainelAdaptativa } from './adaptativa/painel.js';
import { montarPianoRoll } from './instrumentos/piano-roll.js';
import { montarDialogoRender } from './render-ui.js';
import { criarControleReproducao } from './reproducao.js';
import {
    abrirProjetoComDiagnostico,
    gerarBackupProjeto,
    religarFonteNoProjeto,
    verificarProntidaoRender,
} from './recuperacao.js';

const SELETORES_FUNDO_BIBLIOTECA = ['.top-header', '#som-palco', '#hotkey-panel'];
const SELETORES_SCROLL_BIBLIOTECA = ['.song-grid-container', '#player-container', '#scene-panel', '#hotkey-panel'];
const LINK_CSS_SELETOR = 'link[data-studio-css="1"]';

/**
 * @typedef {Object} EstadoFundoElemento
 * @property {HTMLElement} el
 * @property {string | null} ariaHiddenAnterior
 * @property {boolean} inertAnterior
 */

/**
 * @typedef {Object} EstadoScrollElemento
 * @property {HTMLElement} el
 * @property {number} scrollTop
 * @property {number} scrollLeft
 */

/**
 * @typedef {Object} MontagemStudio
 * @property {HTMLElement} host
 * @property {AbortController} abortController
 * @property {EstadoFundoElemento[]} fundoSalvo
 * @property {EstadoScrollElemento[]} scrollSalvo
 * @property {Set<() => void>} descartaveis
 * @property {ReturnType<typeof criarEscutaPrivada>} escuta
 * @property {ReturnType<typeof criarRepositorioStudio>} repositorio
 * @property {ReturnType<typeof criarControladorSalvamento>} salvamento
 * @property {ReturnType<typeof criarRegistroMidias>} registroMidias
 * @property {import('./projeto.mjs').ResultadoLeituraProtegida | null} documentoAtual
 * @property {import('./recuperacao.js').ResultadoAberturaComDiagnostico | null} diagnosticoAtual
 * @property {number[]} revisoesAnteriores
 * @property {string | null} mensagemReligacao
 * @property {string | null} nomeArquivoAtual
 * @property {() => void} atualizarPainelDocumento
 * @property {(filhos?: HTMLElement[], opcoes?: { erro?: boolean, role?: string, rotulo?: string }) => void} mostrarBannerPacote
 * @property {ReturnType<typeof montarTimeline> | null} timeline
 * @property {ReturnType<typeof criarServicoPicos>} picos
 * @property {ReturnType<typeof criarDecodificadorStudio>} decodificador
 * @property {ReturnType<typeof criarSessaoEdicao>} sessao
 * @property {ReturnType<typeof criarTransporte>} transporte
 * @property {ReturnType<typeof criarControleReproducao>} reproducao
 * @property {ReturnType<typeof montarDialogoRender>} dialogoRender
 * @property {{ ids: Set<string>, aoMudar: () => void }} solo
 * @property {{ ids: Set<string>, aoMudar: () => void }} mudoPrivado
 * @property {AbortController | null} timelineAbort
 * @property {(() => void) | null} onFechar
 */

/** @type {MontagemStudio | null} */
let montagemAtual = null;

/** Carrega `studio/studio.css` uma única vez. */
function garantirEstiloStudio() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.head.querySelector(LINK_CSS_SELETOR)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = './studio/studio.css';
    link.dataset.studioCss = '1';
    document.head.appendChild(link);
}

/** @returns {HTMLElement | null} */
function obterOuCriarHost() {
    if (typeof document === 'undefined' || !document.body) return null;
    let host = document.getElementById('studio-host');
    if (!host) {
        host = document.createElement('div');
        host.id = 'studio-host';
        host.className = 'studio-host';
        host.hidden = true;
        document.body.appendChild(host);
    }
    return host;
}

/** @returns {EstadoFundoElemento[]} */
function isolarBiblioteca() {
    /** @type {EstadoFundoElemento[]} */
    const salvos = [];
    for (const seletor of SELETORES_FUNDO_BIBLIOTECA) {
        const el = document.querySelector(seletor);
        if (!(el instanceof HTMLElement)) continue;
        salvos.push({
            el,
            ariaHiddenAnterior: el.getAttribute('aria-hidden'),
            inertAnterior: Boolean(el.inert),
        });
        el.setAttribute('aria-hidden', 'true');
        el.inert = true;
    }
    return salvos;
}

/** @param {EstadoFundoElemento[]} salvos */
function restaurarBiblioteca(salvos) {
    for (const item of salvos) {
        if (!document.contains(item.el)) continue;
        if (item.ariaHiddenAnterior === null) {
            item.el.removeAttribute('aria-hidden');
        } else {
            item.el.setAttribute('aria-hidden', item.ariaHiddenAnterior);
        }
        item.el.inert = item.inertAnterior;
    }
}

/** @returns {EstadoScrollElemento[]} */
function capturarScrollBiblioteca() {
    /** @type {EstadoScrollElemento[]} */
    const salvos = [];
    for (const seletor of SELETORES_SCROLL_BIBLIOTECA) {
        const el = document.querySelector(seletor);
        if (!(el instanceof HTMLElement)) continue;
        salvos.push({
            el,
            scrollTop: el.scrollTop,
            scrollLeft: el.scrollLeft,
        });
    }
    return salvos;
}

/** @param {EstadoScrollElemento[]} salvos */
function restaurarScrollBiblioteca(salvos) {
    for (const item of salvos) {
        if (!document.contains(item.el)) continue;
        item.el.scrollTop = item.scrollTop;
        item.el.scrollLeft = item.scrollLeft;
    }
}

/** @param {boolean} aberto */
function atualizarBotaoEntrada(aberto) {
    const botao = document.getElementById('open-studio-button');
    if (botao) {
        botao.setAttribute('aria-expanded', String(aberto));
    }
}

/**
 * Cria um elemento. `dataset` e `attrs` em `props` são aplicados à parte; o resto vira propriedade.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, any>} [props]
 * @param {...(Node | string)} filhos
 * @returns {HTMLElementTagNameMap[K]}
 */
function el(tag, props = {}, ...filhos) {
    const { dataset, attrs, ...resto } = props;
    const no = Object.assign(document.createElement(tag), resto);
    if (dataset) Object.assign(no.dataset, dataset);
    if (attrs) for (const [chave, valor] of Object.entries(attrs)) no.setAttribute(chave, valor);
    no.append(...filhos);
    return no;
}

/** Classes da plataforma por peso da ação: só `primario` (a única principal da tela) é cheio. */
const CLASSES_BOTAO = Object.freeze({
    leve: 'mc-botao-leve',
    destaque: 'mc-botao',
    primario: 'mc-botao mc-botao--cheio',
    perigo: 'mc-botao-leve mc-botao-leve--perigo',
});

/**
 * Botão de ação do Studio, com o clique preso ao `signal` da montagem.
 * @param {string} acao
 * @param {string} texto
 * @param {(() => void | Promise<void>) | null} aoClicar
 * @param {AbortSignal} signal
 * @param {keyof typeof CLASSES_BOTAO} [variante]
 */
function botao(acao, texto, aoClicar, signal, variante = 'leve') {
    const b = el('button', {
        type: 'button',
        className: CLASSES_BOTAO[variante],
        textContent: texto,
        dataset: { studioAcao: acao },
    });
    if (aoClicar) b.addEventListener('click', aoClicar, { signal });
    return b;
}

/** @param {string} texto */
const textoBanner = (texto) => el('p', { className: 'studio__banner-texto', textContent: texto });

/** @param {...HTMLElement} botoes */
const acoesBanner = (...botoes) => el('div', { className: 'studio__banner-acoes' }, ...botoes);

/** O papel do banner é um nó próprio: o contêiner é esvaziado a cada estado e levaria junto a camada desenhada. @param {...HTMLElement} filhos */
const papelBanner = (...filhos) => el('div', { className: 'mc-papel mc-papel--leve studio__banner-papel' }, ...filhos);

/**
 * Monta o conteúdo base da superfície do Studio.
 * @param {HTMLElement} host
 * @param {AbortSignal} signal
 */
function renderizarEstruturaBase(host, signal) {
    host.textContent = '';

    const botaoVoltar = el('button', {
        type: 'button',
        className: 'mc-botao-leve studio__voltar',
        textContent: '← Biblioteca',
        dataset: { studioAcao: 'voltar' },
        attrs: { 'aria-label': 'Voltar para a biblioteca' },
    });
    botaoVoltar.addEventListener('click', () => {
        fecharStudio();
    }, { signal });

    const slotSalvamento = el('span', { className: 'studio__status-salvamento', hidden: true, dataset: { studioStatus: 'salvamento' } });
    const inputArquivo = el('input', { type: 'file', accept: '.json,application/json', hidden: true, dataset: { studioEntrada: 'projeto-json' } });
    const botaoAbrir = botao('abrir-documento', 'Abrir projeto (.json)', () => {
        inputArquivo.value = '';
        inputArquivo.click();
    }, signal);
    const inputPacote = el('input', { type: 'file', accept: '.jukebox-studio,.zip,application/zip', hidden: true, dataset: { studioEntrada: 'pacote-studio' } });
    const botaoImportarPacote = botao('importar-pacote', 'Importar pacote (.jukebox-studio)', () => {
        inputPacote.value = '';
        inputPacote.click();
    }, signal);
    const slotEscuta = el('div', { className: 'studio__slot-escuta', dataset: { studioSlot: 'escuta' } });

    const cabecalho = el('header', { className: 'studio__cabecalho' },
        el('div', { className: 'studio__esquerda' },
            botaoVoltar,
            el('div', { className: 'studio__identidade' },
                el('h1', { className: 'studio__titulo', id: 'studio-titulo', textContent: 'Studio' }),
                el('p', { className: 'studio__subtitulo', textContent: 'Edição e preparação de áudio — a sessão da biblioteca segue preservada.' }))),
        el('div', { className: 'studio__acoes mc-barra' }, slotSalvamento, inputArquivo, botaoAbrir, inputPacote, botaoImportarPacote, slotEscuta));

    const bannerSalvamento = el('div', { className: 'studio__banner-salvamento', hidden: true, dataset: { studioBanner: 'salvamento' } });
    const bannerPacote = el('div', { className: 'studio__banner-salvamento', hidden: true, dataset: { studioBanner: 'pacote' } });
    const bannerEscuta = el('div', { className: 'studio__banner-escuta', hidden: true, dataset: { studioBanner: 'escuta' } });
    const painelDocumento = el('section', { className: 'studio__documento', hidden: true, dataset: { studioPainel: 'documento' } });
    const inputAudio = el('input', {
        type: 'file',
        accept: 'audio/*,.mp3,.wav,.ogg,.flac,.m4a',
        multiple: true,
        hidden: true,
        dataset: { studioEntrada: 'audio-local' },
    });
    const botaoImportarAudio = botao('importar-audio', 'Importar áudio (MP3, WAV...)', () => {
        inputAudio.value = '';
        inputAudio.click();
    }, signal, 'primario');
    const botaoNovoVazio = botao('novo-projeto', 'Novo projeto vazio', null, signal);
    const botaoAbrirInicio = botao('abrir-documento-inicio', 'Abrir projeto (.json)', () => {
        inputArquivo.value = '';
        inputArquivo.click();
    }, signal);
    const botaoImportarPacoteInicio = botao('importar-pacote-inicio', 'Importar pacote (.jukebox-studio)', () => {
        inputPacote.value = '';
        inputPacote.click();
    }, signal);

    const buscaBiblioteca = el('input', {
        type: 'search',
        className: 'mc-campo studio__inicio-busca',
        attrs: { placeholder: 'Filtrar músicas da biblioteca...', 'aria-label': 'Filtrar músicas da biblioteca' },
        dataset: { studioEntrada: 'busca-biblioteca' },
    });
    const listaBiblioteca = el('div', { className: 'studio__inicio-lista mc-rolagem', dataset: { studioLista: 'biblioteca' } });
    const secaoBiblioteca = el('div', { className: 'studio__inicio-secao' },
        el('div', { className: 'studio__inicio-secao-cab' },
            el('h3', { className: 'mc-rot', textContent: 'Músicas da biblioteca' }),
            buscaBiblioteca),
        listaBiblioteca);

    const statusInicio = el('p', { className: 'studio__inicio-vazio', hidden: true, dataset: { studioStatus: 'inicio' } });

    const estadoInicial = el('div', { className: 'studio__estado-inicial' },
        el('h2', { textContent: 'Começar no Studio' }),
        el('p', { textContent: 'Escolha uma música da sua biblioteca, importe arquivos de áudio (MP3, WAV, OGG) ou abra um projeto salvo. A biblioteca e o player seguem preservados.' }),
        el('div', { className: 'studio__inicio-acoes' }, inputAudio, botaoImportarAudio, botaoNovoVazio, botaoAbrirInicio, botaoImportarPacoteInicio),
        statusInicio,
        secaoBiblioteca,
        el('p', { className: 'studio__dica', textContent: 'Use “← Biblioteca” ou pressione Esc (fora de campos editáveis) para voltar.' }));
    const slotTimeline = el('div', { className: 'studio__slot-timeline', hidden: true, dataset: { studioSlot: 'timeline' } });
    const corpo = el('section', { className: 'studio__corpo' }, bannerSalvamento, bannerPacote, bannerEscuta, painelDocumento, slotTimeline, estadoInicial);

    host.append(cabecalho, corpo);

    return {
        botaoVoltar,
        slotSalvamento,
        slotEscuta,
        bannerSalvamento,
        bannerPacote,
        bannerEscuta,
        estadoInicial,
        painelDocumento,
        slotTimeline,
        corpo,
        inputArquivo,
        inputPacote,
        inputAudio,
        botaoNovoVazio,
        buscaBiblioteca,
        listaBiblioteca,
        statusInicio,
    };
}

/** Desmonta a timeline atual (persistindo a vista) sem tocar no documento. */
function desmontarTimeline() {
    if (!montagemAtual) return;
    montagemAtual.timelineAbort?.abort();
    montagemAtual.timelineAbort = null;
    montagemAtual.timeline = null;
}

/**
 * Mostra a timeline para o documento suportado atual e a esconde nos demais casos.
 * Reaproveita a instância ao trocar de revisão, preservando zoom e seleção.
 * @param {HTMLElement} slot
 * @param {HTMLElement} corpo
 * @param {AbortSignal} signal
 */
function atualizarTimeline(slot, corpo, signal) {
    if (!montagemAtual || signal.aborted) return;
    const leitura = montagemAtual.documentoAtual;
    const projeto = leitura && leitura.classificacao === CLASSIFICACAO_DOCUMENTO.SUPORTADA
        ? (montagemAtual.salvamento.obterProjetoAtual() ?? leitura.documento)
        : null;
    if (!projeto) {
        desmontarTimeline();
        slot.hidden = true;
        corpo.classList.remove('studio__corpo--timeline');
        return;
    }
    slot.hidden = false;
    corpo.classList.add('studio__corpo--timeline');
    if (montagemAtual.timeline) {
        montagemAtual.timeline.atualizarProjeto(projeto);
        return;
    }
    const controle = new AbortController();
    signal.addEventListener('abort', () => controle.abort(), { once: true });
    montagemAtual.timelineAbort = controle;
    montagemAtual.timeline = montarTimeline({ host: slot, projeto, signal: controle.signal, picos: montagemAtual.picos,
        sessao: montagemAtual.sessao,
        solo: montagemAtual.solo,
        painelStems: (args) => montarPainelStems({
            ...args,
            solo: /** @type {NonNullable<typeof montagemAtual>} */ (montagemAtual).solo,
            mudo: /** @type {NonNullable<typeof montagemAtual>} */ (montagemAtual).mudoPrivado,
            registrarArquivo: async (arquivo, sinal) => {
                const reg = await /** @type {NonNullable<typeof montagemAtual>} */ (montagemAtual).registroMidias.registrarMidia(
                    { nome: arquivo.name, mimeType: arquivo.type, blob: arquivo, tamanhoBytes: arquivo.size, origem: { tipo: 'arquivo-local' } },
                    { signal: sinal });
                if (!reg.entrada.hash) throw new Error('A mídia não pôde ser identificada por hash (arquivo grande demais para o orçamento de leitura).');
                return { hash: reg.entrada.hash, nome: reg.entrada.nome, mimeType: reg.entrada.mimeType };
            },
            prepararStem: async (hash, taxa, sinal) => {
                const r = await montagemAtual?.decodificador.prepararFonte({ hash, sampleRateAlvo: taxa, signal: sinal });
                if (!r) throw new Error('O Studio foi fechado.');
                return { originalSampleRate: r.variante.originalSampleRate, channels: r.variante.channels, originalFrames: r.variante.originalFrames, canais: r.variante.canais };
            },
        }),
        painelAdaptativa: (args) => montarPainelAdaptativa({
            ...args,
            escuta: /** @type {NonNullable<typeof montagemAtual>} */ (montagemAtual).escuta,
            registroMidias: /** @type {NonNullable<typeof montagemAtual>} */ (montagemAtual).registroMidias,
            decodificar: async (hash, taxa, sinal) => {
                const r = await montagemAtual?.decodificador.prepararFonte({ hash, sampleRateAlvo: taxa, signal: sinal });
                if (!r) throw new Error('O Studio foi fechado.');
                return { sampleRate: r.variante.sampleRate, originalSampleRate: r.variante.originalSampleRate, channels: r.variante.channels, originalFrames: r.variante.originalFrames, canais: r.variante.canais };
            },
        }),
        painelPianoRoll: (args) => montarPianoRoll({
            ...args,
            escuta: /** @type {NonNullable<typeof montagemAtual>} */ (montagemAtual).escuta,
            registroMidias: /** @type {NonNullable<typeof montagemAtual>} */ (montagemAtual).registroMidias,
        }),
        medicao: { lerPicos: () => montagemAtual?.transporte.lerPicos() ?? null },
        reproducao: {
            tocar: () => montagemAtual?.reproducao.tocar() ?? Promise.resolve(null),
            alternar: () => montagemAtual?.reproducao.alternar() ?? Promise.resolve(null),
            pausar: () => montagemAtual?.reproducao.pausar(),
            parar: () => montagemAtual?.reproducao.parar() ?? Promise.resolve(false),
            definirRepetir: (v) => montagemAtual?.reproducao.definirRepetir(v) ?? Promise.resolve(null),
            buscar: (q) => montagemAtual?.reproducao.buscar(q) ?? false,
            obterEstado: () => montagemAtual?.transporte.obterEstado() ?? { estado: 'parado', posicaoFrame: 0, mensagem: null },
            aoMudarEstado: (fn) => montagemAtual?.transporte.aoMudarEstado(fn) ?? (() => {}),
            aoMudarPosicao: (fn) => montagemAtual?.transporte.aoMudarPosicao(fn) ?? (() => {}),
        },
        podeEditar: () => Boolean(montagemAtual?.documentoAtual && !montagemAtual.documentoAtual.somenteLeitura),
        aoRenderizar: () => montagemAtual?.dialogoRender.abrir(),
    });
}

/**
 * Dispara o download de um `Blob` revogando a URL temporária logo em seguida.
 * @param {Blob} blob
 * @param {string} nomeArquivo
 */
function baixarBlobDireto(blob, nomeArquivo) {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return;
    const url = URL.createObjectURL(blob);
    try {
        const link = el('a', { href: url, download: nomeArquivo, hidden: true });
        document.body.appendChild(link);
        link.click();
        link.remove();
    } finally {
        URL.revokeObjectURL(url);
    }
}

/**
 * @param {Uint8Array} bytes
 * @param {string} nomeArquivo
 * @param {string} mimeType
 */
function baixarArquivoBinario(bytes, nomeArquivo, mimeType) {
    if (typeof Blob === 'undefined') return;
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    baixarBlobDireto(new Blob([buffer], { type: mimeType }), nomeArquivo);
}

/**
 * Baixa uma cópia intacta dos bytes originais.
 * @param {import('./projeto.mjs').ResultadoLeituraProtegida} leitura
 * @param {string | null} nomeArquivo
 */
function baixarBytesOriginais(leitura, nomeArquivo) {
    baixarArquivoBinario(
        exportarBytesProtegidos(leitura),
        nomeArquivo || `${leitura.resumoInspecao?.id || 'projeto-studio'}.original.json`,
        'application/json'
    );
}

/**
 * @param {import('./salvamento.js').SnapshotSalvamento} snap
 * @returns {string}
 */
function rotuloEstadoSalvamento(snap) {
    switch (snap.estado) {
        case ESTADO_SALVAMENTO.SALVO:
            return snap.revisaoConfirmada > 0 ? `Salvo (rev. ${snap.revisaoConfirmada})` : 'Salvo';
        case ESTADO_SALVAMENTO.ALTERADO:
            return 'Alterações não salvas';
        case ESTADO_SALVAMENTO.SALVANDO:
            return 'Salvando…';
        case ESTADO_SALVAMENTO.CONFLITO:
            return 'Conflito de revisão';
        case ESTADO_SALVAMENTO.ERRO:
            return snap.erro?.quotaEsgotada ? 'Espaço esgotado' : 'Erro ao salvar';
        case ESTADO_SALVAMENTO.SOMENTE_LEITURA:
            return 'Somente leitura';
        default:
            return '';
    }
}

/**
 * Bloco `h3` + `ul` do painel do documento.
 * @param {string} classe
 * @param {string} titulo
 * @param {HTMLElement[]} itens
 * @param {Record<string, any>} [props]
 */
function blocoLista(classe, titulo, itens, props = {}) {
    return el('div', { className: classe, ...props },
        el('h3', { textContent: titulo }),
        el('ul', {}, ...itens));
}

/**
 * Item de fonte ausente com o botão que religa o arquivo pelo hash.
 * @param {import('./recuperacao.js').ResultadoAberturaComDiagnostico['fontesAusentes'][number]} fonteAusente
 * @param {AbortSignal} signal
 */
function itemFonteAusente(fonteAusente, signal) {
    const inputReligar = el('input', { type: 'file', accept: 'audio/*', hidden: true });
    const btnReligar = botao('religar-fonte', 'Religar arquivo (por hash)', () => {
        inputReligar.value = '';
        inputReligar.click();
    }, signal);
    btnReligar.dataset.studioSourceId = fonteAusente.sourceId;

    inputReligar.addEventListener('change', async () => {
        const arquivo = inputReligar.files?.[0];
        if (!arquivo || !montagemAtual || !montagemAtual.documentoAtual?.documento) return;
        const res = await religarFonteNoProjeto({
            projeto: montagemAtual.documentoAtual.documento,
            sourceId: fonteAusente.sourceId,
            hashEsperado: fonteAusente.hash,
            arquivoOuBytes: arquivo,
            nome: arquivo.name,
            mimeType: arquivo.type,
            registroMidias: montagemAtual.registroMidias,
            repositorio: montagemAtual.repositorio,
            signal,
        });
        if (!montagemAtual || signal.aborted) return;
        if (!res.ok) {
            montagemAtual.mensagemReligacao = res.mensagem;
            montagemAtual.atualizarPainelDocumento();
            return;
        }
        montagemAtual.mensagemReligacao = `Fonte "${fonteAusente.name}" religada com sucesso pelo hash.`;
        montagemAtual.salvamento.registrarAlteracao(res.projeto, { autosave: false });
        const diagNovo = await abrirProjetoComDiagnostico(
            montagemAtual.repositorio,
            res.projeto.id,
            { registroMidias: montagemAtual.registroMidias }
        );
        if (!montagemAtual || signal.aborted) return;
        if (diagNovo) montagemAtual.diagnosticoAtual = diagNovo;
        montagemAtual.atualizarPainelDocumento();
    }, { signal });

    return el('li', {},
        el('span', { textContent: `${fonteAusente.name} (hash ${fonteAusente.hash.slice(0, 12)}…) ` }),
        inputReligar,
        btnReligar);
}

/**
 * Bloqueia um botão com `aria-disabled` e dica quando há motivo.
 * @param {HTMLButtonElement} btn
 * @param {string | null} motivo
 */
function bloquearBotao(btn, motivo) {
    if (!motivo) return;
    btn.setAttribute('aria-disabled', 'true');
    btn.title = motivo;
}

/**
 * Renderiza o painel de leitura protegida (suportada, futura em somente leitura ou inválida com erros localizáveis).
 * @param {HTMLElement} painel
 * @param {HTMLElement} estadoInicial
 * @param {import('./projeto.mjs').ResultadoLeituraProtegida | null} leitura
 * @param {string | null} nomeArquivo
 * @param {ReturnType<typeof criarControladorSalvamento>} salvamento
 * @param {AbortSignal} signal
 */
function renderizarPainelDocumento(painel, estadoInicial, leitura, nomeArquivo, salvamento, signal) {
    painel.textContent = '';

    if (!leitura) {
        painel.hidden = true;
        painel.removeAttribute('data-studio-modo');
        painel.removeAttribute('data-studio-classificacao');
        estadoInicial.hidden = false;
        return;
    }

    estadoInicial.hidden = true;
    painel.hidden = false;
    painel.dataset.studioClassificacao = leitura.classificacao;
    painel.dataset.studioModo = leitura.somenteLeitura ? 'somente-leitura' : 'editavel';

    const resumo = leitura.resumoInspecao;
    let textoSelo;
    if (leitura.classificacao === CLASSIFICACAO_DOCUMENTO.FUTURA) {
        textoSelo = `Somente leitura · Versão futura (v${leitura.versaoOriginal})`;
    } else if (leitura.classificacao === CLASSIFICACAO_DOCUMENTO.INVALIDA) {
        textoSelo = 'Documento inválido';
    } else {
        textoSelo = `Projeto v${leitura.versaoOriginal} · Revisão ${resumo?.revision ?? 0}`;
    }
    painel.append(el('div', { className: 'studio__documento-cabecalho' },
        el('h2', { className: 'studio__documento-titulo', textContent: resumo?.name || nomeArquivo || 'Documento do Studio' }),
        el('span', {
            className: `studio__selo studio__selo--${leitura.classificacao}`,
            textContent: textoSelo,
            dataset: { studioSelo: leitura.classificacao },
        })));

    if (leitura.aviso) {
        painel.append(el('p', { className: 'studio__documento-aviso', textContent: leitura.aviso, attrs: { role: 'status' } }));
    }

    if (resumo) {
        /** @type {Array<[string, string]>} */
        const itensMeta = [
            ['ID', resumo.id ?? '—'],
            ['Esquema', resumo.schemaVersion !== null ? `v${resumo.schemaVersion}` : '—'],
            ['Taxa', resumo.sampleRate !== null ? `${resumo.sampleRate} Hz` : '—'],
            ['Fontes / Pistas / Clipes', `${resumo.totalSources} / ${resumo.totalTracks} / ${resumo.totalClips}`],
            ['Grupos / Marcadores', `${resumo.totalGroups} / ${resumo.totalMarkers}`],
            ['Extensões preservadas', resumo.extensoes.length > 0 ? resumo.extensoes.join(', ') : 'Nenhuma'],
        ];
        const listaMeta = el('dl', { className: 'studio__documento-meta' },
            ...itensMeta.flatMap(([rotulo, valor]) => [el('dt', { textContent: rotulo }), el('dd', { textContent: valor })]));
        if (leitura.classificacao === CLASSIFICACAO_DOCUMENTO.SUPORTADA) {
            const detalhes = el('details', { className: 'studio__documento-detalhes' },
                el('summary', {
                    className: 'studio__documento-detalhes-resumo',
                    textContent: `${resumo.sampleRate ? `${(resumo.sampleRate / 1000).toFixed(1).replace('.0', '')} kHz` : '—'} · ${resumo.totalTracks} pista(s) · Detalhes técnicos`,
                }),
                listaMeta);
            painel.append(detalhes);
        } else {
            painel.append(listaMeta);
        }
    }

    if (leitura.avisosDisponibilidade.length > 0) {
        painel.append(blocoLista(
            'studio__documento-disponibilidade',
            `Avisos de disponibilidade (${leitura.avisosDisponibilidade.length})`,
            leitura.avisosDisponibilidade.map((item) => el('li', { textContent: `${item.caminho} [${item.codigo}]: ${item.mensagem}` }))
        ));
    }

    if (leitura.problemas.length > 0) {
        painel.append(blocoLista(
            'studio__documento-erros',
            `Erros encontrados (${leitura.problemas.length})`,
            leitura.problemas.map((erro) => el('li', {},
                el('code', { textContent: erro.caminho }),
                ' ',
                el('span', { className: 'studio__erro-codigo', textContent: `[${erro.codigo}]` }),
                el('span', { textContent: ` ${erro.mensagem}` }))),
            { attrs: { role: 'alert' } }
        ));
    }

    const diag = montagemAtual?.diagnosticoAtual;
    if (montagemAtual && diag?.aberturaParcial) {
        const blocoRec = blocoLista(
            'studio__documento-disponibilidade',
            `Abertura parcial — ${diag.fontesAusentes.length} fonte(s) ausente(s), ${diag.clipesIndisponiveis.length} clipe(s) indisponível(is)`,
            diag.fontesAusentes.map((fonte) => itemFonteAusente(fonte, signal)),
            { dataset: { studioBloco: 'abertura-parcial' } }
        );
        blocoRec.children[0].after(textoBanner(
            diag.prontidaoRender.motivo || 'Renderização bloqueada até religar as mídias ausentes pelo hash. Edição e religação seguem disponíveis.'
        ));
        if (montagemAtual.mensagemReligacao) {
            const msgEl = textoBanner(montagemAtual.mensagemReligacao);
            msgEl.setAttribute('role', 'status');
            blocoRec.append(msgEl);
        }
        painel.append(blocoRec);
    }

    const snapSalvamento = salvamento.obterEstado();
    const btnSalvar = botao('salvar-documento', snapSalvamento.escrevendo ? 'Salvando…' : 'Salvar', null, signal, 'destaque');
    btnSalvar.disabled = !(leitura.podeSalvar && snapSalvamento.podeSalvar);
    if (!leitura.podeSalvar) {
        bloquearBotao(btnSalvar, 'Bloqueado em modo somente leitura ou documento inválido.');
    } else if (snapSalvamento.conflito) {
        bloquearBotao(btnSalvar, 'Resolva o conflito de revisão (recarregar ou salvar como cópia) antes de salvar.');
    } else {
        btnSalvar.addEventListener('click', () => {
            void salvamento.salvarAgora();
        }, { signal });
    }

    const renderBloqueado = Boolean(
        diag?.prontidaoRender.bloqueado ||
        (leitura.documento && verificarProntidaoRender(leitura.documento).bloqueado)
    );
    const btnPublicar = botao('publicar-documento', 'Publicar', null, signal, 'primario');
    btnPublicar.disabled = !leitura.podePublicar || renderBloqueado;
    if (!leitura.podePublicar) {
        bloquearBotao(btnPublicar, 'Bloqueado em modo somente leitura ou documento inválido.');
    } else if (renderBloqueado) {
        bloquearBotao(btnPublicar, 'Renderização/publicação bloqueada: há mídia necessária ausente. Religue pelo hash primeiro.');
    } else {
        btnPublicar.addEventListener('click', () => {
            montagemAtual?.dialogoRender.abrir();
        }, { signal });
    }

    const barraAcoes = el('div', { className: 'studio__documento-acoes mc-barra' });

    if (montagemAtual && leitura.documento && !leitura.somenteLeitura && montagemAtual.revisoesAnteriores.length > 0) {
        const revAnterior = montagemAtual.revisoesAnteriores[montagemAtual.revisoesAnteriores.length - 1];
        barraAcoes.append(botao('restaurar-revisao-anterior', `Restaurar revisão ${revAnterior}`, async () => {
            if (!montagemAtual || !leitura.documento) return;
            await montagemAtual.repositorio.recuperarRevisaoAnterior(leitura.documento.id, revAnterior);
            if (!montagemAtual || signal.aborted) return;
            await abrirProjetoDoRepositorioNoStudio(leitura.documento.id);
        }, signal));
    }

    if (montagemAtual && leitura.documento) {
        const docBackup = leitura.documento;
        barraAcoes.append(botao('exportar-pacote', 'Exportar pacote (.jukebox-studio)', async () => {
            if (!montagemAtual) return;
            try {
                // Carga sob demanda: nunca importado no boot.
                const { exportarPacoteProjeto, MIME_PACOTE_STUDIO } = await import('./pacote.js');
                if (!montagemAtual || signal.aborted) return;
                const res = await exportarPacoteProjeto({
                    repositorio: montagemAtual.repositorio,
                    projectId: docBackup.id,
                    projeto: docBackup,
                    registroMidias: montagemAtual.registroMidias,
                    signal,
                });
                if (!montagemAtual || signal.aborted) return;
                if (!res.ok) {
                    montagemAtual.mostrarBannerPacote([
                        textoBanner(res.mensagem),
                        acoesBanner(botao('fechar-banner-pacote', 'Fechar', () => montagemAtual?.mostrarBannerPacote(), signal)),
                    ], { erro: true, role: 'alert' });
                    return;
                }
                baixarArquivoBinario(res.bytes, res.nomeArquivo, MIME_PACOTE_STUDIO);
            } catch (erro) {
                if (signal.aborted) return;
                montagemAtual?.mostrarBannerPacote([
                    textoBanner(`Falha ao exportar pacote: ${erro instanceof Error ? erro.message : String(erro)}`),
                    acoesBanner(botao('fechar-banner-pacote', 'Fechar', () => montagemAtual?.mostrarBannerPacote(), signal)),
                ], { erro: true, role: 'alert' });
            }
        }, signal));
        barraAcoes.append(botao('exportar-backup', 'Exportar backup', async () => {
            if (!montagemAtual) return;
            const backup = await gerarBackupProjeto({
                projeto: docBackup,
                repositorio: montagemAtual.repositorio,
                registroMidias: montagemAtual.registroMidias,
            });
            baixarArquivoBinario(backup.manifestoBytes, backup.nomeArquivoManifesto, 'application/json');
            for (const arq of backup.arquivos) baixarBlobDireto(arq.blob, arq.nomeArquivo);
        }, signal));
    }

    const btnExportar = botao('exportar-original', 'Exportar JSON', () => {
        baixarBytesOriginais(leitura, nomeArquivo);
    }, signal);
    btnExportar.disabled = !leitura.podeExportarOriginal;

    barraAcoes.append(
        btnSalvar,
        btnPublicar,
        btnExportar,
        botao('cancelar-documento', 'Fechar projeto', () => { cancelarDocumentoStudio(); }, signal)
    );
    painel.append(barraAcoes);
}

/**
 * Conecta o ciclo de escuta privada ao cabeçalho e ao banner de confirmação/aviso do Studio.
 * Abrir o Studio permanece silencioso; o contexto só nasce ao clicar em Ouvir.
 * @param {ReturnType<typeof criarEscutaPrivada>} escuta
 * @param {HTMLElement} slotEscuta
 * @param {HTMLElement} bannerEscuta
 * @param {AbortSignal} signal
 */
function ligarControlesEscuta(escuta, slotEscuta, bannerEscuta, signal) {
    const statusEl = el('span', { className: 'studio__status-escuta', dataset: { studioStatus: 'escuta' } });
    const botaoOuvir = botao('ouvir', '', () => {
        if (escuta.obterEstado().estado === 'pronta') void escuta.parar();
        else void escuta.iniciar();
    }, signal);
    slotEscuta.textContent = '';
    slotEscuta.append(statusEl, botaoOuvir);

    /** Mostra o banner com `filhos` (ou o esconde, sem filhos). */
    const mostrarBanner = (/** @type {HTMLElement[]} */ ...filhos) => {
        bannerEscuta.hidden = filhos.length === 0;
        bannerEscuta.textContent = '';
        if (filhos.length > 0) bannerEscuta.append(papelBanner(...filhos));
    };

    /** @param {import('./escuta.js').SnapshotEscuta} snap */
    function renderizarEstado(snap) {
        if (!snap.suportado) {
            statusEl.textContent = 'Prévia indisponível';
            botaoOuvir.textContent = 'Ouvir';
            botaoOuvir.disabled = true;
            mostrarBanner(textoBanner(snap.mensagem || 'Web Audio não suportado neste navegador.'));
            return;
        }

        botaoOuvir.disabled = snap.estado === 'preparando' || snap.fechada;

        if (snap.estado === 'pronta') {
            statusEl.textContent = snap.sessaoAtiva ? 'Prévia privada (simultânea)' : 'Prévia privada pronta';
            botaoOuvir.textContent = 'Parar prévia';
            mostrarBanner();
            return;
        }

        botaoOuvir.textContent = 'Ouvir';

        if (snap.estado === 'aguardando-confirmacao') {
            statusEl.textContent = 'Sessão ativa';
            const qtd = snap.faixasSessao;
            mostrarBanner(
                textoBanner(`A biblioteca está tocando ${qtd} ${qtd === 1 ? 'faixa' : 'faixas'} neste dispositivo. A prévia do Studio usa saída privada e não para nem reduz a sessão automaticamente.`),
                acoesBanner(
                    botao('cancelar-simultaneo', 'Cancelar', () => {
                        montagemAtual?.reproducao.cancelarPendente();
                        escuta.cancelarConfirmacao();
                    }, signal),
                    botao('confirmar-simultaneo', 'Ouvir simultaneamente', () => {
                        // Com um pedido de prévia pendente, confirma e toca; senão só inicia a escuta.
                        if (montagemAtual?.reproducao.temPendente()) void montagemAtual.reproducao.confirmarSimultaneo();
                        else void escuta.iniciar({ permitirSimultaneo: true });
                    }, signal, 'destaque')
                )
            );
            bannerEscuta.setAttribute('role', 'alertdialog');
            bannerEscuta.setAttribute('aria-label', 'Confirmar escuta simultânea');
            return;
        }

        statusEl.textContent = snap.estado === 'preparando' ? 'Preparando prévia…' : 'Silencioso';
        bannerEscuta.removeAttribute('role');
        mostrarBanner(...(snap.mensagem ? [textoBanner(snap.mensagem)] : []));
    }

    const cancelarOuvinte = escuta.aoMudarEstado(renderizarEstado);
    signal.addEventListener('abort', cancelarOuvinte, { once: true });
    renderizarEstado(escuta.obterEstado());
}

/**
 * Conecta o controlador de salvamento ao indicador do cabeçalho e aos banners de conflito,
 * quota/erro (com exportação de emergência) e confirmação de saída.
 * @param {ReturnType<typeof criarControladorSalvamento>} salvamento
 * @param {HTMLElement} slotSalvamento
 * @param {HTMLElement} bannerSalvamento
 * @param {() => void} aoAtualizarDocumento
 * @param {AbortSignal} signal
 */
function ligarControlesSalvamento(salvamento, slotSalvamento, bannerSalvamento, aoAtualizarDocumento, signal) {
    /**
     * @param {HTMLElement[]} filhos
     * @param {{ role: string, rotulo?: string }} aria
     */
    const mostrarBanner = (filhos, { role, rotulo }) => {
        bannerSalvamento.hidden = false;
        bannerSalvamento.setAttribute('role', role);
        if (rotulo) bannerSalvamento.setAttribute('aria-label', rotulo);
        bannerSalvamento.append(papelBanner(...filhos));
    };

    /** @param {import('./salvamento.js').SnapshotSalvamento} snap */
    function renderizar(snap) {
        if (!snap.projectId) {
            slotSalvamento.hidden = true;
            slotSalvamento.textContent = '';
            slotSalvamento.removeAttribute('data-studio-estado-salvamento');
            bannerSalvamento.hidden = true;
            bannerSalvamento.textContent = '';
            return;
        }

        slotSalvamento.hidden = false;
        slotSalvamento.dataset.studioEstadoSalvamento = snap.estado;
        slotSalvamento.className = `studio__status-salvamento studio__status-salvamento--${snap.estado}`;
        slotSalvamento.textContent = rotuloEstadoSalvamento(snap);

        // Sincroniza revisão/nome no resumo do documento aberto quando aplicável
        if (montagemAtual && montagemAtual.documentoAtual && montagemAtual.documentoAtual.documento) {
            const projAtual = salvamento.obterProjetoAtual();
            if (projAtual) {
                montagemAtual.documentoAtual = {
                    ...montagemAtual.documentoAtual,
                    documento: projAtual,
                    resumoInspecao: extrairResumoInspecao(/** @type {any} */ (projAtual)),
                };
            }
        }
        aoAtualizarDocumento();

        bannerSalvamento.className = 'studio__banner-salvamento';
        bannerSalvamento.textContent = '';

        if (snap.avisoSaidaPendente) {
            const btnSalvarSair = botao('saida-salvar', 'Salvar e sair', async () => {
                const res = await salvamento.decidirSaida(ACAO_SAIDA.SALVAR_E_SAIR);
                if (res.sair) fecharStudio({ forcar: true });
            }, signal, 'destaque');
            btnSalvarSair.disabled = Boolean(snap.conflito || snap.somenteLeitura);
            mostrarBanner([
                textoBanner('Há alterações não salvas neste projeto. Escolha salvar antes de sair, permanecer no Studio ou descartar apenas as alterações não salvas.'),
                acoesBanner(
                    botao('saida-ficar', 'Ficar', () => { void salvamento.decidirSaida(ACAO_SAIDA.FICAR); }, signal),
                    botao('saida-descartar', 'Descartar alterações não salvas', async () => {
                        const res = await salvamento.decidirSaida(ACAO_SAIDA.DESCARTAR_E_SAIR);
                        if (res.sair) fecharStudio({ forcar: true });
                    }, signal, 'perigo'),
                    btnSalvarSair
                ),
            ], { role: 'alertdialog', rotulo: 'Alterações não salvas ao sair do Studio' });
            return;
        }

        if (snap.conflito) {
            mostrarBanner([
                textoBanner(`Conflito de revisão (local: rev. ${snap.conflito.revisaoLocal}, atual no repositório: rev. ${snap.conflito.revisaoAtual}). Suas alterações não foram sobrescritas.`),
                acoesBanner(
                    botao('recarregar-conflito', 'Recarregar revisão mais recente', () => { void salvamento.recarregarDoRepositorio(); }, signal),
                    botao('salvar-copia', 'Salvar como nova cópia', () => { void salvamento.salvarComoCopia(); }, signal, 'destaque')
                ),
            ], { role: 'alertdialog', rotulo: 'Conflito de revisão do projeto' });
            return;
        }

        if (snap.erro) {
            bannerSalvamento.classList.add('studio__banner-salvamento--erro');
            mostrarBanner([
                textoBanner(snap.erro.quotaEsgotada
                    ? 'Espaço de armazenamento esgotado. Nenhum dado foi descartado e a revisão anterior foi preservada. Exporte uma cópia de emergência antes de liberar espaço.'
                    : `Falha ao salvar (${snap.erro.codigo}): ${snap.erro.mensagem}`),
                acoesBanner(
                    botao('exportar-emergencia', 'Exportar cópia de emergência', () => {
                        const pacote = salvamento.gerarExportacaoEmergencia();
                        if (pacote) baixarArquivoBinario(pacote.bytes, pacote.nomeArquivo, 'application/json');
                    }, signal, 'destaque')
                ),
            ], { role: 'alert' });
            return;
        }

        bannerSalvamento.hidden = true;
        bannerSalvamento.removeAttribute('role');
        bannerSalvamento.removeAttribute('aria-label');
    }

    const cancelarOuvinte = salvamento.aoMudarEstado(renderizar);
    signal.addEventListener('abort', cancelarOuvinte, { once: true });
    renderizar(salvamento.obterEstado());
}

/** Indica se a superfície do Studio está montada. */
export function estaStudioMontado() {
    return montagemAtual !== null;
}

/**
 * Registra uma edição no documento ativo (salvamento e autosave).
 * @param {import('./projeto.mjs').ProjetoStudioV1} novoProjeto
 * @param {{ autosave?: boolean }} [opcoes={}]
 * @returns {boolean}
 */
function registrarAlteracaoDocumentoStudio(novoProjeto, opcoes = {}) {
    if (!montagemAtual) return false;
    return montagemAtual.salvamento.registrarAlteracao(novoProjeto, opcoes);
}

/**
 * Carrega um documento em modo protegido (bytes originais intactos).
 * @param {Uint8Array | ArrayBuffer | string | unknown} entrada
 * @param {{
 *   nomeArquivo?: string | null,
 *   registro?: import('./projeto.mjs').RegistroMigracoes,
 *   versaoAlvo?: number,
 *   salvoInicialmente?: boolean,
 * }} [opcoes={}]
 * @returns {import('./projeto.mjs').ResultadoLeituraProtegida}
 */
function carregarDocumentoNoStudio(entrada, opcoes = {}) {
    const leitura = carregarDocumentoProtegido(entrada, {
        registro: opcoes.registro,
        versaoAlvo: opcoes.versaoAlvo,
    });
    if (montagemAtual) {
        // O histórico não atravessa a reabertura (AVISO_HISTORICO_REABERTURA).
        montagemAtual.sessao.reiniciar();
        void montagemAtual.reproducao.parar();
        montagemAtual.documentoAtual = leitura;
        montagemAtual.nomeArquivoAtual = opcoes.nomeArquivo ?? null;
        if (leitura.classificacao === CLASSIFICACAO_DOCUMENTO.SUPORTADA && leitura.documento) {
            montagemAtual.salvamento.definirProjeto(leitura.documento, {
                revisaoBase: leitura.documento.revision,
                somenteLeitura: leitura.somenteLeitura,
                salvoInicialmente: opcoes.salvoInicialmente ?? (leitura.documento.revision > 0),
            });
        } else {
            montagemAtual.salvamento.definirProjeto(null);
        }
        montagemAtual.atualizarPainelDocumento();
    }
    return leitura;
}

/**
 * Abre um projeto persistido com diagnóstico de mídia ausente e revisões anteriores.
 * @param {string} projectId
 * @param {{ revisao?: number }} [opcoes={}]
 * @returns {Promise<import('./recuperacao.js').ResultadoAberturaComDiagnostico | null>}
 */
async function abrirProjetoDoRepositorioNoStudio(projectId, opcoes = {}) {
    if (!montagemAtual) return null;
    const diag = await abrirProjetoComDiagnostico(montagemAtual.repositorio, projectId, {
        revisao: opcoes.revisao,
        registroMidias: montagemAtual.registroMidias,
    });
    if (!diag || !montagemAtual) return null;

    const revisoes = await montagemAtual.repositorio.listarRevisoes(projectId);
    if (!montagemAtual) return null;

    montagemAtual.diagnosticoAtual = diag;
    montagemAtual.mensagemReligacao = null;
    montagemAtual.revisoesAnteriores = revisoes
        .map((r) => r.revision)
        .filter((rev) => rev < diag.ponteiro.revision);

    carregarDocumentoNoStudio(diag.projeto, {
        nomeArquivo: `${diag.projeto.name || diag.projeto.id}.json`,
        salvoInicialmente: true,
    });
    return diag;
}

/**
 * Fecha o documento atual sem alterar os bytes originais.
 * @returns {boolean}
 */
function cancelarDocumentoStudio() {
    if (!montagemAtual || !montagemAtual.documentoAtual) return false;
    montagemAtual.documentoAtual = null;
    montagemAtual.diagnosticoAtual = null;
    montagemAtual.revisoesAnteriores = [];
    montagemAtual.mensagemReligacao = null;
    montagemAtual.nomeArquivoAtual = null;
    montagemAtual.sessao.reiniciar();
    void montagemAtual.reproducao.parar();
    montagemAtual.salvamento.definirProjeto(null);
    montagemAtual.atualizarPainelDocumento();
    return true;
}

/**
 * Registra uma limpeza para quando o Studio desmontar (no-op se não estiver montado).
 * @param {() => void} fn
 * @returns {() => void}
 */
function registrarDescartavelStudio(fn) {
    if (!montagemAtual || typeof fn !== 'function') return () => {};
    const conjunto = montagemAtual.descartaveis;
    conjunto.add(fn);
    return () => {
        conjunto.delete(fn);
    };
}

/**
 * Abre e monta a superfície do Studio preservando o estado da biblioteca. Idempotente.
 * @param {{
 *   origem?: HTMLElement | null,
 *   onFechar?: (() => void) | null,
 *   repositorio?: ReturnType<typeof criarRepositorioStudio> | null,
 *   registroMidias?: ReturnType<typeof criarRegistroMidias> | null,
 *   broadcastChannel?: (import('./repositorio.js').CanalBroadcastMinimo & import('./salvamento.js').CanalBroadcastEscuta) | null,
 * }} [opcoes={}]
 * @returns {boolean}
 */
export function abrirStudio(opcoes = {}) {
    if (montagemAtual) {
        const alvo = montagemAtual.host.querySelector('[data-studio-acao="voltar"]');
        if (alvo instanceof HTMLElement) alvo.focus({ preventScroll: true });
        return true;
    }

    const host = obterOuCriarHost();
    if (!host) return false;

    garantirEstiloStudio();

    const origem = opcoes.origem instanceof HTMLElement
        ? opcoes.origem
        : (document.activeElement instanceof HTMLElement ? document.activeElement : null);

    const scrollSalvo = capturarScrollBiblioteca();
    const fundoSalvo = isolarBiblioteca();

    entrarNoStudio(origem);
    document.documentElement.dataset.superficie = SUPERFICIE_STUDIO;

    const abortController = new AbortController();
    const { signal } = abortController;

    host.classList.add('studio');
    host.setAttribute('role', 'region');
    host.setAttribute('aria-labelledby', 'studio-titulo');
    host.tabIndex = -1;

    const {
        botaoVoltar,
        slotSalvamento,
        slotEscuta,
        bannerSalvamento,
        bannerPacote,
        bannerEscuta,
        estadoInicial,
        painelDocumento,
        slotTimeline,
        corpo,
        inputArquivo,
        inputPacote,
        inputAudio,
        botaoNovoVazio,
        buscaBiblioteca,
        listaBiblioteca,
        statusInicio,
    } = renderizarEstruturaBase(host, signal);

    let canalInterno = false;
    let broadcastChannel = opcoes.broadcastChannel ?? null;
    if (!broadcastChannel && typeof globalThis.BroadcastChannel === 'function') {
        try {
            broadcastChannel = new globalThis.BroadcastChannel(CANAL_SINCRONIZACAO_STUDIO);
            canalInterno = true;
        } catch {
            broadcastChannel = null;
        }
    }

    const registroMidias = opcoes.registroMidias ?? criarRegistroMidias({
        limiteBytesLeituraHash: 32 * 1024 * 1024,
        limiteBytesTrabalhoPcm: 512 * 1024 * 1024,
    });
    const repositorioInterno = !opcoes.repositorio;
    const repositorio = opcoes.repositorio ?? criarRepositorioStudio({ broadcastChannel, registroMidias });
    const salvamento = criarControladorSalvamento({
        repositorio,
        broadcastChannel,
        registroMidias,
    });

    const decodificador = criarDecodificadorStudio({ registroMidias });
    const picos = criarServicoPicos({ registroMidias, decodificador });
    const escuta = criarEscutaPrivada();
    ligarControlesEscuta(escuta, slotEscuta, bannerEscuta, signal);

    // Transporte da prévia: um por montagem, sobre a escuta privada e o PCM do registro.
    const taxaAtual = () => salvamento.obterProjetoAtual()?.sampleRate ?? 48000;
    // Solo é monitoração: fica fora do documento e entra no plano da escuta via `obterSolo`.
    const solo = new Set();
    const mudoPrivado = new Set();
    const transporte = criarTransporte({
        escuta,
        obterSolo: () => [...solo],
        obterMudoPrivado: () => [...mudoPrivado],
        obterProjeto: () => /** @type {import('./projeto.mjs').ProjetoStudioV1} */ (salvamento.obterProjetoAtual()),
        fontesPcm: {
            obterPcm: (f) => criarFontesPcmDeMidias(registroMidias, taxaAtual()).obterPcm(f),
            pinar: (f, dono) => criarFontesPcmDeMidias(registroMidias, taxaAtual()).pinar(f, dono),
            despinar: (f, dono) => criarFontesPcmDeMidias(registroMidias, taxaAtual()).despinar(f, dono),
        },
    });
    const reproducao = criarControleReproducao({
        transporte,
        obterProjeto: () => salvamento.obterProjetoAtual(),
        obterIntervalo: () => montagemAtual?.timeline?.obterIntervaloTocar() ?? { ok: false, mensagem: 'Abra um projeto para tocar.' },
        prepararFonte: (f, taxa) => decodificador.prepararFonte({ hash: f.hash, sampleRateAlvo: taxa }),
        temPcm: (f, taxa) => Boolean(registroMidias.obterDerivadoPcm({ hash: f.hash, sampleRate: taxa })),
        aoMensagem: (texto, erro) => montagemAtual?.timeline?.mostrarMensagem(texto, erro),
    });
    // Recusas e suspensões do transporte viram mensagem textual (região aria-live da timeline).
    transporte.aoMudarEstado((snap) => {
        if (snap.mensagem) montagemAtual?.timeline?.mostrarMensagem(snap.mensagem, true);
    });

    // Cada comando confirmado vira uma alteração do documento (com autosave); editar pausa a prévia.
    const sessao = criarSessaoEdicao({
        obterDocumento: () => salvamento.obterProjetoAtual(),
        registrar: (documento) => {
            const ok = registrarAlteracaoDocumentoStudio(documento, { autosave: true });
            if (ok) reproducao.aoEdicao();
            return ok;
        },
    });

    // Diálogo de render: usa o projeto vivo e a seleção da régua.
    /** @type {Promise<any> | null} */
    let integracaoPublicacao = null;
    const dialogoRender = montarDialogoRender({
        host,
        signal,
        obterIntegracao: () => {
            // Carga sob demanda: só quem publica abre o serviço e o adaptador da biblioteca.
            integracaoPublicacao ??= import('./integracao-navegador.js')
                .then((m) => m.criarIntegracaoNavegador({ repositorio, signal }))
                .catch((e) => { integracaoPublicacao = null; throw e; });
            return integracaoPublicacao;
        },
        registroMidias,
        decodificador,
        obterProjeto: () => salvamento.obterProjetoAtual(),
        obterSelecaoRegua: () => montagemAtual?.timeline?.obterSelecaoRegua() ?? null,
        aplicarComando: (comando) => {
            const r = sessao.executar(comando, 'Render');
            if (!r.ok) return { ok: false, mensagem: r.erro.mensagem };
            montagemAtual?.timeline?.atualizarProjeto(r.documento);
            return { ok: true };
        },
        aoMensagem: (texto, erro) => montagemAtual?.timeline?.mostrarMensagem(texto, erro),
    });

    /**
     * @param {HTMLElement[]} [filhos=[]]
     * @param {{ erro?: boolean, role?: string, rotulo?: string }} [opcoesBanner={}]
     */
    const mostrarBannerPacote = (filhos = [], opcoesBanner = {}) => {
        bannerPacote.textContent = '';
        bannerPacote.className = opcoesBanner.erro
            ? 'studio__banner-salvamento studio__banner-salvamento--erro'
            : 'studio__banner-salvamento';
        if (filhos.length === 0) {
            bannerPacote.hidden = true;
            bannerPacote.removeAttribute('role');
            bannerPacote.removeAttribute('aria-label');
            return;
        }
        bannerPacote.hidden = false;
        if (opcoesBanner.role) bannerPacote.setAttribute('role', opcoesBanner.role);
        if (opcoesBanner.rotulo) bannerPacote.setAttribute('aria-label', opcoesBanner.rotulo);
        bannerPacote.append(papelBanner(...filhos));
    };

    /**
     * @param {Uint8Array} bytesPacote
     * @param {'recusar' | 'copia' | 'substituir'} estrategiaConflito
     */
    const executarImportacaoPacote = async (bytesPacote, estrategiaConflito) => {
        try {
            // Carga sob demanda: só quem importa carrega o motor de pacote.
            const { importarPacoteProjeto, CODIGOS_PACOTE } = await import('./pacote.js');
            if (signal.aborted) return;

            /** @type {number | null} */
            let quotaDisponivelBytes = null;
            if (typeof navigator !== 'undefined' && typeof navigator.storage?.estimate === 'function') {
                try {
                    const est = await navigator.storage.estimate();
                    if (typeof est.quota === 'number' && typeof est.usage === 'number') {
                        quotaDisponivelBytes = Math.max(0, est.quota - est.usage);
                    }
                } catch {
                    quotaDisponivelBytes = null;
                }
            }

            const res = await importarPacoteProjeto({
                bytes: bytesPacote,
                repositorio,
                registroMidias,
                estrategiaConflito,
                quotaDisponivelBytes,
                signal,
            });
            if (signal.aborted) return;

            if (!res.ok) {
                if (res.codigo === CODIGOS_PACOTE.PROJETO_JA_EXISTE) {
                    mostrarBannerPacote([
                        textoBanner(res.mensagem),
                        acoesBanner(
                            botao('cancelar-importacao-pacote', 'Cancelar', () => mostrarBannerPacote(), signal),
                            botao('importar-pacote-copia', 'Importar como cópia', () => {
                                void executarImportacaoPacote(bytesPacote, 'copia');
                            }, signal, 'primario'),
                            botao('importar-pacote-substituir', 'Substituir existente', () => {
                                void executarImportacaoPacote(bytesPacote, 'substituir');
                            }, signal, 'perigo')
                        ),
                    ], { role: 'alertdialog', rotulo: 'Conflito ao importar pacote' });
                    return;
                }
                mostrarBannerPacote([
                    textoBanner(res.mensagem),
                    acoesBanner(botao('fechar-banner-pacote', 'Fechar', () => mostrarBannerPacote(), signal)),
                ], { erro: true, role: 'alert' });
                return;
            }

            mostrarBannerPacote();
            await abrirProjetoDoRepositorioNoStudio(res.projeto.id);
        } catch (erro) {
            if (signal.aborted) return;
            mostrarBannerPacote([
                textoBanner(`Falha ao importar pacote: ${erro instanceof Error ? erro.message : String(erro)}`),
                acoesBanner(botao('fechar-banner-pacote', 'Fechar', () => mostrarBannerPacote(), signal)),
            ], { erro: true, role: 'alert' });
        }
    };

    inputPacote.addEventListener('change', async () => {
        const arquivo = inputPacote.files?.[0];
        if (!arquivo) return;
        try {
            const buffer = await arquivo.arrayBuffer();
            if (signal.aborted) return;
            await executarImportacaoPacote(new Uint8Array(buffer), 'recusar');
        } catch (erro) {
            if (signal.aborted) return;
            console.warn('[Studio] Falha ao ler pacote:', erro);
        }
    }, { signal });

    inputArquivo.addEventListener('change', async () => {
        const arquivo = inputArquivo.files?.[0];
        if (!arquivo) return;
        try {
            const buffer = await arquivo.arrayBuffer();
            if (signal.aborted) return;
            carregarDocumentoNoStudio(new Uint8Array(buffer), { nomeArquivo: arquivo.name });
        } catch (erro) {
            if (signal.aborted) return;
            console.warn('[Studio] Falha ao ler arquivo JSON:', erro);
        }
    }, { signal });

    host.hidden = false;

    // Espaço alterna tocar/pausar; botões, campos e resumos mantêm o uso próprio da tecla (exceto clipes).
    host.addEventListener('keydown', (event) => {
        if (event.key !== ' ' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
        const alvo = /** @type {any} */ (event.target);
        if (alvoEditavel(alvo)) return;
        const tag = typeof alvo?.tagName === 'string' ? alvo.tagName.toUpperCase() : '';
        const ehClipe = Boolean(alvo?.dataset?.clipeId);
        if (!ehClipe && ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY', 'A'].includes(tag)) return;
        if (!montagemAtual?.timeline) return;
        event.preventDefault();
        void montagemAtual.reproducao.alternar();
    }, { signal });

    // Desfazer/refazer; campos de texto mantêm o desfazer nativo.
    host.addEventListener('keydown', (event) => {
        const acao = interpretarAtalhoHistorico(event);
        if (!acao || event.defaultPrevented || alvoEditavel(/** @type {any} */ (event.target))) return;
        const tl = montagemAtual?.timeline;
        if (!tl) return;
        event.preventDefault();
        event.stopPropagation();
        if (acao === 'desfazer') tl.desfazer();
        else tl.refazer();
    }, { signal });

    document.addEventListener('keydown', (event) => {
        const decisao = decidirAtalhoStudio({
            key: event.key,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            altKey: event.altKey,
            shiftKey: event.shiftKey,
            repeat: event.repeat,
            target: /** @type {any} */ (event.target),
            activeElement: /** @type {any} */ (document.activeElement),
        }, {
            superficie: SUPERFICIE_STUDIO,
            dialogoAberto: Boolean(host.querySelector('dialog[open]')),
        });

        if (decisao.permitir && decisao.acao === 'sair-studio') {
            event.preventDefault();
            event.stopPropagation();
            fecharStudio();
        }
    }, { signal });

    montagemAtual = {
        host,
        abortController,
        fundoSalvo,
        scrollSalvo,
        descartaveis: new Set(),
        escuta,
        repositorio,
        salvamento,
        registroMidias,
        documentoAtual: null,
        diagnosticoAtual: null,
        revisoesAnteriores: [],
        mensagemReligacao: null,
        nomeArquivoAtual: null,
        timeline: null,
        timelineAbort: null,
        picos,
        sessao,
        transporte,
        reproducao,
        dialogoRender,
        solo: { ids: solo, aoMudar: () => reproducao.aoEdicao('O solo mudou: a prévia foi pausada. Toque para ouvir com o novo solo.') },
        mudoPrivado: { ids: mudoPrivado, aoMudar: () => reproducao.aoEdicao('O mudo mudou: a prévia foi pausada. Toque para ouvir com o novo mudo.') },
        decodificador,
        mostrarBannerPacote,
        atualizarPainelDocumento() {
            if (!montagemAtual) return;
            renderizarPainelDocumento(
                painelDocumento,
                estadoInicial,
                montagemAtual.documentoAtual,
                montagemAtual.nomeArquivoAtual,
                salvamento,
                signal
            );
            atualizarTimeline(slotTimeline, corpo, signal);
        },
        onFechar: typeof opcoes.onFechar === 'function' ? opcoes.onFechar : null,
    };

    ligarControlesSalvamento(
        salvamento,
        slotSalvamento,
        bannerSalvamento,
        () => montagemAtual?.atualizarPainelDocumento(),
        signal
    );

    registrarDescartavelStudio(() => {
        desmontarTimeline();
        picos.destruir();
        transporte.fechar();
        dialogoRender.fechar();
    });
    registrarDescartavelStudio(() => {
        salvamento.fechar();
    });
    registrarDescartavelStudio(() => {
        if (repositorioInterno) {
            repositorio.fechar();
        }
        if (canalInterno && broadcastChannel && typeof broadcastChannel.close === 'function') {
            broadcastChannel.close();
        }
    });
    registrarDescartavelStudio(() => {
        void escuta.fechar();
    });

    atualizarBotaoEntrada(true);

    /** @param {string | null} texto @param {boolean} [erro=false] */
    const definirStatusInicio = (texto, erro = false) => {
        if (!texto) {
            statusInicio.hidden = true;
            statusInicio.textContent = '';
            return;
        }
        statusInicio.hidden = false;
        statusInicio.textContent = texto;
        statusInicio.dataset.erro = erro ? '1' : '0';
    };

    botaoNovoVazio.addEventListener('click', () => {
        const pista = criarPista({ name: 'Pista 1' });
        const projeto = criarProjeto({ name: 'Novo projeto', sampleRate: 48000, tracks: [pista] });
        carregarDocumentoNoStudio(projeto, { nomeArquivo: 'novo-projeto.json', salvoInicialmente: false });
    }, { signal });

    inputAudio.addEventListener('change', async () => {
        const arquivos = inputAudio.files ? [...inputAudio.files] : [];
        if (arquivos.length === 0) return;
        definirStatusInicio(`Carregando ${arquivos.length} arquivo(s) de áudio...`);
        try {
            await criarProjetoDeArquivosAudio(
                arquivos.map((arquivo) => ({
                    nome: arquivo.name,
                    blob: arquivo,
                    mimeType: arquivo.type,
                    origem: { tipo: 'arquivo-local' },
                })),
                { signal }
            );
            definirStatusInicio(null);
        } catch (erro) {
            const msg = erro instanceof Error ? erro.message : 'Não foi possível importar o áudio.';
            definirStatusInicio(msg, true);
        }
    }, { signal });

    /** Renderiza a lista de músicas da biblioteca filtrável na tela inicial do Studio. */
    const renderizarListaBiblioteca = () => {
        listaBiblioteca.textContent = '';
        const termo = buscaBiblioteca.value.trim().toLowerCase();
        const musicas = getOrderedSongStates().filter((st) => {
            if (!st) return false;
            const titulo = obterTituloMusicaBiblioteca(st).toLowerCase();
            const genero = typeof st.genre === 'string' ? st.genre.toLowerCase() : '';
            return !termo || titulo.includes(termo) || genero.includes(termo);
        });
        if (musicas.length === 0) {
            listaBiblioteca.append(el('p', {
                className: 'studio__inicio-vazio',
                textContent: termo
                    ? 'Nenhuma música da biblioteca corresponde ao filtro.'
                    : 'Nenhuma música carregada na biblioteca ainda. Use “Importar áudio” acima para abrir um MP3/WAV direto do computador.',
            }));
            return;
        }
        for (const st of musicas) {
            const songId = st.id ?? st.songId;
            const titulo = obterTituloMusicaBiblioteca(st);
            const metaPartes = [];
            if (typeof st.genre === 'string' && st.genre.trim()) metaPartes.push(st.genre.trim());
            const nomeArquivoBruto = st.audioFile?.name
                || (typeof st.audioStaticUrl === 'string' && st.audioStaticUrl ? st.audioStaticUrl.split('/').pop() : '');
            const nomeArquivoLimpo = nomeArquivoBruto ? decodificarNomeArquivo(nomeArquivoBruto) : '';
            if (nomeArquivoLimpo && nomeArquivoLimpo.replace(/\.[^.]+$/, '').toLowerCase() !== titulo.toLowerCase()) {
                metaPartes.push(nomeArquivoLimpo);
            }
            const btnEditar = botao('abrir-musica-biblioteca', 'Editar no Studio', async () => {
                definirStatusInicio(`Carregando “${titulo}” no Studio...`);
                try {
                    await abrirMusicaNoStudio(songId);
                    definirStatusInicio(null);
                } catch (erro) {
                    const msg = erro instanceof Error ? erro.message : 'Não foi possível carregar esta música no Studio.';
                    definirStatusInicio(msg, true);
                }
            }, signal);
            const infoFilhos = [el('span', { className: 'studio__inicio-item-titulo', textContent: titulo })];
            if (metaPartes.length > 0) {
                infoFilhos.push(el('span', { className: 'studio__inicio-item-meta', textContent: metaPartes.join(' · ') }));
            }
            listaBiblioteca.append(el('div', { className: 'studio__inicio-item' },
                el('div', { className: 'studio__inicio-item-info' }, ...infoFilhos),
                btnEditar));
        }
    };

    buscaBiblioteca.addEventListener('input', renderizarListaBiblioteca, { signal });
    renderizarListaBiblioteca();

    botaoVoltar.focus({ preventScroll: true });
    return true;
}

/**
 * Decodifica nomes de arquivo potencialmente percent-encoded mais de uma vez (ex.: `O%2520Druida.mp3`).
 * @param {string} texto
 * @returns {string}
 */
function decodificarNomeArquivo(texto) {
    let atual = texto;
    for (let i = 0; i < 3; i += 1) {
        try {
            const prox = decodeURIComponent(atual);
            if (prox === atual) break;
            atual = prox;
        } catch {
            break;
        }
    }
    return atual;
}

/**
 * Extrai um título legível de um registro da biblioteca do Jukebox.
 * @param {any} state
 * @returns {string}
 */
function obterTituloMusicaBiblioteca(state) {
    const inputTitulo = state?.element?.querySelector?.('input');
    if (inputTitulo && typeof inputTitulo.value === 'string' && inputTitulo.value.trim()) {
        return inputTitulo.value.trim();
    }
    if (typeof state?.title === 'string' && state.title.trim()) return state.title.trim();
    const elTitulo = state?.element?.querySelector?.('.song-title, .song-name');
    if (elTitulo && typeof elTitulo.textContent === 'string' && elTitulo.textContent.trim()) {
        return elTitulo.textContent.trim();
    }
    if (typeof state?.audioFile?.name === 'string' && state.audioFile.name.trim()) {
        return decodificarNomeArquivo(state.audioFile.name).replace(/\.[^.]+$/, '');
    }
    if (typeof state?.audioStaticUrl === 'string' && state.audioStaticUrl.trim()) {
        const ultimo = state.audioStaticUrl.split('/').pop()?.split('?')[0] ?? '';
        if (ultimo) return decodificarNomeArquivo(ultimo).replace(/\.[^.]+$/, '');
    }
    return String(state?.id ?? state?.songId ?? 'Música sem título');
}

/**
 * Resolve o Blob/File real de uma música da biblioteca (File, FileSystemFileHandle ou URL estática/blob).
 * @param {any} state
 * @returns {Promise<{ blob: Blob, nome: string, mimeType: string }>}
 */
async function resolverBlobMusicaBiblioteca(state) {
    const titulo = obterTituloMusicaBiblioteca(state);
    if (state?.audioFile instanceof Blob) {
        const nome = state.audioFile instanceof File && state.audioFile.name ? state.audioFile.name : `${titulo}.mp3`;
        return { blob: state.audioFile, nome, mimeType: state.audioFile.type || 'audio/mpeg' };
    }
    if (state?.audioSource instanceof Blob) {
        const nome = state.audioSource instanceof File && state.audioSource.name ? state.audioSource.name : `${titulo}.mp3`;
        return { blob: state.audioSource, nome, mimeType: state.audioSource.type || 'audio/mpeg' };
    }
    if (state?.audioFileHandle && typeof state.audioFileHandle.getFile === 'function') {
        const arquivo = await state.audioFileHandle.getFile();
        return { blob: arquivo, nome: arquivo.name || `${titulo}.mp3`, mimeType: arquivo.type || 'audio/mpeg' };
    }
    const url = state?.audioStaticUrl || state?.audioBlobUrl || state?.element?.dataset?.audioUrl || null;
    if (typeof url === 'string' && url) {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`Não foi possível ler o áudio da biblioteca (${resp.status}).`);
        const blob = await resp.blob();
        const nomeUrl = url.split('/').pop()?.split('?')[0] || `${titulo}.mp3`;
        return { blob, nome: decodeURIComponent(nomeUrl), mimeType: blob.type || 'audio/mpeg' };
    }
    throw new Error(`A música “${titulo}” não possui arquivo de áudio acessível para edição.`);
}

/**
 * Cria e abre um projeto no Studio a partir de um ou mais arquivos de áudio (MP3, WAV, OGG, etc.).
 * @param {Array<{ nome: string, blob: Blob, mimeType?: string, origem?: Record<string, any> }>} entradas
 * @param {{ nomeProjeto?: string, signal?: AbortSignal }} [opcoes={}]
 */
export async function criarProjetoDeArquivosAudio(entradas, opcoes = {}) {
    if (!montagemAtual) throw new Error('O Studio não está aberto.');
    if (!Array.isArray(entradas) || entradas.length === 0) throw new Error('Nenhum arquivo de áudio informado.');

    const atual = montagemAtual;
    /** @type {number | null} */
    let sampleRateProjeto = null;
    const sources = [];
    const tracks = [];
    const clips = [];

    for (let i = 0; i < entradas.length; i += 1) {
        const item = entradas[i];
        const reg = await atual.registroMidias.registrarMidia(
            {
                nome: item.nome,
                mimeType: item.mimeType || item.blob.type || 'audio/mpeg',
                blob: item.blob,
                tamanhoBytes: item.blob.size,
                origem: item.origem ?? { tipo: 'arquivo-local' },
            },
            { signal: opcoes.signal }
        );
        if (!reg.entrada.hash) {
            throw new Error(`“${item.nome}” excedeu o orçamento de leitura do Studio.`);
        }
        const taxaDetectada = reg.entrada.metadadosVerificados?.sampleRate
            ?? reg.entrada.metadadosDeclarados?.sampleRate
            ?? 44100;
        /** @type {number} */
        const sampleRateAlvo = sampleRateProjeto ?? taxaDetectada;
        const decod = await atual.decodificador.prepararFonte({
            hash: reg.entrada.hash,
            sampleRateAlvo,
            signal: opcoes.signal,
        });
        /** @type {number} */
        const taxaFinal = sampleRateProjeto ?? (decod.variante.originalSampleRate || sampleRateAlvo);
        sampleRateProjeto = taxaFinal;
        const nomeLimpo = item.nome.replace(/\.[^.]+$/, '') || `Faixa ${i + 1}`;
        const duracaoProjeto = Math.max(
            1,
            Math.round((decod.variante.originalFrames * taxaFinal) / decod.variante.originalSampleRate)
        );
        const fonte = criarFonte({
            hash: reg.entrada.hash,
            name: item.nome,
            mimeType: reg.entrada.mimeType || 'audio/mpeg',
            originalSampleRate: decod.variante.originalSampleRate,
            channels: decod.variante.channels,
            originalFrames: decod.variante.originalFrames,
            projectFrames: duracaoProjeto,
            sampleRate: taxaFinal,
        });
        const pista = criarPista({ name: nomeLimpo });
        const clipe = criarClipe({
            trackId: pista.id,
            sourceId: fonte.id,
            startFrame: 0,
            durationFrames: duracaoProjeto,
            sourceOffsetFrame: 0,
        });
        sources.push(fonte);
        tracks.push(pista);
        clips.push(clipe);
    }

    const nomeProjeto = opcoes.nomeProjeto
        || (entradas.length === 1 ? entradas[0].nome.replace(/\.[^.]+$/, '') : `Projeto (${entradas.length} faixas)`);
    const projeto = criarProjeto({
        name: nomeProjeto,
        sampleRate: sampleRateProjeto ?? 48000,
        sources,
        tracks,
        clips,
    });
    return carregarDocumentoNoStudio(projeto, {
        nomeArquivo: `${nomeProjeto}.json`,
        salvoInicialmente: false,
    });
}

/**
 * Abre o Studio (se fechado) e carrega diretamente uma música existente da biblioteca do Jukebox.
 * @param {string} songId
 * @param {Parameters<typeof abrirStudio>[0]} [opcoes={}]
 */
export async function abrirMusicaNoStudio(songId, opcoes = {}) {
    if (!montagemAtual) {
        abrirStudio(opcoes);
    }
    const state = getSongState(songId);
    if (!state) {
        throw new Error('Música não encontrada na biblioteca.');
    }
    const titulo = obterTituloMusicaBiblioteca(state);
    const { blob, nome, mimeType } = await resolverBlobMusicaBiblioteca(state);
    return criarProjetoDeArquivosAudio(
        [{ nome, blob, mimeType, origem: { tipo: 'biblioteca-jukebox', songId } }],
        { nomeProjeto: titulo, signal: montagemAtual?.abortController.signal }
    );
}

/**
 * Fecha e desmonta a superfície, restaurando o foco de origem. Com alterações não salvas e sem
 * `forcar`, mostra a confirmação de saída e retorna `false`. Idempotente.
 * @param {{ forcar?: boolean }} [opcoes={}]
 * @returns {boolean}
 */
export function fecharStudio(opcoes = {}) {
    if (!montagemAtual) return false;

    if (!opcoes.forcar && montagemAtual.salvamento.temAlteracoesNaoSalvas()) {
        montagemAtual.salvamento.solicitarSaida();
        return false;
    }

    const atual = montagemAtual;
    montagemAtual = null;

    for (const descartar of [...atual.descartaveis]) {
        try {
            descartar();
        } catch (erro) {
            console.warn('[Studio] Falha ao descartar recurso ao fechar:', erro);
        }
    }
    atual.descartaveis.clear();

    atual.abortController.abort();

    atual.host.textContent = '';
    atual.host.hidden = true;
    atual.host.classList.remove('studio');
    atual.host.removeAttribute('role');
    atual.host.removeAttribute('aria-labelledby');
    atual.host.removeAttribute('tabindex');

    restaurarBiblioteca(atual.fundoSalvo);
    restaurarScrollBiblioteca(atual.scrollSalvo);

    const { focoOrigem } = voltarParaBiblioteca();
    document.documentElement.dataset.superficie = SUPERFICIE_BIBLIOTECA;
    atualizarBotaoEntrada(false);

    if (focoOrigem instanceof HTMLElement && document.contains(focoOrigem)) {
        focoOrigem.focus({ preventScroll: true });
    } else {
        const botaoEntrada = document.getElementById('open-studio-button');
        if (botaoEntrada instanceof HTMLElement) {
            botaoEntrada.focus({ preventScroll: true });
        }
    }

    if (atual.onFechar) {
        try {
            atual.onFechar();
        } catch {
            // callback de fechamento não quebra a restauração
        }
    }

    return true;
}
