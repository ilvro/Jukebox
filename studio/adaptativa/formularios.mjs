// @ts-check
// Conversões puras formulário <-> documento para loop, grade e regras de transição. Valor inválido gera erro por campo;
// nada é corrigido em silêncio. Segundos viram quadros inteiros só aqui (borda da UI).

import { segundosParaDuracaoQuadros } from '../../adaptativa/transicoes.mjs';
import { quadrosParaSegundos } from '../tempo.mjs';

/** @typedef {Record<string, string>} ErrosCampo */

export const FRONTEIRAS_UI = Object.freeze([
    { valor: 'now', rotulo: 'Agora' },
    { valor: 'beat', rotulo: 'Próximo tempo', exigeGrade: true },
    { valor: 'bar', rotulo: 'Próximo compasso', exigeGrade: true },
    { valor: 'marker', rotulo: 'Marcador' },
    { valor: 'cycle', rotulo: 'Fim do ciclo' },
]);
export const UNIDADES_PULSO = Object.freeze([
    { valor: 2, rotulo: 'mínima (2)' },
    { valor: 4, rotulo: 'semínima (4)' },
    { valor: 8, rotulo: 'colcheia (8)' },
    { valor: 16, rotulo: 'semicolcheia (16)' },
]);

/** Número do texto digitado (aceita vírgula); `null` se vazio ou não finito. @param {string} texto */
export function lerNumero(texto) {
    const t = String(texto).trim().replace(',', '.');
    if (t === '') return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
}

/** @param {string} texto @param {number} sampleRate @returns {{ ok: true, frames: number } | { ok: false, mensagem: string }} */
export function segundosParaFrames(texto, sampleRate) {
    const n = lerNumero(texto);
    if (n === null) return { ok: false, mensagem: 'Informe um número de segundos.' };
    if (n < 0) return { ok: false, mensagem: 'Use segundos maiores ou iguais a zero.' };
    try { return { ok: true, frames: segundosParaDuracaoQuadros(n, sampleRate) }; } catch (e) { return { ok: false, mensagem: e instanceof Error ? e.message : String(e) }; }
}

/** Quadros -> texto em segundos (até 6 casas, sem zeros à direita). @param {number} frames @param {number} sampleRate */
export const framesParaSegundos = (frames, sampleRate) => String(Number(quadrosParaSegundos(frames, sampleRate).toFixed(6)));

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------

/** @param {{ inicio: string, fim: string }} f @param {number} sampleRate */
export function formularioParaLoop(f, sampleRate) {
    /** @type {ErrosCampo} */ const erros = {};
    const a = segundosParaFrames(f.inicio, sampleRate);
    const b = segundosParaFrames(f.fim, sampleRate);
    if (!a.ok) erros.inicio = a.mensagem;
    if (!b.ok) erros.fim = b.mensagem;
    if (a.ok && b.ok && b.frames <= a.frames) erros.fim = 'O fim deve ser depois do início.';
    return Object.keys(erros).length > 0 || !a.ok || !b.ok ? { ok: /** @type {const} */ (false), erros } : { ok: /** @type {const} */ (true), loop: { startFrame: a.frames, endFrame: b.frames } };
}

// ---------------------------------------------------------------------------
// Grade
// ---------------------------------------------------------------------------

/** @param {{ bpm: string, numerator: string, denominator: string, pulseUnit: string, primeiroTempo: string }} f @param {number} sampleRate */
export function formularioParaGrade(f, sampleRate) {
    /** @type {ErrosCampo} */ const erros = {};
    const bpm = lerNumero(f.bpm);
    if (bpm === null || bpm <= 0) erros.bpm = 'O BPM deve ser maior que zero.';
    const num = lerNumero(f.numerator);
    if (num === null || !Number.isInteger(num) || num < 1 || num > 64) erros.numerator = 'O numerador deve ser inteiro de 1 a 64.';
    const den = lerNumero(f.denominator);
    const pot2 = (/** @type {number | null} */ n) => n !== null && Number.isInteger(n) && n >= 1 && n <= 64 && (n & (n - 1)) === 0;
    if (!pot2(den)) erros.denominator = 'O denominador deve ser potência de 2 de 1 a 64.';
    const pulso = lerNumero(f.pulseUnit);
    if (!pot2(pulso)) erros.pulseUnit = 'A unidade de pulso deve ser potência de 2 de 1 a 64.';
    const primeiro = segundosParaFrames(f.primeiroTempo, sampleRate);
    if (!primeiro.ok) erros.primeiroTempo = primeiro.mensagem;
    if (Object.keys(erros).length > 0 || !primeiro.ok) return { ok: /** @type {const} */ (false), erros };
    return { ok: /** @type {const} */ (true), grade: { bpm: /** @type {number} */ (bpm), numerator: /** @type {number} */ (num), denominator: /** @type {number} */ (den), pulseUnit: /** @type {number} */ (pulso), firstBeatFrame: primeiro.frames } };
}

