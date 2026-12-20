// @ts-check
// Lógica pura do mixer do Studio (ST08b): dB <-> linear, formatação, comandos de ajuste, peak hold e
// aviso de soma saturada. Sem DOM nem Web Audio. O documento guarda ganho LINEAR; a interface mostra dB.
// "Pico de amostra" é o maior |amostra| lido; não é true peak (não há sobreamostragem).

import { avaliarMix } from './mix-referencia.mjs';

/** Limites da interface em dB (o documento aceita qualquer ganho linear >= 0). */
export const DB_MINIMO = -60;
export const DB_MAXIMO = 12;

export const MENSAGEM_SOMA_SATURADA =
    'Soma saturada: o pico de amostra passou de 0 dBFS (1,0). Nada foi normalizado nem limitado; reduza o ganho de pistas ou do grupo.';

/**
 * @param {number} db
 * @returns {number} ganho linear (>= 0); `-Infinity` vira 0
 */
export function dbParaLinear(db) {
    if (db === -Infinity) return 0;
    if (!Number.isFinite(db)) return NaN;
    return 10 ** (db / 20);
}

/**
 * @param {number} linear
 * @returns {number} dB; 0 vira `-Infinity`; negativo/NaN vira NaN
 */
export function linearParaDb(linear) {
    if (!Number.isFinite(linear) || linear < 0) return NaN;
    if (linear === 0) return -Infinity;
    return 20 * Math.log10(linear);
}

/**
 * Texto de dB com uma casa e vírgula decimal ("-6,0 dB", "-∞ dB").
 * @param {number} linear
 * @returns {string}
 */
export function formatarDb(linear) {
    const db = linearParaDb(linear);
    if (Number.isNaN(db)) return '—';
    if (db === -Infinity) return '-∞ dB';
    return `${db.toFixed(1).replace('.', ',')} dB`;
}

/**
 * Lê um campo de dB digitado ("-6", "−6,5", "-inf", "mudo", "+3"). Limita à faixa da interface.
 * @param {unknown} texto
 * @returns {{ ok: true, linear: number } | { ok: false, mensagem: string }}
 */
export function lerDbDigitado(texto) {
    if (typeof texto !== 'string' && typeof texto !== 'number') return { ok: false, mensagem: 'Informe o ganho em dB.' };
    const t = String(texto).trim().toLowerCase().replace('−', '-').replace(',', '.').replace(/\s*db$/, '');
    if (t === '-inf' || t === '-∞' || t === 'inf' || t === 'mudo') return { ok: true, linear: 0 };
    if (!/^[+-]?\d+(\.\d+)?$/.test(t)) return { ok: false, mensagem: 'Ganho inválido: use um número em dB, por exemplo -6 ou -inf.' };
    const db = Number(t);
    if (db < DB_MINIMO) return { ok: true, linear: 0 };
    if (db > DB_MAXIMO) return { ok: false, mensagem: `O ganho máximo na interface é +${DB_MAXIMO} dB.` };
    return { ok: true, linear: dbParaLinear(db) };
}

/**
 * Pan em texto: "C", "E 30" ou "D 50" (porcentagem).
 * @param {number} pan
 * @returns {string}
 */
export function formatarPan(pan) {
    if (!Number.isFinite(pan)) return '—';
    const pct = Math.round(Math.abs(pan) * 100);
    if (pct === 0) return 'C';
    return `${pan < 0 ? 'E' : 'D'} ${pct}`;
}

/**
 * Lê o pan digitado: "C", "E 30", "D 50", ou número de -100 (esquerda) a 100 (direita).
 * @param {unknown} texto
 * @returns {{ ok: true, pan: number } | { ok: false, mensagem: string }}
 */
export function lerPanDigitado(texto) {
    const t = String(texto ?? '').trim().toLowerCase().replace(',', '.');
    if (t === 'c' || t === 'centro') return { ok: true, pan: 0 };
    const m = /^(?:([ed])\s*)?([+-]?\d+(?:\.\d+)?)$/.exec(t);
    if (!m) return { ok: false, mensagem: 'Pan inválido: use C, E 30, D 50 ou um número de -100 a 100.' };
    let valor = Number(m[2]);
    if (m[1] === 'e') valor = -Math.abs(valor);
    if (m[1] === 'd') valor = Math.abs(valor);
    if (valor < -100 || valor > 100) return { ok: false, mensagem: 'O pan vai de -100 (esquerda) a 100 (direita).' };
    return { ok: true, pan: valor / 100 };
}

