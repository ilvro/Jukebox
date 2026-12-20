// @ts-check
// Orçamento de memória PCM, inspeção leve de cabeçalhos e cache LRU com pin do Studio (ST03b).
// Domínio puro: não importa DOM, Web Audio nem armazenamento.

import {
    TAXA_AMOSTRAGEM_PADRAO,
    converterComprimentoEntreTaxas,
    ehDuracaoQuadrosValida,
    ehInteiroSeguro,
    ehTaxaAmostragemValida,
} from './tempo.mjs';

/**
 * Teto conservador inicial para arquivo comprimido/bruto admitido em leitura de hash e decode (15 MiB).
 * ATENÇÃO: guarda provisória inicial, NÃO representa capacidade medida nem garantia contra OOM.
 */
export const LIMITE_BYTES_ARQUIVO_DECODE = 15 * 1024 * 1024;

/**
 * Teto conservador inicial para memória de trabalho PCM estimada (128 MiB),
 * incluindo PCM residente, nova decodificação com margem de cópia, saída e arquivo.
 * ATENÇÃO: guarda provisória inicial, NÃO representa capacidade medida nem garantia contra OOM.
 */
export const LIMITE_BYTES_TRABALHO_PCM = 128 * 1024 * 1024;

/** Margem padrão multiplicadora de cópia temporária durante decode/conversão. */
export const FATOR_COPIA_DECODE_PADRAO = 2;

/** Bytes por amostra PCM em ponto flutuante 32-bit (Float32). */
export const BYTES_POR_AMOSTRA_FLOAT32 = 4;

/** Versão atual do conversor de variantes PCM do Studio (parte da chave de derivado). */
export const VERSAO_CONVERSOR_PCM = 'studio-pcm-v1';

/** Formatos de áudio admitidos na V1 do Studio (WAV PCM e MP3). */
export const FORMATOS_ADMITIDOS_V1 = Object.freeze(['audio/wav', 'audio/mpeg']);

/** Códigos explícitos de validação, inspeção e orçamento de recursos. */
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
 * Resultado da inspeção de cabeçalho WAV PCM sem decode completo.
 * @typedef {Object} ResultadoInspecaoWav
 * @property {boolean} ok
 * @property {CodigoRecurso | null} codigo
 * @property {string | null} mensagem
 * @property {NivelConfiancaMetadados} confianca
 * @property {'audio/wav'} mimeType
 * @property {number | null} audioFormat
 * @property {number | null} sampleRate
 * @property {number | null} channels
 * @property {number | null} bitsPerSample
 * @property {number | null} blockAlign
 * @property {number | null} dataOffset
 * @property {number | null} dataBytes
 * @property {number | null} originalFrames
 * @property {number | null} durationSeconds
 */

/**
 * Resultado da inspeção leve de cabeçalho MP3 sem decode completo.
 * @typedef {Object} ResultadoInspecaoMp3
 * @property {boolean} ok
 * @property {CodigoRecurso | null} codigo
 * @property {string | null} mensagem
 * @property {NivelConfiancaMetadados} confianca
 * @property {'audio/mpeg'} mimeType
 * @property {number | null} sampleRate
 * @property {number | null} channels
 * @property {number | null} bitrateKbps
 * @property {number | null} originalFrames
 * @property {number | null} durationSeconds
 * @property {'xing-info' | 'estimado-cbr' | 'desconhecido'} origemDuracao
 */

/**
 * Resultado unificado da inspeção leve de uma fonte antes do decode.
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
 * Resultado da estimativa de orçamento antes de decodificar/alocar PCM.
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

/**
 * Normaliza MIME básico para checagem de formatos admitidos.
 * @param {string | null | undefined} mimeType
 * @returns {string}
 */
function normalizarMimeBasico(mimeType) {
    if (typeof mimeType !== 'string') return '';
    const base = mimeType.split(';')[0].trim().toLowerCase();
    if (base === 'audio/wave' || base === 'audio/x-wav' || base === 'audio/vnd.wave') return 'audio/wav';
    if (base === 'audio/mp3' || base === 'audio/x-mpeg') return 'audio/mpeg';
    return base;
}

/**
 * Verifica se o MIME informado é admitido na V1 do Studio (WAV PCM ou MP3).
 * @param {string | null | undefined} mimeType
 * @returns {boolean}
 */
