// @ts-check
// Adaptador somente leitura da biblioteca do player para importação no Studio (ST03a).
// Nunca chama ensureSongAudio, não toca áudio, não cria blob: URLs e não muta song-state.

import { getOrderedSongStates, getSongState } from '../song-state.mjs';
import {
    CODIGOS_ERRO_MIDIA,
    ErroMidiaStudio,
    LIMITE_BYTES_LEITURA_HASH_PADRAO,
    normalizarMimeAudio,
} from './midias.js';

/** Compatível com `mixing/selection-regions.js`. */
const COR_REGIAO_PADRAO = '#4a9eff';

/** Compatíveis com `mixing/marcadores.mjs`. */
const TIPOS_EVENTO_MARCADOR = new Set(['fadeOut', 'stop', 'jump', 'smoothJump']);
const TIPOS_EVENTO_SALTO = new Set(['jump', 'smoothJump']);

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
 * Região compatível copiada da biblioteca (sem referência viva).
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
 * Efeito ativo na faixa ou região da biblioteca; nunca é marcado como já aplicado ao áudio importado.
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
 * Snapshot somente leitura de uma faixa (cópia independente de metadados).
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
 * Bytes/origem resolvidos de uma faixa da biblioteca.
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
 * Resultado da importação de uma faixa da biblioteca para o Studio.
 * @typedef {Object} ResultadoImportacaoBiblioteca
 * @property {import('./midias.js').EntradaMidia} midia
 * @property {boolean} deduplicada
 * @property {'file-blob' | 'file-handle' | 'static-url'} origemTipo
 * @property {SnapshotFaixaBiblioteca} snapshot
 * @property {RegiaoBibliotecaCopia[]} regioes
 * @property {MarcadorBibliotecaCopia[]} marcadores
 * @property {PendenciaEfeitoBiblioteca[]} pendenciasEfeitos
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
 * Clone defensivo para eliminar referências vivas.
 * @template T
 * @param {T} valor
 * @returns {T}
 */
function clonarSeguro(valor) {
    if (valor === null || valor === undefined || typeof valor !== 'object') return valor;
    try {
        return structuredClone(valor);
    } catch {
        return /** @type {T} */ (Array.isArray(valor) ? valor.map((item) => clonarSeguro(item)) : { ...valor });
    }
}

/**
 * @param {unknown} valor
 * @returns {string}
 */
function textoAparado(valor) {
    return typeof valor === 'string' ? valor.trim() : '';
}

/**
 * @param {unknown} valor
 * @returns {boolean}
 */
function ehCorHex(valor) {
    return typeof valor === 'string' && /^#[0-9a-f]{6}$/i.test(valor);
}

/**
 * `File`/`Blob` legível (`size` numérico e `arrayBuffer` função).
 * @param {unknown} valor
 * @returns {valor is Blob & { name?: string }}
 */
function ehBlobOuFile(valor) {
    const v = /** @type {any} */ (valor);
    return typeof v === 'object' && v !== null && typeof v.arrayBuffer === 'function' && Number.isFinite(v.size);
}

/**
 * @typedef {{ name?: string, getFile: () => Promise<Blob & { name?: string }>, queryPermission?: (desc?: { mode?: string }) => Promise<string>, requestPermission?: (desc?: { mode?: string }) => Promise<string> }} FileHandleLeitura
 */

/**
 * @param {unknown} valor
 * @returns {valor is FileHandleLeitura}
 */
function ehFileHandle(valor) {
    return typeof valor === 'object' && valor !== null && typeof (/** @type {any} */ (valor)).getFile === 'function';
}

/**
 * @param {unknown} valor
 * @returns {boolean}
 */
function ehBlobUrl(valor) {
    return typeof valor === 'string' && /^blob:/i.test(valor.trim());
}

/**
 * URL estática utilizável: string não vazia e não `blob:`.
 * @param {unknown} valor
 * @returns {valor is string}
 */
function ehUrlEstaticaValida(valor) {
    return typeof valor === 'string' && valor.trim() !== '' && !ehBlobUrl(valor);
}

/**
 * @param {string | null | undefined} url
 * @returns {string}
 */
