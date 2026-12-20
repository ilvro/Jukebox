// @ts-check
// Orçamento de memória PCM, inspeção leve de cabeçalhos WAV/MP3 e cache LRU com pin do Studio (ST03b).
// Domínio puro: não importa DOM, Web Audio nem armazenamento.

import {
    converterComprimentoEntreTaxas,
    ehDuracaoQuadrosValida,
    ehInteiroSeguro,
    ehTaxaAmostragemValida,
} from './tempo.mjs';

// Guardas provisórias (15 MiB de arquivo, 128 MiB de memória de trabalho PCM): não são capacidade medida
// nem garantia contra OOM.
export const LIMITE_BYTES_ARQUIVO_DECODE = 15 * 1024 * 1024;
export const LIMITE_BYTES_TRABALHO_PCM = 128 * 1024 * 1024;

/** Multiplicador de cópia temporária durante decode/conversão. */
const FATOR_COPIA_DECODE_PADRAO = 2;
const BYTES_POR_AMOSTRA_FLOAT32 = 4;

/** Versão do conversor de variantes PCM (parte da chave de derivado). */
export const VERSAO_CONVERSOR_PCM = 'studio-pcm-v1';

/** Formatos admitidos na V1 do Studio (WAV PCM e MP3). */
export const FORMATOS_ADMITIDOS_V1 = Object.freeze(['audio/wav', 'audio/mpeg']);

export const CODIGOS_RECURSO = Object.freeze({
    FORMATO_NAO_ADMITIDO: /** @type {const} */ ('FORMATO_NAO_ADMITIDO'),
    ARQUIVO_ACIMA_DO_LIMITE: /** @type {const} */ ('ARQUIVO_ACIMA_DO_LIMITE'),
    METADADOS_DESCONHECIDOS: /** @type {const} */ ('METADADOS_DESCONHECIDOS'),
    ORCAMENTO_EXCEDIDO: /** @type {const} */ ('ORCAMENTO_EXCEDIDO'),
    CACHE_PINADO_EXCEDIDO: /** @type {const} */ ('CACHE_PINADO_EXCEDIDO'),
    WAV_INVALIDO: /** @type {const} */ ('WAV_INVALIDO'),
    WAV_CODEC_NAO_SUPORTADO: /** @type {const} */ ('WAV_CODEC_NAO_SUPORTADO'),
    MP3_SEM_CABECALHO_VALIDO: /** @type {const} */ ('MP3_SEM_CABECALHO_VALIDO'),
});

/** @typedef {typeof CODIGOS_RECURSO[keyof typeof CODIGOS_RECURSO]} CodigoRecurso */
/** @typedef {'verificado' | 'declarado' | 'desconhecido'} NivelConfiancaMetadados */

/**
 * Metadados de tempo/formato de uma fonte de áudio (declarados ou verificados).
 * @typedef {Object} MetadadosTempoAudio
 * @property {number | null} sampleRate
 * @property {number | null} channels
 * @property {number | null} originalFrames
 * @property {number | null} durationSeconds
 */

/**
 * @typedef {Object} BaseInspecaoCabecalho
 * @property {boolean} ok
 * @property {CodigoRecurso | null} codigo
 * @property {string | null} mensagem
 * @property {NivelConfiancaMetadados} confianca
 * @property {number | null} sampleRate
 * @property {number | null} channels
 * @property {number | null} originalFrames
 * @property {number | null} durationSeconds
 */

/**
 * Inspeção de cabeçalho WAV PCM sem decode completo.
 * @typedef {BaseInspecaoCabecalho & {
 *   mimeType: 'audio/wav',
 *   audioFormat: number | null,
 *   bitsPerSample: number | null,
 *   blockAlign: number | null,
 *   dataOffset: number | null,
 *   dataBytes: number | null,
 * }} ResultadoInspecaoWav
 */

/**
 * Inspeção leve de cabeçalho MP3 sem decode completo.
 * @typedef {BaseInspecaoCabecalho & {
 *   mimeType: 'audio/mpeg',
 *   bitrateKbps: number | null,
 *   origemDuracao: 'xing-info' | 'estimado-cbr' | 'desconhecido',
 * }} ResultadoInspecaoMp3
 */

/**
 * Inspeção leve de uma fonte antes do decode.
 * @typedef {Object} ResultadoInspecaoFonte
 * @property {boolean} formatoAdmitido
 * @property {string} mimeType
 * @property {NivelConfiancaMetadados} confianca
 * @property {MetadadosTempoAudio} declarados
 * @property {MetadadosTempoAudio | null} verificados
 * @property {CodigoRecurso | null} codigo
 * @property {string | null} mensagem
 * @property {ResultadoInspecaoWav | null} [detalhesWav]
 * @property {ResultadoInspecaoMp3 | null} [detalhesMp3]
 */

