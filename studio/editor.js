// @ts-check
// Montagem e desmontagem sob demanda da superfície do Studio.
// Carregado apenas por import('./studio/editor.js') quando o usuário entra no Studio.

import {
    SUPERFICIE_BIBLIOTECA,
    SUPERFICIE_STUDIO,
    decidirAtalhoStudio,
    entrarNoStudio,
    voltarParaBiblioteca,
} from '../superficie.mjs';
import { criarEscutaPrivada } from './escuta.js';
import {
    CLASSIFICACAO_DOCUMENTO,
    carregarDocumentoProtegido,
    exportarBytesProtegidos,
    extrairResumoInspecao,
} from './projeto.mjs';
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
import { alvoEditavel } from '../superficie.mjs';
import { criarDecodificadorStudio } from './decodificacao.js';
import { criarFontesPcmDeMidias, criarTransporte } from './transporte.js';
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
 * @property {ReturnType<typeof montarTimeline> | null} timeline
 * @property {ReturnType<typeof criarServicoPicos>} picos
 * @property {ReturnType<typeof criarSessaoEdicao>} sessao
 * @property {ReturnType<typeof criarTransporte>} transporte
 * @property {ReturnType<typeof criarControleReproducao>} reproducao
 * @property {ReturnType<typeof montarDialogoRender>} dialogoRender
 * @property {{ ids: Set<string>, aoMudar: () => void }} solo
 * @property {AbortController | null} timelineAbort
 * @property {(() => void) | null} onFechar
 */

/** @type {MontagemStudio | null} */
let montagemAtual = null;

/** Garante que `studio/studio.css` esteja carregado uma única vez. */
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
 * Monta o conteúdo base da superfície do Studio.
 * @param {HTMLElement} host
 * @param {AbortSignal} signal
 * @returns {{
 *   botaoVoltar: HTMLButtonElement,
 *   slotSalvamento: HTMLElement,
 *   slotEscuta: HTMLElement,
 *   bannerSalvamento: HTMLElement,
 *   bannerEscuta: HTMLElement,
 *   estadoInicial: HTMLElement,
 *   painelDocumento: HTMLElement,
 *   slotTimeline: HTMLElement,
 *   corpo: HTMLElement,
 *   inputArquivo: HTMLInputElement,
 * }}
 */
