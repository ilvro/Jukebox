// @ts-check
// Leitor e escritor ZIP padrão (STORE na escrita; STORE e DEFLATE defensivo na leitura).
// Domínio puro, sem DOM nem dependências externas, com limites explícitos contra zip bombs e traversal.

export const METODO_ZIP = Object.freeze({ STORE: /** @type {const} */ (0), DEFLATE: /** @type {const} */ (8) });

export const LIMITE_ENTRADAS_PACOTE = 256;
export const LIMITE_BYTES_ENTRADA_PACOTE = 32 * 1024 * 1024; // 32 MiB por entrada
export const LIMITE_BYTES_TOTAL_PACOTE = 128 * 1024 * 1024; // 128 MiB acumulados descomprimidos

export const CODIGOS_ZIP = Object.freeze({
    ZIP_INVALIDO: /** @type {const} */ ('ZIP_INVALIDO'),
    ZIP_TRUNCADO: /** @type {const} */ ('ZIP_TRUNCADO'),
    EOCD_NAO_ENCONTRADO: /** @type {const} */ ('EOCD_NAO_ENCONTRADO'),
    METODO_NAO_SUPORTADO: /** @type {const} */ ('METODO_NAO_SUPORTADO'),
    CAMINHO_INVALIDO: /** @type {const} */ ('CAMINHO_INVALIDO'),
    ENTRADA_DUPLICADA: /** @type {const} */ ('ENTRADA_DUPLICADA'),
    LIMITE_ENTRADAS_EXCEDIDO: /** @type {const} */ ('LIMITE_ENTRADAS_EXCEDIDO'),
    LIMITE_ENTRADA_EXCEDIDO: /** @type {const} */ ('LIMITE_ENTRADA_EXCEDIDO'),
    LIMITE_TOTAL_EXCEDIDO: /** @type {const} */ ('LIMITE_TOTAL_EXCEDIDO'),
    CRC_DIVERGENTE: /** @type {const} */ ('CRC_DIVERGENTE'),
    TAMANHO_DIVERGENTE: /** @type {const} */ ('TAMANHO_DIVERGENTE'),
    DEFLATE_INDISPONIVEL: /** @type {const} */ ('DEFLATE_INDISPONIVEL'),
    ABORTADO: /** @type {const} */ ('ABORTADO'),
});

/** @typedef {typeof CODIGOS_ZIP[keyof typeof CODIGOS_ZIP]} CodigoZip */
/** @typedef {{ caminho: string, dados: Uint8Array, data?: Date }} EntradaZipEscrita */
/** @typedef {{ limiteEntradas?: number, limiteBytesEntrada?: number, limiteBytesTotal?: number }} OpcoesLimitesZip */
/**
 * @typedef {{
 *   caminho: string, metodo: 0 | 8, crc32: number, tamanhoComprimido: number,
 *   tamanhoDescomprimido: number, offsetCabecalhoLocal: number, dataStart: number, dataEnd: number,
 * }} EntradaZipIndexada
 */
/** @typedef {{ entradas: EntradaZipIndexada[], porCaminho: Map<string, EntradaZipIndexada>, totalEntradas: number, totalBytesDescomprimidosDeclarados: number }} IndiceZip */

const ASSINATURA_LFH = 0x04034b50;
const ASSINATURA_CDH = 0x02014b50;
const ASSINATURA_EOCD = 0x06054b50;
const FLAG_CRIPTOGRAFADO = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
const MAX_COMENTARIO_EOCD = 0xffff;
const MAX_UINT32 = 0xffffffff;
const DATA_PADRAO_ZIP = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));

const encoderUtf8 = new TextEncoder();
const decoderUtf8 = new TextDecoder('utf-8', { fatal: true });

const TABELA_CRC32 = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let b = 0; b < 8; b += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[i] = c >>> 0;
    }
    return t;
})();

export class ErroZip extends Error {
    /**
     * @param {CodigoZip} codigo
     * @param {string} mensagem
     * @param {{ caminho?: string, causa?: unknown }} [opcoes={}]
     */
    constructor(codigo, mensagem, opcoes = {}) {
        super(mensagem);
        this.name = codigo === CODIGOS_ZIP.ABORTADO ? 'AbortError' : 'ErroZip';
        this.codigo = codigo;
        this.caminho = opcoes.caminho ?? null;
        if (opcoes.causa !== undefined) this.cause = opcoes.causa;
    }
}