/**
 * Estimativa de orçamento antes de decodificar/alocar PCM.
 * @typedef {Object} ResultadoOrcamentoDecode
 * @property {boolean} admitido
 * @property {CodigoRecurso | null} codigo
 * @property {string | null} mensagem
 * @property {boolean} precisaEviccao
 * @property {number} bytesALiberar
 * @property {number} bytesArquivo
 * @property {number} bytesPcmOriginal
 * @property {number} bytesDecodeComMargem
 * @property {number} bytesPcmSaida
 * @property {number} bytesResidentes
 * @property {number} bytesResidentesPinados
 * @property {number} bytesTotalEstimado
 * @property {number} bytesTotalComEviccao
 * @property {number} limiteBytesArquivo
 * @property {number} limiteBytesTrabalho
 */

const ALIASES_MIME = new Map([
    ['audio/wave', 'audio/wav'],
    ['audio/x-wav', 'audio/wav'],
    ['audio/vnd.wave', 'audio/wav'],
    ['audio/mp3', 'audio/mpeg'],
    ['audio/x-mpeg', 'audio/mpeg'],
    ['audio/mpeg3', 'audio/mpeg'],
    ['audio/x-mpeg-3', 'audio/mpeg'],
    ['audio/x-flac', 'audio/flac'],
    ['audio/x-m4a', 'audio/mp4'],
    ['audio/m4a', 'audio/mp4'],
    ['audio/x-aac', 'audio/aac'],
]);

/**
 * Remove parâmetros (`; codecs=...`) e normaliza aliases conhecidos de MIME.
 * @param {string | null | undefined} mimeType
 * @returns {string}
 */
export function normalizarMimeBasico(mimeType) {
    if (typeof mimeType !== 'string') return '';
    const base = mimeType.split(';')[0].trim().toLowerCase();
    return ALIASES_MIME.get(base) ?? base;
}

/**
 * @param {string | null | undefined} mimeType
 * @returns {boolean}
 */
export function ehFormatoAdmitidoV1(mimeType) {
    return FORMATOS_ADMITIDOS_V1.includes(normalizarMimeBasico(mimeType));
}

/**
 * @param {string | null | undefined} mimeType
 * @returns {string}
 */
export function mensagemFormatoNaoAdmitido(mimeType) {
    return `Formato "${mimeType || 'desconhecido'}" não admitido na V1 do Studio (apenas WAV PCM e MP3).`;
}

/**
 * Limite em bytes: inteiro positivo finito, senão o padrão.
 * @param {unknown} valor
 * @param {number} padrao
 * @returns {number}
 */
export function normalizarLimiteBytes(valor, padrao) {
    return typeof valor === 'number' && Number.isFinite(valor) && valor > 0 ? Math.floor(valor) : padrao;
}

/**
 * Chave estável de uma variante PCM derivada no cache.
 * @param {{ hash: string, sampleRate: number, versaoConversor?: string }} chave
 * @returns {string}
 */
export function criarChaveDerivadoPcm({ hash, sampleRate, versaoConversor = VERSAO_CONVERSOR_PCM }) {
    return `${hash}@${sampleRate}@${versaoConversor}`;
}

/**
 * Memória PCM residente em bytes (`quadros * canais * 4`), ou `null` para parâmetros inválidos/overflow.
 * @param {number} quadros
 * @param {number} canais
 * @returns {number | null}
 */
