// @ts-check
// Histórico de desfazer/refazer do Studio (puro). Guarda apenas comandos inversos (JSON pequeno)
// e um checkpoint do documento; nunca blobs nem PCM.

import { clonarProjeto } from './projeto.mjs';
import { aplicarComando } from './comandos.mjs';

export const LIMITE_HISTORICO_PADRAO = 100;

/** Aviso para a UI: o histórico vive só na sessão de edição. */
export const AVISO_HISTORICO_REABERTURA =
    'O desfazer não atravessa a reabertura do projeto: ao fechar ou recarregar o Studio, o histórico de edição é perdido.';

/**
 * @param {unknown} valor
 * @param {number} [profundidade]
 * @returns {boolean} true se só contém dados simples (JSON), sem binários/funções
 */
function ehDadoSimples(valor, profundidade = 0) {
    if (profundidade > 20) return false;
    if (valor === null || ['string', 'number', 'boolean'].includes(typeof valor)) return true;
    if (Array.isArray(valor)) return valor.every((v) => ehDadoSimples(v, profundidade + 1));
    if (typeof valor === 'object') {
        const proto = Object.getPrototypeOf(valor);
        if (proto !== Object.prototype && proto !== null) return false;
        return Object.values(/** @type {object} */ (valor)).every((v) => ehDadoSimples(v, profundidade + 1));
    }
    return false;
}

/**
 * @param {{ limite?: number, documento?: import('./projeto.mjs').ProjetoStudioV1 }} [opcoes]
 */
export function criarHistorico(opcoes = {}) {
    const limite = Number.isInteger(opcoes.limite) && /** @type {number} */ (opcoes.limite) > 0 ? /** @type {number} */ (opcoes.limite) : LIMITE_HISTORICO_PADRAO;
    /** @type {{ rotulo: string, inversa: Record<string, any> }[]} */
    let desfazer = [];
    /** @type {{ rotulo: string, inversa: Record<string, any> }[]} */
    let refazer = [];
    /** @type {import('./projeto.mjs').ProjetoStudioV1 | null} */
    let checkpoint = opcoes.documento ? clonarProjeto(opcoes.documento) : null;
    // Posição lógica = comandos aplicados desde o início; permite saber se voltamos ao checkpoint.
    let posicao = 0;
    /** @type {number | null} */
    let posicaoCheckpoint = checkpoint ? 0 : null;

    return {
        limite,
        /**
         * Registra uma edição já aplicada; limpa o redo e descarta a mais antiga acima do limite.
         * @param {Record<string, any>} inversa
         * @param {string} [rotulo]
         */
        registrar(inversa, rotulo = '') {
            if (!ehDadoSimples(inversa)) {
                throw new TypeError('Entrada de histórico deve conter só dados simples (sem blobs/PCM).');
            }
            desfazer.push({ rotulo, inversa: structuredClone(inversa) });
            if (desfazer.length > limite) desfazer.shift();
            refazer = [];
            posicao += 1;
            if (posicaoCheckpoint !== null && posicaoCheckpoint >= posicao) posicaoCheckpoint = null;
        },
        /**
         * Aplica o comando e o registra se tiver sucesso.
         * @param {import('./projeto.mjs').ProjetoStudioV1} documento
         * @param {Record<string, any>} comando
         * @param {{ gerarId?: (prefixo?: string) => string, rotulo?: string }} [opcoesComando]
         */
        executar(documento, comando, opcoesComando = {}) {
            const resultado = aplicarComando(documento, comando, opcoesComando);
            if (resultado.ok) this.registrar(resultado.inversa, opcoesComando.rotulo ?? String(comando.tipo));
            return resultado;
        },
        podeDesfazer: () => desfazer.length > 0,
        podeRefazer: () => refazer.length > 0,
        tamanho: () => ({ desfazer: desfazer.length, refazer: refazer.length }),
        /** @param {import('./projeto.mjs').ProjetoStudioV1} documento */
        desfazer(documento) {
            const entrada = desfazer[desfazer.length - 1];
            if (!entrada) return { ok: false, erro: { codigo: 'HISTORICO_VAZIO', caminho: '$', mensagem: 'Nada para desfazer.' } };
            const resultado = aplicarComando(documento, entrada.inversa);
            if (!resultado.ok) return resultado;
            desfazer.pop();
            refazer.push({ rotulo: entrada.rotulo, inversa: resultado.inversa });
            posicao -= 1;
            return resultado;
        },
        /** @param {import('./projeto.mjs').ProjetoStudioV1} documento */
        refazer(documento) {
            const entrada = refazer[refazer.length - 1];
            if (!entrada) return { ok: false, erro: { codigo: 'HISTORICO_VAZIO', caminho: '$', mensagem: 'Nada para refazer.' } };
            const resultado = aplicarComando(documento, entrada.inversa);
            if (!resultado.ok) return resultado;
            refazer.pop();
            desfazer.push({ rotulo: entrada.rotulo, inversa: resultado.inversa });
            posicao += 1;
            return resultado;
        },
        /** Define o checkpoint (ex.: última revisão salva). @param {import('./projeto.mjs').ProjetoStudioV1} documento */
        marcarCheckpoint(documento) {
            checkpoint = clonarProjeto(documento);
            posicaoCheckpoint = posicao;
        },
        obterCheckpoint: () => (checkpoint ? clonarProjeto(checkpoint) : null),
        /** true se o documento atual equivale ao checkpoint (nenhuma edição pendente). */
        estaNoCheckpoint: () => posicaoCheckpoint === posicao,
        /** Descarta todo o histórico (ex.: na reabertura). */
        limpar() {
            desfazer = [];
            refazer = [];
            posicao = 0;
            posicaoCheckpoint = checkpoint ? 0 : null;
        },
    };
}
