// @ts-check
// Render offline do Studio (ST11a): mix, pista ou grupo isolado, e stems um por vez, em WAV PCM 16-bit.
// Mesmo plano (modo 'publicacao') e mesmo grafo da prévia, sobre um `OfflineAudioContext` próprio por render.

import { calcularCauda, compilarPlano, isolarAlvo, mensagemPlanoBloqueado, MODO_PLANO } from './plano-audio.mjs';
import { criarBufferDaVariante, criarExecucaoAudio, entradaFontesOrcamento, pinarFontesDoPlano, verificarCapacidadesMix } from './grafo-audio.js';
import { calcularMaximoQuadrosRender, estimarOrcamentoRender } from './recursos.mjs';
import { analisarPicos, calcularTamanhoWav, codificarWavPcm16, CODIGOS_WAV } from './wav.mjs';

export const CANAIS_SAIDA = 2;

export const CODIGOS_RENDER = Object.freeze({
    SELECAO_INVALIDA: 'SELECAO_INVALIDA',
    PLANO_RECUSADO: 'PLANO_RECUSADO',
    PLANO_BLOQUEADO: 'PLANO_BLOQUEADO',
    PCM_INDISPONIVEL: 'PCM_INDISPONIVEL',
    PIN_RECUSADO: 'PIN_RECUSADO',
    RIFF_EXCEDIDO: CODIGOS_WAV.RIFF_EXCEDIDO,
    ORCAMENTO_EXCEDIDO: 'ORCAMENTO_EXCEDIDO',
    OFFLINE_INDISPONIVEL: 'OFFLINE_INDISPONIVEL',
    CAPACIDADE_AUSENTE: 'CAPACIDADE_AUSENTE',
    FALHA_RENDER: 'FALHA_RENDER',
    CLIPPING_NAO_CONFIRMADO: CODIGOS_WAV.CLIPPING_NAO_CONFIRMADO,
    CANCELADO: 'CANCELADO',
});


/** @typedef {{ tipo: 'mix' } | { tipo: 'pista', id: string } | { tipo: 'grupo', id: string }} AlvoRender */

/** @typedef {import('./grafo-audio.js').FontesPcm} FontesPcm */

export const POLITICAS_CAUDA = Object.freeze({
    CORTE_EXATO: 'corte-exato',
    PRESERVAR_CAUDA: 'preservar-cauda',
});

/**
 * @typedef {Object} ResultadoRender
 * @property {true} ok
 * @property {AlvoRender} alvo
 * @property {number} sampleRate
 * @property {number} inicioFrame Origem da seleção na timeline.
 * @property {number} frames Duração em quadros: a da seleção (com silêncio inicial/final) mais `caudaFrames`.
 * @property {number} caudaFrames Quadros de cauda dos efeitos além da seleção (0 em `corte-exato`).
 * @property {boolean} caudaTruncada A cauda passou do teto de 30 s e foi cortada.
 * @property {Float32Array[]} canais Saída estéreo em float (L, R).
 * @property {ReturnType<typeof analisarPicos>} analise Pré-análise: pico de amostra e clipping.
 * @property {number} bytesWav Tamanho do WAV que `gerarWav` produzirá.
 * @property {(opcoes?: { confirmarClipping?: boolean }) => { ok: true, bytes: Uint8Array } | { ok: false, codigo: string, mensagem: string }} gerarWav
 *   Recusa com `CLIPPING_NAO_CONFIRMADO` se houver saturação e `confirmarClipping` não for `true`.
 *
 * @typedef {{ ok: false, codigo: string, mensagem: string, problemas?: unknown[] }} FalhaRender
 */

let contadorDono = 0;

/**
 * @param {{
 *   criarContextoOffline?: ((canais: number, frames: number, sampleRate: number) => any) | null,
 *   fontesPcm: FontesPcm,
 *   limiteBytesTrabalho?: number,
 * }} opcoes
 */
