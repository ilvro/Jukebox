// @ts-check
// Codificação WAV PCM 16-bit little-endian e pré-análise de pico do Studio (ST11a). Domínio puro.
//
// Quantização (V1, sem dither): `v = x * 32768`, arredondado ao inteiro mais próximo com empates em direção
// a +infinito (`Math.round`), e saturado em [-32768, 32767]. NaN vira 0. Portanto +1,0 satura em 32767,
// -1,0 vale exatamente -32768 e amostras fora de [-1, 32767/32768] são clipping (saturam).
// Cabeçalho RIFF/WAVE canônico de 44 bytes; sem RF64: o tamanho de 32 bits é validado antes de alocar.

export const BYTES_CABECALHO_WAV = 44;
export const MAX_UINT32 = 0xffffffff;
export const PCM16_MIN = -32768;
export const PCM16_MAX = 32767;

export const CODIGOS_WAV = Object.freeze({
    PARAMETRO_INVALIDO: 'WAV_PARAMETRO_INVALIDO',
    RIFF_EXCEDIDO: 'WAV_RIFF_EXCEDIDO',
    CLIPPING_NAO_CONFIRMADO: 'WAV_CLIPPING_NAO_CONFIRMADO',
});

/**
 * Quantiza uma amostra float para PCM 16-bit com arredondamento ao mais próximo e saturação.
 * @param {number} x
 * @returns {number}
 */
export function quantizarAmostra(x) {
    if (!(x === x)) return 0;
    const v = Math.round(x * 32768);
    return (v > PCM16_MAX ? PCM16_MAX : v < PCM16_MIN ? PCM16_MIN : v) + 0; // + 0 normaliza -0
}

/**
 * Tamanho do arquivo WAV 16-bit sem alocar. Falha se o RIFF de 32 bits não comportar os dados.
 * @param {number} frames
 * @param {number} canais
 * @returns {{ ok: true, bytesDados: number, bytesTotal: number } | { ok: false, codigo: string, mensagem: string }}
 */
export function calcularTamanhoWav(frames, canais) {
    if (!Number.isSafeInteger(frames) || frames <= 0 || !Number.isSafeInteger(canais) || canais < 1 || canais > 32) {
        return { ok: false, codigo: CODIGOS_WAV.PARAMETRO_INVALIDO, mensagem: 'Quadros e canais devem ser inteiros positivos.' };
    }
    const bytesDados = frames * canais * 2;
    // Campo RIFF = 36 + dados; ambos precisam caber em uint32.
    if (!Number.isSafeInteger(bytesDados) || 36 + bytesDados > MAX_UINT32) {
        return { ok: false, codigo: CODIGOS_WAV.RIFF_EXCEDIDO, mensagem: 'O áudio excede o limite de 4 GiB de um WAV RIFF (RF64 não é suportado).' };
    }
    return { ok: true, bytesDados, bytesTotal: BYTES_CABECALHO_WAV + bytesDados };
}

/**
 * Pré-análise float: pico de amostra (não é true peak) e contagem do que saturaria na quantização.
 * @param {ArrayLike<number>[]} canais
 * @returns {{ picoAmostra: number, picoPorCanal: number[], amostrasClipping: number, primeiroQuadroClipping: number | null, amostrasNaoFinitas: number, requerConfirmacao: boolean }}
 */
export function analisarPicos(canais) {
    let pico = 0;
    let clipping = 0;
    let naoFinitas = 0;
    /** @type {number | null} */
    let primeiro = null;
    /** @type {number[]} */
    const picoPorCanal = [];
    for (const canal of canais) {
        let p = 0;
        for (let i = 0; i < canal.length; i += 1) {
            const x = canal[i];
            if (!Number.isFinite(x)) {
                naoFinitas += 1;
                continue;
            }
            const a = Math.abs(x);
            if (a > p) p = a;
            const v = Math.round(x * 32768);
            if (v > PCM16_MAX || v < PCM16_MIN) {
                clipping += 1;
                if (primeiro === null || i < primeiro) primeiro = i;
            }
        }
        picoPorCanal.push(p);
        if (p > pico) pico = p;
    }
    return { picoAmostra: pico, picoPorCanal, amostrasClipping: clipping, primeiroQuadroClipping: primeiro, amostrasNaoFinitas: naoFinitas, requerConfirmacao: clipping > 0 || naoFinitas > 0 };
}

/**
 * Codifica canais float em WAV PCM 16-bit little-endian entrelaçado.
 * @param {{ canais: ArrayLike<number>[], sampleRate: number }} entrada
 * @returns {{ ok: true, bytes: Uint8Array } | { ok: false, codigo: string, mensagem: string }}
 */
export function codificarWavPcm16({ canais, sampleRate }) {
    if (!Array.isArray(canais) || canais.length === 0 || !Number.isSafeInteger(sampleRate) || sampleRate <= 0) {
        return { ok: false, codigo: CODIGOS_WAV.PARAMETRO_INVALIDO, mensagem: 'Canais e taxa de amostragem inválidos.' };
    }
    const frames = canais[0].length;
    if (canais.some((c) => c.length !== frames)) {
        return { ok: false, codigo: CODIGOS_WAV.PARAMETRO_INVALIDO, mensagem: 'Todos os canais devem ter o mesmo número de quadros.' };
    }
    const tamanho = calcularTamanhoWav(frames, canais.length);
    if (!tamanho.ok) return tamanho;
    const n = canais.length;
    const bytes = new Uint8Array(tamanho.bytesTotal);
    const v = new DataView(bytes.buffer);
    const texto = (/** @type {number} */ o, /** @type {string} */ s) => { for (let i = 0; i < s.length; i += 1) bytes[o + i] = s.charCodeAt(i); };
    texto(0, 'RIFF');
    v.setUint32(4, 36 + tamanho.bytesDados, true);
    texto(8, 'WAVE');
    texto(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); // PCM inteiro
    v.setUint16(22, n, true);
    v.setUint32(24, sampleRate, true);
    v.setUint32(28, sampleRate * n * 2, true);
    v.setUint16(32, n * 2, true);
    v.setUint16(34, 16, true);
    texto(36, 'data');
    v.setUint32(40, tamanho.bytesDados, true);
    let o = BYTES_CABECALHO_WAV;
    for (let f = 0; f < frames; f += 1) {
        for (let c = 0; c < n; c += 1) {
            v.setInt16(o, quantizarAmostra(canais[c][f]), true);
            o += 2;
        }
    }
    return { ok: true, bytes };
}
