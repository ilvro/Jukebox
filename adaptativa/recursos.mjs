// @ts-check
// Orçamento e preflight de memória do preparo adaptativo (puro, só estimativa: nada é alocado nem decodificado).
// Reusa as constantes e o cálculo de PCM da política ST03 (`studio/recursos.mjs`); não eleva tetos porque o arquivo
// comprimido é pequeno. O pool de elementos de `song-state.mjs` NÃO equivale a canais PCM e não entra aqui.

import { LIMITE_BYTES_ARQUIVO_DECODE, LIMITE_BYTES_TRABALHO_PCM, estimarBytesPcm } from '../studio/recursos.mjs';
import { converterComprimentoEntreTaxas, ehInteiroSeguro, ehTaxaAmostragemValida } from '../studio/tempo.mjs';

export const AVISO_ESTIMATIVA = 'Estimativa conservadora; não garante ausência de falta de memória.';

export const CODIGOS_RECURSO_ADAPTATIVO = Object.freeze({
    METADADOS_DESCONHECIDOS: 'METADADOS_DESCONHECIDOS',
    COMPRIMIDO_EXCEDE: 'COMPRIMIDO_EXCEDE',
    ORCAMENTO_EXCEDIDO: 'ORCAMENTO_EXCEDIDO',
    SEM_RESERVA: 'SEM_RESERVA',
    ENTRADA_INVALIDA: 'ENTRADA_INVALIDA',
});
const R = CODIGOS_RECURSO_ADAPTATIVO;

/**
 * @typedef {Object} PoliticaAdaptativa
 * @property {number} limiteBytesTrabalho
 * @property {number} limiteBytesComprimidoPorDecode
 * @property {number} bytesPorAmostra
 */

/**
 * @typedef {Object} CanalPreparo
 * @property {string} layerId
 * @property {string} hash
 * @property {number | null} sampleRate Taxa da mídia.
 * @property {number | null} channelCount
 * @property {number | null} frames Na taxa da mídia.
 * @property {number | null} bytesComprimidos
 */

/**
 * @typedef {Object} EntradaPreparo
 * @property {number} sampleRateContexto
 * @property {CanalPreparo[]} canais
 * @property {{ hash: string, sampleRate: number | null, channelCount: number | null, frames: number | null, bytesComprimidos: number | null } | null} reserva
 * @property {{ bytesResidentes: number } | null} ativo Execução anterior ainda tocando durante a troca.
 * @property {{ hashesPinados: Iterable<string> }} cachePinado Chaves `${hash}@${taxa}` já residentes.
 */

/** @typedef {{ residentes: number, transitorio: number, audioBuffers: number, anterior: number, total: number }} BytesPreparo */
/** @typedef {{ codigo: string, mensagem: string }} MotivoPreparo */
/** @typedef {{ bytes: BytesPreparo, cabe: boolean, motivos: MotivoPreparo[] }} CaminhoPreparo */

/** Política inicial derivada da ST03 do Studio (limites provisórios, não capacidade medida). @returns {PoliticaAdaptativa} */
export function politicaInicialAdaptativa() {
    return { limiteBytesTrabalho: LIMITE_BYTES_TRABALHO_PCM, limiteBytesComprimidoPorDecode: LIMITE_BYTES_ARQUIVO_DECODE, bytesPorAmostra: 4 };
}

/** Chave de uma variante PCM residente: `${hash}@${taxa}`. @param {string} hash @param {number} sampleRate */
export const chaveCache = (hash, sampleRate) => `${hash}@${sampleRate}`;