export function estimarBytesPcm(quadros, canais) {
    if (!ehDuracaoQuadrosValida(quadros) || !ehInteiroSeguro(canais) || canais < 1 || canais > 32) {
        return null;
    }
    const bytes = quadros * canais * BYTES_POR_AMOSTRA_FLOAT32;
    return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

/**
 * Orçamento de reprodução: PCM pinado + uma cópia `AudioBuffer` Float32 por fonte do plano.
 * @param {{
 *   bytesPcmPinados: number,
 *   fontes: ReadonlyArray<{ quadros: number, canais: number }>,
 *   limiteBytesTrabalho?: number,
 * }} entrada
 * @returns {{ ok: true, bytesBuffersAudio: number, bytesTotal: number, limite: number }
 *   | { ok: false, codigo: 'ORCAMENTO_EXCEDIDO', bytesBuffersAudio: number | null, bytesTotal: number | null, limite: number, mensagem: string }}
 */
export function estimarOrcamentoReproducao(entrada) {
    const limite = entrada.limiteBytesTrabalho ?? LIMITE_BYTES_TRABALHO_PCM;
    let bytesBuffers = 0;
    for (const f of entrada.fontes) {
        const b = estimarBytesPcm(f.quadros, f.canais);
        if (b === null) {
            return { ok: false, codigo: CODIGOS_RECURSO.ORCAMENTO_EXCEDIDO, bytesBuffersAudio: null, bytesTotal: null, limite, mensagem: 'Não foi possível estimar a memória dos buffers de áudio (metadados inválidos).' };
        }
        bytesBuffers += b;
    }
    const bytesTotal = entrada.bytesPcmPinados + bytesBuffers;
    if (!Number.isSafeInteger(bytesTotal) || bytesTotal > limite) {
        return {
            ok: false,
            codigo: CODIGOS_RECURSO.ORCAMENTO_EXCEDIDO,
            bytesBuffersAudio: bytesBuffers,
            bytesTotal,
            limite,
            mensagem: `PCM pinado (${entrada.bytesPcmPinados} bytes) mais cópias em buffers de áudio (${bytesBuffers} bytes) excedem o teto de ${limite} bytes.`,
        };
    }
    return { ok: true, bytesBuffersAudio: bytesBuffers, bytesTotal, limite };
}

/**
 * Custo fixo de render (PCM pinado + buffers das fontes), sem aplicar teto.
 * @param {{ bytesPcmPinados: number, fontes: ReadonlyArray<{ quadros: number, canais: number }> }} entrada
 */
function custoFixoRender(entrada) {
    return estimarOrcamentoReproducao({
        bytesPcmPinados: entrada.bytesPcmPinados,
        fontes: entrada.fontes,
        limiteBytesTrabalho: Number.MAX_SAFE_INTEGER,
    });
}

/**
 * Orçamento de render offline: custo fixo + buffer float de saída (`quadrosSaida * canaisSaida * 4`) + bytes do WAV.
 * @param {{
 *   bytesPcmPinados: number,
 *   fontes: ReadonlyArray<{ quadros: number, canais: number }>,
 *   quadrosSaida: number,
 *   canaisSaida: number,
 *   bytesWav: number,
 *   limiteBytesTrabalho?: number,
 * }} entrada
 * @returns {{ ok: true, bytesTotal: number, bytesSaidaFloat: number, bytesBuffersAudio: number, limite: number }
 *   | { ok: false, codigo: 'ORCAMENTO_EXCEDIDO', bytesTotal: number | null, limite: number, mensagem: string }}
 */
export function estimarOrcamentoRender(entrada) {
    const limite = entrada.limiteBytesTrabalho ?? LIMITE_BYTES_TRABALHO_PCM;
    const base = custoFixoRender(entrada);
    const saida = estimarBytesPcm(entrada.quadrosSaida, entrada.canaisSaida);
    if (!base.ok || saida === null) {
        return { ok: false, codigo: CODIGOS_RECURSO.ORCAMENTO_EXCEDIDO, bytesTotal: null, limite, mensagem: 'Não foi possível estimar a memória do render (metadados inválidos).' };
    }
    const bytesTotal = base.bytesTotal + saida + entrada.bytesWav;
    if (!Number.isSafeInteger(bytesTotal) || bytesTotal > limite) {
        return {
            ok: false,
            codigo: CODIGOS_RECURSO.ORCAMENTO_EXCEDIDO,
            bytesTotal,
            limite,
            mensagem: `O render exige cerca de ${bytesTotal} bytes (PCM ${entrada.bytesPcmPinados}, buffers de áudio ${base.bytesBuffersAudio}, saída ${saida}, WAV ${entrada.bytesWav}), acima do teto de ${limite} bytes.`,
        };
    }
    return { ok: true, bytesTotal, bytesSaidaFloat: saida, bytesBuffersAudio: base.bytesBuffersAudio, limite };
}

/**
 * Maior seleção de render (em quadros) que cabe: as fontes são decodificadas inteiras, então PCM pinado e
 * buffers são custo fixo; só a saída float e o WAV crescem com a seleção.
 * @param {{
 *   bytesPcmPinados: number,
 *   fontes: ReadonlyArray<{ quadros: number, canais: number }>,
 *   canaisSaida: number,
 *   limiteBytesTrabalho?: number,
 * }} entrada
 * @returns {{ ok: true, maxQuadros: number, bytesFixos: number } | { ok: false, motivo: 'decode-fontes-completas-nao-cabe', bytesFixos: number | null }}
 */
export function calcularMaximoQuadrosRender(entrada) {
    const limite = entrada.limiteBytesTrabalho ?? LIMITE_BYTES_TRABALHO_PCM;
    const base = custoFixoRender(entrada);
    if (!base.ok) return { ok: false, motivo: 'decode-fontes-completas-nao-cabe', bytesFixos: null };
    const cabecalhoWav = 44;
    const porQuadro = entrada.canaisSaida * BYTES_POR_AMOSTRA_FLOAT32 + entrada.canaisSaida * 2;
    const maxQuadros = Math.floor((limite - base.bytesTotal - cabecalhoWav) / porQuadro);
    if (!(maxQuadros >= 1)) return { ok: false, motivo: 'decode-fontes-completas-nao-cabe', bytesFixos: base.bytesTotal };
    return { ok: true, maxQuadros, bytesFixos: base.bytesTotal };
}

/**
 * Orçamento completo de decode/conversão ANTES de alocar PCM. Recusa formato não admitido, arquivo acima
 * do teto, taxa/canais/quadros desconhecidos e memória de trabalho acima do teto mesmo após evicção.
 * @param {{
 *   bytesArquivo: number,
 *   quadros: number | null | undefined,
 *   canais: number | null | undefined,
 *   sampleRate: number | null | undefined,
 *   sampleRateAlvo?: number,
 *   mimeType?: string,
 *   bytesResidentes?: number,
 *   bytesResidentesPinados?: number,
 *   fatorCopia?: number,
 *   bytesSaida?: number | null,
 *   limiteBytesArquivo?: number,
 *   limiteBytesTrabalho?: number,
 * }} entrada
 * @returns {ResultadoOrcamentoDecode}
 */
export function estimarOrcamentoDecode(entrada) {
    const limiteBytesArquivo = entrada.limiteBytesArquivo ?? LIMITE_BYTES_ARQUIVO_DECODE;
    const limiteBytesTrabalho = entrada.limiteBytesTrabalho ?? LIMITE_BYTES_TRABALHO_PCM;
    const fatorCopia = entrada.fatorCopia ?? FATOR_COPIA_DECODE_PADRAO;
    const naoNegativo = (/** @type {unknown} */ v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0);
    const bytesResidentes = naoNegativo(entrada.bytesResidentes);
    const bytesResidentesPinados = naoNegativo(entrada.bytesResidentesPinados);
    const bytesArquivo = Number.isFinite(entrada.bytesArquivo) && entrada.bytesArquivo >= 0
        ? Math.floor(entrada.bytesArquivo)
        : NaN;

    /**
     * @param {CodigoRecurso | null} codigo
     * @param {string | null} mensagem
     * @param {Partial<ResultadoOrcamentoDecode>} [extra]
     * @returns {ResultadoOrcamentoDecode}
     */
    const resultado = (codigo, mensagem, extra = {}) => ({
        admitido: codigo === null,
        codigo,
        mensagem,
        precisaEviccao: false,
        bytesALiberar: 0,
        bytesArquivo: Number.isFinite(bytesArquivo) ? bytesArquivo : 0,
        bytesPcmOriginal: 0,
        bytesDecodeComMargem: 0,
        bytesPcmSaida: 0,
        bytesResidentes,
        bytesResidentesPinados,
        bytesTotalEstimado: bytesResidentes,
        bytesTotalComEviccao: bytesResidentesPinados,
        limiteBytesArquivo,
        limiteBytesTrabalho,
        ...extra,
    });

    if (entrada.mimeType !== undefined && !ehFormatoAdmitidoV1(entrada.mimeType)) {
        return resultado(CODIGOS_RECURSO.FORMATO_NAO_ADMITIDO, mensagemFormatoNaoAdmitido(entrada.mimeType));
    }

    if (!Number.isFinite(bytesArquivo) || bytesArquivo > limiteBytesArquivo) {
        return resultado(
            CODIGOS_RECURSO.ARQUIVO_ACIMA_DO_LIMITE,
            `Arquivo de ${Number.isFinite(bytesArquivo) ? bytesArquivo : 'tamanho desconhecido'} bytes excede o limite de ${limiteBytesArquivo} bytes para decode.`
        );
    }

    const taxa = entrada.sampleRate;
    const canais = entrada.canais;
    const quadros = entrada.quadros;

    if (!ehTaxaAmostragemValida(taxa) || !ehInteiroSeguro(canais) || canais < 1 || !ehDuracaoQuadrosValida(quadros)) {
        return resultado(
            CODIGOS_RECURSO.METADADOS_DESCONHECIDOS,
            'Taxa de amostragem, canais ou duração desconhecidos: decode bloqueado até inspeção confiável ou conversão externa.'
        );
    }

    const bytesPcmOriginal = estimarBytesPcm(quadros, canais);
    if (bytesPcmOriginal === null) {
        return resultado(CODIGOS_RECURSO.ORCAMENTO_EXCEDIDO, 'Estimativa PCM excede limites inteiros seguros.');
    }

    const taxaAlvo = ehTaxaAmostragemValida(entrada.sampleRateAlvo)
        ? /** @type {number} */ (entrada.sampleRateAlvo)
        : taxa;
    const quadrosSaida = taxaAlvo === taxa ? quadros : converterComprimentoEntreTaxas(quadros, taxa, taxaAlvo);
    const bytesPcmSaida =
        typeof entrada.bytesSaida === 'number' && Number.isFinite(entrada.bytesSaida) && entrada.bytesSaida >= 0
            ? Math.floor(entrada.bytesSaida)
            : (estimarBytesPcm(quadrosSaida, canais) ?? bytesPcmOriginal);

    const bytesDecodeComMargem = Math.ceil(bytesPcmOriginal * Math.max(1, fatorCopia));
    const bytesOperacao = bytesArquivo + bytesDecodeComMargem + bytesPcmSaida;
    const bytesTotalEstimado = bytesResidentes + bytesOperacao;
    const bytesTotalComEviccao = bytesResidentesPinados + bytesOperacao;
    const calculados = {
        bytesArquivo,
        bytesPcmOriginal,
        bytesDecodeComMargem,
        bytesPcmSaida,
        bytesTotalEstimado,
        bytesTotalComEviccao,
    };

    if (bytesTotalComEviccao > limiteBytesTrabalho) {
        return resultado(
            CODIGOS_RECURSO.ORCAMENTO_EXCEDIDO,
            `Memória de trabalho estimada (${bytesTotalComEviccao} bytes com fontes pinadas) excede o teto de ${limiteBytesTrabalho} bytes.`,
            calculados
        );
    }

    const precisaEviccao = bytesTotalEstimado > limiteBytesTrabalho;
    return resultado(null, null, {
        ...calculados,
        precisaEviccao,
        bytesALiberar: precisaEviccao ? bytesTotalEstimado - limiteBytesTrabalho : 0,
    });
}

/**
 * Cache PCM LRU com pin das fontes em uso pelo transporte/render. Fontes pinadas nunca são evictadas;
 * se pinadas + nova entrada não couberem no teto, a inserção é recusada antes de evictar qualquer item.
 *
 * @template T
 * @param {{ limiteBytes?: number }} [opcoes={}]
 */
export function criarCachePcmLru(opcoes = {}) {
    const limiteBytes = normalizarLimiteBytes(opcoes.limiteBytes, LIMITE_BYTES_TRABALHO_PCM);

    /** @typedef {{ hash: string, bytesPcm: number, valor: T, pins: Set<string> }} ItemCachePcm */

    /** @type {Map<string, ItemCachePcm>} */
    const entradas = new Map();

    /** @param {string} chave */
    function promover(chave) {
        const item = entradas.get(chave);
        if (!item) return null;
        entradas.delete(chave);
        entradas.set(chave, item);
        return item;
    }

    function obterResumo() {
        let bytesUsados = 0;
        let bytesPinados = 0;
        let totalPinadas = 0;
        for (const item of entradas.values()) {
            bytesUsados += item.bytesPcm;
            if (item.pins.size > 0) {
                bytesPinados += item.bytesPcm;
                totalPinadas += 1;
            }
        }
        return { limiteBytes, bytesUsados, bytesPinados, totalEntradas: entradas.size, totalPinadas };
    }

    /**
     * Obtém um valor e o promove como mais recentemente usado.
     * @param {string} chave
     * @returns {T | null}
     */
    function obter(chave) {
        return promover(chave)?.valor ?? null;
    }

    /**
     * Verifica existência sem alterar a ordem LRU.
     * @param {string} chave
     */
    function possui(chave) {
        return entradas.has(chave);
    }

    /**
     * Pina uma chave para um dono (ex.: `'transporte-1'`, `'render-2'`).
     * @param {string} chave
     * @param {string} donoId
     * @returns {boolean}
     */
    function pinar(chave, donoId) {
        const item = entradas.get(chave);
        if (!item || !donoId) return false;
        item.pins.add(donoId);
        promover(chave);
        return true;
    }

    /**
     * @param {string} chave
     * @param {string} donoId
     * @returns {boolean}
     */
    function despinar(chave, donoId) {
        const item = entradas.get(chave);
        if (!item || !donoId) return false;
        return item.pins.delete(donoId);
    }

    /**
     * Insere ou atualiza uma entrada respeitando o teto de bytes e os pins ativos.
     * @param {{
     *   chave: string,
     *   hash: string,
     *   sampleRate: number,
     *   versaoConversor: string,
     *   bytesPcm: number,
     *   valor: T,
     *   donoPin?: string | null,
     * }} dados
     * @returns {{ ok: boolean, codigo: CodigoRecurso | null, mensagem: string | null, evictadas: string[], bytesUsados: number, bytesPinados: number }}
     */
    function inserir(dados) {
        const bytesPcm = Number.isFinite(dados.bytesPcm) && dados.bytesPcm > 0 ? Math.floor(dados.bytesPcm) : NaN;
        const { bytesUsados: usadosAntes, bytesPinados: pinadosAntes } = obterResumo();

        /** @param {CodigoRecurso} codigo @param {string} mensagem */
        const recusa = (codigo, mensagem) => ({
            ok: false, codigo, mensagem, evictadas: [], bytesUsados: usadosAntes, bytesPinados: pinadosAntes,
        });

        if (!Number.isFinite(bytesPcm) || bytesPcm > limiteBytes) {
            return recusa(
                CODIGOS_RECURSO.ORCAMENTO_EXCEDIDO,
                `Variante PCM (${dados.bytesPcm} bytes) excede o limite total do cache (${limiteBytes} bytes).`
            );
        }

        const existente = entradas.get(dados.chave);
        const bytesPinadosSemEsta = pinadosAntes - (existente && existente.pins.size > 0 ? existente.bytesPcm : 0);
        if (bytesPinadosSemEsta + bytesPcm > limiteBytes) {
            return recusa(
                CODIGOS_RECURSO.CACHE_PINADO_EXCEDIDO,
                `Conjunto simultâneo pinado (${bytesPinadosSemEsta} bytes) + nova fonte (${bytesPcm} bytes) excede o limite de ${limiteBytes} bytes.`
            );
        }

        const pins = new Set(existente?.pins);
        if (dados.donoPin) pins.add(dados.donoPin);
        entradas.delete(dados.chave);

        /** @type {string[]} */
        const evictadas = [];
        let usados = obterResumo().bytesUsados;
        for (const [chaveCandidata, item] of entradas) {
            if (usados + bytesPcm <= limiteBytes) break;
            if (item.pins.size > 0) continue;
            entradas.delete(chaveCandidata);
            usados -= item.bytesPcm;
            evictadas.push(chaveCandidata);
        }

        entradas.set(dados.chave, { hash: dados.hash, bytesPcm, valor: dados.valor, pins });

        const { bytesUsados, bytesPinados } = obterResumo();
        return { ok: true, codigo: null, mensagem: null, evictadas, bytesUsados, bytesPinados };
    }

    return Object.freeze({ obter, possui, pinar, despinar, inserir, obterResumo });
}

/**
 * Lê 4 bytes ASCII de um `Uint8Array`.
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @returns {string}
 */
export function lerFourCC(bytes, offset) {
    return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

/**
 * Inspeciona o cabeçalho de um WAV (RIFF/WAVE) sem decodificar amostras. Suporta PCM inteiro
 * (`audioFormat = 1`, 8/16/24/32-bit) e IEEE Float (`audioFormat = 3`, 32-bit).
 * @param {Uint8Array} bytes
 * @returns {ResultadoInspecaoWav}
 */
export function inspecionarCabecalhoWav(bytes) {
    const falha = (/** @type {CodigoRecurso} */ codigo, /** @type {string} */ mensagem) => ({
        ok: false,
        codigo,
        mensagem,
        confianca: /** @type {const} */ ('desconhecido'),
        mimeType: /** @type {const} */ ('audio/wav'),
        audioFormat: null,
        sampleRate: null,
        channels: null,
        bitsPerSample: null,
        blockAlign: null,
        dataOffset: null,
        dataBytes: null,
        originalFrames: null,
        durationSeconds: null,
    });

    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 44) {
        return falha(CODIGOS_RECURSO.WAV_INVALIDO, 'Arquivo WAV menor que o cabeçalho mínimo de 44 bytes.');
    }
    if (lerFourCC(bytes, 0) !== 'RIFF' || lerFourCC(bytes, 8) !== 'WAVE') {
        return falha(CODIGOS_RECURSO.WAV_INVALIDO, 'Assinatura RIFF/WAVE ausente.');
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    /** @type {{ audioFormat: number, channels: number, sampleRate: number, blockAlign: number, bitsPerSample: number } | null} */
    let fmt = null;
    /** @type {number | null} */
    let dataOffset = null;
    /** @type {number | null} */
    let dataBytes = null;

    let offset = 12;
    while (offset + 8 <= bytes.byteLength) {
        const chunkId = lerFourCC(bytes, offset);
        const chunkSize = view.getUint32(offset + 4, true);
        const payloadOffset = offset + 8;

        if (chunkId === 'fmt ') {
            if (chunkSize < 16 || payloadOffset + 16 > bytes.byteLength) {
                return falha(CODIGOS_RECURSO.WAV_INVALIDO, 'Chunk fmt truncado no arquivo WAV.');
            }
            fmt = {
                audioFormat: view.getUint16(payloadOffset, true),
                channels: view.getUint16(payloadOffset + 2, true),
                sampleRate: view.getUint32(payloadOffset + 4, true),
                blockAlign: view.getUint16(payloadOffset + 12, true),
                bitsPerSample: view.getUint16(payloadOffset + 14, true),
            };
        } else if (chunkId === 'data') {
            dataOffset = payloadOffset;
            dataBytes = Math.min(chunkSize, Math.max(0, bytes.byteLength - payloadOffset));
            break;
        }

        // Chunks RIFF são alinhados em 2 bytes
        offset = payloadOffset + chunkSize + (chunkSize % 2);
    }

    if (fmt === null) {
        return falha(CODIGOS_RECURSO.WAV_INVALIDO, 'Chunk fmt ausente no arquivo WAV.');
    }
    const { audioFormat, channels, sampleRate, blockAlign, bitsPerSample } = fmt;

    const ehPcmInteiro = audioFormat === 1 && [8, 16, 24, 32].includes(bitsPerSample);
    const ehFloat32 = audioFormat === 3 && bitsPerSample === 32;
    if (!ehPcmInteiro && !ehFloat32) {
        return falha(
            CODIGOS_RECURSO.WAV_CODEC_NAO_SUPORTADO,
            `Formato WAV não suportado (audioFormat=${audioFormat}, bitsPerSample=${bitsPerSample}). Apenas PCM 8/16/24/32-bit ou Float 32-bit.`
        );
    }
    if (channels < 1 || sampleRate < 1 || blockAlign < 1) {
        return falha(CODIGOS_RECURSO.WAV_INVALIDO, 'Parâmetros de canais, taxa ou blockAlign inválidos no cabeçalho WAV.');
    }
    if (dataOffset === null || dataBytes === null) {
        return falha(CODIGOS_RECURSO.WAV_INVALIDO, 'Chunk data ausente no arquivo WAV.');
    }

    const originalFrames = Math.floor(dataBytes / blockAlign);
    if (originalFrames <= 0) {
        return falha(CODIGOS_RECURSO.WAV_INVALIDO, 'Chunk data do WAV não contém quadros PCM.');
    }

    return {
        ok: true,
        codigo: null,
        mensagem: null,
        confianca: 'verificado',
        mimeType: 'audio/wav',
        audioFormat,
        sampleRate,
        channels,
        bitsPerSample,
        blockAlign,
        dataOffset,
        dataBytes,
        originalFrames,
        durationSeconds: originalFrames / sampleRate,
    };
}

// Tabelas MPEG Layer III, indexadas pelos bits do cabeçalho de frame.
const TAXAS_MPEG1 = [44100, 48000, 32000];
const TAXAS_MPEG2 = [22050, 24000, 16000];
const TAXAS_MPEG25 = [11025, 12000, 8000];
const BITRATES_MPEG1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const BITRATES_MPEG2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];

/**
 * Inspeção leve de MP3: pula ID3v2, lê o primeiro frame MPEG e a tag Xing/Info quando existe.
 * @param {Uint8Array} bytes
 * @returns {ResultadoInspecaoMp3}
 */
export function inspecionarCabecalhoMp3(bytes) {
    /** @type {(parcial: Partial<ResultadoInspecaoMp3>) => ResultadoInspecaoMp3} */
    const resultado = (parcial) => ({
        ok: false,
        codigo: null,
        mensagem: null,
        confianca: 'desconhecido',
        mimeType: 'audio/mpeg',
        sampleRate: null,
        channels: null,
        bitrateKbps: null,
        originalFrames: null,
        durationSeconds: null,
        origemDuracao: 'desconhecido',
        ...parcial,
    });
    const falha = (/** @type {string} */ mensagem) =>
        resultado({ codigo: CODIGOS_RECURSO.MP3_SEM_CABECALHO_VALIDO, mensagem });

    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 4) {
        return falha('Arquivo MP3 curto demais para conter cabeçalho MPEG.');
    }

    let inicioAudio = 0;
    if (bytes.byteLength >= 10 && lerFourCC(bytes, 0).startsWith('ID3')) {
        const tamanhoTag =
            ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
        inicioAudio = 10 + tamanhoTag;
    }

    const limiteBusca = Math.min(bytes.byteLength - 4, inicioAudio + 8192);
    for (let i = inicioAudio; i <= limiteBusca; i += 1) {
        if (bytes[i] !== 0xff || (bytes[i + 1] & 0xe0) !== 0xe0) continue;

        const versaoBits = (bytes[i + 1] >> 3) & 0x03;
        const layerBits = (bytes[i + 1] >> 1) & 0x03;
        const bitrateIdx = (bytes[i + 2] >> 4) & 0x0f;
        const taxaIdx = (bytes[i + 2] >> 2) & 0x03;
        const channelMode = (bytes[i + 3] >> 6) & 0x03;

        // Exige versão válida (!= 1), Layer III, taxa válida e bitrate nem livre nem inválido
        if (versaoBits === 1 || layerBits !== 1 || taxaIdx === 3 || bitrateIdx === 0 || bitrateIdx === 15) continue;

        const ehMpeg1 = versaoBits === 3;
        const sampleRate = ehMpeg1
            ? TAXAS_MPEG1[taxaIdx]
            : (versaoBits === 2 ? TAXAS_MPEG2[taxaIdx] : TAXAS_MPEG25[taxaIdx]);
        const bitrateKbps = ehMpeg1 ? BITRATES_MPEG1_L3[bitrateIdx] : BITRATES_MPEG2_L3[bitrateIdx];
        const channels = channelMode === 3 ? 1 : 2;
        const amostrasPorFrame = ehMpeg1 ? 1152 : 576;

        /** @param {number | null} originalFrames @param {'xing-info' | 'estimado-cbr'} origem */
        const sucesso = (originalFrames, origem) => resultado({
            ok: true,
            confianca: originalFrames ? 'declarado' : 'desconhecido',
            sampleRate,
            channels,
            bitrateKbps,
            originalFrames,
            durationSeconds: originalFrames ? originalFrames / sampleRate : null,
            origemDuracao: originalFrames ? origem : 'desconhecido',
        });

        // Xing/Info (contagem de frames VBR/CBR) fica após o side info
        const sideInfoSize = ehMpeg1 ? (channels === 1 ? 17 : 32) : (channels === 1 ? 9 : 17);
        const xingOffset = i + 4 + sideInfoSize;
        if (xingOffset + 12 <= bytes.byteLength) {
            const tag = lerFourCC(bytes, xingOffset);
            if (tag === 'Xing' || tag === 'Info') {
                const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                const temFrames = (view.getUint32(xingOffset + 4, false) & 0x01) !== 0;
                const totalFramesMpeg = temFrames ? view.getUint32(xingOffset + 8, false) : 0;
                if (totalFramesMpeg > 0) return sucesso(totalFramesMpeg * amostrasPorFrame, 'xing-info');
            }
        }

        // Fallback leve: estimativa CBR pelo tamanho restante
        const duracaoEstimada = (Math.max(0, bytes.byteLength - i) * 8) / (bitrateKbps * 1000);
        return sucesso(duracaoEstimada > 0 ? Math.max(1, Math.round(duracaoEstimada * sampleRate)) : null, 'estimado-cbr');
    }

    return falha('Não foi possível localizar cabeçalho de frame MPEG Layer III válido.');
}

