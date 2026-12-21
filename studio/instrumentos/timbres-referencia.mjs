// @ts-check
// Timbres de referência (IN13b): piano, caixa de música e cordas GERADOS por código determinístico.
// São timbres de teste sintetizados, NÃO realistas: provam o contrato (zonas, loop, envelope, plano, render),
// não qualidade de escuta. Sem arquivos, sem rede, sem material de terceiros: os direitos são do projeto.
// Cada amostra é quantizada em PCM int16 e identificada pelo SHA-256 desses bytes (little-endian).
// A síntese usa Math.sin/Math.exp: o hash é estável no mesmo motor JS; entre motores pode diferir em casos de
// arredondamento raros (nesse caso o banco é regenerado e ganha outro bankHash, nunca fica inconsistente).

import { sha256Hex } from './derivados.mjs';

export const TAXA_AMOSTRA_REFERENCIA = 24000;
export const IDS_TIMBRES_REFERENCIA = Object.freeze(['piano-teste', 'caixa-de-musica-teste', 'cordas-teste']);
export const DESCRICAO_TIMBRE_TESTE = 'Timbre de teste sintetizado proceduralmente pelo projeto (direitos do projeto), não realista.';

/**
 * Amostra PCM decodificada de um banco.
 * @typedef {Object} AmostraPcm
 * @property {number} sampleRate
 * @property {Float32Array[]} canais
 * @property {number} frames
 */

/**
 * PCM float (-1..1) -> int16, devolvendo os bytes (LE), o hash e os valores já quantizados (o que o render usa).
 * @param {Float32Array} pcm
 * @returns {{ hash: string, bytes: number, quantizado: Float32Array }}
 */
export function quantizarEHashear(pcm) {
    const bytes = new Uint8Array(pcm.length * 2);
    const vista = new DataView(bytes.buffer);
    const quantizado = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) {
        const q = Math.max(-32768, Math.min(32767, Math.round(pcm[i] * 32767)));
        vista.setInt16(i * 2, q, true);
        quantizado[i] = q / 32767;
    }
    return { hash: sha256Hex(bytes), bytes: bytes.length + 44, quantizado };
}

const freq = (/** @type {number} */ pitch) => 440 * Math.pow(2, (pitch - 69) / 12);
const TAU = Math.PI * 2;

/** @param {number} f0 @param {number} frames @param {number} B */
function pianoPcm(f0, frames, B) {
    const sr = TAXA_AMOSTRA_REFERENCIA;
    const pcm = new Float32Array(frames);
    const parciais = [];
    for (let k = 1; k <= 10; k++) {
        const f = k * f0 * Math.sqrt(1 + B * k * k);
        if (f < sr * 0.45) parciais.push({ f, a: 1 / Math.pow(k, 1.15), d: 1.6 + k * 1.4 });
    }
    for (let i = 0; i < frames; i++) {
        const t = i / sr;
        let s = 0;
        for (const p of parciais) s += p.a * Math.exp(-t * p.d) * Math.sin(TAU * p.f * t);
        const ataque = Math.min(1, i / 48);
        const fim = Math.min(1, (frames - 1 - i) / 480);
        pcm[i] = s * 0.35 * ataque * fim;
    }
    return pcm;
}

/** @param {number} f0 @param {number} frames */
function caixaPcm(f0, frames) {
    const sr = TAXA_AMOSTRA_REFERENCIA;
    const pcm = new Float32Array(frames);
    const razoes = [1, 2.756, 5.404, 8.933];
    for (let i = 0; i < frames; i++) {
        const t = i / sr;
        let s = 0;
        razoes.forEach((r, j) => {
            const f = f0 * r;
            if (f < sr * 0.45) s += (1 / (1 + j * 1.5)) * Math.exp(-t * (3 + j * 5)) * Math.sin(TAU * f * t);
        });
        pcm[i] = s * 0.5 * Math.min(1, i / 24) * Math.min(1, (frames - 1 - i) / 240);
    }
    return pcm;
}

/**
 * Cordas: dente de serra aditiva periódica. O trecho de sustentação tem exatamente N períodos inteiros
 * (frequência efetiva ajustada em <0,2 cent), então o loop `[ataque, ataque + L)` é contínuo.
 * @param {number} f0
 * @returns {{ pcm: Float32Array, loop: { startFrame: number, endFrame: number } }}
 */
