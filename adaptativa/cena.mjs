// @ts-check
// Cena com composição adaptativa (MA12): a cena é convencional (a faixa da reserva e as companheiras) e `adaptativa`
// aponta o pacote publicado. Decisões puras de prontidão e ativação; quem prepara e toca é `runtime-navegador.js`.

import { decidirModo } from './compatibilidade.mjs';

/** @typedef {'pronto' | 'preparando' | 'falhou' | 'nao-carregado'} EstadoDoPacote */

export const TEXTOS_CENA_ADAPTATIVA = Object.freeze({
    NAO_CARREGADO: 'A composição desta cena ainda não foi preparada.',
    PREPARANDO: 'A composição desta cena está sendo preparada.',
    PREPARANDO_LOCAL: 'Preparando a composição…',
    ESCOLHER_RESERVA: 'Para tocar mesmo assim, escolha o modo reserva desta cena.',
});

/** A faixa da reserva dentro da cena (a da publicação do pacote). @param {{ tracks: any[], adaptativa: { publicacaoId: string } }} cena */
export const ehFaixaDaReserva = (cena) => (/** @type {any} */ t) => t?.publicacaoId === cena.adaptativa.publicacaoId;

/** A cena aponta um pacote adaptativo válido o bastante para ser tratada como tal. @param {any} cena */
export function ehCenaAdaptativa(cena) {
    const a = cena?.adaptativa;
    return Boolean(a && typeof a.publicacaoId === 'string' && Number.isSafeInteger(a.versao) && Array.isArray(cena.tracks));
}

/** @param {any} cena @returns {'completo' | 'reserva'} */
export const escolhaDaCena = (cena) => (cena?.adaptativa?.modo === 'reserva' ? 'reserva' : 'completo');

/**
 * Prontidão no protocolo existente (`{ total, faltando }`). Conta as faixas convencionais (reserva e companheiras), mas
 * só chega a zero faltando quando o modo que vai tocar está validado: com o pacote ainda não preparado, a cena tem ao
 * menos uma pendência. Com ouvinte remoto, o modo que toca é a reserva.
 * @param {{ total: number, faltandoConvencional: number, reservaPronta: boolean, escolha: 'completo' | 'reserva', remoto: boolean, pacote: EstadoDoPacote, motivoFalha?: string | null }} p
 * @returns {{ faltando: number, classificacao: 'completo' | 'reserva' | 'indisponivel', motivo: string | null }}
 */
export function prontidaoAdaptativa({ total, faltandoConvencional, reservaPronta, escolha, remoto, pacote, motivoFalha = null }) {
    if (remoto || escolha === 'reserva') {
        return { faltando: faltandoConvencional, classificacao: reservaPronta ? 'reserva' : 'indisponivel', motivo: null };
    }
    if (pacote === 'pronto') return { faltando: faltandoConvencional, classificacao: 'completo', motivo: null };
    const motivo = pacote === 'falhou' ? (motivoFalha ?? 'A composição não pôde ser preparada.') : pacote === 'preparando' ? TEXTOS_CENA_ADAPTATIVA.PREPARANDO : TEXTOS_CENA_ADAPTATIVA.NAO_CARREGADO;
    return { faltando: Math.min(Math.max(1, faltandoConvencional), Math.max(1, total)), classificacao: 'indisponivel', motivo };
}

/**
 * O que fazer com um pedido de ativação.
 * - `completo`: o pacote já está preparado; toca.
 * - `reserva`: toca a cena convencional (reserva e companheiras), com aviso quando não foi a escolha.
 * - `preparar-e-iniciar`: o operador pediu aqui e o pacote não está pronto; prepara e toca quando terminar.
 * - `recusar`: com o motivo; `preparar` diz se vale começar o preparo em segundo plano (sem tocar ao terminar).
 * Pacote que falhou não cai na reserva sozinho: só a reserva escolhida toca uma composição incompleta.
 * @param {{ escolha: 'completo' | 'reserva', remoto: boolean, pacote: EstadoDoPacote, motivoFalha?: string | null, reservaPronta: boolean, chamador: string | null | undefined }} p
 * @returns {{ acao: 'completo' } | { acao: 'reserva', aviso?: string } | { acao: 'preparar-e-iniciar' } | { acao: 'recusar', motivo: string, preparar: boolean }}
 */
export function decidirAtivacaoAdaptativa({ escolha, remoto, pacote, motivoFalha = null, reservaPronta, chamador }) {
    if (escolha === 'completo' && !remoto && pacote === 'falhou') {
        return { acao: 'recusar', motivo: `${motivoFalha ?? 'A composição não pôde ser preparada.'} ${TEXTOS_CENA_ADAPTATIVA.ESCOLHER_RESERVA}`, preparar: false };
    }
    if (escolha === 'completo' && !remoto && pacote !== 'pronto' && chamador === 'local') return { acao: 'preparar-e-iniciar' };
    const d = decidirModo({ escolha, remoto, completoPronto: pacote === 'pronto', reservaPronta, chamador });
    if (!d.ok) return { acao: 'recusar', motivo: d.motivo, preparar: d.preparar && pacote !== 'preparando' };
    if (d.modo === 'completo') return { acao: 'completo' };
    return d.aviso ? { acao: 'reserva', aviso: d.aviso } : { acao: 'reserva' };
}

