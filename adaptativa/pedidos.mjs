// @ts-check
// Máquina de estados dos pedidos da execução adaptativa. Pura: recebe evento com o quadro de execução atual e devolve o
// novo estado e as intenções para o transporte. Não toca áudio, não lê relógio e não altera a entrada.
//
// Um pedido pendente vale até faltar menos que a antecedência técnica para a fronteira; daí em diante está confirmado
// (a fase já é `transicionando`) e só pode ser sucedido por outra transição, nunca desfeito.

import { acrescentarTransicao, cortarLinha, criarLinha, ganhosDoEstado, podarLinha } from './curvas.mjs';
import { antecedenciaEmQuadros, ANTECEDENCIA_PADRAO_SEGUNDOS, escolherFronteira, fronteiraDaTransicao } from './fronteiras.mjs';
import { criarRelogio } from './tempo.mjs';
import { duracaoEmQuadros, resolverTransicao } from './transicoes.mjs';
import { ehQuadroValido } from '../studio/tempo.mjs';

export const PRIORIDADES = Object.freeze({ regra: 1, manual: 2, saida: 3 });
/** Menor duração de qualquer mudança de ganho: abaixo disso haveria clique. */
export const RAMPA_MINIMA_SEGUNDOS = 0.01;
/** Fade até o silêncio ao encerrar, até existirem seções de saída (MA13). */
export const FADE_ENCERRAMENTO_SEGUNDOS = 2;

/** @typedef {'preparado' | 'tocando' | 'transicionando' | 'pausado' | 'encerrando' | 'parado'} Fase */
/** @typedef {import('./curvas.mjs').LinhaDeGanhos} LinhaDeGanhos */
/** @typedef {{ quadroExecucao: number, ciclo: number, quadroMaterial: number, motivo: string, adiada: boolean }} FronteiraEscolhida */

/**
 * Composição congelada para a execução. Aceita os dados da extensão ou o manifesto runtime (camadas com ganho 1).
 * @typedef {Readonly<{
 *   relogio: Readonly<import('./tempo.mjs').Relogio>, sampleRate: number, antecedenciaFrames: number,
 *   layers: Array<{ id: string, gain: number }>, states: import('./documento.mjs').EstadoAdaptativa[],
 *   transitions: import('./documento.mjs').TransicaoAdaptativa[], markers: import('./documento.mjs').MarcadorAdaptativa[],
 *   grid: import('./documento.mjs').GradeAdaptativa | null, initialStateId: string, exit: { stateId: string } | null,
 * }>} ComposicaoCongelada
 */

/** @typedef {{ pedidoId: string, destino: string, origem: 'manual' | 'regra' | 'saida', prioridade: number, quadroPedido: number, regraId: string | null, fronteira: FronteiraEscolhida, inicio: number, fim: number }} PedidoPendente */
/** @typedef {{ de: string | null, para: string, inicio: number, fim: number }} TransicaoEmCurso `de` é `null` quando partiu de uma mistura intermediária. */

/**
 * @typedef {Readonly<{
 *   fase: Fase,
 *   quadro: number,
 *   estavel: string | null,
 *   transicao: TransicaoEmCurso | null,
 *   pendente: PedidoPendente | null,
 *   encerramento: { fim: number, inicio: number } | null,
 *   faseAoPausar: Fase | null,
 *   linha: LinhaDeGanhos,
 * }>} EstadoPedidos `estavel` só tem valor quando a matriz daquele estado soa inteira.
 */

/**
 * @typedef {{ tipo: 'iniciar', quadro: number, linha: LinhaDeGanhos }
 *   | { tipo: 'reprogramar', aPartirDe: number, linha: LinhaDeGanhos }
 *   | { tipo: 'pausar' } | { tipo: 'retomar' } | { tipo: 'parar' }} Intencao
 */

