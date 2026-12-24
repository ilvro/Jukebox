// @ts-check
// Transporte da composição: todas as camadas num `AudioBuffer` multicanal, tocado por uma fonte só em laço nativo.
// Serve à sessão e ao ensaio do Studio (contexto, destino e PCM são injetados). O tempo musical vive em quadros de
// EXECUÇÃO (ver `tempo.mjs`) e só vira segundos nas chamadas Web Audio.
//
// O laço é do próprio `AudioBufferSourceNode` (`loopStart`/`loopEnd`): nenhum ciclo depende de timer, então a aba em
// segundo plano não atrasa a música. Camadas silenciosas tocam com ganho zero e permanecem em fase.
//
// Uma fonte por camada não basta: no WebKitGTK uma fonte às vezes perde um bloco de 128 quadros (disputa de trava com
// o coletor de lixo) e aquela camada fica atrasada das outras até o fim. Com a fonte única elas andam juntas sempre.

import { criarLinha, ganhoEfetivo, verticesDesde } from './curvas.mjs';
import { criarGrafoComposicao } from './grafo.js';
import { ANTECEDENCIA_PADRAO_SEGUNDOS } from './fronteiras.mjs';
import { materialDaExecucao } from './tempo.mjs';
import { ehQuadroValido } from '../studio/tempo.mjs';

/** Rampa que evita clique ao soltar, retomar ou buscar no meio do som. */
export const RAMPA_ANTICLIQUE_SEGUNDOS = 0.008;
/** Limite de canais de `AudioBuffer` e de `ChannelSplitterNode` garantido pela especificação. */
export const MAXIMO_CANAIS_FONTE = 32;

/** @typedef {{ layerId: string, pcm: { canais: Float32Array[], sampleRate: number, frames: number }, offsetFrames?: number }} CanalTransporte `offsetFrames`: quadro do material em que o arquivo começa. */
/** @typedef {'parado' | 'tocando' | 'pausado' | 'descartado'} EstadoTransporteAdaptativo */
/** @typedef {{ ok: true } | { ok: false, codigo: string, mensagem: string }} Resultado */

/** @param {string} codigo @param {string} mensagem */
const falha = (codigo, mensagem) => ({ ok: /** @type {const} */ (false), codigo, mensagem });

/**
 * @param {{
 *   contexto: any,
 *   destino: any,
 *   relogio: Readonly<import('./tempo.mjs').Relogio>,
 *   canais: CanalTransporte[],
 *   ganhoComposicao?: number,
 *   antecedenciaSegundos?: number,
 *   aoInterromper?: (motivo: 'CONTEXTO_SUSPENSO' | 'CONTEXTO_FECHADO', quadro: number) => void,
 * }} opcoes
 */
