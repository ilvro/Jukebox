// @ts-check
// Mapa temporal MIDI e conversão tick <-> quadro do projeto com precisão racional. Puro, sem I/O.
//
// Matemática: o instante de um tick é uma fração exata. Guardamos, para cada segmento de andamento, o
// acumulado `A = µs × PPQ` (inteiro, BigInt) no início do segmento; dentro dele `A(t) = A0 + tempo × (t - t0)`.
// Nada é somado em ponto flutuante e nenhum incremento é arredondado: só o instante absoluto vira quadro,
//   quadro = round(A × taxa / (PPQ × 1e6))
// com arredondamento "metade para cima" (equivale a `Math.round` de `tempo.mjs` para valores não negativos).
// O inverso (quadro -> tick, usado pela exportação) é igualmente exato e arredonda uma vez, ao fim; o modo
// padrão é `round` (metade para cima), com `floor` e `ceil` opcionais.
// Tempos de todas as pistas entram no mapa (o SMF tipo 1 manda usar a pista 0, mas aceitar as demais é
// inofensivo); no mesmo tick vale o último evento por (pista, ordem), com aviso se os valores divergirem.
// O mapa MIDI converte tempo MIDI em quadros do projeto; ele não altera a grade adaptativa (MA01).

import { TEMPO_PADRAO_US } from './midi.mjs';

/**
 * @typedef {Object} ProblemaTempoMidi
 * @property {string} codigo
 * @property {string} caminho
 * @property {string} mensagem
 */

export const CODIGOS_TEMPO_MIDI = Object.freeze({
    MAPA_INVALIDO: 'MAPA_INVALIDO',
    DIVISAO_NAO_PPQ: 'DIVISAO_NAO_PPQ',
    TEMPO_CONFLITANTE: 'TEMPO_CONFLITANTE',
});

/** Maior valor de `usPorSemiminima` (3 bytes). */
export const TEMPO_US_MAXIMO = 0xffffff;
/** Maior PPQ (15 bits). */
export const PPQ_MAXIMO = 0x7fff;

/**
 * Forma serializável (cabe em `midiOrigin.tempoMap`).
 * @typedef {Object} MapaTempoJson
 * @property {number} ppq
 * @property {Array<{ tick: number, usPorSemiminima: number }>} tempos Ordenados por tick, sem repetição.
 * @property {Array<{ tick: number, numerador: number, denominador: number }>} compassos
 */

/**
 * @typedef {Object} SegmentoTempo
 * @property {number} tick
 * @property {number} usPorSemiminima
 * @property {bigint} us
 * @property {bigint} acumulado µs × PPQ no início do segmento.
 */

/**
 * @typedef {Object} MapaTempo
 * @property {number} ppq
 * @property {ReadonlyArray<{ tick: number, usPorSemiminima: number }>} tempos Sempre começa no tick 0.
 * @property {ReadonlyArray<{ tick: number, numerador: number, denominador: number }>} compassos Sempre começa no tick 0 (padrão 4/4).
 * @property {ReadonlyArray<SegmentoTempo>} segmentos
 */

const MILHAO = 1_000_000n;

/** @param {unknown} v @param {number} min @param {number} max */
const inteiroEm = (v, min, max) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;

/**
 * Cria o mapa a partir de `{ ppq, tempos, compassos }` (ordem livre). Antes do primeiro evento vale
 * 500.000 µs/semínima e 4/4.
 * @param {{ ppq: number, tempos?: Array<{ tick: number, usPorSemiminima: number, ordem?: number }>, compassos?: Array<{ tick: number, numerador: number, denominador: number }> }} entrada
 * @returns {{ ok: true, mapa: MapaTempo, avisos: ProblemaTempoMidi[] } | { ok: false, erro: ProblemaTempoMidi }}
 */
