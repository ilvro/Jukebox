// @ts-check
// Adaptador somente leitura da biblioteca do player para importação no Studio (ST03a).
// NUNCA chama ensureSongAudio, não inicia reprodução, não cria blob: URLs e não muta song-state.

import { getOrderedSongStates, getSongState } from '../song-state.mjs';
import {
    CODIGOS_ERRO_MIDIA,
    ErroMidiaStudio,
    LIMITE_BYTES_LEITURA_HASH_PADRAO,
    normalizarMimeAudio,
} from './midias.js';

/** Cor padrão de região compatível com `mixing/selection-regions.js`. */
const COR_REGIAO_PADRAO = '#4a9eff';

/** Tipos de evento de marcador compatíveis com `mixing/marcadores.mjs`. */
const TIPOS_EVENTO_MARCADOR = new Set(['fadeOut', 'stop', 'jump', 'smoothJump']);
const TIPOS_EVENTO_SALTO = new Set(['jump', 'smoothJump']);

/** Códigos de erro específicos do adaptador de biblioteca do Studio. */
export const CODIGOS_ERRO_BIBLIOTECA = Object.freeze({
    FAIXA_NAO_ENCONTRADA: /** @type {const} */ ('FAIXA_NAO_ENCONTRADA'),
    ORIGEM_INDISPONIVEL: /** @type {const} */ ('ORIGEM_INDISPONIVEL'),
    APENAS_BLOB_URL: /** @type {const} */ ('APENAS_BLOB_URL'),
    PERMISSAO_HANDLE_NEGADA: /** @type {const} */ ('PERMISSAO_HANDLE_NEGADA'),
    FETCH_INDISPONIVEL: /** @type {const} */ ('FETCH_INDISPONIVEL'),
    FETCH_FALHOU: /** @type {const} */ ('FETCH_FALHOU'),
    ABORTADO: /** @type {const} */ ('ABORTADO'),
});

/** @typedef {'FAIXA_NAO_ENCONTRADA' | 'ORIGEM_INDISPONIVEL' | 'APENAS_BLOB_URL' | 'PERMISSAO_HANDLE_NEGADA' | 'FETCH_INDISPONIVEL' | 'FETCH_FALHOU' | 'ABORTADO'} CodigoErroBiblioteca */
/** @typedef {'file-blob' | 'file-handle' | 'static-url' | 'indisponivel'} TipoOrigemBiblioteca */

/**
 * Região selecionada compatível copiada da biblioteca (sem referência viva).
 * @typedef {Object} RegiaoBibliotecaCopia
 * @property {string} id
 * @property {number} start
 * @property {number} end
 * @property {boolean} active
 * @property {string} color
 * @property {boolean} playAndFadeOut
 * @property {boolean} playAndStop
 * @property {string[]} effects
 * @property {Record<string, unknown>} effectSettings
 */

/**
 * Evento de marcador compatível copiado da biblioteca.
 * @typedef {Object} EventoMarcadorBibliotecaCopia
 * @property {'fadeOut' | 'stop' | 'jump' | 'smoothJump'} type
 * @property {boolean} enabled
 * @property {boolean} once
 * @property {number} [targetTime]
 */

/**
 * Marcador compatível copiado da biblioteca (sem referência viva).
 * @typedef {Object} MarcadorBibliotecaCopia
 * @property {number} time
 * @property {string | null} text
 * @property {string | null} color
 * @property {EventoMarcadorBibliotecaCopia | null} event
 */

/**
 * Pendência explícita de efeito ativo na faixa ou região da biblioteca.
 * Nunca é marcada como já aplicada ao áudio importado.
 * @typedef {Object} PendenciaEfeitoBiblioteca
 * @property {string} id
 * @property {'faixa' | 'regiao'} escopo
 * @property {string | null} regiaoId
 * @property {false} aplicado
 * @property {'pendente'} status
 * @property {unknown} configuracao
 * @property {string} motivo
 */

/**
 * Snapshot somente leitura de uma faixa da biblioteca (cópia independente de metadados).
 * @typedef {Object} SnapshotFaixaBiblioteca
 * @property {string} songIdOrigem
 * @property {string} titulo
 * @property {string} nomeArquivo
 * @property {string} mimeDeclarado
 * @property {number | null} tamanhoConhecidoBytes
 * @property {TipoOrigemBiblioteca} tipoOrigemDisponivel
 * @property {string[]} generos
 * @property {string[]} tags
 * @property {string | null} pasta
 * @property {number} volume
 * @property {boolean} selectionFadeEnabled
 * @property {boolean} selectionStopEnabled
 * @property {RegiaoBibliotecaCopia[]} regioes
 * @property {MarcadorBibliotecaCopia[]} marcadores
 * @property {PendenciaEfeitoBiblioteca[]} pendenciasEfeitos
 * @property {boolean} temEfeitosPendentes
 */

