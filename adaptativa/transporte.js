// @ts-check
// Transporte da composição: uma fonte em laço nativo por camada, todas com o mesmo contexto e o mesmo instante inicial.
// Serve à sessão e ao ensaio do Studio (contexto, destino e PCM são injetados). O tempo musical vive em quadros de
// EXECUÇÃO (ver `tempo.mjs`) e só vira segundos nas chamadas Web Audio.
//
// O laço é do próprio `AudioBufferSourceNode` (`loopStart`/`loopEnd`): nenhum ciclo depende de timer, então a aba em
// segundo plano não atrasa a música. Camadas silenciosas tocam com ganho zero e permanecem em fase.

import { criarLinha, ganhoEfetivo, verticesDesde } from './curvas.mjs';
import { criarGrafoComposicao } from './grafo.js';
import { ANTECEDENCIA_PADRAO_SEGUNDOS } from './fronteiras.mjs';
import { materialDaExecucao } from './tempo.mjs';
import { ehQuadroValido } from '../studio/tempo.mjs';

/** Rampa que evita clique ao soltar, retomar ou buscar no meio do som. */
export const RAMPA_ANTICLIQUE_SEGUNDOS = 0.008;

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
    /** Cópias em `AudioBuffer` reaproveitadas entre execuções. @type {Map<string, any>} */
    const buffers = new Map();
    /** Camadas audíveis na monitoração privada; `null` = todas. @type {Set<string> | null} */
    let monitor = null;

    /**
     * @typedef {{ grafo: ReturnType<typeof criarGrafoComposicao>, fontes: Array<{ layerId: string, no: any, monitor: any }>, t0: number, q0: number, pararDeOuvir: () => void }} Execucao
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
     * Confere a cobertura de `[loop.startFrame, loop.endFrame)` e copia o PCM. Um canal curto faria o navegador encurtar
     * só o laço dele e sair de fase. A conversão de taxa pode faltar com um quadro no fim: completa com silêncio.
     * @param {CanalTransporte} canal
     * @param {ReturnType<typeof criarGrafoComposicao>} grafo
     * @returns {Resultado}
     */
    function prepararBuffer(canal, grafo) {
        if (buffers.has(canal.layerId)) return { ok: true };
        const offset = canal.offsetFrames ?? 0;
        const necessarios = Math.ceil(Number((((endFrame - offset) * canal.pcm.sampleRate) / taxa).toPrecision(12)));
        if (offset > startFrame || necessarios - canal.pcm.frames > 1) return falha('CANAL_NAO_COBRE_LOOP', `A camada "${canal.layerId}" não cobre o loop inteiro.`);
        buffers.set(canal.layerId, grafo.criarBuffer({ ...canal.pcm, frames: Math.max(necessarios, canal.pcm.frames) }));
        return { ok: true };
    }

    /** Desliga os nós de uma execução já encerrada. @param {Execucao} ex */
    function desligar(ex) {
        soltando.delete(ex);
        for (const f of ex.fontes) {
            f.no.onended = null;
            try { f.no.disconnect(); } catch { /* já desconectado */ }
            try { f.monitor.disconnect(); } catch { /* já desconectado */ }
        }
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
        for (const f of ex.fontes) { try { f.no.stop(fim); } catch { /* não iniciou */ } }
        if (!suave || ex.fontes.length === 0) { desligar(ex); return; }
        soltando.add(ex);
        ex.fontes[0].no.onended = () => desligar(ex);
    }

    /**
     * Recria todas as fontes a partir de `quadro`. Síncrona: entre ler o relógio e o último `start` nada cede a vez.
     * @param {number} quadro
     * @param {boolean} rampa
     * @returns {Resultado}
     */
    function tocarDesde(quadro, rampa) {
        encerrarExecucao(false);
        if (contexto.state === 'closed') return falha('CONTEXTO_FECHADO', 'O contexto de áudio foi fechado.');
        const grafo = criarGrafoComposicao({ contexto, destino, layerIds: canais.map((c) => c.layerId), ganhoComposicao });
        /** @type {Execucao['fontes']} */
        const fontes = [];
        const { quadroMaterial, ciclo } = materialDaExecucao(relogio, quadro);
        // Cópias antes de ler o relógio: alocar pode demorar mais que a antecedência.
        for (const c of canais) {
            const r = prepararBuffer(c, grafo);
            if (!r.ok) { grafo.descartar(); return r; }
        }
        // Alinha ao quadro do dispositivo: um `start` fracionário faria o navegador interpolar todas as amostras.
        const t0 = Math.ceil((contexto.currentTime + antecedenciaSegundos) * contexto.sampleRate) / contexto.sampleRate;
        try {
            for (const c of canais) {
                const offset = c.offsetFrames ?? 0;
                const no = contexto.createBufferSource();
                no.buffer = buffers.get(c.layerId);
                no.loop = true;
                no.loopStart = (startFrame - offset) / taxa;
                no.loopEnd = (endFrame - offset) / taxa;
                const mon = contexto.createGain();
                mon.gain.value = monitor === null || monitor.has(c.layerId) ? 1 : 0;
                no.connect(mon);
                mon.connect(grafo.entradaDaCamada(c.layerId));
                fontes.push({ layerId: c.layerId, no, monitor: mon });
                const param = grafo.ganhoDaCamada(c.layerId);
                param.setValueAtTime(ganhoEfetivo(linha, c.layerId, quadro), t0);
                for (const v of verticesDesde(linha, c.layerId, quadro)) param.linearRampToValueAtTime(v.valor, t0 + (v.quadro - quadro) / taxa);
                // Só na introdução (ciclo 1) o arquivo pode começar depois do quadro pedido.
                const atraso = ciclo === 1 ? Math.max(0, offset - quadroMaterial) : 0;
                no.start(t0 + atraso / taxa, Math.max(0, quadroMaterial - offset) / taxa);
            }
            if (rampa) {
                const g = grafo.ganhoComposicao;
                g.setValueAtTime(0, t0);
                g.linearRampToValueAtTime(ganhoComposicao, t0 + RAMPA_ANTICLIQUE_SEGUNDOS);
            }
        } catch (erro) {
            for (const f of fontes) { try { f.no.stop(); } catch { /* não iniciou */ } }
            grafo.descartar();
            return falha('ERRO_AUDIO', erro instanceof Error ? erro.message : 'Falha ao criar as fontes.');
        }
        const minha = geracao;
        const aoMudarContexto = () => {
            if (geracao !== minha || estado !== 'tocando' || contexto.state === 'running') return;
            const motivo = contexto.state === 'closed' ? 'CONTEXTO_FECHADO' : 'CONTEXTO_SUSPENSO';
            congelar('pausado', true);
            aoInterromper?.(motivo, quadroParado);
        };
        contexto.addEventListener?.('statechange', aoMudarContexto);
        execucao = { grafo, fontes, t0, q0: quadro, pararDeOuvir: () => contexto.removeEventListener?.('statechange', aoMudarContexto) };
        quadroParado = quadro;
        if (contexto.currentTime > t0) {
            // Camadas que perderam o instante comum começariam fora de fase.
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
        /** Congela a posição musical e solta as fontes. @returns {number} quadro congelado */
        pausar() {
            if (estado === 'tocando') congelar('pausado', false);
            return quadroParado;
        },
        /** Recria as fontes na posição congelada. @returns {Resultado} */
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
            buffers.clear();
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
            for (const f of execucao?.fontes ?? []) f.monitor.gain.value = monitor === null || monitor.has(f.layerId) ? 1 : 0;
        },
        quadroAtual,
        instanteDoQuadro,
        estado: () => estado,
        geracao: () => geracao,
    };
}