export function criarMapaTempo(entrada) {
    /** @param {string} caminho @param {string} mensagem */
    const falha = (caminho, mensagem) => ({ ok: /** @type {const} */ (false), erro: { codigo: CODIGOS_TEMPO_MIDI.MAPA_INVALIDO, caminho, mensagem } });
    if (!entrada || typeof entrada !== 'object') return falha('mapa', 'Mapa deve ser um objeto.');
    if (!inteiroEm(entrada.ppq, 1, PPQ_MAXIMO)) return falha('mapa.ppq', `ppq deve ser um inteiro de 1 a ${PPQ_MAXIMO}.`);
    /** @type {ProblemaTempoMidi[]} */
    const avisos = [];
    const temposEntrada = entrada.tempos ?? [];
    const compassosEntrada = entrada.compassos ?? [];
    for (const [i, t] of temposEntrada.entries()) {
        if (!inteiroEm(t?.tick, 0, Number.MAX_SAFE_INTEGER)) return falha(`mapa.tempos[${i}].tick`, 'tick deve ser um inteiro seguro >= 0.');
        if (!inteiroEm(t.usPorSemiminima, 1, TEMPO_US_MAXIMO)) return falha(`mapa.tempos[${i}].usPorSemiminima`, `usPorSemiminima deve ser um inteiro de 1 a ${TEMPO_US_MAXIMO}.`);
    }
    for (const [i, c] of compassosEntrada.entries()) {
        if (!inteiroEm(c?.tick, 0, Number.MAX_SAFE_INTEGER)) return falha(`mapa.compassos[${i}].tick`, 'tick deve ser um inteiro seguro >= 0.');
        if (!inteiroEm(c.numerador, 1, 255) || !inteiroEm(c.denominador, 1, 65536)) return falha(`mapa.compassos[${i}]`, 'numerador/denominador de compasso inválidos.');
    }

    // Ordenação estável por tick (a ordem de chegada desempata); no mesmo tick vale o último.
    const tempos = [...temposEntrada].map((t, i) => ({ ...t, i })).sort((a, b) => a.tick - b.tick || a.i - b.i);
    /** @type {Array<{ tick: number, usPorSemiminima: number }>} */
    const tempoUnico = [];
    for (const t of tempos) {
        const ult = tempoUnico[tempoUnico.length - 1];
        if (ult && ult.tick === t.tick) {
            if (ult.usPorSemiminima !== t.usPorSemiminima) {
                avisos.push({ codigo: CODIGOS_TEMPO_MIDI.TEMPO_CONFLITANTE, caminho: `mapa.tempos[tick=${t.tick}]`, mensagem: `Dois andamentos no tick ${t.tick}; vale o último (${t.usPorSemiminima} µs).` });
            }
            ult.usPorSemiminima = t.usPorSemiminima;
        } else tempoUnico.push({ tick: t.tick, usPorSemiminima: t.usPorSemiminima });
    }
    if (tempoUnico.length === 0 || tempoUnico[0].tick > 0) tempoUnico.unshift({ tick: 0, usPorSemiminima: TEMPO_PADRAO_US });

    const compassos = [...compassosEntrada].map((c, i) => ({ ...c, i })).sort((a, b) => a.tick - b.tick || a.i - b.i);
    /** @type {Array<{ tick: number, numerador: number, denominador: number }>} */
    const compassoUnico = [];
    for (const c of compassos) {
        const ult = compassoUnico[compassoUnico.length - 1];
        if (ult && ult.tick === c.tick) { ult.numerador = c.numerador; ult.denominador = c.denominador; }
        else compassoUnico.push({ tick: c.tick, numerador: c.numerador, denominador: c.denominador });
    }
    if (compassoUnico.length === 0 || compassoUnico[0].tick > 0) compassoUnico.unshift({ tick: 0, numerador: 4, denominador: 4 });

    /** @type {SegmentoTempo[]} */
    const segmentos = [];
    let acumulado = 0n;
    for (const [i, t] of tempoUnico.entries()) {
        if (i > 0) {
            const ant = segmentos[i - 1];
            acumulado += ant.us * BigInt(t.tick - ant.tick);
        }
        segmentos.push({ tick: t.tick, usPorSemiminima: t.usPorSemiminima, us: BigInt(t.usPorSemiminima), acumulado });
    }
    return {
        ok: true,
        mapa: Object.freeze({ ppq: entrada.ppq, tempos: Object.freeze(tempoUnico), compassos: Object.freeze(compassoUnico), segmentos: Object.freeze(segmentos) }),
        avisos,
    };
}