/**
 * Resultado da resolução de bytes/origem de uma faixa da biblioteca.
 * @typedef {Object} OrigemBytesResolvida
 * @property {'file-blob' | 'file-handle' | 'static-url'} origemTipo
 * @property {Blob | null} blob
 * @property {Uint8Array | null} bytes
 * @property {number | null} tamanhoBytes
 * @property {string} nome
 * @property {string} mimeType
 * @property {string | null} urlOrigem
 */

/**
 * Resultado completo da importação de uma faixa da biblioteca para o Studio.
 * @typedef {Object} ResultadoImportacaoBiblioteca
 * @property {import('./midias.js').EntradaMidia} midia
 * @property {boolean} deduplicada
 * @property {'file-blob' | 'file-handle' | 'static-url'} origemTipo
 * @property {SnapshotFaixaBiblioteca} snapshot
 * @property {RegiaoBibliotecaCopia[]} regioes
 * @property {MarcadorBibliotecaCopia[]} marcadores
 * @property {PendenciaEfeitoBiblioteca[]} pendenciasEfeitos
 */

/**
 * Erro tipado do adaptador de biblioteca do Studio.
 */
export class ErroBibliotecaStudio extends Error {
    /**
     * @param {CodigoErroBiblioteca} codigo
     * @param {string} mensagem
     * @param {unknown} [causa]
     */
    constructor(codigo, mensagem, causa) {
        super(mensagem);
        this.name = codigo === CODIGOS_ERRO_BIBLIOTECA.ABORTADO ? 'AbortError' : 'ErroBibliotecaStudio';
        this.codigo = codigo;
        if (causa !== undefined) {
            this.cause = causa;
        }
    }
}

/**
 * @param {AbortSignal | undefined} signal
 * @param {string} [mensagem]
 */
function verificarAborto(signal, mensagem = 'Importação da biblioteca cancelada.') {
    if (signal?.aborted) {
        throw new ErroBibliotecaStudio(CODIGOS_ERRO_BIBLIOTECA.ABORTADO, mensagem, signal.reason);
    }
}

/**
 * Clona valor serializável de forma defensiva para eliminar referências vivas.
 * @template T
 * @param {T} valor
 * @returns {T}
 */
function clonarSeguro(valor) {
    if (valor === null || valor === undefined || typeof valor !== 'object') {
        return valor;
    }
    try {
        return structuredClone(valor);
    } catch {
        if (Array.isArray(valor)) {
            return /** @type {T} */ (valor.map((item) => clonarSeguro(item)));
        }
        return /** @type {T} */ ({ ...valor });
    }
}

/**
 * Verifica se o valor é um Blob/File legível (`size` numérico e `arrayBuffer` função).
 * @param {unknown} valor
 * @returns {valor is Blob & { name?: string }}
 */
function ehBlobOuFile(valor) {
    return (
        typeof valor === 'object' &&
        valor !== null &&
        typeof (/** @type {any} */ (valor)).arrayBuffer === 'function' &&
        typeof (/** @type {any} */ (valor)).size === 'number' &&
        Number.isFinite((/** @type {any} */ (valor)).size)
    );
}

/**
 * Verifica se o valor é um `FileSystemFileHandle` compatível.
 * @param {unknown} valor
 * @returns {valor is { name?: string, getFile: () => Promise<Blob & { name?: string }>, queryPermission?: (desc?: { mode?: string }) => Promise<string>, requestPermission?: (desc?: { mode?: string }) => Promise<string> }}
 */
function ehFileHandle(valor) {
    return (
        typeof valor === 'object' &&
        valor !== null &&
        typeof (/** @type {any} */ (valor)).getFile === 'function'
    );
}

/**
 * Verifica se uma string é uma URL `blob:`.
 * @param {unknown} valor
 * @returns {boolean}
 */
function ehBlobUrl(valor) {
    return typeof valor === 'string' && /^blob:/i.test(valor.trim());
}

/**
 * Verifica se uma string é uma URL estática/acessível não-`blob:`.
 * @param {unknown} valor
 * @returns {valor is string}
 */
function ehUrlEstaticaValida(valor) {
    if (typeof valor !== 'string') return false;
    const limpa = valor.trim();
    if (!limpa || ehBlobUrl(limpa)) return false;
    return true;
}

/**
 * Extrai nome de arquivo legível a partir de uma URL ou caminho.
 * @param {string | null | undefined} url
 * @returns {string}
 */