export function ehFormatoAdmitidoV1(mimeType) {
    return FORMATOS_ADMITIDOS_V1.includes(normalizarMimeBasico(mimeType));
}

/**
 * Constrói a chave estável de uma variante PCM derivada no cache.
 * @param {{ hash: string, sampleRate: number, versaoConversor?: string }} chave
 * @returns {string}
 */
export function criarChaveDerivadoPcm({ hash, sampleRate, versaoConversor = VERSAO_CONVERSOR_PCM }) {
    return `${hash}@${sampleRate}@${versaoConversor}`;
}

/**
 * Estima a memória PCM residente em bytes: `quadros * canais * 4` (Float32).
 * Retorna `null` para parâmetros inválidos ou risco de overflow.
 * @param {number} quadros
 * @param {number} canais
 * @returns {number | null}
 */
export function estimarBytesPcm(quadros, canais) {
    if (!ehDuracaoQuadrosValida(quadros) || !ehInteiroSeguro(canais) || canais < 1 || canais > 32) {
        return null;
    }
    const bytes = quadros * canais * BYTES_POR_AMOSTRA_FLOAT32;
    if (!Number.isSafeInteger(bytes) || bytes <= 0) return null;
    return bytes;
}

/**
 * Orçamento de reprodução: PCM pinado no cache MAIS as cópias de `AudioBuffer` que o contexto de áudio
 * mantém (uma por fonte do plano, Float32 por canal). Avaliar antes de criar os buffers/tocar.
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
 * Orçamento de render offline: PCM pinado + cópias das fontes em `AudioBuffer` + buffer float de saída
 * (`quadrosSaida * canaisSaida * 4`) + bytes do WAV. Avaliar antes de criar o contexto offline.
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
    const base = estimarOrcamentoReproducao({ bytesPcmPinados: entrada.bytesPcmPinados, fontes: entrada.fontes, limiteBytesTrabalho: Number.MAX_SAFE_INTEGER });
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
 * Maior seleção de render (em quadros) que cabe quando as fontes ficam inteiras na memória: a decodificação é da
 * fonte completa, então PCM pinado e cópias em `AudioBuffer` são custo fixo; só a saída float e o WAV crescem
 * com a seleção. `ok: false` quando nem uma seleção mínima cabe depois do custo fixo.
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
    const base = estimarOrcamentoReproducao({ bytesPcmPinados: entrada.bytesPcmPinados, fontes: entrada.fontes, limiteBytesTrabalho: Number.MAX_SAFE_INTEGER });
    if (!base.ok) return { ok: false, motivo: 'decode-fontes-completas-nao-cabe', bytesFixos: null };
    const cabecalhoWav = 44;
    const porQuadro = entrada.canaisSaida * BYTES_POR_AMOSTRA_FLOAT32 + entrada.canaisSaida * 2;
    const maxQuadros = Math.floor((limite - base.bytesTotal - cabecalhoWav) / porQuadro);
    if (!(maxQuadros >= 1)) return { ok: false, motivo: 'decode-fontes-completas-nao-cabe', bytesFixos: base.bytesTotal };
    return { ok: true, maxQuadros, bytesFixos: base.bytesTotal };
}

/**
 * Estima o orçamento completo de uma operação de decode/conversão ANTES de alocar PCM.
 * Bloqueia explicitamente quando:
 * - formato não é admitido na V1;
 * - arquivo excede o teto de bytes para decode;
 * - taxa, canais ou duração (quadros) são desconhecidos;
 * - memória de trabalho excede o teto mesmo após evicção de entradas não-pinadas.
 *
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
    const bytesResidentes = Math.max(0, Number.isFinite(entrada.bytesResidentes) ? /** @type {number} */ (entrada.bytesResidentes) : 0);
    const bytesResidentesPinados = Math.max(
        0,
        Number.isFinite(entrada.bytesResidentesPinados) ? /** @type {number} */ (entrada.bytesResidentesPinados) : 0
    );
    const bytesArquivo = Number.isFinite(entrada.bytesArquivo) && entrada.bytesArquivo >= 0
        ? Math.floor(entrada.bytesArquivo)
        : NaN;

    const baseRecusa = {
        admitido: false,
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
    };

    if (entrada.mimeType !== undefined && !ehFormatoAdmitidoV1(entrada.mimeType)) {
        return {
            ...baseRecusa,
            codigo: CODIGOS_RECURSO.FORMATO_NAO_ADMITIDO,
            mensagem: `Formato "${entrada.mimeType || 'desconhecido'}" não admitido na V1 do Studio (apenas WAV PCM e MP3).`,
        };
    }

    if (!Number.isFinite(bytesArquivo) || bytesArquivo > limiteBytesArquivo) {
        return {
            ...baseRecusa,
            codigo: CODIGOS_RECURSO.ARQUIVO_ACIMA_DO_LIMITE,
            mensagem: `Arquivo de ${Number.isFinite(bytesArquivo) ? bytesArquivo : 'tamanho desconhecido'} bytes excede o limite de ${limiteBytesArquivo} bytes para decode.`,
        };
    }

    const taxa = entrada.sampleRate;
    const canais = entrada.canais;
    const quadros = entrada.quadros;

    if (!ehTaxaAmostragemValida(taxa) || !ehInteiroSeguro(canais) || canais < 1 || !ehDuracaoQuadrosValida(quadros)) {
        return {
            ...baseRecusa,
            codigo: CODIGOS_RECURSO.METADADOS_DESCONHECIDOS,
            mensagem: 'Taxa de amostragem, canais ou duração desconhecidos: decode bloqueado até inspeção confiável ou conversão externa.',
        };
    }

    const bytesPcmOriginal = estimarBytesPcm(quadros, canais);
    if (bytesPcmOriginal === null) {
        return {
            ...baseRecusa,
            codigo: CODIGOS_RECURSO.ORCAMENTO_EXCEDIDO,
            mensagem: 'Estimativa PCM excede limites inteiros seguros.',
        };
    }

    const taxaAlvo = ehTaxaAmostragemValida(entrada.sampleRateAlvo)
        ? /** @type {number} */ (entrada.sampleRateAlvo)
        : taxa;
    const quadrosSaida = taxaAlvo === taxa
        ? quadros
        : converterComprimentoEntreTaxas(quadros, taxa, taxaAlvo);
    const bytesPcmSaida =
        typeof entrada.bytesSaida === 'number' && Number.isFinite(entrada.bytesSaida) && entrada.bytesSaida >= 0
            ? Math.floor(entrada.bytesSaida)
            : (estimarBytesPcm(quadrosSaida, canais) ?? bytesPcmOriginal);

    const bytesDecodeComMargem = Math.ceil(bytesPcmOriginal * Math.max(1, fatorCopia));
    const bytesOperacao = bytesArquivo + bytesDecodeComMargem + bytesPcmSaida;
    const bytesTotalEstimado = bytesResidentes + bytesOperacao;
    const bytesTotalComEviccao = bytesResidentesPinados + bytesOperacao;

    if (bytesTotalComEviccao > limiteBytesTrabalho) {
        return {
            admitido: false,
            codigo: CODIGOS_RECURSO.ORCAMENTO_EXCEDIDO,
            mensagem: `Memória de trabalho estimada (${bytesTotalComEviccao} bytes com fontes pinadas) excede o teto de ${limiteBytesTrabalho} bytes.`,
            precisaEviccao: false,
            bytesALiberar: 0,
            bytesArquivo,
            bytesPcmOriginal,
            bytesDecodeComMargem,
            bytesPcmSaida,
            bytesResidentes,
            bytesResidentesPinados,
            bytesTotalEstimado,
            bytesTotalComEviccao,
            limiteBytesArquivo,
            limiteBytesTrabalho,
        };
    }

    const precisaEviccao = bytesTotalEstimado > limiteBytesTrabalho;
    return {
        admitido: true,
        codigo: null,
        mensagem: null,
        precisaEviccao,
        bytesALiberar: precisaEviccao ? bytesTotalEstimado - limiteBytesTrabalho : 0,
        bytesArquivo,
        bytesPcmOriginal,
        bytesDecodeComMargem,
        bytesPcmSaida,
        bytesResidentes,
        bytesResidentesPinados,
        bytesTotalEstimado,
        bytesTotalComEviccao,
        limiteBytesArquivo,
        limiteBytesTrabalho,
    };
}