/**
 * @typedef {{ tipo: 'iniciar', quadro?: number, estadoId?: string }
 *   | { tipo: 'pedir', quadro: number, pedidoId: string, destino: string, origem?: 'manual' | 'regra', quadroPedido?: number }
 *   | { tipo: 'cancelar' | 'agora' | 'encerrar' | 'pausar' | 'avancar', quadro: number }
 *   | { tipo: 'retomar' } | { tipo: 'parar' }} EventoPedidos
 */

/** @typedef {{ ok: true, codigo: string, fronteira?: FronteiraEscolhida } | { ok: false, codigo: string, mensagem: string }} ResultadoPedido */
/** @typedef {{ estado: EstadoPedidos, intencoes: Intencao[], resultado: ResultadoPedido }} Reducao */

/**
 * Copia e congela o que a execução usa: editar o projeto depois não muda o que está tocando.
 * @param {Pick<import('./documento.mjs').DadosAdaptativa, 'grid' | 'loop' | 'markers' | 'layers' | 'states' | 'transitions' | 'initialStateId' | 'exit'>} dados
 * @param {number} sampleRate
 * @param {{ antecedenciaSegundos?: number }} [opcoes]
 * @returns {{ ok: true, composicao: ComposicaoCongelada } | { ok: false, codigo: string, mensagem: string }}
 */
export function congelarComposicao(dados, sampleRate, { antecedenciaSegundos = ANTECEDENCIA_PADRAO_SEGUNDOS } = {}) {
    const relogio = criarRelogio(dados, sampleRate);
    if (!relogio.ok) return relogio;
    const c = structuredClone({ layers: dados.layers.map(({ id, gain }) => ({ id, gain })), states: dados.states, transitions: dados.transitions, markers: dados.markers, grid: dados.grid, exit: dados.exit });
    if (dados.initialStateId === null || !c.states.some((s) => s.id === dados.initialStateId)) return { ok: false, codigo: 'ESTADO_INICIAL_AUSENTE', mensagem: 'A composição não tem estado inicial.' };
    return { ok: true, composicao: congelar({ ...c, relogio, sampleRate, antecedenciaFrames: antecedenciaEmQuadros(antecedenciaSegundos, sampleRate), initialStateId: dados.initialStateId }) };
}

/** @template T @param {T} v @returns {T} */
function congelar(v) {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); Object.values(v).forEach(congelar); }
    return v;
}

/** @returns {EstadoPedidos} */
export function estadoInicialPedidos() {
    return Object.freeze({ fase: 'preparado', quadro: 0, estavel: null, transicao: null, pendente: null, encerramento: null, faseAoPausar: null, linha: criarLinha({}) });
}

/** Estado para onde a música já está indo (ou onde está). @param {EstadoPedidos} e */
const alvoDe = (e) => e.transicao?.para ?? e.estavel;

/**
 * Passa o tempo: confirma o pedido cuja fronteira entrou na antecedência e conclui transições terminadas.
 * @param {ComposicaoCongelada} comp @param {EstadoPedidos} e @param {number} quadro @returns {EstadoPedidos}
 */
function avancar(comp, e, quadro) {
    let { estavel, transicao, pendente } = e;
    if (pendente && pendente.inicio < quadro + comp.antecedenciaFrames) {
        // Interromper uma transição antes do fim parte de uma mistura, não do estado anterior.
        const interrompe = transicao !== null && transicao.fim > pendente.inicio;
        transicao = { de: interrompe ? null : alvoDe(e), para: pendente.destino, inicio: pendente.inicio, fim: pendente.fim };
        estavel = null;
        pendente = null;
    }
    if (transicao && quadro >= transicao.fim) { estavel = transicao.para; transicao = null; }
    const fase = e.encerramento ? 'encerrando' : transicao ? 'transicionando' : 'tocando';
    return { ...e, fase, quadro, estavel, transicao, pendente, linha: podarLinha(e.linha, quadro) };
}

/**
 * Regra, fronteira e envelope de `destino` a partir do que estará tocando.
 * @param {ComposicaoCongelada} comp
 * @param {EstadoPedidos} e Sem pendência (a linha já cortada).
 * @param {{ destino: string, quadroPedido: number, agora?: boolean }} p
 */
