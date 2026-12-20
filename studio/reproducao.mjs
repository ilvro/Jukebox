// @ts-check
// Regras puras da reprodução da prévia (ST07b, UI): intervalo a tocar, ação da tecla Espaço, fontes que
// precisam de PCM e texto das recusas.

import { fimDoIntervalo, intervalosSobrepoem } from './tempo.mjs';

export const MENSAGEM_EDICAO_DURANTE_PREVIA =
    'A prévia foi pausada porque o projeto foi editado. Toque para ouvir a versão nova a partir desta posição.';
export const MENSAGEM_CONFIRMACAO_SIMULTANEA =
    'Há áudio tocando na biblioteca. Escolha entre cancelar e ouvir simultaneamente.';

/**
 * Ordena dois quadros em `[início, fim)`; `null` se forem iguais ou inválidos.
 * @param {number} a
 * @param {number} b
 * @returns {{ inicioFrame: number, fimFrame: number } | null}
 */
export function normalizarSelecaoRegua(a, b) {
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < 0 || a === b) return null;
    return { inicioFrame: Math.min(a, b), fimFrame: Math.max(a, b) };
}

/**
 * Intervalo a tocar: a seleção marcada na régua, se existir; senão do playhead ao fim dos clipes.
 * @param {{ selecao: { inicioFrame: number, fimFrame: number } | null, playhead: number, fimClipes: number }} entrada
 * @returns {{ ok: true, inicioFrame: number, fimFrame: number, origem: 'regua' | 'playhead' } | { ok: false, mensagem: string }}
 */
export function escolherIntervaloTocar({ selecao, playhead, fimClipes }) {
    if (selecao && Number.isSafeInteger(selecao.inicioFrame) && Number.isSafeInteger(selecao.fimFrame) && selecao.fimFrame > selecao.inicioFrame && selecao.inicioFrame >= 0) {
        return { ok: true, inicioFrame: selecao.inicioFrame, fimFrame: selecao.fimFrame, origem: 'regua' };
    }
    if (fimClipes <= 0) return { ok: false, mensagem: 'Não há clipes para tocar.' };
    if (!Number.isSafeInteger(playhead) || playhead < 0) return { ok: false, mensagem: 'Posição do playhead inválida.' };
    if (playhead >= fimClipes) {
        return { ok: false, mensagem: 'O playhead está depois do último clipe: mova-o ou marque um intervalo na régua.' };
    }
    return { ok: true, inicioFrame: playhead, fimFrame: fimClipes, origem: 'playhead' };
}

/**
 * Fontes (disponíveis) de clipes que intersectam o intervalo: só estas precisam de PCM para tocar.
 * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @param {number} inicioFrame
 * @param {number} fimFrame
 * @returns {import('./projeto.mjs').FonteProjeto[]}
 */
export function fontesNecessarias(projeto, inicioFrame, fimFrame) {
    const usadas = new Set();
    for (const c of projeto.clips) {
        const fim = fimDoIntervalo(c.startFrame, c.durationFrames);
        if (fim !== null && intervalosSobrepoem(c.startFrame, fim, inicioFrame, fimFrame)) usadas.add(c.sourceId);
    }
    return projeto.sources.filter((f) => usadas.has(f.id) && f.availability === 'disponivel');
}

/**
 * O que Espaço faz: tocando pausa; pausado/suspenso com a mesma seleção retoma; com seleção diferente
 * ou parado toca de novo; preparando/fechado ignora.
 * @param {string} estado
 * @param {{ inicioFrame: number, fimFrame: number } | null} desejado Intervalo que seria tocado agora.
 * @param {{ inicioFrame: number, fimFrame: number }} noTransporte Seleção guardada no transporte.
 * @returns {'pausar' | 'retomar' | 'tocar' | 'ignorar'}
 */
export function decidirAlternar(estado, desejado, noTransporte) {
    if (estado === 'preparando' || estado === 'fechado') return 'ignorar';
    if (estado === 'tocando') return 'pausar';
    if (estado === 'pausado' || estado === 'suspenso') {
        const igual = !desejado || (desejado.inicioFrame === noTransporte.inicioFrame && desejado.fimFrame === noTransporte.fimFrame);
        return igual ? 'retomar' : 'tocar';
    }
    return 'tocar';
}

/**
 * Texto de uma recusa do transporte/escuta; `null` quando não há o que dizer (pedido substituído).
 * @param {{ motivo?: string, mensagem?: string } | null | undefined} resultado
 * @returns {string | null}
 */
export function mensagemDeRecusa(resultado) {
    if (!resultado) return null;
    switch (resultado.motivo) {
        case 'cancelado':
        case 'escuta-fechada':
        case 'transporte-fechado':
            return null;
        case 'confirmacao-necessaria':
            return MENSAGEM_CONFIRMACAO_SIMULTANEA;
        case 'cancelado-pelo-usuario':
            return 'Escuta simultânea cancelada.';
        default:
            return resultado.mensagem ?? 'Não foi possível tocar a prévia.';
    }
}