/**
 * Mapa a partir de um resultado de `lerMidi`. Divisão SMPTE não tem mapa de andamento.
 * @param {import('./midi.mjs').ResultadoMidi} resultado
 * @returns {{ ok: true, mapa: MapaTempo, avisos: ProblemaTempoMidi[] } | { ok: false, erro: ProblemaTempoMidi }}
 */
export function mapaDoMidi(resultado) {
    if (resultado.divisao.tipo !== 'ppq') {
        return { ok: false, erro: { codigo: CODIGOS_TEMPO_MIDI.DIVISAO_NAO_PPQ, caminho: 'divisao', mensagem: 'Divisão SMPTE não usa mapa de andamento; leitura protegida.' } };
    }
    /** @type {import('./midi.mjs').EventoMidi[]} */
    const eventos = [];
    for (const p of resultado.pistas) for (const e of p.eventos) if (e.destino === 'mapa') eventos.push(e);
    eventos.sort((a, b) => a.tick - b.tick || a.pista - b.pista || a.ordem - b.ordem);
    return criarMapaTempo({
        ppq: resultado.divisao.ppq,
        tempos: eventos.filter((e) => e.tipo === 'tempo').map((e) => ({ tick: e.tick, usPorSemiminima: /** @type {number} */ (e.usPorSemiminima) })),
        compassos: eventos.filter((e) => e.tipo === 'compasso').map((e) => ({ tick: e.tick, numerador: /** @type {number} */ (e.numerador), denominador: /** @type {number} */ (e.denominador) })),
    });
}

/**
 * @param {MapaTempo} mapa
 * @returns {MapaTempoJson}
 */
export function mapaParaJson(mapa) {
    return {
        ppq: mapa.ppq,
        tempos: mapa.tempos.map((t) => ({ tick: t.tick, usPorSemiminima: t.usPorSemiminima })),
        compassos: mapa.compassos.map((c) => ({ tick: c.tick, numerador: c.numerador, denominador: c.denominador })),
    };
}

/**
 * @template {{ tick: number }} T
 * @param {ReadonlyArray<T>} lista Ordenada por tick, primeiro item no tick 0.
 * @param {number} tick
 * @returns {number} Índice do último item com `tick <= tick`.
 */
function indiceAte(lista, tick) {
    let lo = 0;
    let hi = lista.length - 1;
    while (lo < hi) {
        const meio = (lo + hi + 1) >> 1;
        if (lista[meio].tick <= tick) lo = meio; else hi = meio - 1;
    }
    return lo;
}

/** @param {bigint} num @param {bigint} den @returns {bigint} metade para cima; num >= 0, den > 0. */
function divRound(num, den) {
    return (2n * num + den) / (2n * den);
}

/** @param {number} taxa */
function validarTaxa(taxa) {
    if (!inteiroEm(taxa, 1, Number.MAX_SAFE_INTEGER)) throw new RangeError(`Taxa de amostragem inválida: ${taxa}`);
}

/** @param {number} deslocamento */
function validarDeslocamento(deslocamento) {
    if (!inteiroEm(deslocamento, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)) throw new RangeError(`deslocamentoFrames inválido: ${deslocamento}`);
}

/**
 * Instante exato do tick: `A = µs × PPQ` como BigInt (o instante em µs é `A / PPQ`).
 * @param {MapaTempo} mapa
 * @param {number} tick
 * @returns {bigint}
 */
export function acumuladoDoTick(mapa, tick) {
    if (!inteiroEm(tick, 0, Number.MAX_SAFE_INTEGER)) throw new RangeError(`Tick inválido: ${tick}`);
    const seg = mapa.segmentos[indiceAte(mapa.segmentos, tick)];
    return seg.acumulado + seg.us * BigInt(tick - seg.tick);
}

