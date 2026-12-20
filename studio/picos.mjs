// @ts-check
// Picos de forma de onda do Studio (ST05b), domínio puro: mínimos/máximos por canal em blocos de
// 256 quadros e níveis superiores por agregação x4. Sem DOM, Web Audio, Worker ou decode.

import { LIMITE_BYTES_TRABALHO_PCM, VERSAO_CONVERSOR_PCM, criarChaveDerivadoPcm } from './recursos.mjs';

/** Quadros por bloco do nível base. */
export const BLOCO_BASE_QUADROS = 256;
/** Fator de agregação entre níveis consecutivos. */
export const FATOR_NIVEL = 4;
/** Versão do algoritmo de picos (compõe a chave de cache). */
export const VERSAO_PICOS = 'picos-v1';
/** Bytes por bloco e canal: mínimo e máximo em Float32. */
export const BYTES_POR_BLOCO_CANAL = 8;
/** Tamanho de cada passo da varredura incremental do nível base, em quadros. */
export const QUADROS_POR_PASSO = 1 << 20;

/**
 * @typedef {Object} NivelPicos
 * @property {number} blocoQuadros Quadros de fonte cobertos por bloco.
 * @property {number} blocos
 * @property {Float32Array[]} min Um array por canal.
 * @property {Float32Array[]} max Um array por canal.
 */

/**
 * @typedef {Object} PiramidePicos
 * @property {string} versao
 * @property {number} quadros Comprimento da fonte (variante na taxa do projeto).
 * @property {number} canais
 * @property {NivelPicos[]} niveis Do mais fino (índice 0, 256 quadros) ao mais grosso.
 */

/**
 * Chave de cache dos picos, no padrão de derivados: `hash@taxa@versão` (conversor + algoritmo).
 * @param {{ hash: string, sampleRate: number, versaoConversor?: string }} dados
 * @returns {string}
 */
export function criarChavePicos({ hash, sampleRate, versaoConversor = VERSAO_CONVERSOR_PCM }) {
    return criarChaveDerivadoPcm({ hash, sampleRate, versaoConversor: `${versaoConversor}+${VERSAO_PICOS}` });
}

/**
 * Número de blocos de cada nível para `quadros` quadros (sem alocar nada).
 * @param {number} quadros
 * @returns {number[]}
 */
export function contarBlocosPorNivel(quadros) {
    /** @type {number[]} */
    const contagens = [];
    if (!Number.isSafeInteger(quadros) || quadros <= 0) return contagens;
    let blocos = Math.ceil(quadros / BLOCO_BASE_QUADROS);
    contagens.push(blocos);
    while (blocos > 1) {
        blocos = Math.ceil(blocos / FATOR_NIVEL);
        contagens.push(blocos);
    }
    return contagens;
}

/**
 * Bytes que a pirâmide ocupará, calculados antes de alocar.
 * @param {number} quadros
 * @param {number} canais
 * @returns {number}
 */
export function estimarBytesPiramide(quadros, canais) {
    let total = 0;
    for (const blocos of contarBlocosPorNivel(quadros)) total += blocos * canais * BYTES_POR_BLOCO_CANAL;
    return total;
}

/**
 * Orçamento de uma análise de picos, avaliado ANTES de alocar pirâmide ou cópia.
 * `bytesCopia` é a memória extra de enviar uma cópia do PCM a um worker (0 para varredura no lugar).
 * O PCM já residente não é somado: ele pertence ao cache da fonte; só os pinados não podem ser liberados.
 * @param {{
 *   quadros: number,
 *   canais: number,
 *   bytesCopia?: number,
 *   bytesResidentesPinados?: number,
 *   limiteBytesTrabalho?: number,
 * }} entrada
 * @returns {{ admitido: boolean, motivo: string | null, bytesPiramide: number, bytesCopia: number, bytesTotal: number, limiteBytesTrabalho: number }}
 */
