// @ts-check
// Execução adaptativa: liga a máquina de pedidos ao transporte. `criarExecucaoAdaptativa` serve igualmente ao ensaio do
// Studio e à sessão; `criarSessaoAdaptativa` acrescenta o que só a sessão tem: preparo, posse da execução ativa e troca.
// A integração com os comandos globais do player é a MA11.

import { congelarComposicao, estadoInicialPedidos, reduzir } from './pedidos.mjs';
import { posicaoMusical } from './tempo.mjs';
import { criarTransporteAdaptativo } from './transporte.js';

/** Período da manutenção. Só atualiza a fase mostrada e solta a música encerrada: o som já está todo agendado. */
const INTERVALO_TICK_MS = 100;

/** @typedef {import('./pedidos.mjs').ResultadoPedido} ResultadoPedido */
/** @typedef {(fn: () => void, ms: number) => () => void} AgendarRepeticao */

/** @type {AgendarRepeticao} */
const repetirPadrao = (fn, ms) => {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
};

/** @param {string} codigo @param {string} mensagem */
const falha = (codigo, mensagem) => ({ ok: /** @type {const} */ (false), codigo, mensagem });

/**
 * @param {{
 *   composicao: import('./pedidos.mjs').ComposicaoCongelada,
 *   contexto: any,
 *   destino: any,
 *   canais: import('./transporte.js').CanalTransporte[],
 *   aoMudar?: () => void,
 *   aoTique?: () => void,
 *   agendarRepeticao?: AgendarRepeticao,
 * }} opcoes `aoMudar` avisa troca de fase, estado ou pendência; `aoTique`, só a passagem do tempo (contagem na UI).
 */
