// @ts-check
// Grafo de nós Web Audio compartilhado pela prévia (transporte.js) e pelo render offline (renderizador.js),
// com o preparo de PCM que os dois fazem antes de montá-lo. O contexto é injetado; instantes vêm de
// funções de quadro, nunca de somas de durações arredondadas.

import { pontosDaCurva, recortarCurva } from './curvas.mjs';
import { avaliarVertices, verticesDaAutomacao } from './automacao.mjs';
import { criarCadeiaEfeitos } from './efeitos.js';
import { pistaPrecisaPanner } from './plano-audio.mjs';

/** Janela do analisador de medição, em amostras (~85 ms a 48 kHz). */
export const TAMANHO_JANELA_MEDICAO = 4096;
const TAP_MESTRE = '#mestre';

export const MENSAGEM_PAN_INDISPONIVEL =
    'Este navegador não oferece StereoPannerNode; o pan e as fontes mono não podem ser processados na prévia.';

/**
 * Verifica capacidades exigidas pelo roteamento do plano. Devolve a mensagem de bloqueio ou `null`.
 * @param {any} ctx
 * @param {import('./plano-audio.mjs').PlanoAudio} plano
 * @returns {string | null}
 */
export function verificarCapacidadesMix(ctx, plano) {
    if (typeof ctx.createStereoPanner === 'function') return null;
    return plano.pistas.some((p) => pistaPrecisaPanner(p) || p.efeitos.some((e) => e.tipo === 'echo')) ? MENSAGEM_PAN_INDISPONIVEL : null;
}

/**
 * @typedef {{ canais: Float32Array[], sampleRate: number, convertedFrames: number }} VariantePcm
 *
 * Adaptador de PCM: fontes do documento -> variante PCM do projeto, com pin por dono.
 * @typedef {Object} FontesPcm
 * @property {(fonte: import('./projeto.mjs').FonteProjeto) => VariantePcm | null} obterPcm
 * @property {(fonte: import('./projeto.mjs').FonteProjeto, dono: string) => boolean} pinar
 * @property {(fonte: import('./projeto.mjs').FonteProjeto, dono: string) => void} despinar
 * @property {() => number} [bytesPinados] PCM pinado no cache (todos os donos); se ausente, usa a estimativa do plano.
 * @property {number} [limiteBytes] Teto de trabalho para PCM pinado mais cópias em `AudioBuffer`.
 */

/**
 * Fixa (pin) o PCM das fontes do plano. Cada fonte pinada entra em `pinadas`, para o chamador liberar
 * mesmo quando a falha vem no meio.
 * @param {{ projeto: import('./projeto.mjs').ProjetoStudioV1, plano: import('./plano-audio.mjs').PlanoAudio, fontesPcm: FontesPcm, dono: string, pinadas: import('./projeto.mjs').FonteProjeto[] }} p
 * @returns {{ ok: true, variantes: Map<string, VariantePcm> } | { ok: false, codigo: 'PCM_INDISPONIVEL' | 'PIN_RECUSADO', mensagem: string }}
 */
export function pinarFontesDoPlano({ projeto, plano, fontesPcm, dono, pinadas }) {
    const porId = new Map(projeto.sources.map((f) => [f.id, f]));
    /** @type {Map<string, VariantePcm>} */
    const variantes = new Map();
    for (const id of plano.recursos.fontesPin) {
        const fonte = /** @type {import('./projeto.mjs').FonteProjeto} */ (porId.get(id));
        const variante = fontesPcm.obterPcm(fonte);
        if (!variante || variante.sampleRate !== plano.sampleRate) {
            return { ok: false, codigo: 'PCM_INDISPONIVEL', mensagem: `O áudio decodificado de "${fonte.name}" não está na memória na taxa do projeto.` };
        }
        if (!fontesPcm.pinar(fonte, dono)) return { ok: false, codigo: 'PIN_RECUSADO', mensagem: `Não foi possível reservar memória para "${fonte.name}".` };
        pinadas.push(fonte);
        variantes.set(id, variante);
    }
    return { ok: true, variantes };
}