/**
 * Cria um cache PCM LRU com suporte a pin das fontes em uso pelo transporte/render.
 * Fontes pinadas nunca são evictadas; se o conjunto simultâneo pinado + nova entrada
 * não couber no teto, a inserção é recusada antes de evictar qualquer item.
 *
 * @template T
 * @param {{ limiteBytes?: number }} [opcoes={}]
 */
export function criarCachePcmLru(opcoes = {}) {
    const limiteBytes =
        typeof opcoes.limiteBytes === 'number' && Number.isFinite(opcoes.limiteBytes) && opcoes.limiteBytes > 0
            ? Math.floor(opcoes.limiteBytes)
            : LIMITE_BYTES_TRABALHO_PCM;

    /**
     * @typedef {{
     *   chave: string,
     *   hash: string,
     *   sampleRate: number,
     *   versaoConversor: string,
     *   bytesPcm: number,
     *   valor: T,
     *   pins: Set<string>,
     * }} ItemCachePcm
     */

    /** @type {Map<string, ItemCachePcm>} */
    const entradas = new Map();

    /** @returns {number} */
    function calcularBytesUsados() {
        let total = 0;
        for (const item of entradas.values()) total += item.bytesPcm;
        return total;
    }

    /** @returns {number} */
    function calcularBytesPinados() {
        let total = 0;
        for (const item of entradas.values()) {
            if (item.pins.size > 0) total += item.bytesPcm;
        }
        return total;
    }

    /**
     * Obtém um valor do cache e o promove como mais recentemente usado (LRU).
     * @param {string} chave
     * @returns {T | null}
     */
    function obter(chave) {
        const item = entradas.get(chave);
        if (!item) return null;
        entradas.delete(chave);
        entradas.set(chave, item);
        return item.valor;
    }

    /**
     * Verifica existência sem alterar ordem LRU.
     * @param {string} chave
     * @returns {boolean}
     */
    function possui(chave) {
        return entradas.has(chave);
    }

    /**
     * Pina uma chave para um dono específico (ex.: `'transporte-1'` ou `'render-2'`).
     * @param {string} chave
     * @param {string} donoId
     * @returns {boolean}
     */
    function pinar(chave, donoId) {
        const item = entradas.get(chave);
        if (!item || !donoId) return false;
        item.pins.add(donoId);
        // Promove no LRU
        entradas.delete(chave);
        entradas.set(chave, item);
        return true;
    }

    /**
     * Remove o pin de um dono específico sobre a chave.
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
     * Verifica se a entrada está pinada por ao menos um dono.
     * @param {string} chave
     * @returns {boolean}
     */
    function estaPinada(chave) {
        return (entradas.get(chave)?.pins.size ?? 0) > 0;
    }

    /**
     * Insere ou atualiza uma entrada no cache respeitando o teto de bytes e os pins ativos.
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
        const bytesPcm = Number.isFinite(dados.bytesPcm) && dados.bytesPcm > 0
            ? Math.floor(dados.bytesPcm)
            : NaN;

        if (!Number.isFinite(bytesPcm) || bytesPcm > limiteBytes) {
            return {
                ok: false,
                codigo: CODIGOS_RECURSO.ORCAMENTO_EXCEDIDO,
                mensagem: `Variante PCM (${dados.bytesPcm} bytes) excede o limite total do cache (${limiteBytes} bytes).`,
                evictadas: [],
                bytesUsados: calcularBytesUsados(),
                bytesPinados: calcularBytesPinados(),
            };
        }

        const existente = entradas.get(dados.chave);
        const bytesExistentePinado = existente && existente.pins.size > 0 ? existente.bytesPcm : 0;
        const bytesPinadosSemEsta = calcularBytesPinados() - bytesExistentePinado;

        if (bytesPinadosSemEsta + bytesPcm > limiteBytes) {
            return {
                ok: false,
                codigo: CODIGOS_RECURSO.CACHE_PINADO_EXCEDIDO,
                mensagem: `Conjunto simultâneo pinado (${bytesPinadosSemEsta} bytes) + nova fonte (${bytesPcm} bytes) excede o limite de ${limiteBytes} bytes.`,
                evictadas: [],
                bytesUsados: calcularBytesUsados(),
                bytesPinados: calcularBytesPinados(),
            };
        }

        const pinsPreservados = existente ? new Set(existente.pins) : new Set();
        if (dados.donoPin) {
            pinsPreservados.add(dados.donoPin);
        }

        if (existente) {
            entradas.delete(dados.chave);
        }

        /** @type {string[]} */
        const evictadas = [];
        let usados = calcularBytesUsados();

        if (usados + bytesPcm > limiteBytes) {
            for (const [chaveCandidata, item] of entradas.entries()) {
                if (usados + bytesPcm <= limiteBytes) break;
                if (item.pins.size > 0) continue;
                entradas.delete(chaveCandidata);
                usados -= item.bytesPcm;
                evictadas.push(chaveCandidata);
            }
        }

        entradas.set(dados.chave, {
            chave: dados.chave,
            hash: dados.hash,
            sampleRate: dados.sampleRate,
            versaoConversor: dados.versaoConversor,
            bytesPcm,
            valor: dados.valor,
            pins: pinsPreservados,
        });

        return {
            ok: true,
            codigo: null,
            mensagem: null,
            evictadas,
            bytesUsados: calcularBytesUsados(),
            bytesPinados: calcularBytesPinados(),
        };
    }

    /**
     * Remove uma entrada específica do cache (recusa se estiver pinada, salvo `forcar: true`).
     * @param {string} chave
     * @param {{ forcar?: boolean }} [opcoesRemocao={}]
     * @returns {boolean}
     */
    function remover(chave, opcoesRemocao = {}) {
        const item = entradas.get(chave);
        if (!item) return false;
        if (item.pins.size > 0 && !opcoesRemocao.forcar) return false;
        return entradas.delete(chave);
    }

    /**
     * Remove todas as variantes associadas a um hash (respeitando pins salvo `forcar: true`).
     * @param {string} hash
     * @param {{ forcar?: boolean }} [opcoesRemocao={}]
     * @returns {number}
     */
    function removerPorHash(hash, opcoesRemocao = {}) {
        let removidas = 0;
        for (const [chave, item] of [...entradas.entries()]) {
            if (item.hash !== hash) continue;
            if (item.pins.size > 0 && !opcoesRemocao.forcar) continue;
            entradas.delete(chave);
            removidas += 1;
        }
        return removidas;
    }

    /**
     * Retorna resumo de ocupação do cache PCM.
     */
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
        return {
            limiteBytes,
            bytesUsados,
            bytesPinados,
            totalEntradas: entradas.size,
            totalPinadas,
        };
    }

    /** @returns {string[]} */
    function listarChaves() {
        return [...entradas.keys()];
    }

    function limpar() {
        entradas.clear();
    }

    return Object.freeze({
        obter,
        possui,
        pinar,
        despinar,
        estaPinada,
        inserir,
        remover,
        removerPorHash,
        obterResumo,
        listarChaves,
        limpar,
    });
}

