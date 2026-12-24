// @ts-check
// Conversões puras da matriz: a UI usa dB; o documento guarda ganho linear não negativo (silêncio = chave ausente).

import { GANHO_MAXIMO_ESTADO } from '../../adaptativa/documento.mjs';

/** Ícones-texto disponíveis para estados ('' = nenhum). */
export const ICONES_ESTADO = Object.freeze([
    { valor: '', rotulo: 'Sem ícone' },
    { valor: '🌿', rotulo: '🌿 Calma' },
    { valor: '🔍', rotulo: '🔍 Exploração' },
    { valor: '😰', rotulo: '😰 Tensão' },
    { valor: '⚔️', rotulo: '⚔️ Combate' },
    { valor: '🌅', rotulo: '🌅 Desfecho' },
    { valor: '🎵', rotulo: '🎵 Música' },
]);

/** Maior valor em dB aceito na célula (20·log10 do ganho máximo, ≈ +12,04). */
export const DB_MAXIMO = 20 * Math.log10(GANHO_MAXIMO_ESTADO);

/** @param {number} db */
export const dbParaLinear = (db) => 10 ** (db / 20);

/** Linear → dB arredondado a 0,1 para exibição; `null` para silêncio (ganho ausente ou 0), nunca -Infinity. @param {number | undefined} linear */
export function linearParaDb(linear) {
    if (typeof linear !== 'number' || !Number.isFinite(linear) || linear <= 0) return null;
    const db = Math.round(20 * Math.log10(linear) * 10) / 10;
    return Object.is(db, -0) ? 0 : db;
}

/** Texto da célula: "-3" ou "" para silêncio. @param {number | undefined} linear */
export function formatarDb(linear) {
    const db = linearParaDb(linear);
    return db === null ? '' : String(db);
}

/**
 * Interpreta o que o usuário digitou. Recusa vazio, não numérico, infinitos (silêncio é uma ação própria) e acima do máximo.
 * @param {string} texto
 * @returns {{ ok: true, db: number, linear: number } | { ok: false, mensagem: string }}
 */
export function interpretarDb(texto) {
    const t = String(texto).trim().replace(',', '.');
    if (t === '') return { ok: false, mensagem: 'Informe o ganho em dB ou marque silêncio.' };
    const db = Number(t);
    if (!Number.isFinite(db)) return { ok: false, mensagem: 'Ganho inválido: use um número em dB (para silêncio, marque "silêncio").' };
    const linear = dbParaLinear(db);
    if (linear > GANHO_MAXIMO_ESTADO) return { ok: false, mensagem: `O ganho máximo é ${DB_MAXIMO.toFixed(1)} dB (linear ${GANHO_MAXIMO_ESTADO}).` };
    return { ok: true, db, linear };
}