/**
 * @param {MetadadosTempoAudio} preferido
 * @param {MetadadosTempoAudio} reserva
 * @returns {MetadadosTempoAudio}
 */
function mesclarMetadados(preferido, reserva) {
    return {
        sampleRate: preferido.sampleRate ?? reserva.sampleRate,
        channels: preferido.channels ?? reserva.channels,
        originalFrames: preferido.originalFrames ?? reserva.originalFrames,
        durationSeconds: preferido.durationSeconds ?? reserva.durationSeconds,
    };
}

/**
 * Inspeciona metadados de uma fonte sem decode completo, distinguindo declarados de verificados.
 * @param {Uint8Array} bytes
 * @param {{ mimeType: string, declarados?: Partial<MetadadosTempoAudio> | null }} opcoes
 * @returns {ResultadoInspecaoFonte}
 */
export function inspecionarMetadadosAudio(bytes, opcoes) {
    const mime = normalizarMimeBasico(opcoes.mimeType);
    const entrada = opcoes.declarados ?? {};
    const positivo = (/** @type {unknown} */ v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

    /** @type {MetadadosTempoAudio} */
    const declaradosBase = {
        sampleRate: ehTaxaAmostragemValida(entrada.sampleRate) ? entrada.sampleRate : null,
        channels: ehInteiroSeguro(entrada.channels) && entrada.channels > 0 ? entrada.channels : null,
        originalFrames: ehDuracaoQuadrosValida(entrada.originalFrames) ? entrada.originalFrames : null,
        durationSeconds: positivo(entrada.durationSeconds),
    };

    if (!ehFormatoAdmitidoV1(mime)) {
        return {
            formatoAdmitido: false,
            mimeType: mime || 'application/octet-stream',
            confianca: 'desconhecido',
            declarados: declaradosBase,
            verificados: null,
            codigo: CODIGOS_RECURSO.FORMATO_NAO_ADMITIDO,
            mensagem: mensagemFormatoNaoAdmitido(mime),
        };
    }

    const ehWav = mime === 'audio/wav';
    const detalhes = ehWav ? inspecionarCabecalhoWav(bytes) : inspecionarCabecalhoMp3(bytes);
    const chaveDetalhes = ehWav ? 'detalhesWav' : 'detalhesMp3';

    if (!detalhes.ok) {
        return {
            formatoAdmitido: true,
            mimeType: mime,
            confianca: 'desconhecido',
            declarados: declaradosBase,
            verificados: null,
            codigo: detalhes.codigo,
            mensagem: detalhes.mensagem,
            [chaveDetalhes]: detalhes,
        };
    }

    // WAV: o cabeçalho é verificado e os declarados têm precedência. MP3: o cabeçalho só declara/estima;
    // a verificação exata ocorre após o decode completo.
    return {
        formatoAdmitido: true,
        mimeType: mime,
        confianca: detalhes.confianca,
        declarados: ehWav ? mesclarMetadados(declaradosBase, detalhes) : mesclarMetadados(detalhes, declaradosBase),
        verificados: ehWav
            ? {
                sampleRate: detalhes.sampleRate,
                channels: detalhes.channels,
                originalFrames: detalhes.originalFrames,
                durationSeconds: detalhes.durationSeconds,
            }
            : null,
        codigo: null,
        mensagem: null,
        [chaveDetalhes]: detalhes,
    };
}