function renderizarEstruturaBase(host, signal) {
    host.textContent = '';

    const cabecalho = document.createElement('header');
    cabecalho.className = 'studio__cabecalho';

    const esquerda = document.createElement('div');
    esquerda.className = 'studio__esquerda';

    const botaoVoltar = document.createElement('button');
    botaoVoltar.type = 'button';
    botaoVoltar.className = 'studio__voltar';
    botaoVoltar.dataset.studioAcao = 'voltar';
    botaoVoltar.textContent = '← Biblioteca';
    botaoVoltar.setAttribute('aria-label', 'Voltar para a biblioteca');
    botaoVoltar.addEventListener('click', () => {
        fecharStudio();
    }, { signal });

    const identidade = document.createElement('div');
    identidade.className = 'studio__identidade';

    const titulo = document.createElement('h1');
    titulo.className = 'studio__titulo';
    titulo.id = 'studio-titulo';
    titulo.textContent = 'Studio';

    const subtitulo = document.createElement('p');
    subtitulo.className = 'studio__subtitulo';
    subtitulo.textContent = 'Edição e preparação de áudio — a sessão da biblioteca segue preservada.';

    identidade.append(titulo, subtitulo);
    esquerda.append(botaoVoltar, identidade);

    const acoes = document.createElement('div');
    acoes.className = 'studio__acoes';

    const slotSalvamento = document.createElement('span');
    slotSalvamento.className = 'studio__status-salvamento';
    slotSalvamento.dataset.studioStatus = 'salvamento';
    slotSalvamento.hidden = true;

    const inputArquivo = document.createElement('input');
    inputArquivo.type = 'file';
    inputArquivo.accept = '.json,application/json';
    inputArquivo.hidden = true;
    inputArquivo.dataset.studioEntrada = 'projeto-json';

    const botaoAbrir = document.createElement('button');
    botaoAbrir.type = 'button';
    botaoAbrir.className = 'studio__btn-escuta';
    botaoAbrir.dataset.studioAcao = 'abrir-documento';
    botaoAbrir.textContent = 'Abrir projeto (.json)';
    botaoAbrir.addEventListener('click', () => {
        inputArquivo.value = '';
        inputArquivo.click();
    }, { signal });

    const slotEscuta = document.createElement('div');
    slotEscuta.className = 'studio__slot-escuta';
    slotEscuta.dataset.studioSlot = 'escuta';
    acoes.append(slotSalvamento, inputArquivo, botaoAbrir, slotEscuta);

    cabecalho.append(esquerda, acoes);

    const corpo = document.createElement('section');
    corpo.className = 'studio__corpo';

    const bannerSalvamento = document.createElement('div');
    bannerSalvamento.className = 'studio__banner-salvamento';
    bannerSalvamento.dataset.studioBanner = 'salvamento';
    bannerSalvamento.hidden = true;

    const bannerEscuta = document.createElement('div');
    bannerEscuta.className = 'studio__banner-escuta';
    bannerEscuta.dataset.studioBanner = 'escuta';
    bannerEscuta.hidden = true;

    const painelDocumento = document.createElement('section');
    painelDocumento.className = 'studio__documento';
    painelDocumento.dataset.studioPainel = 'documento';
    painelDocumento.hidden = true;

    const estadoInicial = document.createElement('div');
    estadoInicial.className = 'studio__estado-inicial';

    const h2 = document.createElement('h2');
    h2.textContent = 'Superfície do Studio ativa';

    const p1 = document.createElement('p');
    p1.textContent = 'A biblioteca, a busca, o player e a cena configurada permanecem preservados enquanto o Studio está aberto.';

    const dica = document.createElement('p');
    dica.className = 'studio__dica';
    dica.textContent = 'Use o botão “← Biblioteca” ou pressione Esc (fora de campos editáveis) para voltar.';

    estadoInicial.append(h2, p1, dica);
    const slotTimeline = document.createElement('div');
    slotTimeline.className = 'studio__slot-timeline';
    slotTimeline.dataset.studioSlot = 'timeline';
    slotTimeline.hidden = true;
    corpo.append(bannerSalvamento, bannerEscuta, painelDocumento, slotTimeline, estadoInicial);

    host.append(cabecalho, corpo);

    return {
        botaoVoltar,
        slotSalvamento,
        slotEscuta,
        bannerSalvamento,
        bannerEscuta,
        estadoInicial,
        painelDocumento,
        slotTimeline,
        corpo,
        inputArquivo,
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
 * Reaproveita a instância ao trocar de revisão do mesmo projeto, preservando zoom e seleção.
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
 * Dispara o download de uma cópia intacta dos bytes originais sem alterar o buffer preservado.
 * @param {import('./projeto.mjs').ResultadoLeituraProtegida} leitura
 * @param {string | null} nomeArquivo
 */
function baixarBytesOriginais(leitura, nomeArquivo) {
    if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
        return;
    }
    const copia = exportarBytesProtegidos(leitura);
    const buffer = new ArrayBuffer(copia.byteLength);
    new Uint8Array(buffer).set(copia);
    const blob = new Blob([buffer], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    try {
        const link = document.createElement('a');
        link.href = url;
        link.download = nomeArquivo || `${leitura.resumoInspecao?.id || 'projeto-studio'}.original.json`;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        link.remove();
    } finally {
        URL.revokeObjectURL(url);
    }
}

/**
 * Dispara o download de um `Uint8Array` no navegador.
 * @param {Uint8Array} bytes
 * @param {string} nomeArquivo
 * @param {string} mimeType
 */
function baixarArquivoBinario(bytes, nomeArquivo, mimeType) {
    if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
        return;
    }
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    baixarBlobDireto(new Blob([buffer], { type: mimeType }), nomeArquivo);
}

/**
 * Dispara o download de um `Blob` no navegador revogando a URL temporária imediatamente.
 * @param {Blob} blob
 * @param {string} nomeArquivo
 */
function baixarBlobDireto(blob, nomeArquivo) {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return;
    const url = URL.createObjectURL(blob);
    try {
        const link = document.createElement('a');
        link.href = url;
        link.download = nomeArquivo;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        link.remove();
    } finally {
        URL.revokeObjectURL(url);
    }
}

/**
 * Dispara o download de um pacote de emergência JSON gerado pelo controlador de salvamento.
 * @param {import('./salvamento.js').ExportacaoEmergenciaStudio | null} pacote
 */
function baixarExportacaoEmergencia(pacote) {
    if (!pacote) return;
    baixarArquivoBinario(pacote.bytes, pacote.nomeArquivo, 'application/json');
}

/**
 * Converte o estado de salvamento em rótulo legível para o cabeçalho.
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

    const cab = document.createElement('div');
    cab.className = 'studio__documento-cabecalho';

    const titulo = document.createElement('h2');
    titulo.className = 'studio__documento-titulo';
    titulo.textContent = leitura.resumoInspecao?.name || nomeArquivo || 'Documento do Studio';

    const selo = document.createElement('span');
    selo.className = `studio__selo studio__selo--${leitura.classificacao}`;
    selo.dataset.studioSelo = leitura.classificacao;
    if (leitura.classificacao === CLASSIFICACAO_DOCUMENTO.FUTURA) {
        selo.textContent = `Somente leitura · Versão futura (v${leitura.versaoOriginal})`;
    } else if (leitura.classificacao === CLASSIFICACAO_DOCUMENTO.INVALIDA) {
        selo.textContent = 'Documento inválido';
    } else {
        selo.textContent = `Projeto v${leitura.versaoOriginal} · Revisão ${leitura.resumoInspecao?.revision ?? 0}`;
    }

    cab.append(titulo, selo);
    painel.appendChild(cab);

    if (leitura.aviso) {
        const avisoEl = document.createElement('p');
        avisoEl.className = 'studio__documento-aviso';
        avisoEl.setAttribute('role', 'status');
        avisoEl.textContent = leitura.aviso;
        painel.appendChild(avisoEl);
    }

    if (leitura.resumoInspecao) {
        const resumo = leitura.resumoInspecao;
        const listaMeta = document.createElement('dl');
        listaMeta.className = 'studio__documento-meta';

        /** @type {Array<[string, string]>} */
        const itensMeta = [
            ['ID', resumo.id ?? '—'],
            ['Esquema', resumo.schemaVersion !== null ? `v${resumo.schemaVersion}` : '—'],
            ['Taxa', resumo.sampleRate !== null ? `${resumo.sampleRate} Hz` : '—'],
            ['Fontes / Pistas / Clipes', `${resumo.totalSources} / ${resumo.totalTracks} / ${resumo.totalClips}`],
            ['Grupos / Marcadores', `${resumo.totalGroups} / ${resumo.totalMarkers}`],
            ['Extensões preservadas', resumo.extensoes.length > 0 ? resumo.extensoes.join(', ') : 'Nenhuma'],
        ];

        for (const [rotulo, valor] of itensMeta) {
            const dt = document.createElement('dt');
            dt.textContent = rotulo;
            const dd = document.createElement('dd');
            dd.textContent = valor;
            listaMeta.append(dt, dd);
        }
        painel.appendChild(listaMeta);
    }

    if (leitura.avisosDisponibilidade.length > 0) {
        const blocoDisp = document.createElement('div');
        blocoDisp.className = 'studio__documento-disponibilidade';
        const h3 = document.createElement('h3');
        h3.textContent = `Avisos de disponibilidade (${leitura.avisosDisponibilidade.length})`;
        const ul = document.createElement('ul');
        for (const item of leitura.avisosDisponibilidade) {
            const li = document.createElement('li');
            li.textContent = `${item.caminho} [${item.codigo}]: ${item.mensagem}`;
            ul.appendChild(li);
        }
        blocoDisp.append(h3, ul);
        painel.appendChild(blocoDisp);
    }

    if (leitura.problemas.length > 0) {
        const blocoErros = document.createElement('div');
        blocoErros.className = 'studio__documento-erros';
        blocoErros.setAttribute('role', 'alert');

        const h3 = document.createElement('h3');
        h3.textContent = `Erros encontrados (${leitura.problemas.length})`;

        const ul = document.createElement('ul');
        for (const erro of leitura.problemas) {
            const li = document.createElement('li');
            const caminho = document.createElement('code');
            caminho.textContent = erro.caminho;
            const codigo = document.createElement('span');
            codigo.className = 'studio__erro-codigo';
            codigo.textContent = `[${erro.codigo}]`;
            const msg = document.createElement('span');
            msg.textContent = ` ${erro.mensagem}`;
            li.append(caminho, ' ', codigo, msg);
            ul.appendChild(li);
        }

        blocoErros.append(h3, ul);
        painel.appendChild(blocoErros);
    }

    if (montagemAtual && montagemAtual.diagnosticoAtual && montagemAtual.diagnosticoAtual.aberturaParcial) {
        const diag = montagemAtual.diagnosticoAtual;
        const blocoRec = document.createElement('div');
        blocoRec.className = 'studio__documento-disponibilidade';
        blocoRec.dataset.studioBloco = 'abertura-parcial';

        const h3 = document.createElement('h3');
        h3.textContent = `Abertura parcial — ${diag.fontesAusentes.length} fonte(s) ausente(s), ${diag.clipesIndisponiveis.length} clipe(s) indisponível(is)`;

        const avisoRender = document.createElement('p');
        avisoRender.className = 'studio__banner-texto';
        avisoRender.textContent = diag.prontidaoRender.motivo || 'Renderização bloqueada até religar as mídias ausentes pelo hash. Edição e religação seguem disponíveis.';

        const ul = document.createElement('ul');
        for (const fonteAusente of diag.fontesAusentes) {
            const li = document.createElement('li');
            const label = document.createElement('span');
            label.textContent = `${fonteAusente.name} (hash ${fonteAusente.hash.slice(0, 12)}…) `;

            const inputReligar = document.createElement('input');
            inputReligar.type = 'file';
            inputReligar.accept = 'audio/*';
            inputReligar.hidden = true;

            const btnReligar = document.createElement('button');
            btnReligar.type = 'button';
            btnReligar.className = 'studio__btn-escuta';
            btnReligar.dataset.studioAcao = 'religar-fonte';
            btnReligar.dataset.studioSourceId = fonteAusente.sourceId;
            btnReligar.textContent = 'Religar arquivo (por hash)';
            btnReligar.addEventListener('click', () => {
                inputReligar.value = '';
                inputReligar.click();
            }, { signal });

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
                if (diagNovo) {
                    montagemAtual.diagnosticoAtual = diagNovo;
                }
                montagemAtual.atualizarPainelDocumento();
            }, { signal });

            li.append(label, inputReligar, btnReligar);
            ul.appendChild(li);
        }

        blocoRec.append(h3, avisoRender, ul);
        if (montagemAtual.mensagemReligacao) {
            const msgEl = document.createElement('p');
            msgEl.className = 'studio__banner-texto';
            msgEl.setAttribute('role', 'status');
            msgEl.textContent = montagemAtual.mensagemReligacao;
            blocoRec.appendChild(msgEl);
        }
        painel.appendChild(blocoRec);
    }

    const barraAcoes = document.createElement('div');
    barraAcoes.className = 'studio__documento-acoes';

    const snapSalvamento = salvamento.obterEstado();
    const btnSalvar = document.createElement('button');
    btnSalvar.type = 'button';
    btnSalvar.className = 'studio__btn-escuta studio__btn-escuta--primario';
    btnSalvar.dataset.studioAcao = 'salvar-documento';
    btnSalvar.textContent = snapSalvamento.escrevendo ? 'Salvando…' : 'Salvar';
    const podeSalvarAgora = leitura.podeSalvar && snapSalvamento.podeSalvar;
    btnSalvar.disabled = !podeSalvarAgora;
    if (!leitura.podeSalvar) {
        btnSalvar.setAttribute('aria-disabled', 'true');
        btnSalvar.title = 'Bloqueado em modo somente leitura ou documento inválido.';
    } else if (snapSalvamento.conflito) {
        btnSalvar.setAttribute('aria-disabled', 'true');
        btnSalvar.title = 'Resolva o conflito de revisão (recarregar ou salvar como cópia) antes de salvar.';
    } else {
        btnSalvar.addEventListener('click', () => {
            void salvamento.salvarAgora();
        }, { signal });
    }

    const renderBloqueado = Boolean(
        montagemAtual?.diagnosticoAtual?.prontidaoRender.bloqueado ||
        (leitura.documento && verificarProntidaoRender(leitura.documento).bloqueado)
    );
    const btnPublicar = document.createElement('button');
    btnPublicar.type = 'button';
    btnPublicar.className = 'studio__btn-escuta';
    btnPublicar.dataset.studioAcao = 'publicar-documento';
    btnPublicar.textContent = 'Publicar';
    btnPublicar.disabled = !leitura.podePublicar || renderBloqueado;
    if (!leitura.podePublicar) {
        btnPublicar.setAttribute('aria-disabled', 'true');
        btnPublicar.title = 'Bloqueado em modo somente leitura ou documento inválido.';
    } else if (renderBloqueado) {
        btnPublicar.setAttribute('aria-disabled', 'true');
        btnPublicar.title = 'Renderização/publicação bloqueada: há mídia necessária ausente. Religue pelo hash primeiro.';
    }

    if (
        montagemAtual &&
        leitura.documento &&
        !leitura.somenteLeitura &&
        montagemAtual.revisoesAnteriores.length > 0
    ) {
        const revAnterior = montagemAtual.revisoesAnteriores[montagemAtual.revisoesAnteriores.length - 1];
        const btnRestaurar = document.createElement('button');
        btnRestaurar.type = 'button';
        btnRestaurar.className = 'studio__btn-escuta';
        btnRestaurar.dataset.studioAcao = 'restaurar-revisao-anterior';
        btnRestaurar.textContent = `Restaurar revisão ${revAnterior}`;
        btnRestaurar.addEventListener('click', async () => {
            if (!montagemAtual || !leitura.documento) return;
            await montagemAtual.repositorio.recuperarRevisaoAnterior(leitura.documento.id, revAnterior);
            if (!montagemAtual || signal.aborted) return;
            await abrirProjetoDoRepositorioNoStudio(leitura.documento.id);
        }, { signal });
        barraAcoes.appendChild(btnRestaurar);
    }

    if (montagemAtual && leitura.documento) {
        const docBackup = leitura.documento;
        const btnBackup = document.createElement('button');
        btnBackup.type = 'button';
        btnBackup.className = 'studio__btn-escuta';
        btnBackup.dataset.studioAcao = 'exportar-backup';
        btnBackup.textContent = 'Exportar backup';
        btnBackup.addEventListener('click', async () => {
            if (!montagemAtual) return;
            const backup = await gerarBackupProjeto({
                projeto: docBackup,
                repositorio: montagemAtual.repositorio,
                registroMidias: montagemAtual.registroMidias,
            });
            baixarArquivoBinario(backup.manifestoBytes, backup.nomeArquivoManifesto, 'application/json');
            for (const arq of backup.arquivos) {
                baixarBlobDireto(arq.blob, arq.nomeArquivo);
            }
        }, { signal });
        barraAcoes.appendChild(btnBackup);
    }

    const btnExportar = document.createElement('button');
    btnExportar.type = 'button';
    btnExportar.className = 'studio__btn-escuta studio__btn-escuta--primario';
    btnExportar.dataset.studioAcao = 'exportar-original';
    btnExportar.textContent = 'Exportar bytes originais';
    btnExportar.disabled = !leitura.podeExportarOriginal;
    btnExportar.addEventListener('click', () => {
        baixarBytesOriginais(leitura, nomeArquivo);
    }, { signal });

    const btnCancelar = document.createElement('button');
    btnCancelar.type = 'button';
    btnCancelar.className = 'studio__btn-escuta';
    btnCancelar.dataset.studioAcao = 'cancelar-documento';
    btnCancelar.textContent = 'Cancelar';
    btnCancelar.addEventListener('click', () => {
        cancelarDocumentoStudio();
    }, { signal });

    barraAcoes.append(btnSalvar, btnPublicar, btnExportar, btnCancelar);
    painel.appendChild(barraAcoes);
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
    slotEscuta.textContent = '';

    const statusEl = document.createElement('span');
    statusEl.className = 'studio__status-escuta';
    statusEl.dataset.studioStatus = 'escuta';

    const botaoOuvir = document.createElement('button');
    botaoOuvir.type = 'button';
    botaoOuvir.className = 'studio__btn-escuta';
    botaoOuvir.dataset.studioAcao = 'ouvir';

    slotEscuta.append(statusEl, botaoOuvir);

    /** @param {import('./escuta.js').SnapshotEscuta} snap */
    function renderizarEstado(snap) {
        if (!snap.suportado) {
            statusEl.textContent = 'Prévia indisponível';
            botaoOuvir.textContent = 'Ouvir';
            botaoOuvir.disabled = true;
            bannerEscuta.hidden = false;
            bannerEscuta.textContent = '';
            const aviso = document.createElement('p');
            aviso.className = 'studio__banner-texto';
            aviso.textContent = snap.mensagem || 'Web Audio não suportado neste navegador.';
            bannerEscuta.appendChild(aviso);
            return;
        }

        botaoOuvir.disabled = snap.estado === 'preparando' || snap.fechada;

        if (snap.estado === 'pronta') {
            statusEl.textContent = snap.sessaoAtiva ? 'Prévia privada (simultânea)' : 'Prévia privada pronta';
            botaoOuvir.textContent = 'Parar prévia';
            bannerEscuta.hidden = true;
            bannerEscuta.textContent = '';
            return;
        }

        if (snap.estado === 'aguardando-confirmacao') {
            statusEl.textContent = 'Sessão ativa';
            botaoOuvir.textContent = 'Ouvir';
            const qtd = snap.faixasSessao;
            const rotuloFaixas = `${qtd} ${qtd === 1 ? 'faixa' : 'faixas'}`;

            bannerEscuta.hidden = false;
            bannerEscuta.setAttribute('role', 'alertdialog');
            bannerEscuta.setAttribute('aria-label', 'Confirmar escuta simultânea');
            bannerEscuta.textContent = '';

            const texto = document.createElement('p');
            texto.className = 'studio__banner-texto';
            texto.textContent = `A biblioteca está tocando ${rotuloFaixas} neste dispositivo. A prévia do Studio usa saída privada e não para nem reduz a sessão automaticamente.`;

            const acoes = document.createElement('div');
            acoes.className = 'studio__banner-acoes';

            const btnCancelar = document.createElement('button');
            btnCancelar.type = 'button';
            btnCancelar.className = 'studio__btn-escuta';
            btnCancelar.dataset.studioAcao = 'cancelar-simultaneo';
            btnCancelar.textContent = 'Cancelar';
            btnCancelar.addEventListener('click', () => {
                montagemAtual?.reproducao.cancelarPendente();
                escuta.cancelarConfirmacao();
            }, { signal });

            const btnConfirmar = document.createElement('button');
            btnConfirmar.type = 'button';
            btnConfirmar.className = 'studio__btn-escuta studio__btn-escuta--primario';
            btnConfirmar.dataset.studioAcao = 'confirmar-simultaneo';
            btnConfirmar.textContent = 'Ouvir simultaneamente';
            btnConfirmar.addEventListener('click', () => {
                // Com um pedido de prévia pendente, confirma e toca; senão só inicia a escuta.
                if (montagemAtual?.reproducao.temPendente()) void montagemAtual.reproducao.confirmarSimultaneo();
                else void escuta.iniciar({ permitirSimultaneo: true });
            }, { signal });

            acoes.append(btnCancelar, btnConfirmar);
            bannerEscuta.append(texto, acoes);
            return;
        }

        statusEl.textContent = snap.estado === 'preparando' ? 'Preparando prévia…' : 'Silencioso';
        botaoOuvir.textContent = 'Ouvir';
        if (snap.mensagem) {
            bannerEscuta.hidden = false;
            bannerEscuta.removeAttribute('role');
            bannerEscuta.textContent = '';
            const texto = document.createElement('p');
            texto.className = 'studio__banner-texto';
            texto.textContent = snap.mensagem;
            bannerEscuta.appendChild(texto);
        } else {
            bannerEscuta.hidden = true;
            bannerEscuta.textContent = '';
        }
    }

    botaoOuvir.addEventListener('click', () => {
        const atual = escuta.obterEstado();
        if (atual.estado === 'pronta') {
            void escuta.parar();
            return;
        }
        void escuta.iniciar();
    }, { signal });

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

        // 1. Confirmação explícita de saída com alterações não salvas
        if (snap.avisoSaidaPendente) {
            bannerSalvamento.hidden = false;
            bannerSalvamento.setAttribute('role', 'alertdialog');
            bannerSalvamento.setAttribute('aria-label', 'Alterações não salvas ao sair do Studio');

            const texto = document.createElement('p');
            texto.className = 'studio__banner-texto';
            texto.textContent = 'Há alterações não salvas neste projeto. Escolha salvar antes de sair, permanecer no Studio ou descartar apenas as alterações não salvas.';

            const acoes = document.createElement('div');
            acoes.className = 'studio__banner-acoes';

            const btnFicar = document.createElement('button');
            btnFicar.type = 'button';
            btnFicar.className = 'studio__btn-escuta';
            btnFicar.dataset.studioAcao = 'saida-ficar';
            btnFicar.textContent = 'Ficar';
            btnFicar.addEventListener('click', () => {
                void salvamento.decidirSaida(ACAO_SAIDA.FICAR);
            }, { signal });

            const btnDescartar = document.createElement('button');
            btnDescartar.type = 'button';
            btnDescartar.className = 'studio__btn-escuta studio__btn-escuta--perigo';
            btnDescartar.dataset.studioAcao = 'saida-descartar';
            btnDescartar.textContent = 'Descartar alterações não salvas';
            btnDescartar.addEventListener('click', async () => {
                const res = await salvamento.decidirSaida(ACAO_SAIDA.DESCARTAR_E_SAIR);
                if (res.sair) fecharStudio({ forcar: true });
            }, { signal });

            const btnSalvarSair = document.createElement('button');
            btnSalvarSair.type = 'button';
            btnSalvarSair.className = 'studio__btn-escuta studio__btn-escuta--primario';
            btnSalvarSair.dataset.studioAcao = 'saida-salvar';
            btnSalvarSair.textContent = 'Salvar e sair';
            btnSalvarSair.disabled = Boolean(snap.conflito || snap.somenteLeitura);
            btnSalvarSair.addEventListener('click', async () => {
                const res = await salvamento.decidirSaida(ACAO_SAIDA.SALVAR_E_SAIR);
                if (res.sair) fecharStudio({ forcar: true });
            }, { signal });

            acoes.append(btnFicar, btnDescartar, btnSalvarSair);
            bannerSalvamento.append(texto, acoes);
            return;
        }

        // 2. Conflito de revisão entre abas
        if (snap.conflito) {
            bannerSalvamento.hidden = false;
            bannerSalvamento.setAttribute('role', 'alertdialog');
            bannerSalvamento.setAttribute('aria-label', 'Conflito de revisão do projeto');

            const texto = document.createElement('p');
            texto.className = 'studio__banner-texto';
            texto.textContent = `Conflito de revisão (local: rev. ${snap.conflito.revisaoLocal}, atual no repositório: rev. ${snap.conflito.revisaoAtual}). Suas alterações não foram sobrescritas.`;

            const acoes = document.createElement('div');
            acoes.className = 'studio__banner-acoes';

            const btnRecarregar = document.createElement('button');
            btnRecarregar.type = 'button';
            btnRecarregar.className = 'studio__btn-escuta';
            btnRecarregar.dataset.studioAcao = 'recarregar-conflito';
            btnRecarregar.textContent = 'Recarregar revisão mais recente';
            btnRecarregar.addEventListener('click', () => {
                void salvamento.recarregarDoRepositorio();
            }, { signal });

            const btnCopia = document.createElement('button');
            btnCopia.type = 'button';
            btnCopia.className = 'studio__btn-escuta studio__btn-escuta--primario';
            btnCopia.dataset.studioAcao = 'salvar-copia';
            btnCopia.textContent = 'Salvar como nova cópia';
            btnCopia.addEventListener('click', () => {
                void salvamento.salvarComoCopia();
            }, { signal });

            acoes.append(btnRecarregar, btnCopia);
            bannerSalvamento.append(texto, acoes);
            return;
        }

        // 3. Erro de salvamento ou quota esgotada (com exportação de emergência)
        if (snap.erro) {
            bannerSalvamento.hidden = false;
            bannerSalvamento.classList.add('studio__banner-salvamento--erro');
            bannerSalvamento.setAttribute('role', 'alert');

            const texto = document.createElement('p');
            texto.className = 'studio__banner-texto';
            texto.textContent = snap.erro.quotaEsgotada
                ? 'Espaço de armazenamento esgotado. Nenhum dado foi descartado e a revisão anterior foi preservada. Exporte uma cópia de emergência antes de liberar espaço.'
                : `Falha ao salvar (${snap.erro.codigo}): ${snap.erro.mensagem}`;

            const acoes = document.createElement('div');
            acoes.className = 'studio__banner-acoes';

            const btnEmergencia = document.createElement('button');
            btnEmergencia.type = 'button';
            btnEmergencia.className = 'studio__btn-escuta studio__btn-escuta--primario';
            btnEmergencia.dataset.studioAcao = 'exportar-emergencia';
            btnEmergencia.textContent = 'Exportar cópia de emergência';
            btnEmergencia.addEventListener('click', () => {
                baixarExportacaoEmergencia(salvamento.gerarExportacaoEmergencia());
            }, { signal });

            acoes.append(btnEmergencia);
            bannerSalvamento.append(texto, acoes);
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

/** Indica se a superfície do Studio está montada no momento. */
export function estaStudioMontado() {
    return montagemAtual !== null;
}

/** Devolve o controlador de escuta privada da montagem atual do Studio, se aberto. */
export function obterEscutaStudio() {
    return montagemAtual ? montagemAtual.escuta : null;
}

/** Devolve o controlador de salvamento da montagem atual do Studio, se aberto. */
export function obterSalvamentoStudio() {
    return montagemAtual ? montagemAtual.salvamento : null;
}

/** Devolve o repositório transacional da montagem atual do Studio, se aberto. */
export function obterRepositorioStudio() {
    return montagemAtual ? montagemAtual.repositorio : null;
}

/**
 * Registra uma edição no documento ativo do Studio, atualizando estado de salvamento e autosave.
 * @param {import('./projeto.mjs').ProjetoStudioV1} novoProjeto
 * @param {{ autosave?: boolean }} [opcoes={}]
 * @returns {boolean}
 */
export function registrarAlteracaoDocumentoStudio(novoProjeto, opcoes = {}) {
    if (!montagemAtual) return false;
    return montagemAtual.salvamento.registrarAlteracao(novoProjeto, opcoes);
}

/**
 * Carrega um documento em modo protegido no Studio (preservando os bytes originais intactos).
 * @param {Uint8Array | ArrayBuffer | string | unknown} entrada
 * @param {{
 *   nomeArquivo?: string | null,
 *   registro?: import('./projeto.mjs').RegistroMigracoes,
 *   versaoAlvo?: number,
 *   salvoInicialmente?: boolean,
 * }} [opcoes={}]
 * @returns {import('./projeto.mjs').ResultadoLeituraProtegida}
 */
export function carregarDocumentoNoStudio(entrada, opcoes = {}) {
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

/** Devolve o resultado da leitura protegida do documento atual no Studio, se houver. */
export function obterDocumentoStudio() {
    return montagemAtual ? montagemAtual.documentoAtual : null;
}

/** Devolve o diagnóstico de abertura parcial / prontidão de render do documento atual, se houver. */
export function obterDiagnosticoStudio() {
    return montagemAtual ? montagemAtual.diagnosticoAtual : null;
}

/**
 * Abre um projeto persistido do repositório no Studio com diagnóstico de mídia ausente
 * e lista de revisões anteriores disponíveis para recuperação.
 * @param {string} projectId
 * @param {{ revisao?: number }} [opcoes={}]
 * @returns {Promise<import('./recuperacao.js').ResultadoAberturaComDiagnostico | null>}
 */
export async function abrirProjetoDoRepositorioNoStudio(projectId, opcoes = {}) {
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
 * Cancela/fecha a inspeção do documento atual sem alterar os bytes originais.
 * @returns {boolean}
 */
export function cancelarDocumentoStudio() {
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
 * Devolve uma cópia intacta dos bytes originais do documento atualmente aberto no Studio.
 * @returns {Uint8Array | null}
 */
export function exportarOriginalDocumentoStudio() {
    if (!montagemAtual || !montagemAtual.documentoAtual) return null;
    return exportarBytesProtegidos(montagemAtual.documentoAtual);
}

/**
 * Registra uma função de limpeza a ser executada quando o Studio desmontar (usado por módulos como escuta privada).
 * Se o Studio não estiver montado, retorna no-op.
 * @param {() => void} fn
 * @returns {() => void}
 */
export function registrarDescartavelStudio(fn) {
    if (!montagemAtual || typeof fn !== 'function') return () => {};
    const conjunto = montagemAtual.descartaveis;
    conjunto.add(fn);
    return () => {
        conjunto.delete(fn);
    };
}

/**
 * Abre e monta a superfície do Studio preservando o estado da biblioteca.
 * Idempotente: se já estiver aberto, apenas mantém o foco no Studio sem duplicar listeners.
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
        bannerEscuta,
        estadoInicial,
        painelDocumento,
        slotTimeline,
        corpo,
        inputArquivo,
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

    const registroMidias = opcoes.registroMidias ?? criarRegistroMidias();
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

    // Transporte da prévia: um por montagem, sobre a escuta privada e o PCM do registro de mídias.
    const taxaAtual = () => salvamento.obterProjetoAtual()?.sampleRate ?? 48000;
    // Solo é monitoração: fica fora do documento e entra no plano da escuta via `obterSolo`.
    const solo = new Set();
    const transporte = criarTransporte({
        escuta,
        obterSolo: () => [...solo],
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

    // Render (ST11): diálogo dentro do host; usa o projeto vivo e a seleção da régua.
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
        aoMensagem: (texto, erro) => montagemAtual?.timeline?.mostrarMensagem(texto, erro),
    });

    // Edição: cada comando confirmado vira uma alteração do documento (autosave da ST04b).
    // Editar durante a prévia a pausa; ela recompila o plano ao tocar de novo.
    const sessao = criarSessaoEdicao({
        obterDocumento: () => salvamento.obterProjetoAtual(),
        registrar: (documento) => {
            const ok = registrarAlteracaoDocumentoStudio(documento, { autosave: true });
            if (ok) reproducao.aoEdicao();
            return ok;
        },
    });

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

    // Espaço alterna tocar/pausar. Listener no host (não no document); botões, campos e resumos
    // mantêm o próprio uso da tecla, exceto os clipes da timeline.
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

    // Desfazer/refazer: listener no host do Studio (não no document); campos de texto mantêm o desfazer nativo.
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
    botaoVoltar.focus({ preventScroll: true });
    return true;
}

/**
 * Fecha e desmonta a superfície do Studio, removendo listeners e restaurando o foco de origem.
 * Quando há alterações não salvas e `forcar` não é `true`, exibe a confirmação de saída e retorna `false`.
 * Idempotente: chamar com o Studio já fechado não tem efeito.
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
            // Callback de fechamento não deve quebrar a restauração da biblioteca.
        }
    }

    return true;
}