export function estimarOrcamentoPicos(entrada) {
    const limite = entrada.limiteBytesTrabalho ?? LIMITE_BYTES_TRABALHO_PCM;
    const bytesCopia = Math.max(0, entrada.bytesCopia ?? 0);
    const pinados = Math.max(0, entrada.bytesResidentesPinados ?? 0);
    if (!Number.isSafeInteger(entrada.quadros) || entrada.quadros <= 0 || !Number.isSafeInteger(entrada.canais) || entrada.canais < 1) {
        return { admitido: false, motivo: 'Duração ou canais desconhecidos: análise de picos bloqueada.', bytesPiramide: 0, bytesCopia, bytesTotal: 0, limiteBytesTrabalho: limite };
    }
    const bytesPiramide = estimarBytesPiramide(entrada.quadros, entrada.canais);
    const bytesTotal = pinados + bytesCopia + bytesPiramide;
    const admitido = bytesTotal <= limite;
    return {
        admitido,
        motivo: admitido ? null : `Análise de picos exigiria ${bytesTotal} bytes (teto ${limite}).`,
        bytesPiramide,
        bytesCopia,
        bytesTotal,
        limiteBytesTrabalho: limite,
    };
}

/**
 * Aloca o nível base (blocos de 256 quadros) vazio.
 * @param {number} quadros
 * @param {number} canais
 * @returns {NivelPicos}
 */
export function criarNivelBase(quadros, canais) {
    const blocos = Math.ceil(quadros / BLOCO_BASE_QUADROS);
    return {
        blocoQuadros: BLOCO_BASE_QUADROS,
        blocos,
        min: Array.from({ length: canais }, () => new Float32Array(blocos)),
        max: Array.from({ length: canais }, () => new Float32Array(blocos)),
    };
}

/**
 * Preenche blocos `[blocoInicial, blocoFinal)` do nível base. O último bloco pode ser parcial.
 * Amostras não finitas são ignoradas; bloco sem amostra finita fica em 0.
 * @param {NivelPicos} nivel
 * @param {Float32Array[]} canais
 * @param {number} quadros
 * @param {number} blocoInicial
 * @param {number} blocoFinal
 */
export function preencherNivelBase(nivel, canais, quadros, blocoInicial, blocoFinal) {
    const fim = Math.min(blocoFinal, nivel.blocos);
    for (let c = 0; c < nivel.min.length; c += 1) {
        const dados = canais[c];
        const mins = nivel.min[c];
        const maxs = nivel.max[c];
        for (let b = blocoInicial; b < fim; b += 1) {
            const a = b * BLOCO_BASE_QUADROS;
            const z = Math.min(quadros, dados.length, a + BLOCO_BASE_QUADROS);
            let mn = Infinity;
            let mx = -Infinity;
            for (let i = a; i < z; i += 1) {
                const v = dados[i];
                if (v < mn) mn = v;
                if (v > mx) mx = v;
            }
            if (mn > mx) {
                mn = 0;
                mx = 0;
            }
            mins[b] = mn;
            maxs[b] = mx;
        }
    }
}

/**
 * Agrega um nível em outro com `FATOR_NIVEL` vezes menos blocos (o último grupo pode ser parcial).
 * @param {NivelPicos} nivel
 * @returns {NivelPicos}
 */
export function agregarNivel(nivel) {
    const blocos = Math.ceil(nivel.blocos / FATOR_NIVEL);
    const canais = nivel.min.length;
    const min = Array.from({ length: canais }, () => new Float32Array(blocos));
    const max = Array.from({ length: canais }, () => new Float32Array(blocos));
    for (let c = 0; c < canais; c += 1) {
        for (let b = 0; b < blocos; b += 1) {
            const a = b * FATOR_NIVEL;
            const z = Math.min(nivel.blocos, a + FATOR_NIVEL);
            let mn = nivel.min[c][a];
            let mx = nivel.max[c][a];
            for (let i = a + 1; i < z; i += 1) {
                if (nivel.min[c][i] < mn) mn = nivel.min[c][i];
                if (nivel.max[c][i] > mx) mx = nivel.max[c][i];
            }
            min[c][b] = mn;
            max[c][b] = mx;
        }
    }
    return { blocoQuadros: nivel.blocoQuadros * FATOR_NIVEL, blocos, min, max };
}