function planejar(comp, e, { destino, quadroPedido, agora = false }) {
    const regra = resolverTransicao(comp, /** @type {string} */ (alvoDe(e)), destino);
    if (!regra.ok) return regra;
    const tempo = { quadroAtual: e.quadro, quadroPedido: Math.min(quadroPedido, e.quadro), antecedenciaFrames: comp.antecedenciaFrames };
    const f = agora ? escolherFronteira(comp.relogio, { ...tempo, boundary: 'now' }) : fronteiraDaTransicao(comp.relogio, comp, regra.transicao, tempo);
    if (!f.ok) return f;
    const duracaoFrames = Math.max(duracaoEmQuadros(regra.transicao, comp, comp.sampleRate), Math.ceil(RAMPA_MINIMA_SEGUNDOS * comp.sampleRate));
    const linha = acrescentarTransicao(e.linha, { deFrame: f.quadroExecucao, duracaoFrames, curva: regra.transicao.curve, para: ganhosDoEstado(comp, destino) });
    const { ok, ...fronteira } = f;
    return { ok: /** @type {const} */ (true), linha, fronteira, regraId: regra.transicao.id, inicio: f.quadroExecucao, fim: f.quadroExecucao + duracaoFrames };
}

/**
 * Fade até o silêncio na próxima volta do loop depois de `desde`, sem cortar uma passagem em curso.
 * @param {ComposicaoCongelada} comp @param {LinhaDeGanhos} linha @param {number} desde
 */
function silenciar(comp, linha, desde) {
    const f = escolherFronteira(comp.relogio, { quadroAtual: desde, antecedenciaFrames: 0, boundary: 'cycle' });
    if (!f.ok) throw new RangeError(f.mensagem);
    const duracaoFrames = Math.ceil(FADE_ENCERRAMENTO_SEGUNDOS * comp.sampleRate);
    return {
        encerramento: { inicio: f.quadroExecucao, fim: f.quadroExecucao + duracaoFrames },
        linha: acrescentarTransicao(linha, { deFrame: f.quadroExecucao, duracaoFrames, curva: 'linear', para: {} }),
    };
}

/**
 * @param {ComposicaoCongelada} comp
 * @param {EstadoPedidos} anterior
 * @param {EventoPedidos} evento
 * @returns {Reducao}
 */