const naoNegativo = (/** @type {unknown} */ v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/**
 * Estima um conjunto de canais (um caminho). Residentes e AudioBuffers somam todos os canais; o transitório é o
 * de UM decode por vez (fila serial), o maior entre os canais ainda não pinados.
 * @param {Array<{ id: string } & Omit<CanalPreparo, 'layerId'>>} canais
 * @param {number} taxaCtx
 * @param {Set<string>} pinados
 * @param {number} anterior
 * @param {PoliticaAdaptativa} pol
 * @returns {CaminhoPreparo}
 */
function estimarCaminho(canais, taxaCtx, pinados, anterior, pol) {
    /** @type {MotivoPreparo[]} */
    const motivos = [];
    let residentes = 0;
    let transitorio = 0;
    const escala = pol.bytesPorAmostra / 4;
    for (const c of canais) {
        const ehPositivo = (/** @type {unknown} */ v) => typeof v === 'number' && ehInteiroSeguro(v) && v > 0;
        if (!ehTaxaAmostragemValida(c.sampleRate) || !ehPositivo(c.channelCount) || !ehPositivo(c.frames)) {
            motivos.push({ codigo: R.METADADOS_DESCONHECIDOS, mensagem: `Taxa, canais ou duração de "${c.id}" desconhecidos: não estimável, sem suposição otimista.` });
            continue;
        }
        const taxa = /** @type {number} */ (c.sampleRate);
        const canaisPcm = /** @type {number} */ (c.channelCount);
        const frames = /** @type {number} */ (c.frames);
        const framesCtx = taxa === taxaCtx ? frames : converterComprimentoEntreTaxas(frames, taxa, taxaCtx);
        const original = estimarBytesPcm(frames, canaisPcm);
        const convertido = estimarBytesPcm(framesCtx, canaisPcm);
        if (original === null || convertido === null) {
            motivos.push({ codigo: R.ORCAMENTO_EXCEDIDO, mensagem: `A estimativa de "${c.id}" excede inteiros seguros.` });
            continue;
        }
        residentes += convertido * escala;
        if (pinados.has(chaveCache(c.hash, taxaCtx))) continue; // já residente: sem novo decode
        if (typeof c.bytesComprimidos !== 'number' || !Number.isFinite(c.bytesComprimidos) || c.bytesComprimidos < 0) {
            motivos.push({ codigo: R.METADADOS_DESCONHECIDOS, mensagem: `Tamanho comprimido de "${c.id}" desconhecido.` });
            continue;
        }
        if (c.bytesComprimidos > pol.limiteBytesComprimidoPorDecode) {
            motivos.push({ codigo: R.COMPRIMIDO_EXCEDE, mensagem: `"${c.id}" tem ${c.bytesComprimidos} bytes comprimidos; o limite por decode é ${pol.limiteBytesComprimidoPorDecode}.` });
        }
        const pico = c.bytesComprimidos + original * escala + (taxa !== taxaCtx ? convertido * escala : 0);
        transitorio = Math.max(transitorio, pico);
    }
    const bytes = { residentes, transitorio, audioBuffers: residentes, anterior, total: residentes + transitorio + residentes + anterior };
    if (motivos.length === 0 && bytes.total > pol.limiteBytesTrabalho) {
        motivos.push({ codigo: R.ORCAMENTO_EXCEDIDO, mensagem: `Estimativa de ${bytes.total} bytes excede o limite de ${pol.limiteBytesTrabalho}.` });
    }
    return { bytes, cabe: motivos.length === 0, motivos };
}

/**
 * Preflight: completo se couber; senão reserva válida que caiba; senão erro. Determinístico e independente da
 * ordem dos canais.
 * @param {EntradaPreparo} entrada
 * @param {PoliticaAdaptativa} [politica]
 */
export function estimarPreparoAdaptativo(entrada, politica = politicaInicialAdaptativa()) {
    const limiteBytes = politica.limiteBytesTrabalho;
    const zero = { residentes: 0, transitorio: 0, audioBuffers: 0, anterior: 0, total: 0 };
    if (!ehTaxaAmostragemValida(entrada?.sampleRateContexto) || !Array.isArray(entrada.canais)) {
        const motivos = [{ codigo: R.ENTRADA_INVALIDA, mensagem: 'sampleRateContexto e canais são obrigatórios.' }];
        return { decisao: /** @type {const} */ ('erro'), completo: { bytes: zero, cabe: false, motivos }, reserva: null, limiteBytes, motivos, aviso: AVISO_ESTIMATIVA };
    }
    const taxaCtx = entrada.sampleRateContexto;
    const pinados = new Set(entrada.cachePinado?.hashesPinados ?? []);
    const anterior = naoNegativo(entrada.ativo?.bytesResidentes);
    const ordenados = [...entrada.canais].sort((a, b) => (a.layerId < b.layerId ? -1 : a.layerId > b.layerId ? 1 : 0)).map(({ layerId, ...resto }) => ({ id: layerId, ...resto }));
    const completo = estimarCaminho(ordenados, taxaCtx, pinados, anterior, politica);
    const reserva = entrada.reserva ? estimarCaminho([{ id: 'reserva', ...entrada.reserva }], taxaCtx, pinados, anterior, politica) : null;

    /** @type {'completo' | 'reserva' | 'erro'} */
    let decisao = 'erro';
    if (completo.cabe) decisao = 'completo';
    else if (reserva?.cabe) decisao = 'reserva';
    const motivos = decisao === 'completo' ? [] : [
        ...completo.motivos,
        ...(decisao === 'erro' ? (reserva ? reserva.motivos : [{ codigo: R.SEM_RESERVA, mensagem: 'Não há reserva estéreo válida para substituir o caminho completo.' }]) : []),
    ];
    return { decisao, completo, reserva, limiteBytes, motivos, aviso: AVISO_ESTIMATIVA };
}