/**
 * Completa a pirâmide a partir do nível base já preenchido.
 * @param {NivelPicos} base
 * @param {number} quadros
 * @returns {PiramidePicos}
 */
export function finalizarPiramide(base, quadros) {
    const niveis = [base];
    while (niveis[niveis.length - 1].blocos > 1) niveis.push(agregarNivel(niveis[niveis.length - 1]));
    return { versao: VERSAO_PICOS, quadros, canais: base.min.length, niveis };
}

/**
 * Constrói a pirâmide completa de forma síncrona (testes, worker e fontes pequenas).
 * @param {Float32Array[]} canais
 * @returns {PiramidePicos}
 */
export function construirPiramide(canais) {
    const quadros = canais.length > 0 ? canais[0].length : 0;
    if (canais.length === 0 || quadros === 0) {
        return { versao: VERSAO_PICOS, quadros: 0, canais: canais.length, niveis: [] };
    }
    const base = criarNivelBase(quadros, canais.length);
    preencherNivelBase(base, canais, quadros, 0, base.blocos);
    return finalizarPiramide(base, quadros);
}

/**
 * Bytes realmente ocupados por uma pirâmide.
 * @param {PiramidePicos} piramide
 * @returns {number}
 */
export function bytesDaPiramide(piramide) {
    let total = 0;
    for (const n of piramide.niveis) for (let c = 0; c < n.min.length; c += 1) total += n.min[c].byteLength + n.max[c].byteLength;
    return total;
}

/**
 * Índice do nível mais grosso cujo bloco ainda cabe em um pixel (`blocoQuadros <= quadrosPorPixel`);
 * zoom mais próximo que 256 quadros/px usa o nível base.
 * @param {PiramidePicos} piramide
 * @param {number} quadrosPorPixel
 * @returns {number} -1 se a pirâmide está vazia
 */
export function escolherNivel(piramide, quadrosPorPixel) {
    let escolhido = piramide.niveis.length > 0 ? 0 : -1;
    for (let i = 1; i < piramide.niveis.length; i += 1) {
        if (piramide.niveis[i].blocoQuadros <= quadrosPorPixel) escolhido = i;
        else break;
    }
    return escolhido;
}

/**
 * Resume a pirâmide em colunas de pixel (mínimo/máximo entre todos os canais), sem reanalisar o PCM.
 * A coluna `i` cobre quadros de fonte `[fonteInicio + i*qpp, fonteInicio + (i+1)*qpp)` recortados a
 * `[0, quadros)`; coluna sem dados recebe NaN.
 * @param {PiramidePicos} piramide
 * @param {number} fonteInicio Quadro (pode ser fracionário) da fonte sob a coluna 0.
 * @param {number} quadrosPorPixel
 * @param {number} colunas
 * @returns {{ min: Float32Array, max: Float32Array, nivel: number }}
 */
export function resumirColunas(piramide, fonteInicio, quadrosPorPixel, colunas) {
    const min = new Float32Array(colunas).fill(NaN);
    const max = new Float32Array(colunas).fill(NaN);
    const idx = escolherNivel(piramide, quadrosPorPixel);
    if (idx < 0 || !(quadrosPorPixel > 0)) return { min, max, nivel: idx };
    const nivel = piramide.niveis[idx];
    const bq = nivel.blocoQuadros;
    for (let i = 0; i < colunas; i += 1) {
        const a = Math.max(0, Math.floor(fonteInicio + i * quadrosPorPixel));
        const b = Math.min(piramide.quadros, Math.ceil(fonteInicio + (i + 1) * quadrosPorPixel));
        if (!(a < b)) continue;
        const ba = Math.floor(a / bq);
        const bb = Math.min(nivel.blocos, Math.ceil(b / bq));
        let mn = Infinity;
        let mx = -Infinity;
        for (let c = 0; c < nivel.min.length; c += 1) {
            for (let k = ba; k < bb; k += 1) {
                if (nivel.min[c][k] < mn) mn = nivel.min[c][k];
                if (nivel.max[c][k] > mx) mx = nivel.max[c][k];
            }
        }
        if (mn <= mx) {
            min[i] = mn;
            max[i] = mx;
        }
    }
    return { min, max, nivel: idx };
}