export function criarExecucaoAdaptativa({ composicao, contexto, destino, canais, aoMudar, aoTique, agendarRepeticao = repetirPadrao }) {
    const comCanal = new Set(canais.map((c) => c.layerId));
    let estado = estadoInicialPedidos();
    let descartada = false;
    let contadorPedidos = 0;
    /** @type {string | null} */
    let mensagem = null;
    /** @type {(() => void) | null} */
    let cancelarTick = null;

    const transporte = criarTransporteAdaptativo({
        contexto, destino, relogio: composicao.relogio, canais,
        antecedenciaSegundos: composicao.antecedenciaFrames / composicao.sampleRate,
        aoInterromper: (motivo, quadro) => {
            // O transporte já congelou; a máquina só acompanha.
            estado = reduzir(composicao, estado, { tipo: 'pausar', quadro }).estado;
            mensagem = motivo === 'CONTEXTO_FECHADO' ? 'O áudio foi fechado pelo navegador.' : 'O áudio foi suspenso pelo navegador; a música pausou na posição atual.';
            ajustarTick();
            avisar(aoMudar);
        },
    });

    /** @param {(() => void) | undefined} fn */
    function avisar(fn) {
        try { fn?.(); } catch { /* a interface não quebra o áudio */ }
    }

    function ajustarTick() {
        const precisa = estado.fase === 'tocando' || estado.fase === 'transicionando' || estado.fase === 'encerrando';
        if (precisa && !cancelarTick) cancelarTick = agendarRepeticao(tique, INTERVALO_TICK_MS);
        else if (!precisa && cancelarTick) { cancelarTick(); cancelarTick = null; }
    }

    /** @param {import('./pedidos.mjs').Intencao} i */
    function aplicar(i) {
        switch (i.tipo) {
            case 'iniciar': return transporte.iniciar({ quadro: i.quadro, linha: i.linha });
            case 'reprogramar': return transporte.aplicarLinha(i.linha, i.aPartirDe);
            case 'pausar': transporte.pausar(); return { ok: /** @type {const} */ (true) };
            case 'retomar': return transporte.retomar();
            case 'parar': transporte.parar(); return { ok: /** @type {const} */ (true) };
        }
    }

    /** @param {import('./pedidos.mjs').EventoPedidos} evento @returns {ResultadoPedido} */
    function despachar(evento) {
        if (descartada) return falha('DESCARTADA', 'A execução foi descartada.');
        const antes = estado;
        const r = reduzir(composicao, estado, evento);
        estado = r.estado;
        /** @type {ResultadoPedido} */
        let resultado = r.resultado;
        for (const i of r.intencoes) {
            const a = aplicar(i);
            if (a.ok) continue;
            // Atraso irrecuperável: para na posição com erro em vez de tocar algo diferente do que o estado diz.
            resultado = a;
            mensagem = a.mensagem;
            if (i.tipo === 'iniciar') estado = { ...estadoInicialPedidos(), fase: 'parado' };
            else {
                const quadro = transporte.pausar();
                if (estado.fase !== 'pausado') estado = reduzir(composicao, estado, { tipo: 'pausar', quadro }).estado;
                if (i.tipo === 'reprogramar') transporte.aplicarLinha(estado.linha, quadro);
            }
            break;
        }
        if (resultado.ok && evento.tipo !== 'avancar') mensagem = null;
        ajustarTick();
        if (antes.fase !== estado.fase || antes.estavel !== estado.estavel || antes.transicao !== estado.transicao || antes.pendente !== estado.pendente || evento.tipo !== 'avancar') avisar(aoMudar);
        return resultado;
    }

    function tique() {
        despachar({ tipo: 'avancar', quadro: transporte.quadroAtual() });
        avisar(aoTique);
    }

    /** Camadas audíveis no estado e sem áudio: tocar assim seria mistura parcial. @param {string} stateId @returns {ReturnType<typeof falha> | null} */
    function faltaCanal(stateId) {
        const s = composicao.states.find((x) => x.id === stateId);
        const ausente = composicao.layers.find((c) => s && (s.gains[c.id] ?? 0) * c.gain > 0 && !comCanal.has(c.id));
        return ausente ? falha('CANAL_AUSENTE', `A camada "${ausente.id}" soa nesse estado, mas o áudio dela não foi preparado.`) : null;
    }

    const quadro = () => transporte.quadroAtual();

    return {
        /** @param {{ estadoId?: string, quadro?: number }} [p] @returns {ResultadoPedido} */
        iniciar({ estadoId = composicao.initialStateId, quadro: q = 0 } = {}) {
            return faltaCanal(estadoId) ?? despachar({ tipo: 'iniciar', estadoId, quadro: q });
        },
        /** @param {string} destino @param {{ origem?: 'manual' | 'regra', quadroPedido?: number }} [p] @returns {ResultadoPedido} */
        pedirEstado(destino, p = {}) {
            return faltaCanal(destino) ?? despachar({ tipo: 'pedir', quadro: quadro(), pedidoId: `pedido-${++contadorPedidos}`, destino, ...p });
        },
        /** Antecipa o pedido pendente para o primeiro instante possível. */
        agora: () => despachar({ tipo: 'agora', quadro: quadro() }),
        cancelar: () => despachar({ tipo: 'cancelar', quadro: quadro() }),
        /** @returns {ResultadoPedido} */
        encerrar: () => (composicao.exit ? faltaCanal(composicao.exit.stateId) : null) ?? despachar({ tipo: 'encerrar', quadro: quadro() }),
        pausar: () => despachar({ tipo: 'pausar', quadro: quadro() }),
        retomar: () => despachar({ tipo: 'retomar' }),
        parar: () => despachar({ tipo: 'parar' }),
        /** Monitoração privada. @param {Iterable<string> | null} layerIds */
        definirMonitor: (layerIds) => transporte.definirMonitor(layerIds),
        estado() {
            const q = quadro();
            const p = estado.pendente;
            return {
                fase: estado.fase,
                estavel: estado.estavel,
                transicao: estado.transicao,
                pendente: p ? { destino: p.destino, origem: p.origem, fronteira: p.fronteira, segundosRestantes: Math.max(0, (p.inicio - q) / composicao.sampleRate) } : null,
                posicao: posicaoMusical(composicao.relogio, q),
                mensagem,
            };
        },
        descartar() {
            if (descartada) return;
            descartada = true;
            cancelarTick?.();
            cancelarTick = null;
            estado = { ...estadoInicialPedidos(), fase: 'parado' };
            transporte.descartar();
        },
    };
}

let contadorSessoes = 0;

/**
 * Dono da única composição ativa da sessão. Preparar nunca inicia som nem interrompe o que toca: a troca só acontece em
 * `iniciar`, com a nova execução já agendada.
 * @param {{
 *   abrirSaida: () => { contexto: any, entrada: any },
 *   preparador: ReturnType<typeof import('./preparo.js').criarPreparador>,
 *   aoMudar?: () => void,
 *   aoTique?: () => void,
 *   agendarRepeticao?: AgendarRepeticao,
 * }} opcoes `abrirSaida`: na sessão, `abrirSaidaDeSessao` de `mixing/audio-context.js`.
 */
