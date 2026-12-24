// @ts-check
// Adaptador de preparo das camadas: mede o PCM depois de decodificado (decodificador injetado, sem DOM).
// Não reamostra, não estica nem normaliza. A fila de decode e o cache entram em MA09b.

import { converterComprimentoEntreTaxas } from '../studio/tempo.mjs';
import { medirCanais } from './camadas.mjs';

/**
 * @typedef {Object} PcmDecodificado
 * @property {number} [sampleRate] Taxa resultante, quando o decodificador a informa.
 * @property {number} originalSampleRate
 * @property {number} [channels]
 * @property {number} originalFrames
 * @property {Float32Array[]} canais
 */

/**
 * @param {{
 *   decodificar: (hash: string, sampleRate: number, signal?: AbortSignal) => Promise<PcmDecodificado>,
 *   hash: string,
 *   sampleRate: number,
 *   signal?: AbortSignal,
 * }} params
 * @returns {Promise<{ ok: true, analysis: import('./documento.mjs').AnaliseCamada } | { ok: false, erro: { codigo: string, mensagem: string } }>}
 */
export async function analisarCamada({ decodificar, hash, sampleRate, signal }) {
    /** @param {string} codigo @param {string} mensagem */
    const falha = (codigo, mensagem) => ({ ok: /** @type {const} */ (false), erro: { codigo, mensagem } });
    const cancelado = () => falha('CANCELADO', 'A análise da camada foi cancelada.');
    if (signal?.aborted) return cancelado();

    /** @type {PcmDecodificado} */
    let pcm;
    try {
        pcm = await decodificar(hash, sampleRate, signal);
    } catch (e) {
        if (signal?.aborted || /** @type {any} */ (e)?.name === 'AbortError') return cancelado();
        return falha('DECODIFICACAO_FALHOU', e instanceof Error ? e.message : String(e));
    }
    if (signal?.aborted) return cancelado();

    const canais = pcm?.canais;
    if (!Array.isArray(canais) || canais.length < 1 || canais.length > 32 || !canais.every((c) => c instanceof Float32Array && c.length === canais[0].length)) {
        return falha('CANAIS_INVALIDOS', 'O decodificador devolveu canais ausentes, em excesso ou de comprimentos diferentes.');
    }
    if (pcm.channels !== undefined && pcm.channels !== canais.length) return falha('CANAIS_INVALIDOS', 'O número de canais informado difere dos canais devolvidos.');
    if (pcm.sampleRate !== undefined && pcm.sampleRate !== sampleRate) {
        return falha('TAXA_DIVERGENTE', `O decodificador devolveu ${pcm.sampleRate} Hz; o projeto usa ${sampleRate} Hz.`);
    }
    const esperado = converterComprimentoEntreTaxas(pcm.originalFrames, pcm.originalSampleRate, sampleRate);
    if (canais[0].length !== esperado) {
        return falha('TAXA_DIVERGENTE', `Os canais têm ${canais[0].length} quadros, mas ${pcm.originalFrames} quadros a ${pcm.originalSampleRate} Hz equivalem a ${esperado} a ${sampleRate} Hz.`);
    }
    const { peak, frames, channels } = medirCanais(canais);
    if (!Number.isFinite(peak)) return falha('AUDIO_INVALIDO', 'O áudio decodificado tem amostras não finitas.');
    return { ok: true, analysis: { sourceHash: hash, sampleRate, frames, channels, peak } };
}
