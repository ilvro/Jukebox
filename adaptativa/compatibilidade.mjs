// @ts-check
// Política para ouvintes remotos (MA14a). O protocolo `jukebox.mix` só descreve faixas convencionais: com alguém ouvindo
// pela mesa online, a composição toca pela reserva estéreo, igual para todos. O pacote completo só toca aqui e nunca é
// anunciado como cena sincronizada. Puro, sem DOM: `mesa.js` e a sessão adaptativa consultam estas decisões.

export const MODOS_ADAPTATIVA = Object.freeze({ COMPLETO: 'completo', RESERVA: 'reserva' });

/**
 * Quem pediu a cena. `local` é o operador no próprio Jukebox; os outros vêm do barramento (`evento.app`).
 * Só a Mesa mostra o `motivo` de uma recusa (`abrirNoApp`); o Atlas e chamadores desconhecidos ignoram a resposta.
 */
const MOSTRAM_RECUSA = new Set(['local', 'mesa']);

/** @param {string | null | undefined} chamador */
export function chamadorMostraRecusa(chamador) {
    return typeof chamador === 'string' && MOSTRAM_RECUSA.has(chamador);
}

export const AVISOS_COMPATIBILIDADE = Object.freeze({
    REMOTO: 'Há ouvintes pela mesa online: a composição toca pela reserva estéreo, a mesma para todos, sem mudar de intensidade.',
    PREPARANDO: 'A composição ainda está sendo preparada. Peça de novo em instantes.',
    SEM_RESERVA_REMOTO: 'Há ouvintes pela mesa online e a reserva estéreo desta composição ainda não carregou.',
    SEM_RESERVA: 'A reserva estéreo desta composição ainda não carregou.',
    MIGRAR: 'Alguém começou a ouvir pela mesa online, mas a composição completa só toca aqui. Troque para a reserva para todos ouvirem o mesmo.',
    DIVERGENTE: 'A composição completa só toca neste computador: quem ouve pela mesa online não a escuta.',
});

/**
 * Modo com que a cena adaptativa começa.
 * - Com ouvinte remoto, sempre a reserva (ou recusa, se ela não carregou): stems aqui e reserva lá não são a mesma execução.
 * - Pacote ainda em preparo: quem mostra recusa recebe o motivo (e o preparo segue); quem não mostra toca a reserva,
 *   para não ficar em silêncio sem explicação.
 * @param {{
 *   escolha: 'completo' | 'reserva',
 *   remoto: boolean,
 *   completoPronto: boolean,
 *   reservaPronta: boolean,
 *   chamador: string | null | undefined,
 * }} p
 * @returns {{ ok: true, modo: 'completo' | 'reserva', aviso?: string } | { ok: false, motivo: string, preparar: boolean }}
 */
export function decidirModo({ escolha, remoto, completoPronto, reservaPronta, chamador }) {
    if (escolha === MODOS_ADAPTATIVA.RESERVA) {
        return reservaPronta ? { ok: true, modo: 'reserva' } : { ok: false, motivo: AVISOS_COMPATIBILIDADE.SEM_RESERVA, preparar: false };
    }
    if (remoto) {
        return reservaPronta
            ? { ok: true, modo: 'reserva', aviso: AVISOS_COMPATIBILIDADE.REMOTO }
            : { ok: false, motivo: AVISOS_COMPATIBILIDADE.SEM_RESERVA_REMOTO, preparar: false };
    }
    if (completoPronto) return { ok: true, modo: 'completo' };
    if (!chamadorMostraRecusa(chamador) && reservaPronta) return { ok: true, modo: 'reserva', aviso: AVISOS_COMPATIBILIDADE.PREPARANDO };
    return { ok: false, motivo: reservaPronta ? AVISOS_COMPATIBILIDADE.PREPARANDO : AVISOS_COMPATIBILIDADE.SEM_RESERVA, preparar: true };
}

/**
 * Um ouvinte remoto ligou (ou desligou) com a composição tocando. Nada troca sozinho: a migração é pedida ao operador,
 * que vê o aviso; ao desligar, só se oferece voltar ao modo completo se era o escolhido.
 * @param {{ remoto: boolean, modoAtual: 'completo' | 'reserva' | null, escolha: 'completo' | 'reserva' | null }} p
 * @returns {{ migrar: boolean, podeVoltar: boolean, aviso: string | null }}
 */
export function mudancaDeOuvinte({ remoto, modoAtual, escolha }) {
    if (remoto && modoAtual === MODOS_ADAPTATIVA.COMPLETO) return { migrar: true, podeVoltar: false, aviso: AVISOS_COMPATIBILIDADE.MIGRAR };
    if (!remoto && modoAtual === MODOS_ADAPTATIVA.RESERVA && escolha === MODOS_ADAPTATIVA.COMPLETO) return { migrar: false, podeVoltar: true, aviso: null };
    return { migrar: false, podeVoltar: false, aviso: null };
}

/**
 * Estado da transmissão para a interface. `divergente`: o pacote toca aqui e quem ouve remotamente não o escuta.
 * @param {{ remoto: boolean, modoAtual: 'completo' | 'reserva' | null }} p
 * @returns {'sem-ouvintes' | 'sincronizada' | 'divergente'}
 */
export function estadoDaTransmissao({ remoto, modoAtual }) {
    if (!remoto) return 'sem-ouvintes';
    return modoAtual === MODOS_ADAPTATIVA.COMPLETO ? 'divergente' : 'sincronizada';
}

/**
 * A cena anunciada no `jukebox.mix`. Com o pacote completo tocando, nenhuma: as faixas do mix não são o que se ouve aqui.
 * @template T
 * @param {{ cena: T | null, modoAtual: 'completo' | 'reserva' | null }} p
 * @returns {T | null}
 */
export function cenaDoMix({ cena, modoAtual }) {
    return modoAtual === MODOS_ADAPTATIVA.COMPLETO ? null : cena;
}

/**
 * O que deve soar em cada modo: nunca a reserva e o pacote juntos.
 * @param {'completo' | 'reserva' | null} modo
 */
export function fontesDoModo(modo) {
    return { pacote: modo === MODOS_ADAPTATIVA.COMPLETO, reserva: modo === MODOS_ADAPTATIVA.RESERVA };
}