/**
 * Tick -> quadro do projeto. `deslocamentoFrames` (inteiro com sinal, ex. âncora da primeira nota) soma-se
 * depois do arredondamento. Lança `RangeError` se o resultado for negativo ou fora do inteiro seguro.
 * @param {MapaTempo} mapa
 * @param {number} tick
 * @param {number} sampleRate
 * @param {{ deslocamentoFrames?: number }} [opcoes]
 * @returns {number}
 */
export function tickParaQuadro(mapa, tick, sampleRate, opcoes = {}) {
    validarTaxa(sampleRate);
    const desloc = opcoes.deslocamentoFrames ?? 0;
    validarDeslocamento(desloc);
    const quadros = Number(divRound(acumuladoDoTick(mapa, tick) * BigInt(sampleRate), BigInt(mapa.ppq) * MILHAO)) + desloc;
    if (!Number.isSafeInteger(quadros) || quadros < 0) throw new RangeError(`Tick ${tick} fora do intervalo de quadros representável (${quadros}).`);
    return quadros;
}

/**
 * Quadro -> tick (inverso exato, um único arredondamento). `arredondamento`: `round` (metade para cima),
 * `floor` ou `ceil`. A ida e volta tick -> quadro -> tick só é identidade quando há pelo menos um quadro por
 * tick; com menos, vários ticks colapsam num quadro (a exportação deve declarar isso).
 * @param {MapaTempo} mapa
 * @param {number} quadro
 * @param {number} sampleRate
 * @param {{ deslocamentoFrames?: number, arredondamento?: 'round' | 'floor' | 'ceil' }} [opcoes]
 * @returns {number}
 */
export function quadroParaTick(mapa, quadro, sampleRate, opcoes = {}) {
    validarTaxa(sampleRate);
    const desloc = opcoes.deslocamentoFrames ?? 0;
    validarDeslocamento(desloc);
    const relativo = quadro - desloc;
    if (!inteiroEm(quadro, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) || !inteiroEm(relativo, 0, Number.MAX_SAFE_INTEGER)) {
        throw new RangeError(`Quadro inválido: ${quadro} (deslocamento ${desloc}).`);
    }
    const taxa = BigInt(sampleRate);
    const alvo = BigInt(relativo) * MILHAO * BigInt(mapa.ppq); // A × taxa, para A = alvo / taxa
    let lo = 0;
    let hi = mapa.segmentos.length - 1;
    while (lo < hi) {
        const meio = (lo + hi + 1) >> 1;
        if (mapa.segmentos[meio].acumulado * taxa <= alvo) lo = meio; else hi = meio - 1;
    }
    const seg = mapa.segmentos[lo];
    const num = alvo - seg.acumulado * taxa;
    const den = taxa * seg.us;
    const modo = opcoes.arredondamento ?? 'round';
    const extra = modo === 'floor' ? num / den : modo === 'ceil' ? (num + den - 1n) / den : divRound(num, den);
    const tick = Number(BigInt(seg.tick) + extra);
    if (!Number.isSafeInteger(tick)) throw new RangeError(`Quadro ${quadro} excede o inteiro seguro em ticks.`);
    return tick;
}

/**
 * Andamento vigente em `tick`.
 * @param {MapaTempo} mapa
 * @param {number} tick
 * @returns {{ tick: number, usPorSemiminima: number, bpm: number }}
 */
export function tempoEm(mapa, tick) {
    const t = mapa.tempos[indiceAte(mapa.tempos, tick)];
    return { tick: t.tick, usPorSemiminima: t.usPorSemiminima, bpm: 60_000_000 / t.usPorSemiminima };
}

/**
 * Compasso vigente em `tick` (4/4 se nenhum evento 0x58 anterior).
 * @param {MapaTempo} mapa
 * @param {number} tick
 * @returns {{ tick: number, numerador: number, denominador: number }}
 */
export function compassoEm(mapa, tick) {
    return { ...mapa.compassos[indiceAte(mapa.compassos, tick)] };
}