/**
 * Parte da entrada do orçamento de memória comum à prévia e ao render: PCM pinado e fontes do plano.
 * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @param {import('./plano-audio.mjs').PlanoAudio} plano
 * @param {FontesPcm} fontesPcm
 * @returns {{ bytesPcmPinados: number, fontes: { quadros: number, canais: number }[] }}
 */
export function entradaFontesOrcamento(projeto, plano, fontesPcm) {
    const porId = new Map(projeto.sources.map((f) => [f.id, f]));
    return {
        bytesPcmPinados: Math.max(fontesPcm.bytesPinados?.() ?? 0, plano.recursos.bytesPcmEstimados),
        fontes: plano.recursos.fontesPin.map((id) => {
            const f = /** @type {import('./projeto.mjs').FonteProjeto} */ (porId.get(id));
            return { quadros: f.projectFrames, canais: f.channels };
        }),
    };
}

/**
 * Copia o PCM de uma variante (um Float32Array por canal) para um AudioBuffer do contexto.
 * @param {any} ctx
 * @param {VariantePcm} variante
 * @returns {any}
 */
export function criarBufferDaVariante(ctx, variante) {
    const buffer = ctx.createBuffer(variante.canais.length, variante.convertedFrames, variante.sampleRate);
    variante.canais.forEach((canal, i) => {
        if (typeof buffer.copyToChannel === 'function') buffer.copyToChannel(canal, i);
        else buffer.getChannelData(i).set(canal);
    });
    return buffer;
}

/**
 * Cria uma execução: o conjunto de nós agendados por uma chamada de tocar/buscar.
 * Depois de `cancelar()`, nada novo é agendado e callbacks de fim de nó viram no-op.
 * @param {any} ctx
 * @param {any} destino
 */
