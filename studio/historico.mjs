// @ts-check
// Histórico de desfazer/refazer (puro): só comandos inversos (JSON pequeno) e um checkpoint; nunca blobs nem PCM.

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

/** @typedef {import('./projeto.mjs').ProjetoStudioV1} Projeto */
/** @typedef {{ rotulo: string, inversa: Record<string, any> }} Entrada */

/**
 * @param {{ limite?: number, documento?: Projeto }} [opcoes]
 */
export function criarHistorico(opcoes = {}) {
    const limite = Number.isInteger(opcoes.limite) && /** @type {number} */ (opcoes.limite) > 0 ? /** @type {number} */ (opcoes.limite) : LIMITE_HISTORICO_PADRAO;
    /** @type {Entrada[]} */
    let desfazer = [];
    /** @type {Entrada[]} */
    let refazer = [];
    /** @type {Projeto | null} */
    let checkpoint = opcoes.documento ? clonarProjeto(opcoes.documento) : null;
    // Comandos aplicados desde o início: permite saber se voltamos ao checkpoint.
    let posicao = 0;
    /** @type {number | null} */
    let posicaoCheckpoint = checkpoint ? 0 : null;

    /**
     * Aplica a inversa do topo de `de` e a empilha em `para` (que passa a guardar a inversa da inversa).
     * @param {Entrada[]} de
     * @param {Entrada[]} para
     * @param {number} passo
     * @param {string} vazio
     * @param {Projeto} documento
     */
    function percorrer(de, para, passo, vazio, documento) {
        const entrada = de[de.length - 1];
        if (!entrada) return { ok: /** @type {const} */ (false), erro: { codigo: 'HISTORICO_VAZIO', caminho: '$', mensagem: vazio } };
        const resultado = aplicarComando(documento, entrada.inversa);
        if (!resultado.ok) return resultado;
        de.pop();
        para.push({ rotulo: entrada.rotulo, inversa: resultado.inversa });
        posicao += passo;
        return resultado;
    }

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
         * @param {Projeto} documento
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
        /** @param {Projeto} documento */
        desfazer: (documento) => percorrer(desfazer, refazer, -1, 'Nada para desfazer.', documento),
        /** @param {Projeto} documento */
        refazer: (documento) => percorrer(refazer, desfazer, 1, 'Nada para refazer.', documento),
        /** Define o checkpoint (ex.: última revisão salva). @param {Projeto} documento */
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