export function criarTransporteAdaptativo({ contexto, destino, relogio, canais, ganhoComposicao = 1, antecedenciaSegundos = ANTECEDENCIA_PADRAO_SEGUNDOS, aoInterromper }) {
    const taxa = relogio.sampleRate;
    const { startFrame, endFrame } = relogio.loop;
    /** @type {EstadoTransporteAdaptativo} */
    let estado = 'parado';
    /** Posição congelada quando não está tocando. */
    let quadroParado = 0;
    let geracao = 0;
    /** @type {import('./curvas.mjs').LinhaDeGanhos} */
    let linha = criarLinha({});
    /** Cópia multicanal, reaproveitada entre execuções. @type {any} */
    let buffer = null;
    /** Quadro do material em que a cópia começa. */
    const base = Math.min(...canais.map((c) => c.offsetFrames ?? 0));
    /** Camadas audíveis na monitoração privada; `null` = todas. @type {Set<string> | null} */
    let monitor = null;

    /**
     * @typedef {{ grafo: ReturnType<typeof criarGrafoComposicao>, fonte: any, divisor: any, monitores: Map<string, any>, t0: number, q0: number, pararDeOuvir: () => void }} Execucao
     */
    /** @type {Execucao | null} */
    let execucao = null;
    /** Execuções já paradas que ainda soam a rampa final. @type {Set<Execucao>} */
    const soltando = new Set();

    /** Instante do contexto em que o quadro de execução soa. @param {number} quadro */
    function instanteDoQuadro(quadro) {
        if (!execucao) throw new Error('O transporte não está tocando.');
        return execucao.t0 + (quadro - execucao.q0) / taxa;
    }

    function quadroAtual() {
        if (estado !== 'tocando' || !execucao) return quadroParado;
        // A folga absorve o ruído de ponto flutuante quando `currentTime` cai exatamente num quadro.
        return execucao.q0 + Math.max(0, Math.floor((contexto.currentTime - execucao.t0) * taxa + 1e-3));
    }

    /**
     * Confere que cada camada cobre `[loop.startFrame, loop.endFrame)` e junta o PCM de todas, alinhado pelo material. A
     * conversão de taxa pode faltar com um quadro no fim: fica em silêncio.
     * @returns {Resultado}
     */
    function prepararBuffer() {
        if (buffer) return { ok: true };
        if (canais.length === 0) return falha('SEM_CANAIS', 'A composição não tem camadas para tocar.');
        const taxaPcm = canais[0].pcm.sampleRate;
        const total = canais.reduce((n, c) => n + c.pcm.canais.length, 0);
        if (total > MAXIMO_CANAIS_FONTE) return falha('CANAIS_DEMAIS', `A composição soma ${total} canais de áudio; o máximo é ${MAXIMO_CANAIS_FONTE}.`);
        if (canais.some((c) => c.pcm.sampleRate !== taxaPcm)) return falha('TAXA_DIVERGENTE', 'As camadas precisam estar na mesma taxa de amostragem.');
        const noPcm = (/** @type {number} */ quadros) => Number(((quadros * taxaPcm) / taxa).toPrecision(12));
        const frames = Math.ceil(noPcm(endFrame - base));
        for (const c of canais) {
            const offset = c.offsetFrames ?? 0;
            if (offset > startFrame || Math.ceil(noPcm(endFrame - offset)) - c.pcm.frames > 1) return falha('CANAL_NAO_COBRE_LOOP', `A camada "${c.layerId}" não cobre o loop inteiro.`);
        }
        const novo = contexto.createBuffer(total, frames, taxaPcm);
        let indice = 0;
        for (const c of canais) {
            const inicio = Math.round(noPcm((c.offsetFrames ?? 0) - base));
            for (const canal of c.pcm.canais) {
                const dados = canal.subarray(0, frames - inicio);
                if (typeof novo.copyToChannel === 'function') novo.copyToChannel(dados, indice, inicio);
                else novo.getChannelData(indice).set(dados, inicio);
                indice += 1;
            }
        }
        buffer = novo;
        return { ok: true };
    }

    /**
     * Fonte única -> divisor -> (junção estéreo) -> monitor -> ganho da camada.
     * @param {ReturnType<typeof criarGrafoComposicao>} grafo
     */
    function montarFonte(grafo) {
        const fonte = contexto.createBufferSource();
        fonte.buffer = buffer;
        fonte.loop = true;
        fonte.loopStart = (startFrame - base) / taxa;
        fonte.loopEnd = (endFrame - base) / taxa;
        const divisor = contexto.createChannelSplitter(buffer.numberOfChannels);
        fonte.connect(divisor);
        /** @type {Map<string, any>} */
        const monitores = new Map();
        let saida = 0;
        for (const c of canais) {
            const monitorNo = contexto.createGain();
            monitorNo.gain.value = monitor === null || monitor.has(c.layerId) ? 1 : 0;
            const n = c.pcm.canais.length;
            if (n === 1) divisor.connect(monitorNo, saida);
            else {
                const juncao = contexto.createChannelMerger(n);
                for (let i = 0; i < n; i += 1) divisor.connect(juncao, saida + i, i);
                juncao.connect(monitorNo);
            }
            saida += n;
            monitorNo.connect(grafo.entradaDaCamada(c.layerId));
            monitores.set(c.layerId, monitorNo);
        }
        return { fonte, divisor, monitores };
    }

    /** Desliga os nós de uma execução já encerrada. @param {Execucao} ex */
    function desligar(ex) {
        soltando.delete(ex);
        ex.fonte.onended = null;
        for (const no of [ex.fonte, ex.divisor, ...ex.monitores.values()]) { try { no.disconnect(); } catch { /* já desconectado */ } }
        ex.grafo.descartar();
    }

    /** Encerra a execução atual. Invalida a geração antes de soltar qualquer nó. @param {boolean} imediato */
    function encerrarExecucao(imediato) {
        geracao += 1;
        const ex = execucao;
        execucao = null;
        if (!ex) return;
        ex.pararDeOuvir();
        const agora = contexto.currentTime;
        // Sem contexto correndo, `onended` não chegaria e a rampa soaria só na retomada.
        const suave = !imediato && contexto.state === 'running' && agora > ex.t0;
        const fim = suave ? agora + RAMPA_ANTICLIQUE_SEGUNDOS : agora;
        if (suave) {
            const g = ex.grafo.ganhoComposicao;
            g.cancelScheduledValues(agora);
            g.setValueAtTime(ganhoComposicao, agora);
            g.linearRampToValueAtTime(0, fim);
        }
        try { ex.fonte.stop(fim); } catch { /* não iniciou */ }
        if (!suave) { desligar(ex); return; }
        soltando.add(ex);
        ex.fonte.onended = () => desligar(ex);
    }

    /**
     * Recria a fonte a partir de `quadro`. Síncrona: entre ler o relógio e o `start` nada cede a vez.
     * @param {number} quadro
     * @param {boolean} rampa
     * @returns {Resultado}
     */
    function tocarDesde(quadro, rampa) {
        encerrarExecucao(false);
        if (contexto.state === 'closed') return falha('CONTEXTO_FECHADO', 'O contexto de áudio foi fechado.');
        /** @type {ReturnType<typeof criarGrafoComposicao> | null} */
        let grafo = null;
        let partes;
        let t0 = 0;
        try {
            // Cópia antes de ler o relógio: alocar pode demorar mais que a antecedência.
            const r = prepararBuffer();
            if (!r.ok) return r;
            grafo = criarGrafoComposicao({ contexto, destino, layerIds: canais.map((c) => c.layerId), ganhoComposicao });
            partes = montarFonte(grafo);
            // Alinha ao quadro do dispositivo: um `start` fracionário faria o navegador interpolar todas as amostras.
            t0 = Math.ceil((contexto.currentTime + antecedenciaSegundos) * contexto.sampleRate) / contexto.sampleRate;
            for (const c of canais) {
                const param = grafo.ganhoDaCamada(c.layerId);
                param.setValueAtTime(ganhoEfetivo(linha, c.layerId, quadro), t0);
                for (const v of verticesDesde(linha, c.layerId, quadro)) param.linearRampToValueAtTime(v.valor, t0 + (v.quadro - quadro) / taxa);
            }
            if (rampa) {
                const g = grafo.ganhoComposicao;
                g.setValueAtTime(0, t0);
                g.linearRampToValueAtTime(ganhoComposicao, t0 + RAMPA_ANTICLIQUE_SEGUNDOS);
            }
            const { quadroMaterial } = materialDaExecucao(relogio, quadro);
            partes.fonte.start(t0 + Math.max(0, base - quadroMaterial) / taxa, Math.max(0, quadroMaterial - base) / taxa);
        } catch (erro) {
            grafo?.descartar();
            return falha('ERRO_AUDIO', erro instanceof Error ? erro.message : 'Falha ao criar a fonte.');
        }
        const minha = geracao;
        const aoMudarContexto = () => {
            if (geracao !== minha || estado !== 'tocando' || contexto.state === 'running') return;
            const motivo = contexto.state === 'closed' ? 'CONTEXTO_FECHADO' : 'CONTEXTO_SUSPENSO';
            congelar('pausado', true);
            aoInterromper?.(motivo, quadroParado);
        };
        contexto.addEventListener?.('statechange', aoMudarContexto);
        execucao = { grafo, ...partes, t0, q0: quadro, pararDeOuvir: () => contexto.removeEventListener?.('statechange', aoMudarContexto) };
        quadroParado = quadro;
        if (contexto.currentTime > t0) {
            // A música já teria começado atrasada em relação ao relógio das transições.
            congelar('pausado', true);
            return falha('JANELA_PERDIDA', 'O navegador atrasou o início do áudio além da antecedência.');
        }
        estado = 'tocando';
        return { ok: true };
    }

    /** @param {EstadoTransporteAdaptativo} novo @param {boolean} imediato */
    function congelar(novo, imediato) {
        quadroParado = quadroAtual();
        estado = novo;
        encerrarExecucao(imediato);
    }

    return {
        /**
         * Inicia uma execução nova no quadro pedido (0 = início do material).
         * @param {{ quadro?: number, linha: import('./curvas.mjs').LinhaDeGanhos }} params
         * @returns {Resultado}
         */
        iniciar({ quadro = 0, linha: nova }) {
            if (estado === 'descartado') return falha('DESCARTADO', 'O transporte foi descartado.');
            if (!ehQuadroValido(quadro)) return falha('QUADRO_INVALIDO', 'O quadro inicial deve ser inteiro >= 0.');
            linha = nova;
            estado = 'parado';
            return tocarDesde(quadro, quadro > 0);
        },
        /** Congela a posição musical e solta a fonte. @returns {number} quadro congelado */
        pausar() {
            if (estado === 'tocando') congelar('pausado', false);
            return quadroParado;
        },
        /** Recria a fonte na posição congelada. @returns {Resultado} */
        retomar() {
            if (estado !== 'pausado') return falha('ESTADO_INVALIDO', 'Só é possível retomar depois de pausar.');
            return tocarDesde(quadroParado, true);
        },
        /** @param {number} quadro Quadro de execução. @returns {Resultado} */
        buscar(quadro) {
            if (estado === 'descartado' || estado === 'parado') return falha('ESTADO_INVALIDO', 'Nenhuma execução para buscar.');
            if (!ehQuadroValido(quadro)) return falha('QUADRO_INVALIDO', 'O quadro deve ser inteiro >= 0.');
            if (estado === 'tocando') return tocarDesde(quadro, true);
            quadroParado = quadro;
            return { ok: true };
        },
        /** Para e volta ao início. Repetir é seguro. */
        parar() {
            if (estado === 'descartado') return;
            estado = 'parado';
            encerrarExecucao(false);
            quadroParado = 0;
        },
        /** Solta tudo na hora, sem fechar o contexto. */
        descartar() {
            if (estado === 'descartado') return;
            estado = 'descartado';
            encerrarExecucao(true);
            for (const ex of [...soltando]) desligar(ex);
            buffer = null;
        },
        /**
         * Troca os envelopes futuros. As duas linhas precisam coincidir até `aPartirDe`.
         * @param {import('./curvas.mjs').LinhaDeGanhos} nova
         * @param {number} aPartirDe Quadro de execução ainda não tocado.
         * @returns {Resultado}
         */
        aplicarLinha(nova, aPartirDe) {
            if (estado === 'descartado') return falha('DESCARTADO', 'O transporte foi descartado.');
            if (estado !== 'tocando' || !execucao) { linha = nova; return { ok: true }; }
            const quando = instanteDoQuadro(aPartirDe);
            if (quando <= contexto.currentTime) return falha('JANELA_PERDIDA', 'O navegador atrasou o agendamento além da antecedência.');
            linha = nova;
            for (const c of canais) {
                const param = execucao.grafo.ganhoDaCamada(c.layerId);
                // Ancora antes de cancelar: assim a rampa em curso nunca fica sem o ponto de chegada.
                param.linearRampToValueAtTime(ganhoEfetivo(nova, c.layerId, aPartirDe), quando);
                param.cancelScheduledValues(quando + 0.5 / taxa);
                for (const v of verticesDesde(nova, c.layerId, aPartirDe)) param.linearRampToValueAtTime(v.valor, instanteDoQuadro(v.quadro));
            }
            return { ok: true };
        },
        /** Monitoração privada (solo): não altera a matriz. @param {Iterable<string> | null} layerIds */
        definirMonitor(layerIds) {
            monitor = layerIds === null ? null : new Set(layerIds);
            for (const [id, no] of execucao?.monitores ?? []) no.gain.value = monitor === null || monitor.has(id) ? 1 : 0;
        },
        quadroAtual,
        instanteDoQuadro,
        estado: () => estado,
        geracao: () => geracao,
    };
}