export function criarExecucaoAudio(ctx, destino) {
    let viva = true;
    /** @type {Set<{ fonte: any, ganho: any }>} */
    const nos = new Set();
    /** Barramentos de pista e nós de grupo: vivem até `cancelar()`. @type {Set<any>} */
    const nosFixos = new Set();
    /** @type {Map<string, any>} entrada do barramento de cada pista */
    const barramentos = new Map();
    /** @type {Map<string, any>} nó de ganho de cada grupo */
    const nosGrupo = new Map();
    /** @type {Map<string, { gain: any, pan: any }>} AudioParams automáveis de cada pista */
    const params = new Map();

    /** Taps de medição (AnalyserNode só lê; não altera o som). @type {Map<string, { analisador: any, origem: any, amostras: Float32Array }>} */
    const taps = new Map();

    /**
     * No-op em contextos sem `createAnalyser`.
     * @param {string} id
     * @param {any} origem
     */
    function criarTap(id, origem) {
        if (taps.has(id) || typeof ctx.createAnalyser !== 'function') return;
        if (!origem || typeof origem.connect !== 'function' || origem.numberOfOutputs === 0) return;
        const analisador = ctx.createAnalyser();
        analisador.fftSize = TAMANHO_JANELA_MEDICAO;
        origem.connect(analisador);
        taps.set(id, { analisador, origem, amostras: new Float32Array(analisador.fftSize) });
    }

    /**
     * Pico de amostra (não true peak) das últimas `TAMANHO_JANELA_MEDICAO` amostras de cada tap.
     * @returns {{ mestre: number, pistas: Record<string, number> } | null}
     */
    function lerPicos() {
        if (!viva || taps.size === 0) return null;
        /** @type {Record<string, number>} */
        const pistas = {};
        let mestre = 0;
        for (const [id, t] of taps) {
            t.analisador.getFloatTimeDomainData(t.amostras);
            let pico = 0;
            for (let i = 0; i < t.amostras.length; i += 1) {
                const v = Math.abs(t.amostras[i]);
                if (v > pico) pico = v;
            }
            if (id === TAP_MESTRE) mestre = pico;
            else pistas[id] = pico;
        }
        return { mestre, pistas };
    }

    /** @param {any} no */
    function fixo(no) {
        nosFixos.add(no);
        return no;
    }

    /**
     * Nó do grupo `cadeia[i]`, ligado ao pai (`cadeia[i + 1]`) ou ao mestre privado.
     * @param {{ id: string, gain: number }[]} cadeia
     * @param {number} i
     * @returns {any}
     */
    function noDoGrupo(cadeia, i) {
        const g = cadeia[i];
        const existente = nosGrupo.get(g.id);
        if (existente) return existente;
        const no = fixo(ctx.createGain());
        no.gain.value = g.gain;
        no.channelCount = 2;
        no.channelCountMode = 'explicit';
        no.channelInterpretation = 'speakers';
        nosGrupo.set(g.id, no);
        no.connect(i + 1 < cadeia.length ? noDoGrupo(cadeia, i + 1) : destino);
        return no;
    }

    /**
     * Entrada do barramento da pista: soma (ganho da pista) -> pan -> grupos -> mestre.
     * @param {import('./plano-audio.mjs').PistaDoPlano} pista
     * @returns {any}
     */
    function barramentoDaPista(pista) {
        const existente = barramentos.get(pista.id);
        if (existente) return existente;
        const soma = fixo(ctx.createGain());
        soma.gain.value = pista.gain;
        soma.channelCount = pista.canais;
        soma.channelCountMode = 'explicit';
        soma.channelInterpretation = 'speakers';
        let saida = soma;
        let pan = null;
        if (pistaPrecisaPanner(pista)) {
            const panner = fixo(ctx.createStereoPanner());
            panner.pan.value = pista.pan;
            soma.connect(panner);
            saida = panner;
            pan = panner.pan;
        }
        params.set(pista.id, { gain: soma.gain, pan });
        const proximo = pista.grupos.length > 0 ? noDoGrupo(pista.grupos, 0) : destino;
        if (pista.efeitos.length > 0) {
            // Efeitos depois de ganho/pan e antes dos grupos; um efeito recusado nunca chega aqui (o plano o bloqueia).
            const cadeia = criarCadeiaEfeitos({ contexto: ctx, entrada: saida, saida: proximo, efeitos: pista.efeitos });
            if (!cadeia.ok) throw new Error(cadeia.mensagem);
            cadeia.nos.forEach(fixo);
            saida = /** @type {any} */ (cadeia.fim);
        } else {
            saida.connect(proximo);
        }
        criarTap(pista.id, saida);
        barramentos.set(pista.id, soma);
        return soma;
    }

    /** @param {any} no */
    function desconectar(no) {
        try { no.disconnect(); } catch { /* já desconectado */ }
    }

    /** @param {{ fonte: any, ganho: any }} par */
    function liberar(par) {
        if (!nos.delete(par)) return;
        par.fonte.onended = null;
        desconectar(par.fonte);
        desconectar(par.ganho);
    }

    /**
     * Automação da pista em `[deFrame, ateFrame)`: valor efetivo em `deFrame` (igual ao de uma execução desde o
     * início) e os vértices da curva dali em diante. Um salto (dois vértices no mesmo quadro) vira `setValueAtTime`.
     * @param {import('./plano-audio.mjs').PistaDoPlano} pista
     * @param {number} deFrame
     * @param {number} ateFrame
     * @param {(frame: number) => number} instante
     */
    function agendarAutomacao(pista, deFrame, ateFrame, instante) {
        const alvo = /** @type {{ gain: any, pan: any }} */ (params.get(pista.id));
        for (const nome of /** @type {const} */ (['gain', 'pan'])) {
            const pontos = pista.automacao[nome];
            const param = alvo[nome];
            if (pontos.length === 0 || !param) continue;
            const vertices = verticesDaAutomacao(pontos, pista[nome], nome);
            param.setValueAtTime(avaliarVertices(vertices, pista[nome], deFrame), instante(deFrame));
            vertices.forEach((v, i) => {
                if (v.frame <= deFrame || v.frame >= ateFrame) return;
                if (i > 0 && vertices[i - 1].frame === v.frame) param.setValueAtTime(v.valor, instante(v.frame));
                else param.linearRampToValueAtTime(v.valor, instante(v.frame));
            });
        }
    }

    /**
     * Agenda os eventos do plano recortados a `[deFrame, ateFrame)` (quadros relativos ao plano).
     * @param {{
     *   plano: import('./plano-audio.mjs').PlanoAudio,
     *   bufferDaFonte: (sourceId: string) => any,
     *   instanteDoQuadro: (frameRelativo: number) => number,
     *   deFrame?: number,
     *   ateFrame?: number,
     *   aoTerminarNo?: () => void,
     * }} p
     * @returns {number} quantidade de nós de fonte agendados
     */
    function agendarEventos({ plano, bufferDaFonte, instanteDoQuadro, deFrame = 0, ateFrame = plano.duracaoFrames, aoTerminarNo }) {
        if (!viva) return 0;
        criarTap(TAP_MESTRE, destino);
        const taxa = plano.sampleRate;
        let agendados = 0;
        /** @type {Set<import('./plano-audio.mjs').PistaDoPlano>} */
        const pistasAgendadas = new Set();
        for (const ev of plano.eventos) {
            const ini = Math.max(ev.inicioFrame, deFrame);
            const fim = Math.min(ev.inicioFrame + ev.duracaoFrames, ateFrame);
            if (fim <= ini) continue;
            const corte = ini - ev.inicioFrame;
            const duracao = fim - ini;
            const curva = recortarCurva(ev.curva, corte);
            const pista = /** @type {import('./plano-audio.mjs').PistaDoPlano} */ (plano.pistas.find((p) => p.id === ev.trackId));
            // Compensa a latência da cadeia de efeitos adiantando a pista, sem tocar nos quadros do clipe.
            const lat = pista.latenciaFrames;
            const iniAdiantado = Math.max(ini - lat, deFrame);
            const when = instanteDoQuadro(iniAdiantado);

            const fonte = ctx.createBufferSource();
            fonte.buffer = bufferDaFonte(ev.sourceId);
            const ganho = ctx.createGain();
            const pontos = pontosDaCurva(curva, duracao);
            ganho.gain.setValueAtTime(pontos[0].valor, when);
            for (let i = 1; i < pontos.length; i += 1) {
                ganho.gain.linearRampToValueAtTime(pontos[i].valor, instanteDoQuadro(iniAdiantado + pontos[i].frame));
            }
            fonte.connect(ganho);
            ganho.connect(barramentoDaPista(pista));
            pistasAgendadas.add(pista);
            const par = { fonte, ganho };
            nos.add(par);
            fonte.onended = () => {
                if (!viva) return;
                liberar(par);
                aoTerminarNo?.();
            };
            fonte.start(when, (ev.offsetFonteFrame + corte) / taxa, duracao / taxa);
            agendados += 1;
        }
        for (const pista of pistasAgendadas) agendarAutomacao(pista, deFrame, ateFrame, (f) => instanteDoQuadro(f - pista.latenciaFrames));
        return agendados;
    }

    function cancelar() {
        if (!viva) return;
        viva = false;
        for (const par of [...nos]) {
            par.fonte.onended = null;
            try { par.fonte.stop(); } catch { /* ainda não iniciada ou já parada */ }
            liberar(par);
        }
        for (const t of taps.values()) {
            try { t.origem.disconnect(t.analisador); } catch { /* já desconectado */ }
            desconectar(t.analisador);
        }
        taps.clear();
        nosFixos.forEach(desconectar);
        nosFixos.clear();
        barramentos.clear();
        nosGrupo.clear();
        params.clear();
    }

    return {
        agendarEventos,
        cancelar,
        nosAtivos: () => nos.size * 2 + nosFixos.size + taps.size,
        lerPicos,
        estaViva: () => viva,
    };
}