function cordasPcm(f0) {
    const sr = TAXA_AMOSTRA_REFERENCIA;
    const periodos = Math.ceil(f0 * 0.4);
    const L = Math.round((periodos * sr) / f0);
    const fEf = (periodos * sr) / L;
    const ataque = 3600;
    const frames = ataque + L;
    const pcm = new Float32Array(frames);
    const amps = [];
    for (let k = 1; k * fEf < sr * 0.45; k++) amps.push(1 / Math.pow(k, 1.4));
    for (let i = 0; i < frames; i++) {
        const t = i / sr;
        let s = 0;
        for (let k = 0; k < amps.length; k++) s += amps[k] * Math.sin(TAU * (k + 1) * fEf * t);
        pcm[i] = s * 0.3 * Math.min(1, i / ataque);
    }
    return { pcm, loop: { startFrame: ataque, endFrame: frames } };
}

/**
 * @typedef {Object} TimbreReferencia
 * @property {string} id
 * @property {import('./instrumentos.mjs').DescritorInstrumento} descritor
 * @property {Map<string, AmostraPcm>} amostras Por `sampleHash`.
 */

/**
 * Gera um timbre de referência (descritor + amostras). Determinístico.
 * @param {string} id Um de `IDS_TIMBRES_REFERENCIA`.
 * @returns {TimbreReferencia}
 */
export function gerarTimbreReferencia(id) {
    if (!IDS_TIMBRES_REFERENCIA.includes(id)) throw new RangeError(`Timbre de referência desconhecido: "${id}".`);
    const sr = TAXA_AMOSTRA_REFERENCIA;
    /** @type {Map<string, AmostraPcm>} */
    const amostras = new Map();
    /** @type {import('./instrumentos.mjs').ZonaAmostra[]} */
    const zones = [];
    const [minPitch, maxPitch] = id === 'caixa-de-musica-teste' ? [60, 96] : id === 'cordas-teste' ? [36, 84] : [36, 96];
    for (let raiz = minPitch; raiz <= maxPitch; raiz += 4) {
        const f0 = freq(raiz);
        /** @type {Float32Array} */ let pcm;
        /** @type {{ startFrame: number, endFrame: number } | undefined} */ let loop;
        if (id === 'piano-teste') pcm = pianoPcm(f0, sr * 1.5, 0.0004);
        else if (id === 'caixa-de-musica-teste') pcm = caixaPcm(f0, sr * 1.2);
        else ({ pcm, loop } = cordasPcm(f0));
        const q = quantizarEHashear(pcm);
        amostras.set(q.hash, { sampleRate: sr, canais: [q.quantizado], frames: pcm.length });
        zones.push({
            id: `z${String(raiz).padStart(3, '0')}`,
            pitchRange: [Math.max(minPitch, raiz - 2), Math.min(maxPitch, raiz + 1)],
            velocityRange: [1, 127],
            rootPitch: raiz,
            sampleHash: q.hash,
            sampleRate: sr,
            sampleFrames: pcm.length,
            sampleBytes: q.bytes,
            gain: 1,
            ...(loop ? { loop } : {}),
        });
    }
    const bytes = [...new Map(zones.map((z) => [z.sampleHash, z.sampleBytes])).values()].reduce((a, b) => a + b, 0);
    const perfis = {
        'piano-teste': { name: 'Piano de teste', envelope: { attackSeconds: 0, decaySeconds: 0, sustainLevel: 1, releaseSeconds: 0.25 }, pedal: true, bend: 2, poly: 16, tail: 1 },
        'caixa-de-musica-teste': { name: 'Caixa de música de teste', envelope: { attackSeconds: 0, decaySeconds: 0, sustainLevel: 1, releaseSeconds: 0.1 }, pedal: false, bend: undefined, poly: 16, tail: 1 },
        'cordas-teste': { name: 'Cordas de teste', envelope: { attackSeconds: 0.05, decaySeconds: 0, sustainLevel: 1, releaseSeconds: 0.4 }, pedal: true, bend: 2, poly: 12, tail: 1 },
    }[/** @type {'piano-teste' | 'caixa-de-musica-teste' | 'cordas-teste'} */ (id)];
    return {
        id,
        amostras,
        descritor: {
            format: 'sampler-wav-v1',
            name: perfis.name,
            description: DESCRICAO_TIMBRE_TESTE,
            zones,
            envelope: perfis.envelope,
            capabilities: {
                minPitch,
                maxPitch,
                maxPolyphony: perfis.poly,
                pedal: perfis.pedal,
                ...(perfis.bend === undefined ? {} : { pitchBendRangeSemitones: perfis.bend }),
                latencySeconds: 0,
                maxTailSeconds: perfis.tail,
                maxBytes: Math.max(bytes, 1),
            },
        },
    };
}