/** @param {Uint8Array} bytes @returns {number} */
export function calcularCrc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.byteLength; i += 1) crc = TABELA_CRC32[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Valida caminho relativo interno do ZIP contra traversal, absolutos, barras invertidas e NUL.
 * @param {unknown} caminho
 * @returns {{ valido: true, caminho: string } | { valido: false, motivo: string }}
 */
export function validarCaminhoZip(caminho) {
    if (typeof caminho !== 'string' || caminho.length === 0) return { valido: false, motivo: 'Caminho vazio no ZIP.' };
    if (caminho.length > 512) return { valido: false, motivo: 'Caminho excede o comprimento máximo permitido.' };
    if (/[\x00-\x1f\x7f]/.test(caminho)) return { valido: false, motivo: 'Caminho contém caracteres de controle ou NUL.' };
    if (caminho.includes('\\')) return { valido: false, motivo: 'Caminho contém barra invertida (\\).' };
    if (caminho.startsWith('/') || caminho.endsWith('/')) return { valido: false, motivo: 'Caminho absoluto ou diretório não permitido.' };
    if (/^[a-zA-Z]:/.test(caminho)) return { valido: false, motivo: 'Caminho com unidade de disco não permitido.' };
    for (const seg of caminho.split('/')) {
        if (seg.length === 0 || seg === '.' || seg === '..') {
            return { valido: false, motivo: `Segmento inválido no caminho: "${caminho}".` };
        }
    }
    return { valido: true, caminho };
}

/** @param {OpcoesLimitesZip | undefined} opcoes */
function normalizarLimites(opcoes) {
    return {
        limiteEntradas: opcoes?.limiteEntradas ?? LIMITE_ENTRADAS_PACOTE,
        limiteBytesEntrada: opcoes?.limiteBytesEntrada ?? LIMITE_BYTES_ENTRADA_PACOTE,
        limiteBytesTotal: opcoes?.limiteBytesTotal ?? LIMITE_BYTES_TOTAL_PACOTE,
    };
}

/** @param {Date} data */
function paraDataHoraDos(data) {
    const ano = Math.min(2107, Math.max(1980, data.getUTCFullYear()));
    return {
        dosData: ((ano - 1980) << 9) | ((data.getUTCMonth() + 1) << 5) | data.getUTCDate(),
        dosHora: (data.getUTCHours() << 11) | (data.getUTCMinutes() << 5) | (data.getUTCSeconds() >> 1),
    };
}

/**
 * Empacota entradas em um ZIP padrão (método STORE = 0, determinístico).
 * @param {EntradaZipEscrita[]} entradas
 * @param {OpcoesLimitesZip} [opcoes={}]
 * @returns {Uint8Array}
 */
export function criarZip(entradas, opcoes = {}) {
    if (!Array.isArray(entradas)) throw new ErroZip(CODIGOS_ZIP.ZIP_INVALIDO, 'Lista de entradas inválida para criação do ZIP.');
    const limites = normalizarLimites(opcoes);
    if (entradas.length > limites.limiteEntradas) {
        throw new ErroZip(CODIGOS_ZIP.LIMITE_ENTRADAS_EXCEDIDO, `Pacote excede o limite de ${limites.limiteEntradas} entradas.`);
    }

    /** @type {Set<string>} */
    const vistos = new Set();
    /** @type {Array<{ nomeBytes: Uint8Array, dados: Uint8Array, crc: number, dosHora: number, dosData: number, offset: number }>} */
    const prep = [];
    let totalDados = 0;
    let offsetLocal = 0;
    let tamanhoCd = 0;

    for (const item of entradas) {
        const val = validarCaminhoZip(item?.caminho);
        if (!val.valido) throw new ErroZip(CODIGOS_ZIP.CAMINHO_INVALIDO, val.motivo, { caminho: String(item?.caminho ?? '') });
        if (vistos.has(val.caminho)) throw new ErroZip(CODIGOS_ZIP.ENTRADA_DUPLICADA, `Entrada duplicada no ZIP: "${val.caminho}".`, { caminho: val.caminho });
        vistos.add(val.caminho);

        const dados = item.dados instanceof Uint8Array ? item.dados : new Uint8Array(0);
        if (dados.byteLength > limites.limiteBytesEntrada) {
            throw new ErroZip(CODIGOS_ZIP.LIMITE_ENTRADA_EXCEDIDO, `Entrada "${val.caminho}" excede o limite por entrada.`, { caminho: val.caminho });
        }
        totalDados += dados.byteLength;
        if (totalDados > limites.limiteBytesTotal) {
            throw new ErroZip(CODIGOS_ZIP.LIMITE_TOTAL_EXCEDIDO, `Tamanho acumulado (${totalDados} B) excede o limite total do pacote.`);
        }

        const nomeBytes = encoderUtf8.encode(val.caminho);
        const { dosHora, dosData } = paraDataHoraDos(item.data instanceof Date ? item.data : DATA_PADRAO_ZIP);
        prep.push({ nomeBytes, dados, crc: calcularCrc32(dados), dosHora, dosData, offset: offsetLocal });
        offsetLocal += 30 + nomeBytes.byteLength + dados.byteLength;
        tamanhoCd += 46 + nomeBytes.byteLength;
    }

    if (offsetLocal > MAX_UINT32 || tamanhoCd > MAX_UINT32 || prep.length > 0xffff) {
        throw new ErroZip(CODIGOS_ZIP.LIMITE_TOTAL_EXCEDIDO, 'Pacote excede os limites do formato ZIP32.');
    }

    const saida = new Uint8Array(offsetLocal + tamanhoCd + 22);
    const v = new DataView(saida.buffer, saida.byteOffset, saida.byteLength);

    for (const p of prep) {
        const o = p.offset;
        v.setUint32(o, ASSINATURA_LFH, true);
        v.setUint16(o + 4, 20, true);
        v.setUint16(o + 6, FLAG_UTF8, true);
        v.setUint16(o + 8, METODO_ZIP.STORE, true);
        v.setUint16(o + 10, p.dosHora, true);
        v.setUint16(o + 12, p.dosData, true);
        v.setUint32(o + 14, p.crc, true);
        v.setUint32(o + 18, p.dados.byteLength, true);
        v.setUint32(o + 22, p.dados.byteLength, true);
        v.setUint16(o + 26, p.nomeBytes.byteLength, true);
        v.setUint16(o + 28, 0, true);
        saida.set(p.nomeBytes, o + 30);
        saida.set(p.dados, o + 30 + p.nomeBytes.byteLength);
    }

    let oCd = offsetLocal;
    for (const p of prep) {
        v.setUint32(oCd, ASSINATURA_CDH, true);
        v.setUint16(oCd + 4, 20, true);
        v.setUint16(oCd + 6, 20, true);
        v.setUint16(oCd + 8, FLAG_UTF8, true);
        v.setUint16(oCd + 10, METODO_ZIP.STORE, true);
        v.setUint16(oCd + 12, p.dosHora, true);
        v.setUint16(oCd + 14, p.dosData, true);
        v.setUint32(oCd + 16, p.crc, true);
        v.setUint32(oCd + 20, p.dados.byteLength, true);
        v.setUint32(oCd + 24, p.dados.byteLength, true);
        v.setUint16(oCd + 28, p.nomeBytes.byteLength, true);
        v.setUint32(oCd + 42, p.offset, true);
        saida.set(p.nomeBytes, oCd + 46);
        oCd += 46 + p.nomeBytes.byteLength;
    }

    v.setUint32(oCd, ASSINATURA_EOCD, true);
    v.setUint16(oCd + 8, prep.length, true);
    v.setUint16(oCd + 10, prep.length, true);
    v.setUint32(oCd + 12, tamanhoCd, true);
    v.setUint32(oCd + 16, offsetLocal, true);
    return saida;
}

/** @param {Uint8Array} bytes @param {DataView} view */
function localizarEocd(bytes, view) {
    const len = bytes.byteLength;
    if (len < 22) throw new ErroZip(CODIGOS_ZIP.ZIP_TRUNCADO, 'Arquivo menor que o tamanho mínimo de um ZIP (22 bytes).');
    const minPos = Math.max(0, len - 22 - MAX_COMENTARIO_EOCD);
    for (let pos = len - 22; pos >= minPos; pos -= 1) {
        if (view.getUint32(pos, true) === ASSINATURA_EOCD && pos + 22 + view.getUint16(pos + 20, true) === len) return pos;
    }
    throw new ErroZip(CODIGOS_ZIP.EOCD_NAO_ENCONTRADO, 'Assinatura EOCD do ZIP não encontrada.');
}

/**
 * Inspeciona e valida Central Directory e Local File Headers ANTES de extrair qualquer dado.
 * @param {Uint8Array | ArrayBuffer} entrada
 * @param {OpcoesLimitesZip} [opcoes={}]
 * @returns {IndiceZip}
 */
export function inspecionarZip(entrada, opcoes = {}) {
    const bytes = entrada instanceof Uint8Array ? entrada : (entrada instanceof ArrayBuffer ? new Uint8Array(entrada) : null);
    if (!bytes) throw new ErroZip(CODIGOS_ZIP.ZIP_INVALIDO, 'Entrada do ZIP deve ser Uint8Array ou ArrayBuffer.');

    const limites = normalizarLimites(opcoes);
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const eocdPos = localizarEocd(bytes, v);

    const discoAtual = v.getUint16(eocdPos + 4, true);
    const discoCd = v.getUint16(eocdPos + 6, true);
    const entradasNoDisco = v.getUint16(eocdPos + 8, true);
    const totalEntradas = v.getUint16(eocdPos + 10, true);
    const tamanhoCd = v.getUint32(eocdPos + 12, true);
    const offsetCd = v.getUint32(eocdPos + 16, true);

    if (discoAtual !== 0 || discoCd !== 0 || entradasNoDisco !== totalEntradas) {
        throw new ErroZip(CODIGOS_ZIP.ZIP_INVALIDO, 'Arquivos ZIP divididos em múltiplos discos não são suportados.');
    }
    if (totalEntradas === 0xffff || tamanhoCd === MAX_UINT32 || offsetCd === MAX_UINT32) {
        throw new ErroZip(CODIGOS_ZIP.ZIP_INVALIDO, 'ZIP64 não é suportado pelo formato de pacote.');
    }
    if (totalEntradas > limites.limiteEntradas) {
        throw new ErroZip(CODIGOS_ZIP.LIMITE_ENTRADAS_EXCEDIDO, `Pacote contém ${totalEntradas} entradas (limite: ${limites.limiteEntradas}).`);
    }
    if (offsetCd + tamanhoCd > eocdPos) throw new ErroZip(CODIGOS_ZIP.ZIP_TRUNCADO, 'Central Directory excede os limites do ZIP.');

    /** @type {EntradaZipIndexada[]} */
    const entradas = [];
    /** @type {Map<string, EntradaZipIndexada>} */
    const porCaminho = new Map();
    let totalDeclarado = 0;
    let pos = offsetCd;
    const fimCd = offsetCd + tamanhoCd;

    for (let i = 0; i < totalEntradas; i += 1) {
        if (pos + 46 > fimCd) throw new ErroZip(CODIGOS_ZIP.ZIP_TRUNCADO, 'Cabeçalho do Central Directory truncado.');
        if (v.getUint32(pos, true) !== ASSINATURA_CDH) throw new ErroZip(CODIGOS_ZIP.ZIP_INVALIDO, 'Assinatura inválida no Central Directory.');

        const flags = v.getUint16(pos + 8, true);
        const metodo = v.getUint16(pos + 10, true);
        const crc32 = v.getUint32(pos + 16, true);
        const tamanhoComprimido = v.getUint32(pos + 20, true);
        const tamanhoDescomprimido = v.getUint32(pos + 24, true);
        const tamNome = v.getUint16(pos + 28, true);
        const tamExtra = v.getUint16(pos + 30, true);
        const tamComentario = v.getUint16(pos + 32, true);
        const offsetLocal = v.getUint32(pos + 42, true);
        const fimRegistro = pos + 46 + tamNome + tamExtra + tamComentario;

        if (fimRegistro > fimCd) throw new ErroZip(CODIGOS_ZIP.ZIP_TRUNCADO, 'Entrada do Central Directory truncada.');
        if ((flags & FLAG_CRIPTOGRAFADO) !== 0) throw new ErroZip(CODIGOS_ZIP.ZIP_INVALIDO, 'Entradas criptografadas não são suportadas.');
        if (metodo !== METODO_ZIP.STORE && metodo !== METODO_ZIP.DEFLATE) {
            throw new ErroZip(CODIGOS_ZIP.METODO_NAO_SUPORTADO, `Método de compressão ZIP não suportado: ${metodo}.`);
        }

        const nomeBytesCd = bytes.subarray(pos + 46, pos + 46 + tamNome);
        let caminhoBruto;
        try {
            caminhoBruto = decoderUtf8.decode(nomeBytesCd);
        } catch (causa) {
            throw new ErroZip(CODIGOS_ZIP.CAMINHO_INVALIDO, 'Nome de arquivo no ZIP não é UTF-8 válido.', { causa });
        }

        const val = validarCaminhoZip(caminhoBruto);
        if (!val.valido) throw new ErroZip(CODIGOS_ZIP.CAMINHO_INVALIDO, val.motivo, { caminho: caminhoBruto });
        if (porCaminho.has(val.caminho)) throw new ErroZip(CODIGOS_ZIP.ENTRADA_DUPLICADA, `Entrada duplicada no ZIP: "${val.caminho}".`, { caminho: val.caminho });
        if (tamanhoDescomprimido > limites.limiteBytesEntrada) {
            throw new ErroZip(CODIGOS_ZIP.LIMITE_ENTRADA_EXCEDIDO, `Entrada "${val.caminho}" excede o limite por entrada (${limites.limiteBytesEntrada} B).`, { caminho: val.caminho });
        }
        totalDeclarado += tamanhoDescomprimido;
        if (totalDeclarado > limites.limiteBytesTotal) {
            throw new ErroZip(CODIGOS_ZIP.LIMITE_TOTAL_EXCEDIDO, `Tamanho descomprimido declarado (${totalDeclarado} B) excede o limite (${limites.limiteBytesTotal} B).`);
        }
        if (metodo === METODO_ZIP.STORE && tamanhoComprimido !== tamanhoDescomprimido) {
            throw new ErroZip(CODIGOS_ZIP.TAMANHO_DIVERGENTE, `Entrada STORE "${val.caminho}" tem tamanhos divergentes.`, { caminho: val.caminho });
        }

        if (offsetLocal + 30 > offsetCd) throw new ErroZip(CODIGOS_ZIP.ZIP_TRUNCADO, `LFH truncado para "${val.caminho}".`, { caminho: val.caminho });
        if (v.getUint32(offsetLocal, true) !== ASSINATURA_LFH) throw new ErroZip(CODIGOS_ZIP.ZIP_INVALIDO, `Assinatura LFH inválida em "${val.caminho}".`, { caminho: val.caminho });
        const lfhFlags = v.getUint16(offsetLocal + 6, true);
        const lfhMetodo = v.getUint16(offsetLocal + 8, true);
        const lfhTamNome = v.getUint16(offsetLocal + 26, true);
        const lfhTamExtra = v.getUint16(offsetLocal + 28, true);
        const dataStart = offsetLocal + 30 + lfhTamNome + lfhTamExtra;
        const dataEnd = dataStart + tamanhoComprimido;

        if (lfhMetodo !== metodo || dataStart > offsetCd || dataEnd > offsetCd) {
            throw new ErroZip(CODIGOS_ZIP.ZIP_TRUNCADO, `Dados ou método inconsistentes em "${val.caminho}".`, { caminho: val.caminho });
        }
        if (lfhTamNome !== tamNome || bytes.subarray(offsetLocal + 30, offsetLocal + 30 + lfhTamNome).some((b, idx) => b !== nomeBytesCd[idx])) {
            throw new ErroZip(CODIGOS_ZIP.ZIP_INVALIDO, `Nome LFH diverge do Central Directory em "${val.caminho}".`, { caminho: val.caminho });
        }
        if ((lfhFlags & FLAG_DATA_DESCRIPTOR) === 0) {
            if (v.getUint32(offsetLocal + 14, true) !== crc32 || v.getUint32(offsetLocal + 18, true) !== tamanhoComprimido || v.getUint32(offsetLocal + 22, true) !== tamanhoDescomprimido) {
                throw new ErroZip(CODIGOS_ZIP.ZIP_INVALIDO, `Metadados LFH divergem do Central Directory em "${val.caminho}".`, { caminho: val.caminho });
            }
        }

        /** @type {EntradaZipIndexada} */
        const item = { caminho: val.caminho, metodo, crc32, tamanhoComprimido, tamanhoDescomprimido, offsetCabecalhoLocal: offsetLocal, dataStart, dataEnd };
        entradas.push(item);
        porCaminho.set(item.caminho, item);
        pos = fimRegistro;
    }

    return { entradas, porCaminho, totalEntradas: entradas.length, totalBytesDescomprimidosDeclarados: totalDeclarado };
}

/**
 * Descomprime DEFLATE-raw com teto real em streaming (barra zip bombs mesmo com cabeçalho mentiroso).
 * @param {Uint8Array} comprimido @param {number} limiteEntrada @param {number} limiteRestante
 * @param {string} caminho @param {AbortSignal | undefined} signal
 */
async function descomprimirDeflateLimitado(comprimido, limiteEntrada, limiteRestante, caminho, signal) {
    if (typeof globalThis.DecompressionStream !== 'function') {
        throw new ErroZip(CODIGOS_ZIP.DEFLATE_INDISPONIVEL, 'DecompressionStream indisponível para entradas DEFLATE.', { caminho });
    }
    const teto = Math.min(limiteEntrada, limiteRestante);
    const ds = new globalThis.DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    const reader = ds.readable.getReader();

    const escrita = (async () => {
        try {
            for (let o = 0; o < comprimido.byteLength; o += 65536) {
                if (signal?.aborted) break;
                await writer.write(comprimido.slice(o, Math.min(o + 65536, comprimido.byteLength)));
            }
            await writer.close();
        } catch { /* cancelamento pela leitura quando teto estoura */ }
    })();

    /** @type {Uint8Array[]} */
    const pedacos = [];
    let totalLido = 0;
    try {
        while (true) {
            if (signal?.aborted) {
                await reader.cancel().catch(() => {});
                throw new ErroZip(CODIGOS_ZIP.ABORTADO, 'Extração do pacote cancelada.', { caminho, causa: signal.reason });
            }
            const { value, done } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            totalLido += value.byteLength;
            if (totalLido > teto) {
                await reader.cancel().catch(() => {});
                const estourouTotal = limiteRestante < limiteEntrada || totalLido > limiteRestante;
                throw new ErroZip(
                    estourouTotal ? CODIGOS_ZIP.LIMITE_TOTAL_EXCEDIDO : CODIGOS_ZIP.LIMITE_ENTRADA_EXCEDIDO,
                    `Entrada "${caminho}" excedeu o limite real de bytes descomprimidos (${teto} B).`,
                    { caminho }
                );
            }
            pedacos.push(value);
        }
    } catch (erro) {
        if (erro instanceof ErroZip) throw erro;
        throw new ErroZip(CODIGOS_ZIP.ZIP_INVALIDO, `Fluxo DEFLATE inválido em "${caminho}".`, { caminho, causa: erro });
    } finally {
        await escrita;
    }

    const saida = new Uint8Array(totalLido);
    let offset = 0;
    for (const p of pedacos) { saida.set(p, offset); offset += p.byteLength; }
    return saida;
}

/**
 * Extrai uma única entrada do ZIP verificando teto real, tamanho e CRC-32.
 * @param {Uint8Array} bytesZip
 * @param {EntradaZipIndexada} entrada
 * @param {{ limiteBytesEntrada?: number, limiteBytesRestantes?: number, signal?: AbortSignal }} [opcoes={}]
 * @returns {Promise<Uint8Array>}
 */
export async function extrairEntradaZip(bytesZip, entrada, opcoes = {}) {
    if (opcoes.signal?.aborted) {
        throw new ErroZip(CODIGOS_ZIP.ABORTADO, 'Extração do pacote cancelada.', { caminho: entrada.caminho, causa: opcoes.signal.reason });
    }
    const limiteEntrada = opcoes.limiteBytesEntrada ?? LIMITE_BYTES_ENTRADA_PACOTE;
    const limiteRestante = opcoes.limiteBytesRestantes ?? LIMITE_BYTES_TOTAL_PACOTE;
    const fatia = bytesZip.subarray(entrada.dataStart, entrada.dataEnd);

    /** @type {Uint8Array} */
    let dados;
    if (entrada.metodo === METODO_ZIP.STORE) {
        if (fatia.byteLength > limiteEntrada) {
            throw new ErroZip(CODIGOS_ZIP.LIMITE_ENTRADA_EXCEDIDO, `Entrada "${entrada.caminho}" excede o limite por entrada.`, { caminho: entrada.caminho });
        }
        if (fatia.byteLength > limiteRestante) {
            throw new ErroZip(CODIGOS_ZIP.LIMITE_TOTAL_EXCEDIDO, `Entrada "${entrada.caminho}" excede o orçamento restante.`, { caminho: entrada.caminho });
        }
        dados = bytesZip.slice(entrada.dataStart, entrada.dataEnd);
    } else {
        dados = await descomprimirDeflateLimitado(fatia, limiteEntrada, limiteRestante, entrada.caminho, opcoes.signal);
    }

    if (dados.byteLength !== entrada.tamanhoDescomprimido) {
        throw new ErroZip(CODIGOS_ZIP.TAMANHO_DIVERGENTE, `Tamanho real de "${entrada.caminho}" diverge do declarado.`, { caminho: entrada.caminho });
    }
    if (calcularCrc32(dados) !== entrada.crc32) {
        throw new ErroZip(CODIGOS_ZIP.CRC_DIVERGENTE, `CRC-32 divergente em "${entrada.caminho}".`, { caminho: entrada.caminho });
    }
    return dados;
}