export function reduzir(comp, anterior, evento) {
    const recusa = (/** @type {string} */ codigo, /** @type {string} */ mensagem, /** @type {EstadoPedidos} */ estado = anterior, /** @type {Intencao[]} */ intencoes = []) => ({ estado: Object.freeze(estado), intencoes, resultado: { ok: /** @type {const} */ (false), codigo, mensagem } });
    const aceite = (/** @type {EstadoPedidos} */ estado, /** @type {Intencao[]} */ intencoes = [], codigo = 'OK', /** @type {FronteiraEscolhida | undefined} */ fronteira = undefined) => ({ estado: Object.freeze(estado), intencoes, resultado: { ok: /** @type {const} */ (true), codigo, ...(fronteira ? { fronteira } : {}) } });

    if (evento.tipo === 'parar') {
        if (anterior.fase === 'parado') return aceite(anterior, [], 'JA_PARADO');
        return aceite({ ...estadoInicialPedidos(), fase: 'parado', quadro: anterior.quadro }, [{ tipo: 'parar' }]);
    }
    if (evento.tipo === 'iniciar') {
        if (anterior.fase !== 'preparado' && anterior.fase !== 'parado') return recusa('JA_INICIADA', 'A execução já começou.');
        const id = evento.estadoId ?? comp.initialStateId;
        const quadro = evento.quadro ?? 0;
        if (!comp.states.some((s) => s.id === id)) return recusa('ESTADO_INEXISTENTE', 'O estado pedido não existe na composição.');
        if (!ehQuadroValido(quadro)) return recusa('QUADRO_INVALIDO', 'O quadro inicial deve ser inteiro >= 0.');
        const linha = criarLinha(ganhosDoEstado(comp, id), quadro);
        return aceite({ ...estadoInicialPedidos(), fase: 'tocando', quadro, estavel: id, linha }, [{ tipo: 'iniciar', quadro, linha }]);
    }
    if (anterior.fase === 'preparado' || anterior.fase === 'parado') return recusa('NAO_INICIADA', 'A execução não está tocando.');
    if (evento.tipo === 'retomar') {
        if (anterior.fase !== 'pausado') return recusa('NAO_PAUSADA', 'A execução não está pausada.');
        // A pendência está em quadros de execução, que congelaram junto: continua valendo na mesma fronteira.
        return aceite({ ...anterior, fase: /** @type {Fase} */ (anterior.faseAoPausar), faseAoPausar: null }, [{ tipo: 'retomar' }]);
    }

    const pausado = anterior.fase === 'pausado';
    const quadro = pausado ? anterior.quadro : evento.quadro;
    if (!ehQuadroValido(quadro)) return recusa('QUADRO_INVALIDO', 'O quadro atual deve ser inteiro >= 0.');
    /** @param {EstadoPedidos} x @returns {EstadoPedidos} Pedir pausado muda o que virá, não a pausa. */
    const comPausa = (x) => (pausado ? { ...x, fase: 'pausado', faseAoPausar: x.fase } : x);
    // O relógio pode repetir um quadro, nunca voltar.
    const e = avancar(comp, anterior, Math.max(quadro, anterior.quadro));
    if (e.encerramento && e.quadro >= e.encerramento.fim) return aceite({ ...estadoInicialPedidos(), fase: 'parado', quadro: e.quadro }, [{ tipo: 'parar' }], 'ENCERRADA');

    /** Troca os envelopes desde o primeiro quadro em que a linha antiga e a nova diferem. @param {number} aPartirDe @param {LinhaDeGanhos} linha @returns {Intencao} */
    const reprogramar = (aPartirDe, linha) => ({ tipo: 'reprogramar', aPartirDe, linha });

    switch (evento.tipo) {
        case 'avancar':
            return aceite(comPausa(e));
        case 'pausar':
            if (pausado) return aceite(anterior, [], 'JA_PAUSADA');
            return aceite({ ...e, fase: 'pausado', faseAoPausar: e.fase }, [{ tipo: 'pausar' }]);
        case 'pedir': {
            const origem = evento.origem ?? 'manual';
            const prioridade = PRIORIDADES[origem];
            const quadroPedido = evento.quadroPedido ?? quadro;
            if (!comp.states.some((s) => s.id === evento.destino)) return recusa('ESTADO_INEXISTENTE', 'O estado pedido não existe na composição.', comPausa(e));
            if (e.encerramento) return recusa('ENCERRANDO', 'A composição está encerrando; cancele a saída antes de pedir outro estado.', comPausa(e));
            const p = e.pendente;
            if (p && prioridade < p.prioridade) return recusa('PRIORIDADE_INFERIOR', 'Há um pedido de prioridade maior aguardando a fronteira.', comPausa(e));
            if (p && p.destino === evento.destino) {
                // Mesmo destino não reagenda; um pedido manual só assume o que a regra já tinha pedido.
                return aceite(comPausa({ ...e, pendente: prioridade > p.prioridade ? { ...p, origem, prioridade } : p }), [], 'JA_PENDENTE', p.fronteira);
            }
            const base = { ...e, pendente: null, linha: p ? cortarLinha(e.linha, p.inicio) : e.linha };
            if (p && p.origem === 'regra' && origem === 'regra' && p.quadroPedido === quadroPedido) {
                return recusa('CONFLITO_AUTOMATICO', 'Duas regras automáticas pediram destinos diferentes no mesmo instante; nenhuma foi aplicada.', comPausa(base), [reprogramar(p.inicio, base.linha)]);
            }
            if (evento.destino === alvoDe(e)) return aceite(comPausa(base), p ? [reprogramar(p.inicio, base.linha)] : [], p ? 'PENDENCIA_CANCELADA' : 'JA_NO_ESTADO');
            const plano = planejar(comp, base, { destino: evento.destino, quadroPedido });
            if (!plano.ok) return recusa(plano.codigo, plano.mensagem, comPausa(e));
            /** @type {PedidoPendente} */
            const pendente = { pedidoId: evento.pedidoId, destino: evento.destino, origem, prioridade, quadroPedido, regraId: plano.regraId, fronteira: plano.fronteira, inicio: plano.inicio, fim: plano.fim };
            return aceite(comPausa({ ...base, pendente, linha: plano.linha }), [reprogramar(Math.min(p?.inicio ?? plano.inicio, plano.inicio), plano.linha)], p ? 'SUBSTITUIDO' : 'AGENDADO', plano.fronteira);
        }
        case 'agora': {
            const p = e.pendente;
            if (!p) return recusa('SEM_PENDENCIA', 'Não há pedido aguardando fronteira.', comPausa(e));
            const plano = planejar(comp, { ...e, pendente: null, linha: cortarLinha(e.linha, p.inicio) }, { destino: p.destino, quadroPedido: quadro, agora: true });
            if (!plano.ok) return recusa(plano.codigo, plano.mensagem, comPausa(e));
            const fim = p.origem === 'saida' ? silenciar(comp, plano.linha, plano.fim) : { linha: plano.linha, encerramento: null };
            return aceite(comPausa({ ...e, ...fim, pendente: { ...p, fronteira: plano.fronteira, inicio: plano.inicio, fim: plano.fim } }), [reprogramar(Math.min(p.inicio, plano.inicio), fim.linha)], 'ANTECIPADO', plano.fronteira);
        }
        case 'cancelar': {
            const p = e.pendente;
            if (!p && e.encerramento && e.encerramento.inicio >= e.quadro + comp.antecedenciaFrames) {
                const linha = cortarLinha(e.linha, e.encerramento.inicio);
                return aceite(comPausa({ ...e, encerramento: null, fase: e.transicao ? 'transicionando' : 'tocando', linha }), [reprogramar(e.encerramento.inicio, linha)], 'PENDENCIA_CANCELADA');
            }
            if (!p) return recusa('SEM_PENDENCIA', 'Não há pedido que ainda possa ser cancelado.', comPausa(e));
            const linha = cortarLinha(e.linha, p.inicio);
            return aceite(comPausa({ ...e, pendente: null, encerramento: null, fase: e.transicao ? 'transicionando' : 'tocando', linha }), [reprogramar(p.inicio, linha)], 'PENDENCIA_CANCELADA');
        }
        case 'encerrar': {
            if (e.encerramento) return aceite(comPausa(e), [], 'JA_ENCERRANDO');
            const p = e.pendente;
            const base = { ...e, pendente: null, linha: p ? cortarLinha(e.linha, p.inicio) : e.linha };
            const destino = comp.exit?.stateId ?? null;
            /** @type {PedidoPendente | null} */
            let pendente = null;
            let linha = base.linha;
            let desde = Math.max(e.quadro + comp.antecedenciaFrames, e.transicao?.fim ?? 0);
            if (destino !== null && destino !== alvoDe(e)) {
                const plano = planejar(comp, base, { destino, quadroPedido: quadro });
                if (!plano.ok) return recusa(plano.codigo, plano.mensagem, comPausa(e));
                pendente = { pedidoId: 'saida', destino, origem: 'saida', prioridade: PRIORIDADES.saida, quadroPedido: quadro, regraId: plano.regraId, fronteira: plano.fronteira, inicio: plano.inicio, fim: plano.fim };
                linha = plano.linha;
                desde = plano.fim;
            }
            const fim = silenciar(comp, linha, desde);
            return aceite(comPausa({ ...base, ...fim, pendente, fase: 'encerrando' }), [reprogramar(Math.min(p?.inicio ?? Infinity, pendente?.inicio ?? fim.encerramento.inicio), fim.linha)], 'ENCERRANDO', pendente?.fronteira);
        }
    }
}