/**
 * Lê 4 bytes ASCII de um `Uint8Array`.
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @returns {string}
 */
function lerFourCC(bytes, offset) {
    return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

/**
 * Inspeciona o cabeçalho de um arquivo WAV PCM (RIFF/WAVE) sem decodificar as amostras.
 * Suporta PCM inteiro (`audioFormat = 1`, 8/16/24/32-bit) e IEEE Float (`audioFormat = 3`, 32-bit).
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

    /** @type {number | null} */
    let audioFormat = null;
    /** @type {number | null} */
    let channels = null;
    /** @type {number | null} */
    let sampleRate = null;
    /** @type {number | null} */
    let blockAlign = null;
    /** @type {number | null} */
    let bitsPerSample = null;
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
            audioFormat = view.getUint16(payloadOffset, true);
            channels = view.getUint16(payloadOffset + 2, true);
            sampleRate = view.getUint32(payloadOffset + 4, true);
            blockAlign = view.getUint16(payloadOffset + 12, true);
            bitsPerSample = view.getUint16(payloadOffset + 14, true);
        } else if (chunkId === 'data') {
            dataOffset = payloadOffset;
            dataBytes = Math.min(chunkSize, Math.max(0, bytes.byteLength - payloadOffset));
            break;
        }

        // Chunks RIFF são alinhados em 2 bytes
        const avanco = chunkSize + (chunkSize % 2);
        if (avanco < 0 || payloadOffset + avanco <= offset) break;
        offset = payloadOffset + avanco;
    }

    if (audioFormat === null || channels === null || sampleRate === null || bitsPerSample === null || blockAlign === null) {
        return falha(CODIGOS_RECURSO.WAV_INVALIDO, 'Chunk fmt ausente no arquivo WAV.');
    }

    const ehPcmInteiro = audioFormat === 1 && (bitsPerSample === 8 || bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32);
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