function extrairNomeDeUrl(url) {
    if (typeof url !== 'string' || !url.trim()) return '';
    const semQuery = url.trim().split(/[?#]/)[0];
    const segmentos = semQuery.split('/').filter(Boolean);
    const ultimo = segmentos.at(-1) ?? '';
    if (!ultimo) return '';
    try {
        return decodeURIComponent(ultimo);
    } catch {
        return ultimo;
    }
}

/**
 * Extrai a melhor URL estática (não-`blob:`) disponível no estado da faixa.
 * @param {any} estado
 * @returns {string | null}
 */
function obterUrlEstatica(estado) {
    if (ehUrlEstaticaValida(estado?.audioStaticUrl)) return estado.audioStaticUrl.trim();
    if (ehUrlEstaticaValida(estado?.audioSource)) return estado.audioSource.trim();
    const datasetUrl = estado?.element?.dataset?.audioUrl;
    if (ehUrlEstaticaValida(datasetUrl)) return datasetUrl.trim();
    return null;
}

/**
 * Verifica se a faixa só tem uma `blob:` URL efêmera e nenhuma fonte durável.
 * @param {any} estado
 * @returns {boolean}
 */
function possuiApenasBlobUrl(estado) {
    return (
        ehBlobUrl(estado?.audioBlobUrl) ||
        ehBlobUrl(estado?.audioSource) ||
        ehBlobUrl(estado?.element?.dataset?.audioUrl)
    );
}

/**
 * Extrai título legível da faixa sem modificar o DOM nem o estado.
 * @param {any} estado
 * @returns {string}
 */
function extrairTituloFaixa(estado) {
    const inputTitulo = estado?.element?.querySelector?.('.title-input');
    if (typeof inputTitulo?.value === 'string' && inputTitulo.value.trim()) {
        return inputTitulo.value.trim();
    }
    const dataset = estado?.element?.dataset;
    if (typeof dataset?.fileTitle === 'string' && dataset.fileTitle.trim()) {
        return dataset.fileTitle.trim();
    }
    if (typeof dataset?.presetTitle === 'string' && dataset.presetTitle.trim()) {
        try {
            return decodeURIComponent(dataset.presetTitle.trim());
        } catch {
            return dataset.presetTitle.trim();
        }
    }
    if (typeof estado?.audioFile?.name === 'string' && estado.audioFile.name.trim()) {
        return estado.audioFile.name.trim();
    }
    if (typeof estado?.audioSource?.name === 'string' && estado.audioSource.name.trim()) {
        return estado.audioSource.name.trim();
    }
    if (typeof estado?.audioFileHandle?.name === 'string' && estado.audioFileHandle.name.trim()) {
        return estado.audioFileHandle.name.trim();
    }
    const nomeUrl = extrairNomeDeUrl(obterUrlEstatica(estado));
    if (nomeUrl) return nomeUrl;
    return typeof estado?.id === 'string' && estado.id ? estado.id : 'Faixa sem título';
}

/**
 * Extrai o nome real do arquivo de áudio associado à faixa.
 * @param {any} estado
 * @returns {string}
 */
function extrairNomeArquivoFaixa(estado) {
    if (typeof estado?.audioFile?.name === 'string' && estado.audioFile.name.trim()) {
        return estado.audioFile.name.trim();
    }
    if (typeof estado?.audioSource?.name === 'string' && estado.audioSource.name.trim()) {
        return estado.audioSource.name.trim();
    }
    if (typeof estado?.audioFileHandle?.name === 'string' && estado.audioFileHandle.name.trim()) {
        return estado.audioFileHandle.name.trim();
    }
    const nomeUrl = extrairNomeDeUrl(obterUrlEstatica(estado));
    if (nomeUrl) return nomeUrl;
    return extrairTituloFaixa(estado);
}

/**
 * @param {unknown} valor
 * @returns {string[]}
 */
function dividirListaDataset(valor) {
    if (typeof valor !== 'string' || !valor.trim()) return [];
    return valor
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
}

/**
 * Normaliza e copia profundamente regiões compatíveis da faixa, sem mutar `state.region`.
 * @param {unknown} valorRegiao
 * @returns {RegiaoBibliotecaCopia[]}
 */
function copiarRegioesCompativeis(valorRegiao) {
    const lista = Array.isArray(valorRegiao)
        ? valorRegiao
        : (valorRegiao && typeof valorRegiao === 'object' ? [valorRegiao] : []);

    /** @type {RegiaoBibliotecaCopia[]} */
    const resultado = [];
    let indice = 0;

    for (const item of lista) {
        if (!item || typeof item !== 'object') continue;
        const r = /** @type {any} */ (item);
        const start = Number(r.start);
        const end = Number(r.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

        indice += 1;
        const id = typeof r.id === 'string' && r.id.trim() ? r.id : `region-copy-${indice}`;
        const color = typeof r.color === 'string' && /^#[0-9a-f]{6}$/i.test(r.color)
            ? r.color.toLowerCase()
            : COR_REGIAO_PADRAO;
        const effects = [...new Set(
            (Array.isArray(r.effects) ? r.effects : []).filter(
                (/** @type {unknown} */ chave) => typeof chave === 'string' && chave.length > 0
            )
        )];
        const effectSettings =
            r.effectSettings && typeof r.effectSettings === 'object' && !Array.isArray(r.effectSettings)
                ? clonarSeguro(r.effectSettings)
                : {};
        const playAndFadeOut = Boolean(r.playAndFadeOut);
        const playAndStop = Boolean(r.playAndStop) && !playAndFadeOut;

        resultado.push({
            id,
            start,
            end,
            active: Boolean(r.active),
            color,
            playAndFadeOut,
            playAndStop,
            effects,
            effectSettings,
        });
    }

    resultado.sort((a, b) => a.start - b.start);
    return resultado;
}

/**
 * Normaliza e copia marcadores compatíveis da faixa sem depender do elemento `<audio>`.
 * @param {any} estado
 * @returns {MarcadorBibliotecaCopia[]}
 */
function copiarMarcadoresCompativeis(estado) {
    const lista = Array.isArray(estado?.markers) ? estado.markers : [];
    const labels = estado?.markerLabels && typeof estado.markerLabels === 'object' ? estado.markerLabels : {};
    const colors = estado?.markerColors && typeof estado.markerColors === 'object' ? estado.markerColors : {};
    const events = estado?.markerEvents && typeof estado.markerEvents === 'object' ? estado.markerEvents : {};

    /** @type {MarcadorBibliotecaCopia[]} */
    const resultado = [];

    for (const bruto of lista) {
        const tempo = Number(bruto);
        if (!Number.isFinite(tempo) || tempo < 0) continue;

        const chave = tempo.toFixed(3);
        const texto = typeof labels[chave] === 'string' && labels[chave].trim() ? labels[chave] : null;
        const cor = typeof colors[chave] === 'string' && /^#[0-9a-f]{6}$/i.test(colors[chave])
            ? colors[chave].toLowerCase()
            : null;

        /** @type {EventoMarcadorBibliotecaCopia | null} */
        let evento = null;
        const eventoBruto = events[chave];
        if (eventoBruto && typeof eventoBruto === 'object' && TIPOS_EVENTO_MARCADOR.has(eventoBruto.type)) {
            if (TIPOS_EVENTO_SALTO.has(eventoBruto.type)) {
                const targetTime = Number(eventoBruto.targetTime);
                if (Number.isFinite(targetTime)) {
                    evento = {
                        type: eventoBruto.type,
                        enabled: eventoBruto.enabled !== false,
                        once: eventoBruto.once !== false,
                        targetTime,
                    };
                }
            } else {
                evento = {
                    type: eventoBruto.type,
                    enabled: eventoBruto.enabled !== false,
                    once: eventoBruto.once !== false,
                };
            }
        }

        resultado.push({
            time: tempo,
            text: texto,
            color: cor,
            event: evento,
        });
    }

    resultado.sort((a, b) => a.time - b.time);
    return resultado;
}

/**
 * Converte efeitos ativos da faixa e de suas regiões em pendências visíveis e explícitas.
 * Nunca marca nenhum efeito como já aplicado ao áudio importado.
 * @param {any} estado
 * @param {RegiaoBibliotecaCopia[]} regioes
 * @returns {PendenciaEfeitoBiblioteca[]}
 */
function extrairPendenciasEfeitos(estado, regioes) {
    /** @type {PendenciaEfeitoBiblioteca[]} */
    const pendencias = [];

    const efeitosFaixa = [...new Set(
        (Array.isArray(estado?.activeEffects) ? estado.activeEffects : []).filter(
            (/** @type {unknown} */ chave) => typeof chave === 'string' && chave.trim().length > 0
        )
    )];
    const configuracoesFaixa =
        estado?.effectSettings && typeof estado.effectSettings === 'object' && !Array.isArray(estado.effectSettings)
            ? estado.effectSettings
            : {};

    for (const efeitoId of efeitosFaixa) {
        pendencias.push({
            id: efeitoId,
            escopo: 'faixa',
            regiaoId: null,
            aplicado: false,
            status: 'pendente',
            configuracao: configuracoesFaixa[efeitoId] !== undefined
                ? clonarSeguro(configuracoesFaixa[efeitoId])
                : null,
            motivo: 'Efeito ativo na faixa da biblioteca ainda não aplicado ao áudio importado no Studio.',
        });
    }

    for (const regiao of regioes) {
        for (const efeitoId of regiao.effects) {
            pendencias.push({
                id: efeitoId,
                escopo: 'regiao',
                regiaoId: regiao.id,
                aplicado: false,
                status: 'pendente',
                configuracao: regiao.effectSettings[efeitoId] !== undefined
                    ? clonarSeguro(regiao.effectSettings[efeitoId])
                    : null,
                motivo: `Efeito ativo na região ${regiao.id} da biblioteca ainda não aplicado ao áudio importado no Studio.`,
            });
        }
    }

    return pendencias;
}

/**
 * Determina o tipo de origem disponível na faixa sem ler bytes nem tocar áudio.
 * @param {any} estado
 * @returns {TipoOrigemBiblioteca}
 */
function detectarTipoOrigem(estado) {
    if (ehBlobOuFile(estado?.audioFile) || ehBlobOuFile(estado?.audioSource)) {
        return 'file-blob';
    }
    if (ehFileHandle(estado?.audioFileHandle)) {
        return 'file-handle';
    }
    if (obterUrlEstatica(estado)) {
        return 'static-url';
    }
    return 'indisponivel';
}

/**
 * Resolve o estado bruto de uma faixa a partir de um `songId` ou do próprio objeto de estado.
 * @param {string | Record<string, any>} songIdOuEstado
 * @param {{ obterEstado?: (songId: string) => any }} [opcoes={}]
 * @returns {any}
 */
function resolverEstadoFaixa(songIdOuEstado, opcoes = {}) {
    if (typeof songIdOuEstado === 'string') {
        const obterEstado = typeof opcoes.obterEstado === 'function' ? opcoes.obterEstado : getSongState;
        const estado = obterEstado(songIdOuEstado);
        if (!estado) {
            throw new ErroBibliotecaStudio(
                CODIGOS_ERRO_BIBLIOTECA.FAIXA_NAO_ENCONTRADA,
                `Faixa "${songIdOuEstado}" não encontrada na biblioteca.`
            );
        }
        return estado;
    }

    if (songIdOuEstado && typeof songIdOuEstado === 'object') {
        return songIdOuEstado;
    }

    throw new ErroBibliotecaStudio(
        CODIGOS_ERRO_BIBLIOTECA.FAIXA_NAO_ENCONTRADA,
        'Identificador ou estado de faixa inválido.'
    );
}

/**
 * Captura um snapshot somente leitura e independente dos metadados de uma faixa da biblioteca.
 * Não chama `ensureSongAudio`, não cria `<audio>` e não modifica o player.
 * @param {string | Record<string, any>} songIdOuEstado
 * @param {{ obterEstado?: (songId: string) => any }} [opcoes={}]
 * @returns {SnapshotFaixaBiblioteca}
 */
export function capturarSnapshotFaixaBiblioteca(songIdOuEstado, opcoes = {}) {
    const estado = resolverEstadoFaixa(songIdOuEstado, opcoes);
    const nomeArquivo = extrairNomeArquivoFaixa(estado);
    const titulo = extrairTituloFaixa(estado);
    const blobDireto = ehBlobOuFile(estado.audioFile)
        ? estado.audioFile
        : (ehBlobOuFile(estado.audioSource) ? estado.audioSource : null);

    const mimeDeclarado = normalizarMimeAudio({
        mimeDeclarado: blobDireto?.type ?? '',
        nome: nomeArquivo,
        bytes: null,
    });

    const regioes = copiarRegioesCompativeis(estado.region);
    const marcadores = copiarMarcadoresCompativeis(estado);
    const pendenciasEfeitos = extrairPendenciasEfeitos(estado, regioes);
    const dataset = estado.element?.dataset ?? {};

    return {
        songIdOrigem: typeof estado.id === 'string' ? estado.id : '',
        titulo,
        nomeArquivo,
        mimeDeclarado,
        tamanhoConhecidoBytes: blobDireto ? blobDireto.size : null,
        tipoOrigemDisponivel: detectarTipoOrigem(estado),
        generos: dividirListaDataset(dataset.genres),
        tags: dividirListaDataset(dataset.tags),
        pasta: typeof dataset.folder === 'string' && dataset.folder.trim() ? dataset.folder.trim() : null,
        volume: typeof estado.volume === 'number' && Number.isFinite(estado.volume) ? estado.volume : 1,
        selectionFadeEnabled: Boolean(estado.selectionFadeEnabled),
        selectionStopEnabled: Boolean(estado.selectionStopEnabled),
        regioes,
        marcadores,
        pendenciasEfeitos,
        temEfeitosPendentes: pendenciasEfeitos.length > 0,
    };
}

/**
 * Lista snapshots somente leitura de todas as faixas atualmente registradas na biblioteca,
 * preservando a ordem da biblioteca e sem materializar nenhum `<audio>` ou `blob:` URL.
 * @param {{ obterEstados?: () => any[] }} [opcoes={}]
 * @returns {SnapshotFaixaBiblioteca[]}
 */
export function listarFaixasBiblioteca(opcoes = {}) {
    const obterEstados = typeof opcoes.obterEstados === 'function'
        ? opcoes.obterEstados
        : getOrderedSongStates;
    const estados = obterEstados();
    if (!Array.isArray(estados)) return [];
    return estados.map((estado) => capturarSnapshotFaixaBiblioteca(estado));
}

/**
 * Verifica se um erro lançado pelo navegador indica permissão negada de handle.
 * @param {unknown} erro
 * @returns {boolean}
 */
function ehErroPermissaoHandle(erro) {
    if (!erro || typeof erro !== 'object') return false;
    const nome = /** @type {any} */ (erro).name;
    return nome === 'NotAllowedError' || nome === 'SecurityError';
}

/**
 * Verifica se um erro lançado pelo navegador/fetch indica cancelamento por `AbortSignal`.
 * @param {unknown} erro
 * @param {AbortSignal | undefined} signal
 * @returns {boolean}
 */
function ehErroAborto(erro, signal) {
    if (signal?.aborted) return true;
    if (!erro || typeof erro !== 'object') return false;
    const e = /** @type {any} */ (erro);
    return e.name === 'AbortError' || e.codigo === CODIGOS_ERRO_BIBLIOTECA.ABORTADO || e.codigo === CODIGOS_ERRO_MIDIA.ABORTADO;
}

/**
 * Resolve os bytes/Blob de uma faixa da biblioteca na ordem segura:
 * 1. `File`/`Blob` direto (`audioFile` ou `audioSource`);
 * 2. `FileSystemFileHandle` (`audioFileHandle`), verificando/solicitando permissão de leitura;
 * 3. URL estática acessível (`audioStaticUrl`, `audioSource` não-`blob:` ou `dataset.audioUrl` não-`blob:`) via `fetch` com `AbortSignal`.
 * Nunca usa `blob:` URL como fonte/identidade persistente.
 *
 * @param {string | Record<string, any>} songIdOuEstado
 * @param {{
 *   signal?: AbortSignal,
 *   fetchImpl?: typeof fetch,
 *   limiteBytesLeituraHash?: number,
 *   solicitarPermissao?: boolean,
 *   obterEstado?: (songId: string) => any,
 * }} [opcoes={}]
 * @returns {Promise<OrigemBytesResolvida>}
 */
export async function resolverBytesFaixaBiblioteca(songIdOuEstado, opcoes = {}) {
    const {
        signal,
        fetchImpl = globalThis.fetch,
        limiteBytesLeituraHash = LIMITE_BYTES_LEITURA_HASH_PADRAO,
        solicitarPermissao = true,
        obterEstado,
    } = opcoes;

    verificarAborto(signal);
    const estado = resolverEstadoFaixa(songIdOuEstado, { obterEstado });
    const nomePadrao = extrairNomeArquivoFaixa(estado);

    // 1. File / Blob direto
    const blobDireto = ehBlobOuFile(estado.audioFile)
        ? estado.audioFile
        : (ehBlobOuFile(estado.audioSource) ? estado.audioSource : null);

    if (blobDireto) {
        const nome = typeof blobDireto.name === 'string' && blobDireto.name.trim()
            ? blobDireto.name.trim()
            : nomePadrao;
        return {
            origemTipo: 'file-blob',
            blob: blobDireto,
            bytes: null,
            tamanhoBytes: blobDireto.size,
            nome,
            mimeType: blobDireto.type || '',
            urlOrigem: null,
        };
    }

    // 2. FileSystemFileHandle (com verificação/solicitação explícita de permissão de leitura)
    if (ehFileHandle(estado.audioFileHandle)) {
        const handle = estado.audioFileHandle;
        verificarAborto(signal);

        try {
            let permissao = 'granted';
            if (typeof handle.queryPermission === 'function') {
                permissao = await handle.queryPermission({ mode: 'read' });
                verificarAborto(signal);
            }
            if (permissao !== 'granted') {
                if (solicitarPermissao && typeof handle.requestPermission === 'function') {
                    permissao = await handle.requestPermission({ mode: 'read' });
                    verificarAborto(signal);
                }
            }
            if (permissao !== 'granted') {
                throw new ErroBibliotecaStudio(
                    CODIGOS_ERRO_BIBLIOTECA.PERMISSAO_HANDLE_NEGADA,
                    `Permissão de leitura negada para o arquivo "${handle.name || nomePadrao}".`
                );
            }

            const arquivo = await handle.getFile();
            verificarAborto(signal);

            const nome = typeof arquivo?.name === 'string' && arquivo.name.trim()
                ? arquivo.name.trim()
                : (typeof handle.name === 'string' && handle.name.trim() ? handle.name.trim() : nomePadrao);

            return {
                origemTipo: 'file-handle',
                blob: arquivo,
                bytes: null,
                tamanhoBytes: typeof arquivo?.size === 'number' ? arquivo.size : null,
                nome,
                mimeType: arquivo?.type || '',
                urlOrigem: null,
            };
        } catch (erro) {
            if (erro instanceof ErroBibliotecaStudio) throw erro;
            if (ehErroAborto(erro, signal)) {
                throw new ErroBibliotecaStudio(
                    CODIGOS_ERRO_BIBLIOTECA.ABORTADO,
                    'Leitura do arquivo da biblioteca cancelada.',
                    erro
                );
            }
            if (ehErroPermissaoHandle(erro)) {
                throw new ErroBibliotecaStudio(
                    CODIGOS_ERRO_BIBLIOTECA.PERMISSAO_HANDLE_NEGADA,
                    `Permissão de leitura negada ao acessar "${handle.name || nomePadrao}".`,
                    erro
                );
            }
            throw erro;
        }
    }

    // 3. URL estática acessível (nunca blob:)
    const urlEstatica = obterUrlEstatica(estado);
    if (urlEstatica) {
        if (typeof fetchImpl !== 'function') {
            throw new ErroBibliotecaStudio(
                CODIGOS_ERRO_BIBLIOTECA.FETCH_INDISPONIVEL,
                'Função fetch indisponível para carregar a URL estática da faixa.'
            );
        }

        verificarAborto(signal);

        /** @type {Response} */
        let resposta;
        try {
            resposta = await fetchImpl(urlEstatica, { signal });
        } catch (erro) {
            if (ehErroAborto(erro, signal)) {
                throw new ErroBibliotecaStudio(
                    CODIGOS_ERRO_BIBLIOTECA.ABORTADO,
                    `Download da faixa "${nomePadrao}" cancelado.`,
                    erro
                );
            }
            throw new ErroBibliotecaStudio(
                CODIGOS_ERRO_BIBLIOTECA.FETCH_FALHOU,
                `Falha ao buscar o áudio estático em "${urlEstatica}".`,
                erro
            );
        }

        verificarAborto(signal);

        if (!resposta || !resposta.ok) {
            throw new ErroBibliotecaStudio(
                CODIGOS_ERRO_BIBLIOTECA.FETCH_FALHOU,
                `Não foi possível carregar o áudio estático "${urlEstatica}" (HTTP ${resposta?.status ?? 'desconhecido'}).`
            );
        }

        const contentType = resposta.headers?.get?.('content-type') || '';
        const contentLengthHeader = resposta.headers?.get?.('content-length');
        const contentLength = contentLengthHeader !== null && contentLengthHeader !== undefined && contentLengthHeader !== ''
            ? Number(contentLengthHeader)
            : NaN;

        const nome = extrairNomeDeUrl(urlEstatica) || nomePadrao;

        // Guarda de tamanho ANTES de ler o corpo inteiro da resposta HTTP para a memória
        if (Number.isFinite(contentLength) && contentLength > limiteBytesLeituraHash) {
            try {
                await resposta.body?.cancel?.();
            } catch {
                // Ignora erro ao cancelar corpo já fechado
            }
            return {
                origemTipo: 'static-url',
                blob: null,
                bytes: null,
                tamanhoBytes: contentLength,
                nome,
                mimeType: contentType,
                urlOrigem: urlEstatica,
            };
        }

        /** @type {ArrayBuffer} */
        let buffer;
        try {
            buffer = await resposta.arrayBuffer();
        } catch (erro) {
            if (ehErroAborto(erro, signal)) {
                throw new ErroBibliotecaStudio(
                    CODIGOS_ERRO_BIBLIOTECA.ABORTADO,
                    `Leitura da resposta de "${nome}" cancelada.`,
                    erro
                );
            }
            throw new ErroBibliotecaStudio(
                CODIGOS_ERRO_BIBLIOTECA.FETCH_FALHOU,
                `Falha ao ler os bytes do áudio estático "${urlEstatica}".`,
                erro
            );
        }

        verificarAborto(signal);

        return {
            origemTipo: 'static-url',
            blob: null,
            bytes: new Uint8Array(buffer.slice(0)),
            tamanhoBytes: buffer.byteLength,
            nome,
            mimeType: contentType,
            urlOrigem: urlEstatica,
        };
    }

    // Rejeita explicitamente dependência de blob: URL efêmera
    if (possuiApenasBlobUrl(estado)) {
        throw new ErroBibliotecaStudio(
            CODIGOS_ERRO_BIBLIOTECA.APENAS_BLOB_URL,
            `A faixa "${nomePadrao}" possui apenas uma URL efêmera (blob:) sem File, Blob, handle ou URL estática acessível.`
        );
    }

    throw new ErroBibliotecaStudio(
        CODIGOS_ERRO_BIBLIOTECA.ORIGEM_INDISPONIVEL,
        `A faixa "${nomePadrao}" não possui fonte de áudio legível disponível para importação.`
    );
}

/**
 * Importa uma faixa da biblioteca para o registro de mídias do Studio:
 * - Somente leitura sobre a biblioteca (não chama `ensureSongAudio`, não toca áudio, não altera estado).
 * - Resolve bytes na ordem segura (`File`/`Blob`, `FileSystemFileHandle`, URL estática).
 * - Registra cópia independente deduplicada por SHA-256 (ou marca como pendente acima do limite).
 * - Preserva nome real, MIME real, regiões/marcadores copiados e efeitos ativos como `pendenciasEfeitos`.
 *
 * @param {string | Record<string, any>} songIdOuEstado
 * @param {{
 *   registroMidias: ReturnType<typeof import('./midias.js').criarRegistroMidias>,
 *   signal?: AbortSignal,
 *   fetchImpl?: typeof fetch,
 *   limiteBytesLeituraHash?: number,
 *   solicitarPermissao?: boolean,
 *   obterEstado?: (songId: string) => any,
 * }} opcoes
 * @returns {Promise<ResultadoImportacaoBiblioteca>}
 */
export async function importarFaixaDaBiblioteca(songIdOuEstado, opcoes) {
    const {
        registroMidias,
        signal,
        fetchImpl,
        limiteBytesLeituraHash,
        solicitarPermissao = true,
        obterEstado,
    } = opcoes;

    if (!registroMidias || typeof registroMidias.registrarMidia !== 'function') {
        throw new ErroMidiaStudio(
            CODIGOS_ERRO_MIDIA.ENTRADA_INVALIDA,
            'Um registroMidias válido é obrigatório para importar da biblioteca.'
        );
    }

    verificarAborto(signal);

    // Captura cópia dos metadados antes de qualquer operação assíncrona
    const snapshot = capturarSnapshotFaixaBiblioteca(songIdOuEstado, { obterEstado });
    const limiteEfetivo = limiteBytesLeituraHash ?? registroMidias.obterLimiteBytesLeituraHash();

    const resolvida = await resolverBytesFaixaBiblioteca(songIdOuEstado, {
        signal,
        fetchImpl,
        limiteBytesLeituraHash: limiteEfetivo,
        solicitarPermissao,
        obterEstado,
    });

    verificarAborto(signal);

    const resultadoRegistro = await registroMidias.registrarMidia(
        {
            nome: resolvida.nome || snapshot.nomeArquivo,
            mimeType: resolvida.mimeType || snapshot.mimeDeclarado,
            blob: resolvida.blob,
            bytes: resolvida.bytes,
            tamanhoBytes: resolvida.tamanhoBytes,
            origem: {
                tipo: resolvida.origemTipo,
                songIdOrigem: snapshot.songIdOrigem,
                tituloBiblioteca: snapshot.titulo,
                urlOrigem: resolvida.urlOrigem,
            },
        },
        {
            signal,
            limiteBytesLeituraHash: limiteEfetivo,
        }
    );

    verificarAborto(signal);

    return {
        midia: resultadoRegistro.entrada,
        deduplicada: resultadoRegistro.deduplicada,
        origemTipo: resolvida.origemTipo,
        snapshot,
        regioes: clonarSeguro(snapshot.regioes),
        marcadores: clonarSeguro(snapshot.marcadores),
        pendenciasEfeitos: clonarSeguro(snapshot.pendenciasEfeitos),
    };
}