// ---------------------------------------------------------------------------
// Regras de transição
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} FormularioRegra
 * @property {string} from '' = qualquer estado.
 * @property {string} to '' = qualquer estado.
 * @property {string} boundary
 * @property {string} markerId
 * @property {string} markerFallback 'cycle' | 'error'
 * @property {'segundos' | 'pulsos'} unidade
 * @property {string} duracao
 * @property {string} curve
 * @property {string} priority
 */

/** @returns {FormularioRegra} */
export function formularioRegraVazio() {
    return { from: '', to: '', boundary: 'now', markerId: '', markerFallback: 'error', unidade: 'segundos', duracao: '1', curve: 'linear', priority: '0' };
}

/**
 * @param {FormularioRegra} f
 * @param {{ sampleRate: number, grid: any, estados?: string[], marcadores?: string[] }} ctx
 * @returns {{ ok: true, regra: import('./edicao.mjs').CorpoTransicao } | { ok: false, erros: ErrosCampo }}
 */
export function formularioParaTransicao(f, ctx) {
    /** @type {ErrosCampo} */ const erros = {};
    const from = f.from === '' ? null : f.from;
    const to = f.to === '' ? null : f.to;
    if (from !== null && ctx.estados && !ctx.estados.includes(from)) erros.from = 'Estado de origem inexistente.';
    if (to !== null && ctx.estados && !ctx.estados.includes(to)) erros.to = 'Estado de destino inexistente.';
    if (from !== null && from === to) erros.to = 'Origem e destino não podem ser o mesmo estado.';
    if (!FRONTEIRAS_UI.some((x) => x.valor === f.boundary)) erros.boundary = 'Fronteira inválida.';
    else if ((f.boundary === 'beat' || f.boundary === 'bar') && !ctx.grid) erros.boundary = 'Tempo e compasso exigem grade.';
    if (f.boundary === 'marker') {
        if (f.markerId === '') erros.markerId = 'Escolha um marcador.';
        else if (ctx.marcadores && !ctx.marcadores.includes(f.markerId)) erros.markerId = 'Marcador inexistente.';
        if (f.markerFallback !== 'cycle' && f.markerFallback !== 'error') erros.markerFallback = 'Escolha ciclo ou erro.';
    }
    /** @type {{ durationFrames: number } | { durationPulses: number } | null} */
    let duracao = null;
    if (f.unidade === 'pulsos') {
        const n = lerNumero(f.duracao);
        if (!ctx.grid) erros.duracao = 'Duração em pulsos exige grade.';
        else if (n === null || n < 0) erros.duracao = 'Informe pulsos maiores ou iguais a zero.';
        else duracao = { durationPulses: n };
    } else {
        const r = segundosParaFrames(f.duracao, ctx.sampleRate);
        if (!r.ok) erros.duracao = r.mensagem;
        else duracao = { durationFrames: r.frames };
    }
    if (f.curve !== 'linear' && f.curve !== 'potencia-constante') erros.curve = 'Curva inválida.';
    const prioridade = lerNumero(f.priority);
    if (prioridade === null || !Number.isSafeInteger(prioridade)) erros.priority = 'A prioridade deve ser um número inteiro.';
    if (Object.keys(erros).length > 0 || !duracao) return { ok: false, erros };
    return {
        ok: true,
        regra: /** @type {any} */ ({
            from, to, boundary: f.boundary,
            ...(f.boundary === 'marker' ? { markerId: f.markerId, markerFallback: f.markerFallback } : {}),
            ...duracao, curve: f.curve, priority: prioridade,
        }),
    };
}

/** @param {import('../../adaptativa/documento.mjs').TransicaoAdaptativa} t @param {number} sampleRate @returns {FormularioRegra} */
export function transicaoParaFormulario(t, sampleRate) {
    const pulsos = t.durationPulses !== undefined;
    return {
        from: t.from ?? '', to: t.to ?? '', boundary: t.boundary, markerId: t.markerId ?? '', markerFallback: t.markerFallback ?? 'error',
        unidade: pulsos ? 'pulsos' : 'segundos',
        duracao: pulsos ? String(t.durationPulses) : framesParaSegundos(t.durationFrames ?? 0, sampleRate),
        curve: t.curve, priority: String(t.priority),
    };
}