// Tabelas MPEG para inspeção leve de cabeçalho MP3 (Layer III)
const TAXAS_MPEG1 = [44100, 48000, 32000];
const TAXAS_MPEG2 = [22050, 24000, 16000];
const TAXAS_MPEG25 = [11025, 12000, 8000];
const BITRATES_MPEG1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const BITRATES_MPEG2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];

/**
 * Inspeciona cabeçalho leve de um arquivo MP3 (ID3v2 + primeiro frame MPEG + Xing/Info se existir)
 * sem decodificar o áudio inteiro.
 * @param {Uint8Array} bytes
 * @returns {ResultadoInspecaoMp3}
 */
export function inspecionarCabecalhoMp3(bytes) {
    const falha = (/** @type {string} */ mensagem) => ({
        ok: false,
        codigo: CODIGOS_RECURSO.MP3_SEM_CABECALHO_VALIDO,
        mensagem,
        confianca: /** @type {const} */ ('desconhecido'),
        mimeType: /** @type {const} */ ('audio/mpeg'),
        sampleRate: null,
        channels: null,
        bitrateKbps: null,
        originalFrames: null,
        durationSeconds: null,
        origemDuracao: /** @type {const} */ ('desconhecido'),
    });

    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 4) {
        return falha('Arquivo MP3 curto demais para conter cabeçalho MPEG.');
    }

    let inicioAudio = 0;
    // Pula tag ID3v2 se presente
    if (bytes.byteLength >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
        const tamanhoTag =
            ((bytes[6] & 0x7f) << 21) |
            ((bytes[7] & 0x7f) << 14) |
            ((bytes[8] & 0x7f) << 7) |
            (bytes[9] & 0x7f);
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

        // Exige versão válida (!= 1), Layer III (layerBits === 1), taxa válida (!= 3)
        if (versaoBits === 1 || layerBits !== 1 || taxaIdx === 3 || bitrateIdx === 0 || bitrateIdx === 15) {
            continue;
        }

        const ehMpeg1 = versaoBits === 3;
        const sampleRate = ehMpeg1
            ? TAXAS_MPEG1[taxaIdx]
            : (versaoBits === 2 ? TAXAS_MPEG2[taxaIdx] : TAXAS_MPEG25[taxaIdx]);
        const bitrateKbps = ehMpeg1 ? BITRATES_MPEG1_L3[bitrateIdx] : BITRATES_MPEG2_L3[bitrateIdx];
        const channels = channelMode === 3 ? 1 : 2;
        const amostrasPorFrame = ehMpeg1 ? 1152 : 576;

        // Procura cabeçalho Xing/Info para contagem de frames VBR/CBR
        const sideInfoSize = ehMpeg1 ? (channels === 1 ? 17 : 32) : (channels === 1 ? 9 : 17);
        const xingOffset = i + 4 + sideInfoSize;

        if (xingOffset + 12 <= bytes.byteLength) {
            const tag = lerFourCC(bytes, xingOffset);
            if (tag === 'Xing' || tag === 'Info') {
                const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                const flags = view.getUint32(xingOffset + 4, false);
                if ((flags & 0x01) !== 0) {
                    const totalFramesMpeg = view.getUint32(xingOffset + 8, false);
                    if (totalFramesMpeg > 0) {
                        const originalFrames = totalFramesMpeg * amostrasPorFrame;
                        return {
                            ok: true,
                            codigo: null,
                            mensagem: null,
                            confianca: 'declarado',
                            mimeType: 'audio/mpeg',
                            sampleRate,
                            channels,
                            bitrateKbps,
                            originalFrames,
                            durationSeconds: originalFrames / sampleRate,
                            origemDuracao: 'xing-info',
                        };
                    }
                }
            }
        }

        // Fallback leve: estimativa CBR baseada no tamanho restante do payload
        const bytesPayload = Math.max(0, bytes.byteLength - i);
        const duracaoEstimada = bitrateKbps > 0 ? (bytesPayload * 8) / (bitrateKbps * 1000) : null;
        const originalFrames = duracaoEstimada && duracaoEstimada > 0
            ? Math.max(1, Math.round(duracaoEstimada * sampleRate))
            : null;

        return {
            ok: true,
            codigo: null,
            mensagem: null,
            confianca: originalFrames ? 'declarado' : 'desconhecido',
            mimeType: 'audio/mpeg',
            sampleRate,
            channels,
            bitrateKbps,
            originalFrames,
            durationSeconds: originalFrames ? originalFrames / sampleRate : null,
            origemDuracao: originalFrames ? 'estimado-cbr' : 'desconhecido',
        };
    }

    return falha('Não foi possível localizar cabeçalho de frame MPEG Layer III válido.');
}