function extrairNomeDeUrl(url) {
    const ultimo = textoAparado(url).split(/[?#]/)[0].split('/').filter(Boolean).at(-1) ?? '';
    try {
        return decodeURIComponent(ultimo);
    } catch {
        return ultimo;
    }
}

/**
 * Melhor URL estática (não-`blob:`) do estado da faixa.
 * @param {any} estado
 * @returns {string | null}
 */
function obterUrlEstatica(estado) {
    const candidata = [estado?.audioStaticUrl, estado?.audioSource, estado?.element?.dataset?.audioUrl]
        .find(ehUrlEstaticaValida);
    return candidata ? candidata.trim() : null;
}

/**
 * A faixa só tem uma `blob:` URL efêmera, sem fonte durável.
 * @param {any} estado
 * @returns {boolean}
 */
function possuiApenasBlobUrl(estado) {
    return [estado?.audioBlobUrl, estado?.audioSource, estado?.element?.dataset?.audioUrl].some(ehBlobUrl);
}

/**
 * `File`/`Blob` direto da faixa (`audioFile` ou `audioSource`).
 * @param {any} estado
 * @returns {(Blob & { name?: string }) | null}
 */
function obterBlobDireto(estado) {
    return [estado?.audioFile, estado?.audioSource].find(ehBlobOuFile) ?? null;
}

/**
 * Nome do arquivo da fonte de áudio (File/Blob, handle ou URL estática), sem fallback para título.
 * @param {any} estado
 * @returns {string}
 */
function nomeDaFonte(estado) {
    return (
        textoAparado(estado?.audioFile?.name) ||
        textoAparado(estado?.audioSource?.name) ||
        textoAparado(estado?.audioFileHandle?.name) ||
        extrairNomeDeUrl(obterUrlEstatica(estado))
    );
}

/**
 * Título legível da faixa, sem modificar o DOM nem o estado.
 * @param {any} estado
 * @returns {string}
 */
function extrairTituloFaixa(estado) {
    const dataset = estado?.element?.dataset;
    const tituloPreset = textoAparado(dataset?.presetTitle);
    let presetDecodificado = tituloPreset;
    try {
        presetDecodificado = decodeURIComponent(tituloPreset);
    } catch {
        // mantém o texto como veio
    }
    return (
        textoAparado(estado?.element?.querySelector?.('.title-input')?.value) ||
        textoAparado(dataset?.fileTitle) ||
        presetDecodificado ||
        nomeDaFonte(estado) ||
        (typeof estado?.id === 'string' && estado.id ? estado.id : 'Faixa sem título')
    );
}

/**
 * @param {any} estado
 * @returns {string}
 */
function extrairNomeArquivoFaixa(estado) {
    return nomeDaFonte(estado) || extrairTituloFaixa(estado);
}

/**
 * @param {unknown} valor
 * @returns {string[]}
 */
function dividirListaDataset(valor) {
    return typeof valor === 'string' ? valor.split(',').map((item) => item.trim()).filter(Boolean) : [];
}

/**
 * Chaves de efeito únicas e não vazias.
 * @param {unknown} lista
 * @param {boolean} aparar
 * @returns {string[]}
 */
function chavesUnicas(lista, aparar) {
    return [...new Set(
        (Array.isArray(lista) ? lista : []).filter(
            (/** @type {unknown} */ chave) => typeof chave === 'string' && (aparar ? chave.trim() : chave).length > 0
        )
    )];
}

/**
 * Copia as regiões compatíveis da faixa, ordenadas por início, sem mutar `state.region`.
 * @param {unknown} valorRegiao
 * @returns {RegiaoBibliotecaCopia[]}
 */
function copiarRegioesCompativeis(valorRegiao) {
    const lista = Array.isArray(valorRegiao)
        ? valorRegiao
        : (valorRegiao && typeof valorRegiao === 'object' ? [valorRegiao] : []);

    /** @type {RegiaoBibliotecaCopia[]} */
    const resultado = [];

    for (const item of lista) {
        if (!item || typeof item !== 'object') continue;
        const r = /** @type {any} */ (item);
        const start = Number(r.start);
        const end = Number(r.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

        const playAndFadeOut = Boolean(r.playAndFadeOut);
        resultado.push({
            id: typeof r.id === 'string' && r.id.trim() ? r.id : `region-copy-${resultado.length + 1}`,
            start,
            end,
            active: Boolean(r.active),
            color: ehCorHex(r.color) ? r.color.toLowerCase() : COR_REGIAO_PADRAO,
            playAndFadeOut,
            playAndStop: Boolean(r.playAndStop) && !playAndFadeOut,
            effects: chavesUnicas(r.effects, false),
            effectSettings: r.effectSettings && typeof r.effectSettings === 'object' && !Array.isArray(r.effectSettings)
                ? clonarSeguro(r.effectSettings)
                : {},
        });
    }

    return resultado.sort((a, b) => a.start - b.start);
}

/**
 * Copia os marcadores compatíveis da faixa, ordenados por tempo, sem depender do `<audio>`.
 * @param {any} estado
 * @returns {MarcadorBibliotecaCopia[]}
 */
function copiarMarcadoresCompativeis(estado) {
    const lista = Array.isArray(estado?.markers) ? estado.markers : [];
    const objeto = (/** @type {unknown} */ v) => (v && typeof v === 'object' ? /** @type {any} */ (v) : {});
    const labels = objeto(estado?.markerLabels);
    const colors = objeto(estado?.markerColors);
    const events = objeto(estado?.markerEvents);

    /** @type {MarcadorBibliotecaCopia[]} */
    const resultado = [];

    for (const bruto of lista) {
        const tempo = Number(bruto);
        if (!Number.isFinite(tempo) || tempo < 0) continue;

        const chave = tempo.toFixed(3);
        const eventoBruto = events[chave];

        /** @type {EventoMarcadorBibliotecaCopia | null} */
        let evento = null;
        if (eventoBruto && typeof eventoBruto === 'object' && TIPOS_EVENTO_MARCADOR.has(eventoBruto.type)) {
            evento = { type: eventoBruto.type, enabled: eventoBruto.enabled !== false, once: eventoBruto.once !== false };
            if (TIPOS_EVENTO_SALTO.has(eventoBruto.type)) {
                const targetTime = Number(eventoBruto.targetTime);
                evento = Number.isFinite(targetTime) ? { ...evento, targetTime } : null;
            }
        }

        resultado.push({
            time: tempo,
            text: typeof labels[chave] === 'string' && labels[chave].trim() ? labels[chave] : null,
            color: ehCorHex(colors[chave]) ? colors[chave].toLowerCase() : null,
            event: evento,
        });
    }

    return resultado.sort((a, b) => a.time - b.time);
}

/**
 * Efeitos ativos da faixa e de suas regiões viram pendências visíveis; nenhum é marcado como aplicado.
 * @param {any} estado
 * @param {RegiaoBibliotecaCopia[]} regioes
 * @returns {PendenciaEfeitoBiblioteca[]}
 */
function extrairPendenciasEfeitos(estado, regioes) {
    /**
     * @param {string} id
     * @param {'faixa' | 'regiao'} escopo
     * @param {string | null} regiaoId
     * @param {Record<string, unknown>} configuracoes
     * @param {string} motivo
     * @returns {PendenciaEfeitoBiblioteca}
     */
    const pendencia = (id, escopo, regiaoId, configuracoes, motivo) => ({
        id,
        escopo,
        regiaoId,
        aplicado: false,
        status: 'pendente',
        configuracao: configuracoes[id] !== undefined ? clonarSeguro(configuracoes[id]) : null,
        motivo,
    });

    const configuracoesFaixa =
        estado?.effectSettings && typeof estado.effectSettings === 'object' && !Array.isArray(estado.effectSettings)
            ? estado.effectSettings
            : {};

    return [
        ...chavesUnicas(estado?.activeEffects, true).map((id) => pendencia(
            id, 'faixa', null, configuracoesFaixa,
            'Efeito ativo na faixa da biblioteca ainda não aplicado ao áudio importado no Studio.'
        )),
        ...regioes.flatMap((regiao) => regiao.effects.map((id) => pendencia(
            id, 'regiao', regiao.id, regiao.effectSettings,
            `Efeito ativo na região ${regiao.id} da biblioteca ainda não aplicado ao áudio importado no Studio.`
        ))),
    ];
}

/**
 * Tipo de origem disponível, sem ler bytes nem tocar áudio.
 * @param {any} estado
 * @returns {TipoOrigemBiblioteca}
 */
function detectarTipoOrigem(estado) {
    if (obterBlobDireto(estado)) return 'file-blob';
    if (ehFileHandle(estado?.audioFileHandle)) return 'file-handle';
    return obterUrlEstatica(estado) ? 'static-url' : 'indisponivel';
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
    const blobDireto = obterBlobDireto(estado);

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
 * @param {unknown} erro
 * @returns {boolean}
 */
function ehErroPermissaoHandle(erro) {
    const nome = /** @type {any} */ (erro)?.name;
    return nome === 'NotAllowedError' || nome === 'SecurityError';
}

/**
 * Erro do navegador/fetch que indica cancelamento por `AbortSignal`.
 * @param {unknown} erro
 * @param {AbortSignal | undefined} signal
 * @returns {boolean}
 */
function ehErroAborto(erro, signal) {
    if (signal?.aborted) return true;
    const e = /** @type {any} */ (erro);
    return e?.name === 'AbortError' || e?.codigo === CODIGOS_ERRO_BIBLIOTECA.ABORTADO || e?.codigo === CODIGOS_ERRO_MIDIA.ABORTADO;
}

/**
 * Traduz uma falha de I/O em `ABORTADO` (se cancelada) ou `codigoFalha`.
 * @param {unknown} erro
 * @param {AbortSignal | undefined} signal
 * @param {string} mensagemAborto
 * @param {CodigoErroBiblioteca} codigoFalha
 * @param {string} mensagemFalha
 * @returns {ErroBibliotecaStudio}
 */
function traduzirErroIo(erro, signal, mensagemAborto, codigoFalha, mensagemFalha) {
    return ehErroAborto(erro, signal)
        ? new ErroBibliotecaStudio(CODIGOS_ERRO_BIBLIOTECA.ABORTADO, mensagemAborto, erro)
        : new ErroBibliotecaStudio(codigoFalha, mensagemFalha, erro);
}

/**
 * Lê o arquivo de um `FileSystemFileHandle`, verificando/solicitando permissão de leitura.
 * @param {FileHandleLeitura} handle
 * @param {string} nomePadrao
 * @param {AbortSignal | undefined} signal
 * @param {boolean} solicitarPermissao
 * @returns {Promise<OrigemBytesResolvida>}
 */
async function resolverViaHandle(handle, nomePadrao, signal, solicitarPermissao) {
    verificarAborto(signal);
    try {
        let permissao = 'granted';
        if (typeof handle.queryPermission === 'function') {
            permissao = await handle.queryPermission({ mode: 'read' });
            verificarAborto(signal);
        }
        if (permissao !== 'granted' && solicitarPermissao && typeof handle.requestPermission === 'function') {
            permissao = await handle.requestPermission({ mode: 'read' });
            verificarAborto(signal);
        }
        if (permissao !== 'granted') {
            throw new ErroBibliotecaStudio(
                CODIGOS_ERRO_BIBLIOTECA.PERMISSAO_HANDLE_NEGADA,
                `Permissão de leitura negada para o arquivo "${handle.name || nomePadrao}".`
            );
        }

        const arquivo = await handle.getFile();
        verificarAborto(signal);

        return {
            origemTipo: 'file-handle',
            blob: arquivo,
            bytes: null,
            tamanhoBytes: typeof arquivo?.size === 'number' ? arquivo.size : null,
            nome: textoAparado(arquivo?.name) || textoAparado(handle.name) || nomePadrao,
            mimeType: arquivo?.type || '',
            urlOrigem: null,
        };
    } catch (erro) {
        if (erro instanceof ErroBibliotecaStudio) throw erro;
        if (ehErroAborto(erro, signal)) {
            throw new ErroBibliotecaStudio(CODIGOS_ERRO_BIBLIOTECA.ABORTADO, 'Leitura do arquivo da biblioteca cancelada.', erro);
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

/**
 * Baixa uma URL estática. Acima do limite (por `Content-Length`) devolve só o tamanho, sem ler o corpo.
 * @param {string} urlEstatica
 * @param {string} nomePadrao
 * @param {{ signal?: AbortSignal, fetchImpl: typeof fetch | undefined, limiteBytesLeituraHash: number }} opcoes
 * @returns {Promise<OrigemBytesResolvida>}
 */
async function resolverViaUrlEstatica(urlEstatica, nomePadrao, { signal, fetchImpl, limiteBytesLeituraHash }) {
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
        throw traduzirErroIo(
            erro, signal,
            `Download da faixa "${nomePadrao}" cancelado.`,
            CODIGOS_ERRO_BIBLIOTECA.FETCH_FALHOU,
            `Falha ao buscar o áudio estático em "${urlEstatica}".`
        );
    }
    verificarAborto(signal);

    if (!resposta || !resposta.ok) {
        throw new ErroBibliotecaStudio(
            CODIGOS_ERRO_BIBLIOTECA.FETCH_FALHOU,
            `Não foi possível carregar o áudio estático "${urlEstatica}" (HTTP ${resposta?.status ?? 'desconhecido'}).`
        );
    }

    const mimeType = resposta.headers?.get?.('content-type') || '';
    const contentLengthHeader = resposta.headers?.get?.('content-length');
    const contentLength = contentLengthHeader ? Number(contentLengthHeader) : NaN;
    const nome = extrairNomeDeUrl(urlEstatica) || nomePadrao;
    const base = { origemTipo: /** @type {const} */ ('static-url'), blob: null, nome, mimeType, urlOrigem: urlEstatica };

    if (Number.isFinite(contentLength) && contentLength > limiteBytesLeituraHash) {
        try {
            await resposta.body?.cancel?.();
        } catch {
            // corpo já fechado
        }
        return { ...base, bytes: null, tamanhoBytes: contentLength };
    }

    /** @type {ArrayBuffer} */
    let buffer;
    try {
        buffer = await resposta.arrayBuffer();
    } catch (erro) {
        throw traduzirErroIo(
            erro, signal,
            `Leitura da resposta de "${nome}" cancelada.`,
            CODIGOS_ERRO_BIBLIOTECA.FETCH_FALHOU,
            `Falha ao ler os bytes do áudio estático "${urlEstatica}".`
        );
    }
    verificarAborto(signal);

    return { ...base, bytes: new Uint8Array(buffer.slice(0)), tamanhoBytes: buffer.byteLength };
}

/**
 * Resolve os bytes/Blob de uma faixa na ordem segura: `File`/`Blob` direto, `FileSystemFileHandle`
 * (com permissão de leitura) e URL estática via `fetch`. Nunca usa `blob:` URL como fonte.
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
async function resolverBytesFaixaBiblioteca(songIdOuEstado, opcoes = {}) {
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

    const blobDireto = obterBlobDireto(estado);
    if (blobDireto) {
        return {
            origemTipo: 'file-blob',
            blob: blobDireto,
            bytes: null,
            tamanhoBytes: blobDireto.size,
            nome: textoAparado(blobDireto.name) || nomePadrao,
            mimeType: blobDireto.type || '',
            urlOrigem: null,
        };
    }

    if (ehFileHandle(estado.audioFileHandle)) {
        return resolverViaHandle(estado.audioFileHandle, nomePadrao, signal, solicitarPermissao);
    }

    const urlEstatica = obterUrlEstatica(estado);
    if (urlEstatica) {
        return resolverViaUrlEstatica(urlEstatica, nomePadrao, { signal, fetchImpl, limiteBytesLeituraHash });
    }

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
 * Importa uma faixa da biblioteca para o registro de mídias do Studio, só lendo a biblioteca: cópia
 * independente deduplicada por SHA-256 (ou pendente acima do limite), com nome/MIME reais, regiões e
 * marcadores copiados e efeitos ativos como `pendenciasEfeitos`.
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