/**
 * Comando `mixer` para ajustar um campo de uma pista ou grupo (reversível pelo histórico).
 * Sem mudança real devolve recusa com mensagem.
 * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @param {{ alvo: 'pista' | 'grupo', id: string, campo: 'gain' | 'pan' | 'muted', valor: number | boolean }} ajuste
 * @returns {{ ok: true, comando: Record<string, any> } | { ok: false, erro: { codigo: string, mensagem: string } }}
 */
export function planejarAjusteMixer(projeto, ajuste) {
    const lista = ajuste.alvo === 'pista' ? projeto.tracks : projeto.groups;
    const item = /** @type {Record<string, any> | undefined} */ (lista.find((x) => x.id === ajuste.id));
    if (!item) return { ok: false, erro: { codigo: 'ALVO_INEXISTENTE', mensagem: 'Pista ou grupo não encontrado.' } };
    if (item[ajuste.campo] === ajuste.valor) return { ok: false, erro: { codigo: 'SEM_MUDANCA', mensagem: 'Sem mudança.' } };
    return { ok: true, comando: { tipo: 'mixer', ajustes: [{ alvo: ajuste.alvo, id: ajuste.id, campo: ajuste.campo, valor: ajuste.valor }] } };
}

/**
 * Comando de crossfade entre exatamente dois clipes selecionados (a validação de sobreposição é do comando).
 * @param {string[]} clipeIds
 * @param {'linear' | 'potencia-constante'} curva
 * @returns {{ ok: true, comando: Record<string, any> } | { ok: false, erro: { codigo: string, mensagem: string } }}
 */
export function planejarCrossfade(clipeIds, curva) {
    if (clipeIds.length !== 2) {
        return { ok: false, erro: { codigo: 'SELECAO_INVALIDA', mensagem: 'Selecione exatamente dois clipes sobrepostos da mesma pista para criar o crossfade.' } };
    }
    return { ok: true, comando: { tipo: 'crossfade', clipeIds: [...clipeIds], curva } };
}

/**
 * Aviso de soma saturada. `null` quando o pico de amostra cabe em 1,0.
 * @param {number} picoLinear
 * @returns {string | null}
 */
export function avisoDeSaturacao(picoLinear) {
    return Number.isFinite(picoLinear) && picoLinear > 1 ? MENSAGEM_SOMA_SATURADA : null;
}

/**
 * Texto do pico de amostra em dBFS.
 * @param {number} picoLinear
 * @returns {string}
 */
export function formatarPico(picoLinear) {
    const db = linearParaDb(picoLinear);
    if (Number.isNaN(db)) return '—';
    if (db === -Infinity) return '-∞ dBFS';
    return `${db.toFixed(1).replace('.', ',')} dBFS`;
}

/**
 * Medidor com peak hold: guarda o maior pico de amostra desde o último `resetar`. Não grava nada.
 */
export function criarPeakHold() {
    let atual = 0;
    let maximo = 0;
    return {
        /** @param {number} pico */
        atualizar(pico) {
            atual = Number.isFinite(pico) && pico > 0 ? pico : 0;
            if (atual > maximo) maximo = atual;
            return { atual, maximo, saturou: maximo > 1 };
        },
        resetar() {
            atual = 0;
            maximo = 0;
        },
        obter: () => ({ atual, maximo, saturou: maximo > 1 }),
    };
}

/**
 * Avalia a soma do plano sem normalizar nem limitar: pico de amostra da mix e por pista.
 * @param {import('./plano-audio.mjs').PlanoAudio} plano
 * @param {(sourceId: string) => ArrayLike<number>[]} obterCanais
 * @returns {{ picoMestre: number, picoPorPista: Record<string, number>, saturada: boolean, aviso: string | null }}
 */
export function analisarSoma(plano, obterCanais) {
    const mestre = avaliarMix(plano, obterCanais);
    /** @type {Record<string, number>} */
    const picoPorPista = {};
    for (const pista of plano.pistas) {
        const so = avaliarMix({
            ...plano,
            pistas: [{ ...pista, grupos: pista.grupos }],
            eventos: plano.eventos.filter((e) => e.trackId === pista.id),
        }, obterCanais);
        picoPorPista[pista.id] = so.picoAmostra;
    }
    return { picoMestre: mestre.picoAmostra, picoPorPista, saturada: mestre.picoAmostra > 1, aviso: avisoDeSaturacao(mestre.picoAmostra) };
}