/**
 * Inspeciona metadados de uma fonte de áudio sem decodificação completa,
 * distinguindo explicitamente metadados declarados vs. verificados.
 *
 * @param {Uint8Array} bytes
 * @param {{ mimeType: string, declarados?: Partial<MetadadosTempoAudio> | null }} opcoes
 * @returns {ResultadoInspecaoFonte}
 */
export function inspecionarMetadadosAudio(bytes, opcoes) {
    const mime = normalizarMimeBasico(opcoes.mimeType);
    const declaradosEntrada = opcoes.declarados ?? {};

    /** @type {MetadadosTempoAudio} */
    const declaradosBase = {
        sampleRate: ehTaxaAmostragemValida(declaradosEntrada.sampleRate) ? declaradosEntrada.sampleRate : null,
        channels: ehInteiroSeguro(declaradosEntrada.channels) && declaradosEntrada.channels > 0 ? declaradosEntrada.channels : null,
        originalFrames: ehDuracaoQuadrosValida(declaradosEntrada.originalFrames) ? declaradosEntrada.originalFrames : null,
        durationSeconds:
            typeof declaradosEntrada.durationSeconds === 'number' &&
            Number.isFinite(declaradosEntrada.durationSeconds) &&
            declaradosEntrada.durationSeconds > 0
                ? declaradosEntrada.durationSeconds
                : null,
    };

    if (!ehFormatoAdmitidoV1(mime)) {
        return {
            formatoAdmitido: false,
            mimeType: mime || 'application/octet-stream',
            confianca: 'desconhecido',
            declarados: declaradosBase,
            verificados: null,
            codigo: CODIGOS_RECURSO.FORMATO_NAO_ADMITIDO,
            mensagem: `Formato "${mime || 'desconhecido'}" não admitido na V1 do Studio (apenas WAV PCM e MP3).`,
        };
    }

    if (mime === 'audio/wav') {
        const wav = inspecionarCabecalhoWav(bytes);
        if (!wav.ok) {
            return {
                formatoAdmitido: true,
                mimeType: 'audio/wav',
                confianca: 'desconhecido',
                declarados: declaradosBase,
                verificados: null,
                codigo: wav.codigo,
                mensagem: wav.mensagem,
                detalhesWav: wav,
            };
        }

        /** @type {MetadadosTempoAudio} */
        const verificados = {
            sampleRate: wav.sampleRate,
            channels: wav.channels,
            originalFrames: wav.originalFrames,
            durationSeconds: wav.durationSeconds,
        };

        return {
            formatoAdmitido: true,
            mimeType: 'audio/wav',
            confianca: 'verificado',
            declarados: {
                sampleRate: declaradosBase.sampleRate ?? wav.sampleRate,
                channels: declaradosBase.channels ?? wav.channels,
                originalFrames: declaradosBase.originalFrames ?? wav.originalFrames,
                durationSeconds: declaradosBase.durationSeconds ?? wav.durationSeconds,
            },
            verificados,
            codigo: null,
            mensagem: null,
            detalhesWav: wav,
        };
    }

    // MP3: cabeçalho fornece metadados declarados/estimados; verificação exata só ocorre após decode completo.
    const mp3 = inspecionarCabecalhoMp3(bytes);
    if (!mp3.ok) {
        return {
            formatoAdmitido: true,
            mimeType: 'audio/mpeg',
            confianca: 'desconhecido',
            declarados: declaradosBase,
            verificados: null,
            codigo: mp3.codigo,
            mensagem: mp3.mensagem,
            detalhesMp3: mp3,
        };
    }

    return {
        formatoAdmitido: true,
        mimeType: 'audio/mpeg',
        confianca: mp3.confianca,
        declarados: {
            sampleRate: mp3.sampleRate ?? declaradosBase.sampleRate,
            channels: mp3.channels ?? declaradosBase.channels,
            originalFrames: mp3.originalFrames ?? declaradosBase.originalFrames,
            durationSeconds: mp3.durationSeconds ?? declaradosBase.durationSeconds,
        },
        verificados: null,
        codigo: null,
        mensagem: null,
        detalhesMp3: mp3,
    };
}

export { TAXA_AMOSTRAGEM_PADRAO };