export function criarSessaoAdaptativa({ abrirSaida, preparador, aoMudar, aoTique, agendarRepeticao }) {
    const dono = `sessao-adaptativa-${++contadorSessoes}`;
    /** @typedef {{ execucao: ReturnType<typeof criarExecucaoAdaptativa>, id: string, revisao: number, bytes: number, liberar: () => void }} Pacote */
    /** @type {Pacote | null} */
    let ativo = null;
    /** @type {Pacote | null} */
    let pronto = null;
    let tokenPreparo = 0;
    let tokenInicio = 0;
    let descartada = false;

    /** @param {Pacote | null} p */
    function soltar(p) {
        if (!p) return;
        p.execucao.descartar();
        p.liberar();
    }

    /** @param {(e: ReturnType<typeof criarExecucaoAdaptativa>) => ResultadoPedido} fn @returns {ResultadoPedido} */
    const naAtiva = (fn) => (ativo ? fn(ativo.execucao) : falha('NAO_INICIADA', 'Nenhuma composição adaptativa está tocando.'));

    return {
        /**
         * Congela a revisão e prepara o áudio. Nova chamada ou `descartar` invalida a anterior; a conclusão tardia não vale.
         * @param {{
         *   dados: import('./documento.mjs').DadosAdaptativa, sampleRate: number,
         *   canais: import('./recursos.mjs').CanalPreparo[],
         *   reserva?: import('./preparo.js').PedidoPreparo['reserva'],
         *   escolha?: 'completo' | 'reserva',
         * }} pedido
         */
        async preparar({ dados, sampleRate, canais, reserva = null, escolha }) {
            if (descartada) return falha('DESCARTADA', 'A sessão adaptativa foi descartada.');
            const meu = ++tokenPreparo;
            const c = congelarComposicao(dados, sampleRate);
            if (!c.ok) return c;
            const { id, revision: revisao } = dados;
            const offsets = new Map(dados.layers.map((l) => [l.id, l.offsetFrames ?? 0]));
            const ausente = dados.layers.find((l) => !canais.some((x) => x.layerId === l.id));
            if (ausente && escolha !== 'reserva') return falha('CANAL_AUSENTE', `Falta o áudio da camada "${ausente.name}".`);
            const { contexto, entrada } = abrirSaida();
            const r = await preparador.preparar({ dono, sampleRateContexto: contexto.sampleRate, canais, reserva, ativo: ativo ? { bytesResidentes: ativo.bytes } : null, escolha });
            if (!r.ok) return r;
            if (descartada || meu !== tokenPreparo) { r.liberar(); return falha('CANCELADO', 'O preparo foi substituído ou cancelado.'); }
            if (r.modo === 'reserva') {
                // A reserva é uma faixa comum: quem toca é o player convencional.
                r.liberar();
                return { ok: /** @type {const} */ (true), modo: /** @type {const} */ ('reserva') };
            }
            const execucao = criarExecucaoAdaptativa({
                composicao: c.composicao, contexto, destino: entrada, aoMudar, aoTique, agendarRepeticao,
                canais: [...r.pcm].map(([layerId, pcm]) => ({ layerId, pcm, offsetFrames: offsets.get(layerId) ?? 0 })),
            });
            soltar(pronto);
            const b = r.estimativa.completo.bytes;
            pronto = { execucao, id, revisao, bytes: b.residentes + b.audioBuffers, liberar: r.liberar };
            return { ok: /** @type {const} */ (true), modo: /** @type {const} */ ('completo'), id, revisao };
        },
        /** Toca a composição preparada, ou recomeça a ativa já parada. @param {{ estadoId?: string }} [p] @returns {Promise<ResultadoPedido>} */
        async iniciar(p = {}) {
            const alvo = pronto ?? ativo;
            if (descartada || !alvo) return falha('NAO_PREPARADA', 'Prepare a composição antes de iniciar.');
            const meu = ++tokenInicio;
            const { contexto } = abrirSaida();
            if (contexto.state === 'suspended') { try { await contexto.resume(); } catch { /* conferido abaixo */ } }
            if (descartada || meu !== tokenInicio || alvo !== (pronto ?? ativo)) return falha('CANCELADO', 'O início foi substituído ou cancelado.');
            if (contexto.state !== 'running') return falha('AUDIO_BLOQUEADO', 'O navegador não liberou o áudio; interaja com a página e tente de novo.');
            const r = alvo.execucao.iniciar(p);
            if (!r.ok || alvo !== pronto) return r;
            const anterior = ativo;
            ativo = pronto;
            pronto = null;
            soltar(anterior);
            return r;
        },
        /** @param {string} destino @param {{ origem?: 'manual' | 'regra', quadroPedido?: number }} [p] */
        pedirEstado: (destino, p) => naAtiva((e) => e.pedirEstado(destino, p)),
        agora: () => naAtiva((e) => e.agora()),
        cancelar: () => naAtiva((e) => e.cancelar()),
        pausar: () => naAtiva((e) => e.pausar()),
        retomar: () => naAtiva((e) => e.retomar()),
        encerrar: () => naAtiva((e) => e.encerrar()),
        /** Também invalida um `iniciar` que ainda espera o navegador liberar o áudio. */
        parar() {
            tokenInicio += 1;
            return naAtiva((e) => e.parar());
        },
        estado: () => ({
            ativa: ativo ? { id: ativo.id, revisao: ativo.revisao, ...ativo.execucao.estado() } : null,
            pronta: pronto ? { id: pronto.id, revisao: pronto.revisao } : null,
        }),
        /** Solta tudo sem fechar o contexto compartilhado. Repetir é seguro. */
        descartar() {
            if (descartada) return;
            descartada = true;
            tokenPreparo += 1;
            tokenInicio += 1;
            preparador.liberarDono(dono);
            soltar(pronto);
            soltar(ativo);
            pronto = null;
            ativo = null;
        },
    };
}