export function criarRenderizador(opcoes) {
    const g = /** @type {any} */ (globalThis);
    const Offline = g.OfflineAudioContext ?? g.webkitOfflineAudioContext;
    const fabrica = opcoes.criarContextoOffline !== undefined
        ? opcoes.criarContextoOffline
        : (typeof Offline === 'function' ? (/** @type {number} */ c, /** @type {number} */ f, /** @type {number} */ sr) => new Offline(c, f, sr) : null);
    const { fontesPcm } = opcoes;
    const limite = opcoes.limiteBytesTrabalho ?? fontesPcm.limiteBytes;

    /** @param {string} codigo @param {string} mensagem @param {unknown[]} [problemas] @returns {FalhaRender} */
    const falha = (codigo, mensagem, problemas) => ({ ok: false, codigo, mensagem, ...(problemas ? { problemas } : {}) });

    /**
     * Valida seleção, limite RIFF, plano de publicação e alvo, sem tocar em PCM nem criar contexto. Em
     * `preservar-cauda` a saída se estende pela cauda da mix inteira (todos os stems têm os mesmos quadros).
     * @param {{ projeto: import('./projeto.mjs').ProjetoStudioV1, inicioFrame: number, fimFrame: number, alvo?: AlvoRender, politicaCauda?: string, disponibilidade?: Record<string, string> | Map<string, string> }} p
     * @returns {{ falha: FalhaRender } | { falha?: undefined, alvo: AlvoRender, plano: import('./plano-audio.mjs').PlanoAudio, frames: number, cauda: { frames: number, truncada: boolean }, tamanho: { ok: true, bytesDados: number, bytesTotal: number } }}
     */
    function prepararPlano(p) {
        const alvo = p.alvo ?? { tipo: 'mix' };
        const { projeto, inicioFrame, fimFrame } = p;
        if (!Number.isSafeInteger(inicioFrame) || !Number.isSafeInteger(fimFrame) || inicioFrame < 0 || fimFrame <= inicioFrame) {
            return { falha: falha(CODIGOS_RENDER.SELECAO_INVALIDA, 'A seleção precisa ser um intervalo [início, fim) não vazio em quadros.') };
        }
        const selecao = fimFrame - inicioFrame;
        const inicial = calcularTamanhoWav(selecao, CANAIS_SAIDA);
        if (!inicial.ok) return { falha: falha(inicial.codigo, inicial.mensagem) };
        const bruto = compilarPlano(projeto, { inicioFrame, fimFrame, modo: MODO_PLANO.PUBLICACAO, disponibilidade: p.disponibilidade });
        if (!bruto.ok) return { falha: falha(CODIGOS_RENDER.PLANO_RECUSADO, bruto.erro.mensagem) };
        if (bruto.bloqueado) {
            return { falha: falha(CODIGOS_RENDER.PLANO_BLOQUEADO, mensagemPlanoBloqueado(bruto), bruto.problemas) };
        }
        const isolado = isolarAlvo(bruto, projeto, alvo);
        if (!isolado.ok) return { falha: falha(CODIGOS_RENDER.PLANO_RECUSADO, isolado.erro.mensagem) };
        const cauda = p.politicaCauda === POLITICAS_CAUDA.PRESERVAR_CAUDA ? calcularCauda(bruto) : { frames: 0, truncada: false };
        const frames = selecao + cauda.frames;
        const tamanho = calcularTamanhoWav(frames, CANAIS_SAIDA);
        if (!tamanho.ok) return { falha: falha(tamanho.codigo, tamanho.mensagem) };
        return { alvo, plano: { ...isolado, duracaoFrames: frames }, frames, cauda, tamanho };
    }

    /**
     * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
     * @param {import('./plano-audio.mjs').PlanoAudio} plano
     * @param {number} frames
     * @param {number} bytesWav
     */
    function entradaOrcamento(projeto, plano, frames, bytesWav) {
        return {
            ...entradaFontesOrcamento(projeto, plano, fontesPcm),
            quadrosSaida: frames,
            canaisSaida: CANAIS_SAIDA,
            bytesWav,
            limiteBytesTrabalho: limite,
        };
    }

    /**
     * Estima o render antes de decodificar ou criar contexto. Se não couber, só sugere uma seleção menor
     * quando a DECODIFICAÇÃO das fontes completas (PCM + cópias em buffer, que não encolhem com a seleção)
     * ainda cabe junto da saída reduzida; a sugestão é reavaliada pelo mesmo caminho antes de ser oferecida.
     * @param {Parameters<typeof prepararPlano>[0]} p
     * @returns {{ ok: true, estimativa: { frames: number, caudaFrames: number, caudaTruncada: boolean, bytesWav: number, bytesSaidaFloat: number, bytesBuffersAudio: number, bytesTotal: number, limite: number }, plano: import('./plano-audio.mjs').PlanoAudio }
     *   | (FalhaRender & { sugestao?: { inicioFrame: number, fimFrame: number, frames: number } | null, motivoSemSugestao?: string })}
     */
    function estimar(p) {
        const prep = prepararPlano(p);
        if (prep.falha) return prep.falha;
        const { plano, frames, tamanho, cauda } = prep;
        const entrada = entradaOrcamento(p.projeto, plano, frames, tamanho.bytesTotal);
        const orc = estimarOrcamentoRender(entrada);
        if (orc.ok) {
            return { ok: true, estimativa: { frames, caudaFrames: cauda.frames, caudaTruncada: cauda.truncada, bytesWav: tamanho.bytesTotal, bytesSaidaFloat: orc.bytesSaidaFloat, bytesBuffersAudio: orc.bytesBuffersAudio, bytesTotal: orc.bytesTotal, limite: orc.limite }, plano };
        }
        const teto = calcularMaximoQuadrosRender({ bytesPcmPinados: entrada.bytesPcmPinados, fontes: entrada.fontes, canaisSaida: CANAIS_SAIDA, limiteBytesTrabalho: limite });
        /** @type {{ inicioFrame: number, fimFrame: number, frames: number } | null} */
        let sugestao = null;
        /** @type {string | undefined} */
        let motivoSemSugestao = teto.ok ? undefined : teto.motivo;
        if (teto.ok) {
            const fim = p.inicioFrame + Math.min(frames - 1, teto.maxQuadros) - cauda.frames;
            if (fim > p.inicioFrame) {
                const nova = prepararPlano({ ...p, fimFrame: fim });
                if (!nova.falha) {
                    const reav = estimarOrcamentoRender(entradaOrcamento(p.projeto, nova.plano, nova.frames, nova.tamanho.bytesTotal));
                    if (reav.ok) sugestao = { inicioFrame: p.inicioFrame, fimFrame: fim, frames: nova.frames };
                }
            }
            if (!sugestao) motivoSemSugestao = 'nenhuma-selecao-menor-cabe';
        }
        return { ...falha(CODIGOS_RENDER.ORCAMENTO_EXCEDIDO, orc.mensagem), sugestao, ...(motivoSemSugestao ? { motivoSemSugestao } : {}) };
    }

    /**
     * Renderiza um alvo. Pins e buffers são liberados ao terminar; o resultado guarda só o float de saída.
     * @param {{
     *   projeto: import('./projeto.mjs').ProjetoStudioV1,
     *   inicioFrame: number,
     *   fimFrame: number,
     *   alvo?: AlvoRender,
     *   disponibilidade?: Record<string, string> | Map<string, string>,
     *   politicaCauda?: string,
     *   signal?: AbortSignal,
     *   aoEtapa?: (etapa: 'estimando' | 'preparando-fontes' | 'renderizando' | 'analisando') => void,
     * }} p
     * @returns {Promise<ResultadoRender | FalhaRender>}
     */
    async function renderizar(p) {
        const { projeto, inicioFrame } = p;
        const cancelado = () => p.signal?.aborted === true;
        const cancelar = () => falha(CODIGOS_RENDER.CANCELADO, 'Render cancelado.');
        if (cancelado()) return cancelar();
        p.aoEtapa?.('estimando');
        const prep = prepararPlano(p);
        if (prep.falha) return prep.falha;
        const { alvo, plano, frames, tamanho, cauda } = prep;

        const dono = `render-${++contadorDono}`;
        /** @type {import('./projeto.mjs').FonteProjeto[]} */
        const pinadas = [];
        const liberar = () => { for (const f of pinadas.splice(0)) { try { fontesPcm.despinar(f, dono); } catch { /* ignora */ } } };
        try {
            p.aoEtapa?.('preparando-fontes');
            const pin = pinarFontesDoPlano({ projeto, plano, fontesPcm, dono, pinadas });
            if (!pin.ok) return falha(CODIGOS_RENDER[pin.codigo], pin.mensagem);
            const { variantes } = pin;

            // Orçamento (PCM + buffers de áudio + saída float + WAV) antes de criar o contexto.
            const orcamento = estimarOrcamentoRender(entradaOrcamento(projeto, plano, frames, tamanho.bytesTotal));
            if (!orcamento.ok) return falha(CODIGOS_RENDER.ORCAMENTO_EXCEDIDO, orcamento.mensagem);

            if (cancelado()) return cancelar();
            if (!fabrica) return falha(CODIGOS_RENDER.OFFLINE_INDISPONIVEL, 'Este navegador não oferece OfflineAudioContext; o render não está disponível.');

            /** @type {Float32Array[]} */
            let canais;
            try {
                const ctx = fabrica(CANAIS_SAIDA, frames, plano.sampleRate);
                const bloqueio = verificarCapacidadesMix(ctx, plano);
                if (bloqueio) return falha(CODIGOS_RENDER.CAPACIDADE_AUSENTE, bloqueio);
                const buffers = new Map();
                for (const [id, v] of variantes) buffers.set(id, criarBufferDaVariante(ctx, v));
                const exec = criarExecucaoAudio(ctx, ctx.destination);
                exec.agendarEventos({ plano, bufferDaFonte: (id) => buffers.get(id), instanteDoQuadro: (f) => f / plano.sampleRate });
                p.aoEtapa?.('renderizando');
                const saida = await ctx.startRendering();
                exec.cancelar();
                // O render nativo não aborta: se foi cancelado nesse meio tempo, a saída é descartada.
                if (cancelado()) return cancelar();
                canais = [saida.getChannelData(0), saida.getChannelData(1)];
                if (canais[0].length !== frames) return falha(CODIGOS_RENDER.FALHA_RENDER, `O render produziu ${canais[0].length} quadros em vez de ${frames}.`);
            } catch (erro) {
                return falha(CODIGOS_RENDER.FALHA_RENDER, erro instanceof Error ? erro.message : 'Falha no render offline.');
            }

            p.aoEtapa?.('analisando');
            const analise = analisarPicos(canais);
            const sampleRate = plano.sampleRate;
            return {
                ok: true,
                alvo,
                sampleRate,
                inicioFrame,
                frames,
                caudaFrames: cauda.frames,
                caudaTruncada: cauda.truncada,
                canais,
                analise,
                bytesWav: tamanho.bytesTotal,
                gerarWav: ({ confirmarClipping = false } = {}) => {
                    if (analise.requerConfirmacao && confirmarClipping !== true) {
                        return { ok: false, codigo: CODIGOS_RENDER.CLIPPING_NAO_CONFIRMADO, mensagem: `${analise.amostrasClipping} amostra(s) saturariam na conversão para 16 bits (pico ${analise.picoAmostra.toFixed(4)}). Corrija o ganho ou confirme.` };
                    }
                    return codificarWavPcm16({ canais, sampleRate });
                },
            };
        } finally {
            liberar();
        }
    }

    /**
     * Renderiza vários alvos um por vez (um só contexto offline e uma só saída float vivos por vez).
     * `aoConcluir` recebe cada resultado e deve consumi-lo (gravar/analisar) antes da próxima iteração.
     * Para na primeira falha. Todos os stems compartilham origem e quadros, inclusive silêncio.
     * @param {Parameters<typeof renderizar>[0] & { alvos: AlvoRender[] }} p
     * @param {(resultado: ResultadoRender, indice: number) => void | Promise<void>} aoConcluir
     * @returns {Promise<{ ok: true, resumos: { alvo: AlvoRender, analise: ReturnType<typeof analisarPicos> }[] } | FalhaRender>}
     */
    async function renderizarStems(p, aoConcluir) {
        /** @type {{ alvo: AlvoRender, analise: ReturnType<typeof analisarPicos> }[]} */
        const resumos = [];
        for (let i = 0; i < p.alvos.length; i += 1) {
            const r = await renderizar({ ...p, alvo: p.alvos[i] });
            if (!r.ok) return r;
            await aoConcluir(r, i);
            resumos.push({ alvo: r.alvo, analise: r.analise });
        }
        return { ok: true, resumos };
    }

    return { renderizar, renderizarStems, estimar };
}

/**
 * Alvos de stems por pista com eventos na seleção, na ordem do documento (útil para a UI).
 * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @param {number} inicioFrame
 * @param {number} fimFrame
 * @returns {AlvoRender[]}
 */
export function alvosDeStemsPorPista(projeto, inicioFrame, fimFrame) {
    const plano = compilarPlano(projeto, { inicioFrame, fimFrame, modo: MODO_PLANO.PUBLICACAO });
    return plano.ok ? plano.pistas.map((p) => ({ tipo: 'pista', id: p.id })) : [];
}
