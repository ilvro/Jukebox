// @ts-check
// Controle de reprodução da prévia para a interface (ST07b, parte de UI). Liga o transporte, a
// escolha do intervalo e a preparação do PCM. Não toca em DOM: a UI passa callbacks e lê o estado.
// Editar durante a prévia PAUSA a reprodução (opção mais simples e segura): o plano é recompilado
// quando o usuário toca de novo, a partir da posição em que parou.

import {
    MENSAGEM_EDICAO_DURANTE_PREVIA,
    decidirAlternar,
    fontesNecessarias,
    mensagemDeRecusa,
} from './reproducao.mjs';

/**
 * @param {{
 *   transporte: Pick<ReturnType<typeof import('./transporte.js').criarTransporte>, 'tocar' | 'pausar' | 'buscar' | 'parar' | 'obterEstado'>,
 *   obterProjeto: () => import('./projeto.mjs').ProjetoStudioV1 | null,
 *   obterIntervalo: () => ({ ok: true, inicioFrame: number, fimFrame: number, origem: string, posicaoFrame?: number } | { ok: false, mensagem: string }),
 *   prepararFonte: (fonte: import('./projeto.mjs').FonteProjeto, sampleRate: number) => Promise<unknown>,
 *   temPcm: (fonte: import('./projeto.mjs').FonteProjeto, sampleRate: number) => boolean,
 *   aoMensagem: (texto: string, erro: boolean) => void,
 *   aoConfirmacaoPendente?: (pendente: boolean) => void,
 * }} opcoes
 */
export function criarControleReproducao(opcoes) {
    let repetir = false;
    /** @type {Record<string, any> | null} Pedido que aguarda a escolha "ouvir simultaneamente". */
    let pendente = null;
    let preparandoFontes = false;

    /** @param {boolean} v @param {Record<string, any> | null} [pedido] */
    function definirPendente(v, pedido = null) {
        pendente = v ? pedido : null;
        opcoes.aoConfirmacaoPendente?.(v);
    }

    /** @param {Record<string, any>} pedido */
    async function executarPedido(pedido) {
        const res = /** @type {any} */ (await opcoes.transporte.tocar(pedido));
        if (res.ok) {
            definirPendente(false);
            opcoes.aoMensagem('', false);
            return res;
        }
        if (res.motivo === 'confirmacao-necessaria') definirPendente(true, pedido);
        const texto = mensagemDeRecusa(res);
        if (texto) opcoes.aoMensagem(texto, res.motivo !== 'confirmacao-necessaria');
        return res;
    }

    /**
     * Decodifica, com as guardas existentes, só as fontes do intervalo que ainda não estão em PCM.
     * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
     * @param {number} inicioFrame
     * @param {number} fimFrame
     */
    async function prepararFontes(projeto, inicioFrame, fimFrame) {
        const faltam = fontesNecessarias(projeto, inicioFrame, fimFrame).filter((f) => !opcoes.temPcm(f, projeto.sampleRate));
        if (faltam.length === 0) return true;
        preparandoFontes = true;
        opcoes.aoMensagem('Preparando o áudio das fontes para a prévia…', false);
        try {
            for (const f of faltam) await opcoes.prepararFonte(f, projeto.sampleRate);
            return true;
        } catch (erro) {
            opcoes.aoMensagem(
                `Não foi possível preparar "${faltam[0].name}": ${erro instanceof Error ? erro.message : 'falha desconhecida'}.`,
                true
            );
            return false;
        } finally {
            preparandoFontes = false;
        }
    }

    /** Toca a seleção da régua ou do playhead ao fim. */
    async function tocar() {
        const projeto = opcoes.obterProjeto();
        if (!projeto) {
            opcoes.aoMensagem('Abra um projeto para tocar.', true);
            return null;
        }
        if (preparandoFontes) return null;
        const intervalo = opcoes.obterIntervalo();
        if (!intervalo.ok) {
            opcoes.aoMensagem(intervalo.mensagem, true);
            return null;
        }
        if (!(await prepararFontes(projeto, intervalo.inicioFrame, intervalo.fimFrame))) return null;
        const pos = intervalo.posicaoFrame;
        return executarPedido({
            inicioFrame: intervalo.inicioFrame,
            fimFrame: intervalo.fimFrame,
            posicaoFrame: pos !== undefined && pos >= intervalo.inicioFrame && pos < intervalo.fimFrame ? pos : intervalo.inicioFrame,
            repetir,
        });
    }

    return {
        tocar,
        /** Espaço: alterna tocar/pausar conforme `decidirAlternar`. */
        async alternar() {
            const st = opcoes.transporte.obterEstado();
            const intervalo = opcoes.obterIntervalo();
            const acao = decidirAlternar(st.estado, intervalo.ok ? intervalo : null, st);
            if (acao === 'pausar') return opcoes.transporte.pausar();
            if (acao === 'retomar') return executarPedido({});
            if (acao === 'tocar') return tocar();
            return null;
        },
        pausar: () => opcoes.transporte.pausar(),
        async parar() {
            definirPendente(false);
            return opcoes.transporte.parar();
        },
        /** Confirma "ouvir simultaneamente" para o pedido que ficou pendente. */
        async confirmarSimultaneo() {
            if (!pendente) return null;
            const pedido = { ...pendente, permitirSimultaneo: true };
            definirPendente(false);
            return executarPedido(pedido);
        },
        temPendente: () => pendente !== null,
        cancelarPendente() {
            definirPendente(false);
        },
        /** @param {boolean} valor */
        async definirRepetir(valor) {
            repetir = valor;
            const st = opcoes.transporte.obterEstado();
            if (st.estado === 'tocando' || st.estado === 'pausado') {
                return executarPedido({ inicioFrame: st.inicioFrame, fimFrame: st.fimFrame, posicaoFrame: st.posicaoFrame, repetir });
            }
            return null;
        },
        obterRepetir: () => repetir,
        /** Clique na régua: busca na prévia em andamento (ou pausada); parada só move o playhead. */
        buscar(/** @type {number} */ quadro) {
            const st = opcoes.transporte.obterEstado();
            if (st.estado === 'tocando' || st.estado === 'pausado' || st.estado === 'suspenso') return opcoes.transporte.buscar(quadro);
            return false;
        },
        /**
         * Chamar depois de cada edição confirmada (inclui desfazer/refazer) ou de mudança de solo.
         * @param {string} [mensagem]
         */
        aoEdicao(mensagem = MENSAGEM_EDICAO_DURANTE_PREVIA) {
            if (opcoes.transporte.obterEstado().estado === 'tocando') {
                opcoes.transporte.pausar();
                opcoes.aoMensagem(mensagem, false);
                return true;
            }
            return false;
        },
    };
}
