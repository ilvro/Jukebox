// @ts-check
// Substituição parcial / regional de instrumentos (IN15a e IN15b): domínio puro, sem DOM, Web Audio ou I/O.
//
// Convenções:
// - Limites de região (IN15a): identifica notas que atravessam a borda inicial ou final da seleção e avalia o
//   pedal de sustentação CC64 antes da entrada e na saída, compondo margens efetivas explícitas antes de aplicar.
//   Acorde misturado com seleção/filtro parcial exige escolha explícita (`ampliar-acorde` ou `recusar`).
//   Stem limpo (`origemCanal: 'stem-limpo'`) funciona sem modelo nem tomada automática.
// - Composição PCM (IN15a): fora de `[startFrame - fadeInFrames, endFrame + fadeOutFrames)` copia o áudio seco
//   original bit-a-bit idêntico; dentro da região aplica crossfade de entrada/saída e substitui sem duplicação.
// - Aplicação regional (IN15b): UM lote reversível do Studio (ST06) que divide o clipe do alvo em até 2 clipes
//   remanescentes (`antes` e `depois`), cria fonte/pista/clipe do trecho sintetizado com `sourceOffsetFrame = latencyFrames`
//   e registra os parâmetros de região na receita (`extensions.instrumentos.data.recipes`).
// - Publicação regional (IN15b): bloqueia alinhamento acima da tolerância ou mídia ausente, e emite relatório
//   explícito distinguindo evidência `manual` vs `automatica`.

import { aplicarComando, TIPOS_COMANDO } from '../comandos.mjs';
import { DISPONIBILIDADE_FONTE, criarClipe, criarFonte, criarPista } from '../projeto.mjs';
import { ehQuadroValido, ehTaxaAmostragemValida } from '../tempo.mjs';
import { lerExtensaoInstrumentos } from './documento.mjs';
import { serializarCanonico } from './derivados.mjs';
import { criarReceita, registrarSaidaReceita } from './revisoes.mjs';
import { resolverAlvoTroca } from './troca.mjs';

export const ORIGENS_CANAL = Object.freeze(['stem-limpo', 'acorde-misturado', 'separacao-automatica']);
export const ESCOLHAS_ACORDE_MISTURADO = Object.freeze(['ampliar-acorde', 'recusar']);
export const ORIGENS_PROCESSO = Object.freeze(['manual', 'automatica']);

export const CODIGOS_REGIAO = Object.freeze({
    PARAMETRO_INVALIDO: 'PARAMETRO_INVALIDO',
    SELECAO_INVALIDA: 'SELECAO_INVALIDA',
    ORIGEM_CANAL_INVALIDA: 'ORIGEM_CANAL_INVALIDA',
    ORIGEM_PROCESSO_INVALIDA: 'ORIGEM_PROCESSO_INVALIDA',
    ACORDE_MISTURADO_EXIGE_ESCOLHA: 'ACORDE_MISTURADO_EXIGE_ESCOLHA',
    RECUSADO_PELO_USUARIO: 'RECUSADO_PELO_USUARIO',
    TOMADA_AUSENTE: 'TOMADA_AUSENTE',
    TOMADA_INEXISTENTE: 'TOMADA_INEXISTENTE',
    TOMADA_REJEITADA: 'TOMADA_REJEITADA',
    EXTENSAO_BLOQUEADA: 'EXTENSAO_BLOQUEADA',
    PARTITURA_INEXISTENTE: 'PARTITURA_INEXISTENTE',
    PLANO_DESATUALIZADO: 'PLANO_DESATUALIZADO',
    SAIDA_INCONSISTENTE: 'SAIDA_INCONSISTENTE',
    SEM_AUDIO: 'SEM_AUDIO',
    ALVO_INEXISTENTE: 'ALVO_INEXISTENTE',
    ALVO_SEM_CLIPES: 'ALVO_SEM_CLIPES',
    ALVO_COMPARTILHADO: 'ALVO_COMPARTILHADO',
    ANCORAGEM_INVALIDA: 'ANCORAGEM_INVALIDA',
    RESULTADO_INVALIDO: 'RESULTADO_INVALIDO',
    RECEITA_INEXISTENTE: 'RECEITA_INEXISTENTE',
    ALINHAMENTO_INVALIDO: 'ALINHAMENTO_INVALIDO',
    MIDIA_AUSENTE: 'MIDIA_AUSENTE',
});

/** @typedef {import('./documento.mjs').Nota} Nota */
/** @typedef {import('./documento.mjs').ControleTemporal} ControleTemporal */
/** @typedef {import('./documento.mjs').Partitura} Partitura */
/** @typedef {import('./sintese-plano.mjs').PlanoSintese} PlanoSintese */
/** @typedef {import('./troca.mjs').AlvoTroca} AlvoTroca */
/** @typedef {{ codigo: string, caminho: string, mensagem: string, detalhes?: Record<string, unknown> }} ErroRegiao */

/**
 * @param {string} codigo
 * @param {string} mensagem
 * @param {string} [caminho]
 * @param {Record<string, unknown>} [detalhes]
 * @returns {{ ok: false, erro: ErroRegiao }}
 */
const falha = (codigo, mensagem, caminho = '$', detalhes) => ({
    ok: false,
    erro: detalhes ? { codigo, caminho, mensagem, detalhes } : { codigo, caminho, mensagem },
});

/**
 * Normaliza um evento de controle para extrair CC64 (aceita tanto o formato canônico do documento
 * `{ type: 'controle', controller: 64, frame, value, channel }` quanto o formato em PT-BR
 * `{ tipo: 'controle', controlador: 64, quadro, valor, canal }`).
 * @param {any} c
 * @returns {{ frame: number, channel: number, value: number } | null}
 */
function lerControleCC64(c) {
    if (!c || typeof c !== 'object') return null;
    const tipo = c.type ?? c.tipo;
    const controlador = c.controller ?? c.controlador;
    if (tipo !== 'controle' || controlador !== 64) return null;
    const frame = c.frame ?? c.quadro;
    const value = c.value ?? c.valor;
    const channel = c.channel ?? c.canal ?? 0;
    if (!ehQuadroValido(frame) || typeof value !== 'number' || !Number.isFinite(value)) return null;
    return { frame, channel, value };
}

/**
 * Verifica se duas notas se sobrepõem no tempo (`[a.start, a.end)` e `[b.start, b.end)`).
 * @param {Nota} a
 * @param {Nota} b
 * @returns {boolean}
 */
function notasSobrepoem(a, b) {
    const aFim = a.startFrame + a.durationFrames;
    const bFim = b.startFrame + b.durationFrames;
    return a.startFrame < bFim && b.startFrame < aFim;
}

// ---------------------------------------------------------------------------
// IN15a — Limites, notas que atravessam a seleção e acorde misturado
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} EntradaLimitesRegiao
 * @property {{ notes?: Nota[], controls?: Array<ControleTemporal | Record<string, any>> }} partitura
 * @property {{ startFrame: number, endFrame: number }} selecao
 * @property {number} [caudaFrames=0]
 * @property {number} [fadeInFrames=0]
 * @property {number} [fadeOutFrames=0]
 * @property {'stem-limpo' | 'acorde-misturado' | 'separacao-automatica'} [origemCanal='stem-limpo']
 * @property {'ampliar-acorde' | 'recusar'} [escolhaAcordeMisturado]
 * @property {string[]} [notasSelecionadasIds] Subconjunto explícito de notas selecionadas/filtradas.
 * @property {number[]} [alturasSelecionadas] Filtro explícito de alturas MIDI (0–127).
 */

/**
 * @typedef {Object} ResultadoLimitesRegiao
 * @property {true} ok
 * @property {{ startFrame: number, endFrame: number }} selecao
 * @property {'stem-limpo' | 'acorde-misturado' | 'separacao-automatica'} origemCanal
 * @property {Nota[]} notasQueCruzamInicio
 * @property {Nota[]} notasInternas
 * @property {Nota[]} notasQueCruzamFim
 * @property {Nota[]} notasSustentadasPorPedalNaEntrada
 * @property {boolean} pedalAtivoNaEntrada
 * @property {boolean} pedalAtivoNaSaida
 * @property {number | null} fimPedalFrame
 * @property {boolean} pedalSemFechamento
 * @property {boolean} acordeMisturadoDetectado
 * @property {boolean} acordeAmpliado
 * @property {Nota[]} notasDoAcordeIncluidas
 * @property {number} inicioEfetivo
 * @property {number} fimEfetivo
 * @property {number} margemAntesFrames
 * @property {number} margemDepoisFrames
 * @property {number} caudaFrames
 * @property {number} fadeInFrames
 * @property {number} fadeOutFrames
 */

/**
 * Calcula limites efetivos e margens de uma substituição regional antes de aplicar:
 * - classifica notas que cruzam início, internas e que cruzam fim;
 * - avalia pedal CC64 na entrada e na saída (incluindo fechamento posterior a `endFrame`);
 * - detecta acorde misturado parcialmente selecionado/filtrado exigindo escolha explícita;
 * - funciona em `stem-limpo` sem exigir modelo ou tomada automática.
 * @param {EntradaLimitesRegiao} entrada
 * @returns {ResultadoLimitesRegiao | { ok: false, erro: ErroRegiao }}
 */
export function calcularLimitesRegiao(entrada) {
    if (!entrada || typeof entrada !== 'object') {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'Informe os parâmetros para calcular os limites da região.');
    }
    const {
        partitura,
        selecao,
        caudaFrames = 0,
        fadeInFrames = 0,
        fadeOutFrames = 0,
        origemCanal = 'stem-limpo',
        escolhaAcordeMisturado,
        notasSelecionadasIds,
        alturasSelecionadas,
    } = entrada;

    if (!partitura || typeof partitura !== 'object' || !Array.isArray(partitura.notes)) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'A partitura deve conter uma lista de notas.', '$.partitura.notes');
    }
    if (!selecao || typeof selecao !== 'object' || !ehQuadroValido(selecao.startFrame) || !ehQuadroValido(selecao.endFrame) || selecao.startFrame >= selecao.endFrame) {
        return falha(CODIGOS_REGIAO.SELECAO_INVALIDA, 'A seleção deve ter startFrame e endFrame inteiros >= 0 com startFrame < endFrame.', '$.selecao');
    }
    if (!ehQuadroValido(caudaFrames)) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'caudaFrames deve ser um quadro inteiro >= 0.', '$.caudaFrames');
    }
    if (!ehQuadroValido(fadeInFrames)) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'fadeInFrames deve ser um quadro inteiro >= 0.', '$.fadeInFrames');
    }
    if (!ehQuadroValido(fadeOutFrames)) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'fadeOutFrames deve ser um quadro inteiro >= 0.', '$.fadeOutFrames');
    }
    if (!ORIGENS_CANAL.includes(origemCanal)) {
        return falha(CODIGOS_REGIAO.ORIGEM_CANAL_INVALIDA, `origemCanal deve ser ${ORIGENS_CANAL.join(', ')}.`, '$.origemCanal');
    }

    const { startFrame, endFrame } = selecao;
    const notas = partitura.notes;

    /** @type {Nota[]} */
    const notasQueCruzamInicio = [];
    /** @type {Nota[]} */
    const notasInternas = [];
    /** @type {Nota[]} */
    const notasQueCruzamFim = [];

    for (const n of notas) {
        const inicio = n.startFrame;
        const fim = n.startFrame + n.durationFrames;
        const cruzaInicio = inicio < startFrame && fim > startFrame;
        const cruzaFim = inicio < endFrame && fim > endFrame;
        if (cruzaInicio) notasQueCruzamInicio.push(n);
        if (cruzaFim) notasQueCruzamFim.push(n);
        if (inicio >= startFrame && fim <= endFrame) notasInternas.push(n);
    }

    // Avaliação de pedal CC64 por canal.
    const controlesCC64 = (Array.isArray(partitura.controls) ? partitura.controls : [])
        .map(lerControleCC64)
        .filter((c) => c !== null)
        .sort((a, b) => a.frame - b.frame);

    /** @type {Map<number, { ativo: boolean, inicioAtivoFrame: number | null }>} */
    const estadoEntradaPorCanal = new Map();
    /** @type {Map<number, { ativo: boolean, inicioAtivoFrame: number | null }>} */
    const estadoSaidaPorCanal = new Map();

    for (const cc of controlesCC64) {
        const ativo = cc.value >= 64;
        if (cc.frame < startFrame) {
            const anterior = estadoEntradaPorCanal.get(cc.channel);
            const inicioAtivoFrame = ativo ? (anterior?.ativo ? anterior.inicioAtivoFrame : cc.frame) : null;
            estadoEntradaPorCanal.set(cc.channel, { ativo, inicioAtivoFrame });
        }
        if (cc.frame <= endFrame) {
            const anterior = estadoSaidaPorCanal.get(cc.channel);
            const inicioAtivoFrame = ativo ? (anterior?.ativo ? anterior.inicioAtivoFrame : cc.frame) : null;
            estadoSaidaPorCanal.set(cc.channel, { ativo, inicioAtivoFrame });
        }
    }

    const pedalAtivoNaEntrada = [...estadoEntradaPorCanal.values()].some((e) => e.ativo);
    const canaisAtivosNaSaida = [...estadoSaidaPorCanal.entries()].filter(([, e]) => e.ativo).map(([ch]) => ch);
    const pedalAtivoNaSaida = canaisAtivosNaSaida.length > 0;

    /** @type {number | null} */
    let fimPedalFrame = null;
    let pedalSemFechamento = false;
    if (pedalAtivoNaSaida) {
        for (const ch of canaisAtivosNaSaida) {
            const fechamento = controlesCC64.find((cc) => cc.channel === ch && cc.frame > endFrame && cc.value < 64);
            if (fechamento) {
                fimPedalFrame = fimPedalFrame === null ? fechamento.frame : Math.max(fimPedalFrame, fechamento.frame);
            } else {
                pedalSemFechamento = true;
            }
        }
    }

    // Notas que terminaram antes de startFrame mas ainda estão sustentadas pelo pedal ativo na entrada.
    /** @type {Nota[]} */
    const notasSustentadasPorPedalNaEntrada = [];
    if (pedalAtivoNaEntrada) {
        for (const n of notas) {
            const est = estadoEntradaPorCanal.get(n.channel);
            if (!est || !est.ativo || est.inicioAtivoFrame === null) continue;
            const fim = n.startFrame + n.durationFrames;
            if (n.startFrame < startFrame && fim <= startFrame && fim >= est.inicioAtivoFrame) {
                notasSustentadasPorPedalNaEntrada.push(n);
            }
        }
    }

    // Detecção de acorde misturado parcialmente selecionado/filtrado.
    let acordeMisturadoDetectado = false;
    let acordeAmpliado = false;
    /** @type {Nota[]} */
    let notasDoAcordeIncluidas = [];

    if (origemCanal === 'acorde-misturado') {
        const tocandoSelecao = notas.filter((n) => n.startFrame < endFrame && n.startFrame + n.durationFrames > startFrame);
        const temFiltroExplicito = Array.isArray(notasSelecionadasIds) || Array.isArray(alturasSelecionadas);

        /** @type {Set<string>} */
        let selecionadasIds;
        if (Array.isArray(notasSelecionadasIds)) {
            selecionadasIds = new Set(notasSelecionadasIds);
        } else if (Array.isArray(alturasSelecionadas)) {
            const alturas = new Set(alturasSelecionadas);
            selecionadasIds = new Set(tocandoSelecao.filter((n) => alturas.has(n.pitch)).map((n) => n.id));
        } else {
            selecionadasIds = new Set(tocandoSelecao.map((n) => n.id));
        }

        const notasSelecionadas = notas.filter((n) => selecionadasIds.has(n.id));
        /** @type {Map<string, Nota>} */
        const simultaneasExcluidas = new Map();

        if (temFiltroExplicito) {
            for (const sel of notasSelecionadas) {
                for (const outra of notas) {
                    if (selecionadasIds.has(outra.id)) continue;
                    if (notasSobrepoem(sel, outra)) {
                        simultaneasExcluidas.set(outra.id, outra);
                    }
                }
            }
        } else {
            // Sem filtro explícito: há acorde parcialmente cortado se notas simultâneas na região
            // têm pelo menos uma nota que atravessa a borda (parcialmente selecionada no tempo).
            for (const a of tocandoSelecao) {
                const aCruza = a.startFrame < startFrame || a.startFrame + a.durationFrames > endFrame;
                if (!aCruza) continue;
                for (const b of tocandoSelecao) {
                    if (a.id === b.id) continue;
                    if (notasSobrepoem(a, b)) {
                        simultaneasExcluidas.set(a.id, a);
                        simultaneasExcluidas.set(b.id, b);
                    }
                }
            }
        }

        if (simultaneasExcluidas.size > 0) {
            acordeMisturadoDetectado = true;
            if (escolhaAcordeMisturado === 'recusar') {
                return falha(
                    CODIGOS_REGIAO.RECUSADO_PELO_USUARIO,
                    'Substituição regional recusada pelo usuário devido a acorde misturado.',
                    '$.escolhaAcordeMisturado',
                    { notasAfetadasIds: [...simultaneasExcluidas.keys()] }
                );
            }
            if (escolhaAcordeMisturado !== 'ampliar-acorde') {
                return falha(
                    CODIGOS_REGIAO.ACORDE_MISTURADO_EXIGE_ESCOLHA,
                    'Isolar parte de um acorde misturado pode afetar o acorde inteiro; escolha explicitamente "ampliar-acorde" ou "recusar".',
                    '$.escolhaAcordeMisturado',
                    {
                        opcoes: [...ESCOLHAS_ACORDE_MISTURADO],
                        notasAfetadasIds: [...simultaneasExcluidas.keys()],
                    }
                );
            }
            // Fecho transitivo das notas simultâneas conectadas ao acorde.
            /** @type {Map<string, Nota>} */
            const acorde = new Map(notasSelecionadas.map((n) => [n.id, n]));
            for (const n of simultaneasExcluidas.values()) acorde.set(n.id, n);
            let cresceu = true;
            while (cresceu) {
                cresceu = false;
                for (const atual of [...acorde.values()]) {
                    for (const candidata of notas) {
                        if (acorde.has(candidata.id)) continue;
                        if (notasSobrepoem(atual, candidata)) {
                            acorde.set(candidata.id, candidata);
                            cresceu = true;
                        }
                    }
                }
            }
            acordeAmpliado = true;
            notasDoAcordeIncluidas = [...acorde.values()];
        }
    }

    // Cálculo das bordas efetivas incorporando notas que cruzam bordas, pedal, acorde ampliado, cauda e fades.
    let inicioComNotas = startFrame;
    for (const n of notasQueCruzamInicio) inicioComNotas = Math.min(inicioComNotas, n.startFrame);
    for (const n of notasSustentadasPorPedalNaEntrada) inicioComNotas = Math.min(inicioComNotas, n.startFrame);
    for (const n of notasDoAcordeIncluidas) inicioComNotas = Math.min(inicioComNotas, n.startFrame);

    let fimComNotasEPedal = endFrame;
    for (const n of notasQueCruzamFim) fimComNotasEPedal = Math.max(fimComNotasEPedal, n.startFrame + n.durationFrames);
    for (const n of notasDoAcordeIncluidas) fimComNotasEPedal = Math.max(fimComNotasEPedal, n.startFrame + n.durationFrames);
    if (fimPedalFrame !== null) fimComNotasEPedal = Math.max(fimComNotasEPedal, fimPedalFrame);

    const inicioEfetivo = Math.max(0, inicioComNotas - fadeInFrames);
    const fimEfetivo = fimComNotasEPedal + caudaFrames + fadeOutFrames;
    const margemAntesFrames = startFrame - inicioEfetivo;
    const margemDepoisFrames = fimEfetivo - endFrame;

    return {
        ok: true,
        selecao: { startFrame, endFrame },
        origemCanal,
        notasQueCruzamInicio,
        notasInternas,
        notasQueCruzamFim,
        notasSustentadasPorPedalNaEntrada,
        pedalAtivoNaEntrada,
        pedalAtivoNaSaida,
        fimPedalFrame,
        pedalSemFechamento,
        acordeMisturadoDetectado,
        acordeAmpliado,
        notasDoAcordeIncluidas,
        inicioEfetivo,
        fimEfetivo,
        margemAntesFrames,
        margemDepoisFrames,
        caudaFrames,
        fadeInFrames,
        fadeOutFrames,
    };
}

// ---------------------------------------------------------------------------
// IN15a — Composição PCM regional pura
// ---------------------------------------------------------------------------

/**
 * Compõe PCM float regionalmente:
 * - fora de `[startFrame - fadeInFrames, endFrame + fadeOutFrames)` copia o áudio seco original bit-a-bit;
 * - em `[startFrame - fadeInFrames, startFrame)` aplica crossfade linear original -> sintetizado;
 * - em `[startFrame, endFrame)` substitui 100% pelo sintetizado (sem duplicar o original);
 * - em `[endFrame, endFrame + fadeOutFrames)` aplica crossfade linear sintetizado -> original.
 * @param {{
 *   originalCanais: Float32Array[],
 *   sintetizadoCanais: Float32Array[],
 *   startFrame: number,
 *   endFrame: number,
 *   fadeInFrames?: number,
 *   fadeOutFrames?: number,
 *   sintetizadoOffsetFrame?: number,
 * }} entrada
 * @returns {{ ok: true, canais: Float32Array[], inicioFade: number, fimFade: number, totalFrames: number } | { ok: false, erro: ErroRegiao }}
 */
export function comporAudioRegional(entrada) {
    if (!entrada || typeof entrada !== 'object') {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'Informe os canais e limites para compor o áudio regional.');
    }
    const {
        originalCanais,
        sintetizadoCanais,
        startFrame,
        endFrame,
        fadeInFrames = 0,
        fadeOutFrames = 0,
        sintetizadoOffsetFrame = 0,
    } = entrada;

    if (!Array.isArray(originalCanais) || originalCanais.length === 0) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'originalCanais deve ser uma lista não vazia de Float32Array.', '$.originalCanais');
    }
    if (!Array.isArray(sintetizadoCanais) || sintetizadoCanais.length !== originalCanais.length) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'sintetizadoCanais deve ter o mesmo número de canais que originalCanais.', '$.sintetizadoCanais');
    }
    if (!ehQuadroValido(startFrame) || !ehQuadroValido(endFrame) || startFrame >= endFrame) {
        return falha(CODIGOS_REGIAO.SELECAO_INVALIDA, 'startFrame e endFrame devem ser quadros inteiros >= 0 com startFrame < endFrame.', '$.startFrame');
    }
    if (!ehQuadroValido(fadeInFrames) || !ehQuadroValido(fadeOutFrames)) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'fadeInFrames e fadeOutFrames devem ser quadros inteiros >= 0.', '$.fadeInFrames');
    }
    if (!ehQuadroValido(sintetizadoOffsetFrame)) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'sintetizadoOffsetFrame deve ser um quadro inteiro >= 0.', '$.sintetizadoOffsetFrame');
    }

    const totalFrames = originalCanais[0].length;
    for (let ch = 0; ch < originalCanais.length; ch++) {
        if (!(originalCanais[ch] instanceof Float32Array) || originalCanais[ch].length !== totalFrames) {
            return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'Todos os canais originais devem ser Float32Array com o mesmo comprimento.', `$.originalCanais[${ch}]`);
        }
        if (!(sintetizadoCanais[ch] instanceof Float32Array)) {
            return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'Todos os canais sintetizados devem ser Float32Array.', `$.sintetizadoCanais[${ch}]`);
        }
    }

    const inicioFade = Math.max(0, startFrame - fadeInFrames);
    const fimFade = Math.min(totalFrames, endFrame + fadeOutFrames);
    const inicioRegiao = Math.min(totalFrames, startFrame);
    const fimRegiao = Math.min(totalFrames, endFrame);
    const durFadeIn = Math.max(0, inicioRegiao - inicioFade);
    const durFadeOut = Math.max(0, fimFade - fimRegiao);

    /** @type {Float32Array[]} */
    const canais = [];
    for (let ch = 0; ch < originalCanais.length; ch++) {
        const orig = originalCanais[ch];
        const sint = sintetizadoCanais[ch];
        const saida = new Float32Array(totalFrames);

        // 1. Antes da região + fadeIn: cópia bit-a-bit idêntica.
        if (inicioFade > 0) saida.set(orig.subarray(0, inicioFade), 0);

        // 2. Crossfade de entrada: [inicioFade, inicioRegiao)
        for (let i = inicioFade; i < inicioRegiao; i++) {
            const idxSint = i - sintetizadoOffsetFrame;
            const s = idxSint >= 0 && idxSint < sint.length ? sint[idxSint] : 0;
            const t = durFadeIn > 0 ? (i - inicioFade) / durFadeIn : 1;
            saida[i] = orig[i] * (1 - t) + s * t;
        }

        // 3. Núcleo da região: [inicioRegiao, fimRegiao) — substitui sem duplicar o original.
        for (let i = inicioRegiao; i < fimRegiao; i++) {
            const idxSint = i - sintetizadoOffsetFrame;
            saida[i] = idxSint >= 0 && idxSint < sint.length ? sint[idxSint] : 0;
        }

        // 4. Crossfade de saída: [fimRegiao, fimFade)
        for (let i = fimRegiao; i < fimFade; i++) {
            const idxSint = i - sintetizadoOffsetFrame;
            const s = idxSint >= 0 && idxSint < sint.length ? sint[idxSint] : 0;
            const t = durFadeOut > 0 ? (i - fimRegiao) / durFadeOut : 1;
            saida[i] = s * (1 - t) + orig[i] * t;
        }

        // 5. Depois da região + fadeOut: cópia bit-a-bit idêntica.
        if (fimFade < totalFrames) saida.set(orig.subarray(fimFade, totalFrames), fimFade);

        canais.push(saida);
    }

    return { ok: true, canais, inicioFade, fimFade, totalFrames };
}

// ---------------------------------------------------------------------------
// IN15b — Loop de bordas para auditoria privada das emendas
// ---------------------------------------------------------------------------

/**
 * Gera dois intervalos de loop (`bordaInicio` e `bordaFim`) prontos para o transporte privado auditar
 * as emendas de entrada e saída de uma substituição regional.
 * @param {{
 *   startFrame: number,
 *   endFrame: number,
 *   margemAntesFrames?: number,
 *   margemDepoisFrames?: number,
 *   sampleRate: number,
 *   preRollSeg?: number,
 *   postRollSeg?: number,
 * }} entrada
 */
export function criarLoopsBordas(entrada) {
    if (!entrada || typeof entrada !== 'object') {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'Informe os parâmetros da região para criar loops de bordas.');
    }
    const {
        startFrame,
        endFrame,
        margemAntesFrames = 0,
        margemDepoisFrames = 0,
        sampleRate,
        preRollSeg = 1.5,
        postRollSeg = 1.5,
    } = entrada;

    if (!ehQuadroValido(startFrame) || !ehQuadroValido(endFrame) || startFrame >= endFrame) {
        return falha(CODIGOS_REGIAO.SELECAO_INVALIDA, 'startFrame e endFrame devem ser quadros inteiros >= 0 com startFrame < endFrame.', '$.startFrame');
    }
    if (!ehQuadroValido(margemAntesFrames) || !ehQuadroValido(margemDepoisFrames)) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'margemAntesFrames e margemDepoisFrames devem ser quadros inteiros >= 0.', '$.margemAntesFrames');
    }
    if (!ehTaxaAmostragemValida(sampleRate)) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'sampleRate deve ser um inteiro seguro positivo.', '$.sampleRate');
    }
    if (typeof preRollSeg !== 'number' || !Number.isFinite(preRollSeg) || preRollSeg <= 0) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'preRollSeg deve ser um número positivo.', '$.preRollSeg');
    }
    if (typeof postRollSeg !== 'number' || !Number.isFinite(postRollSeg) || postRollSeg <= 0) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'postRollSeg deve ser um número positivo.', '$.postRollSeg');
    }

    const preRollFrames = Math.round(preRollSeg * sampleRate);
    const postRollFrames = Math.round(postRollSeg * sampleRate);
    const inicioEfetivo = Math.max(0, startFrame - margemAntesFrames);
    const fimEfetivo = endFrame + margemDepoisFrames;

    const bordaInicioIni = Math.max(0, inicioEfetivo - preRollFrames);
    const bordaInicioFim = startFrame + postRollFrames;

    const bordaFimIni = Math.max(0, endFrame - preRollFrames);
    const bordaFimFim = fimEfetivo + postRollFrames;

    return {
        ok: /** @type {const} */ (true),
        bordaInicio: {
            inicioFrame: bordaInicioIni,
            fimFrame: bordaInicioFim,
            duracaoFrames: bordaInicioFim - bordaInicioIni,
            pontoEmendaFrame: startFrame,
            inicioMargemFrame: inicioEfetivo,
        },
        bordaFim: {
            inicioFrame: bordaFimIni,
            fimFrame: bordaFimFim,
            duracaoFrames: bordaFimFim - bordaFimIni,
            pontoEmendaFrame: endFrame,
            fimMargemFrame: fimEfetivo,
        },
    };
}

// ---------------------------------------------------------------------------
// IN15b — Aplicar troca regional reversível (lote único ST06)
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} PedidoTrocaRegional
 * @property {AlvoTroca} alvo
 * @property {string} scoreId
 * @property {PlanoSintese} plano
 * @property {{ hash: string, channels: number, frames: number, mimeType?: string, nome?: string }} saida
 * @property {{ startFrame: number, endFrame: number }} selecao
 * @property {{ inicioEfetivo?: number, fimEfetivo?: number, margemAntesFrames?: number, margemDepoisFrames?: number }} [limites]
 * @property {number} [fadeInFrames=0]
 * @property {number} [fadeOutFrames=0]
 * @property {'manual' | 'automatica'} origemProcesso
 * @property {string} [tomadaId]
 * @property {string} [instrumentoNome]
 * @property {Record<string, unknown>} [parametros]
 * @property {number} [ancoragemFrame]
 * @property {string} [nomePista]
 */

/**
 * Planeja uma substituição regional em UM único lote reversível do Studio:
 * - divide os clipes afetados do alvo original em até 2 clipes remanescentes (`antes` e `depois` da região+margens);
 * - cria fonte, pista e clipe do trecho sintetizado alinhado (`sourceOffsetFrame = latencyFrames`) com fades declarados;
 * - registra parâmetros regionais e origem/tomada na receita (`extensions.instrumentos.data.recipes`).
 * Desfazer o lote restaura exatamente clipes originais, remove pista/fonte nova e restaura a receita anterior.
 * @param {any} projeto
 * @param {PedidoTrocaRegional} pedido
 * @param {{ gerarId?: (prefixo?: string) => string }} [opcoes]
 */
export function planejarTrocaRegional(projeto, pedido, opcoes = {}) {
    if (!pedido || typeof pedido !== 'object') {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'Informe o pedido da troca regional.');
    }
    const {
        plano,
        saida,
        selecao,
        limites,
        fadeInFrames = 0,
        fadeOutFrames = 0,
        origemProcesso,
        tomadaId,
    } = pedido;

    if (!ORIGENS_PROCESSO.includes(origemProcesso)) {
        return falha(CODIGOS_REGIAO.ORIGEM_PROCESSO_INVALIDA, `origemProcesso deve ser ${ORIGENS_PROCESSO.join(' ou ')}.`, '$.origemProcesso');
    }
    if (!selecao || typeof selecao !== 'object' || !ehQuadroValido(selecao.startFrame) || !ehQuadroValido(selecao.endFrame) || selecao.startFrame >= selecao.endFrame) {
        return falha(CODIGOS_REGIAO.SELECAO_INVALIDA, 'selecao deve ter startFrame < endFrame inteiros >= 0.', '$.selecao');
    }
    if (!ehQuadroValido(fadeInFrames) || !ehQuadroValido(fadeOutFrames)) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'fadeInFrames e fadeOutFrames devem ser quadros inteiros >= 0.', '$.fadeInFrames');
    }
    if (!pedido.alvo || typeof pedido.alvo !== 'object') {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'Informe o alvo da troca regional.', '$.alvo');
    }
    if (!saida || typeof saida.hash !== 'string' || saida.hash === '' || !Number.isSafeInteger(saida.channels) || saida.channels < 1) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'A saída renderizada precisa de hash e canais.', '$.saida');
    }

    const leitura = lerExtensaoInstrumentos(projeto);
    if (leitura.estado === 'futura') return falha(CODIGOS_REGIAO.EXTENSAO_BLOQUEADA, 'A extensão de instrumentos é de versão futura: somente leitura.', 'extensions.instrumentos');
    if (leitura.estado === 'invalida') return falha(CODIGOS_REGIAO.EXTENSAO_BLOQUEADA, leitura.problemas[0].mensagem, leitura.problemas[0].caminho);
    if (leitura.estado === 'ausente') return falha(CODIGOS_REGIAO.PARTITURA_INEXISTENTE, `Partitura inexistente: "${pedido.scoreId}".`, '$.scoreId');
    const dados = leitura.dados;

    const partitura = dados.scores.find((p) => p.id === pedido.scoreId);
    if (!partitura) return falha(CODIGOS_REGIAO.PARTITURA_INEXISTENTE, `Partitura inexistente: "${pedido.scoreId}".`, '$.scoreId');
    if (plano.scoreId !== partitura.id || plano.scoreRevision !== partitura.revision) {
        return falha(CODIGOS_REGIAO.PLANO_DESATUALIZADO, `O plano é da revisão ${plano.scoreRevision} de "${plano.scoreId}", mas a partitura está na revisão ${partitura.revision}.`, '$.plano');
    }
    if (plano.sampleRate !== projeto.sampleRate) {
        return falha(CODIGOS_REGIAO.SAIDA_INCONSISTENTE, `O plano está em ${plano.sampleRate} Hz e o projeto em ${projeto.sampleRate} Hz.`, '$.plano.sampleRate');
    }
    if (saida.frames !== plano.lengthFrames) {
        return falha(CODIGOS_REGIAO.SAIDA_INCONSISTENTE, `A saída tem ${saida.frames} quadros; o plano prevê ${plano.lengthFrames}.`, '$.saida.frames');
    }
    const duracaoSintese = plano.lengthFrames - plano.latencyFrames;
    if (plano.voices.length === 0 || duracaoSintese <= 0) {
        return falha(CODIGOS_REGIAO.SEM_AUDIO, 'A partitura não produz áudio audível para trocar.', '$.plano');
    }

    // Validação de tomada obrigatória na origem automática; manual funciona sem tomada/modelo.
    if (origemProcesso === 'automatica') {
        if (typeof tomadaId !== 'string' || tomadaId.trim() === '') {
            return falha(CODIGOS_REGIAO.TOMADA_AUSENTE, 'A troca regional automática exige tomadaId válida.', '$.tomadaId');
        }
        const tomada = dados.takes.find((t) => t.id === tomadaId);
        if (!tomada) {
            return falha(CODIGOS_REGIAO.TOMADA_INEXISTENTE, `Tomada inexistente: "${tomadaId}".`, '$.tomadaId');
        }
        if (tomada.evaluation === 'rejeitada') {
            return falha(CODIGOS_REGIAO.TOMADA_REJEITADA, `A tomada "${tomadaId}" foi rejeitada e não pode ser aplicada.`, '$.tomadaId');
        }
    } else if (tomadaId !== undefined && tomadaId !== null) {
        if (typeof tomadaId !== 'string' || !dados.takes.some((t) => t.id === tomadaId)) {
            return falha(CODIGOS_REGIAO.TOMADA_INEXISTENTE, `Tomada inexistente: "${tomadaId}".`, '$.tomadaId');
        }
    }

    const alvo = resolverAlvoTroca(projeto, dados, pedido.alvo);
    if (!alvo.ok) return alvo;

    const ancoragem = pedido.ancoragemFrame ?? alvo.ancoragemPadrao;
    if (ancoragem === null || !ehQuadroValido(ancoragem)) {
        return falha(CODIGOS_REGIAO.ANCORAGEM_INVALIDA, 'A ancoragem deve ser um quadro inteiro >= 0.', '$.ancoragemFrame');
    }

    const margemAntesFrames = limites?.margemAntesFrames ?? fadeInFrames;
    const margemDepoisFrames = limites?.margemDepoisFrames ?? fadeOutFrames;
    if (!ehQuadroValido(margemAntesFrames) || !ehQuadroValido(margemDepoisFrames)) {
        return falha(CODIGOS_REGIAO.PARAMETRO_INVALIDO, 'margemAntesFrames e margemDepoisFrames devem ser quadros inteiros >= 0.', '$.limites');
    }

    const inicioEfetivo = limites?.inicioEfetivo ?? Math.max(0, selecao.startFrame - margemAntesFrames);
    const fimEfetivo = limites?.fimEfetivo ?? (selecao.endFrame + margemDepoisFrames);
    if (!ehQuadroValido(inicioEfetivo) || !ehQuadroValido(fimEfetivo) || inicioEfetivo >= fimEfetivo) {
        return falha(CODIGOS_REGIAO.SELECAO_INVALIDA, 'Intervalo efetivo inválido.', '$.limites');
    }

    const inicioRegiaoProjeto = ancoragem + selecao.startFrame;
    const fimRegiaoProjeto = ancoragem + selecao.endFrame;
    const inicioEfetivoProjeto = ancoragem + inicioEfetivo;
    const fimEfetivoProjeto = ancoragem + fimEfetivo;

    const usadosEstrutura = new Set([
        ...(projeto.sources ?? []).map((/** @type {any} */ f) => f.id),
        ...(projeto.tracks ?? []).map((/** @type {any} */ p) => p.id),
        ...(projeto.clips ?? []).map((/** @type {any} */ c) => c.id),
    ]);
    /** @type {{ gerarId?: (prefixo?: string) => string }} */
    const ger = opcoes.gerarId
        ? {
            gerarId: (prefixo = 'item') => {
                for (let i = 0; i < 1000; i++) {
                    const id = /** @type {(prefixo?: string) => string} */ (opcoes.gerarId)(prefixo);
                    if (!usadosEstrutura.has(id)) {
                        usadosEstrutura.add(id);
                        return id;
                    }
                }
                return `${prefixo}-${globalThis.crypto.randomUUID()}`;
            },
        }
        : opcoes;
    const reaproveitada = projeto.sources.find((/** @type {any} */ f) => f.hash === saida.hash);
    const fonte = reaproveitada ?? criarFonte({
        hash: saida.hash,
        name: saida.nome ?? `${pedido.instrumentoNome ?? 'instrumento'}-regiao.wav`,
        mimeType: saida.mimeType ?? 'audio/wav',
        originalSampleRate: plano.sampleRate,
        channels: saida.channels,
        originalFrames: saida.frames,
        sampleRate: projeto.sampleRate,
    }, ger);
    if (alvo.sourceId !== null && fonte.id === alvo.sourceId) {
        return falha(CODIGOS_REGIAO.SAIDA_INCONSISTENTE, 'A saída renderizada é idêntica à fonte do alvo.', '$.saida.hash');
    }

    // Divide os clipes do alvo que intersectam [inicioEfetivoProjeto, fimEfetivoProjeto) em até 2 clipes remanescentes.
    /** @type {any[]} */
    const clipesAfetados = [];
    /** @type {any[]} */
    const clipesAntes = [];
    /** @type {any[]} */
    const clipesDepois = [];

    for (const c of alvo.clipes) {
        const cFim = c.startFrame + c.durationFrames;
        if (cFim <= inicioEfetivoProjeto || c.startFrame >= fimEfetivoProjeto) continue;
        clipesAfetados.push(c);

        // Parte anterior à região efetiva: áudio seco original intacto.
        if (c.startFrame < inicioEfetivoProjeto) {
            const durAntes = inicioEfetivoProjeto - c.startFrame;
            const clipeAntes = criarClipe({
                trackId: c.trackId,
                sourceId: c.sourceId,
                startFrame: c.startFrame,
                sourceOffsetFrame: c.sourceOffsetFrame,
                durationFrames: durAntes,
                gain: c.gain,
                fadeIn: Math.min(c.fadeIn, durAntes),
                fadeOut: 0,
                ...(c.fadeInCurve !== undefined ? { fadeInCurve: c.fadeInCurve } : {}),
            }, ger);
            clipesAntes.push(clipeAntes);
        }

        // Parte posterior à região efetiva: áudio seco original intacto.
        if (cFim > fimEfetivoProjeto) {
            const durDepois = cFim - fimEfetivoProjeto;
            const deslocamentoFonte = fimEfetivoProjeto - c.startFrame;
            const clipeDepois = criarClipe({
                trackId: c.trackId,
                sourceId: c.sourceId,
                startFrame: fimEfetivoProjeto,
                sourceOffsetFrame: c.sourceOffsetFrame + deslocamentoFonte,
                durationFrames: durDepois,
                gain: c.gain,
                fadeIn: 0,
                fadeOut: Math.min(c.fadeOut, durDepois),
                ...(c.fadeOutCurve !== undefined ? { fadeOutCurve: c.fadeOutCurve } : {}),
            }, ger);
            clipesDepois.push(clipeDepois);
        }
    }

    const pista = criarPista({
        name: pedido.nomePista ?? `${pedido.instrumentoNome ?? 'Instrumento'} (região)`,
        parentGroupId: alvo.grupoStudioId,
    }, ger);

    const fadeInClipe = Math.min(fadeInFrames, duracaoSintese);
    const fadeOutClipe = Math.min(fadeOutFrames, Math.max(0, duracaoSintese - fadeInClipe));
    const clipeSintetizado = criarClipe({
        trackId: pista.id,
        sourceId: fonte.id,
        startFrame: inicioEfetivoProjeto,
        sourceOffsetFrame: plano.latencyFrames,
        durationFrames: duracaoSintese,
        fadeIn: fadeInClipe,
        fadeOut: fadeOutClipe,
    }, ger);

    /** @type {Record<string, any>[]} */
    const estrutura = [];
    if (clipesAfetados.length > 0) {
        estrutura.push({ tipo: TIPOS_COMANDO.REMOVER_ESTRUTURA, clipes: clipesAfetados.map((c) => c.id) });
    }
    estrutura.push({
        tipo: TIPOS_COMANDO.INSERIR_ESTRUTURA,
        ...(reaproveitada ? {} : { fontes: [fonte] }),
        pistas: [pista],
        clipes: [...clipesAntes, ...clipesDepois, clipeSintetizado],
    });

    const intermediario = aplicarComando(projeto, { tipo: TIPOS_COMANDO.LOTE, comandos: estrutura });
    if (!intermediario.ok) return { ok: false, erro: intermediario.erro };

    // Receita com parâmetros regionais explícitos (nunca usar chaves proibidas como `selecao`).
    const parametrosReceita = {
        ...(pedido.parametros ?? {}),
        regiao: {
            startFrame: selecao.startFrame,
            endFrame: selecao.endFrame,
            inicioEfetivo,
            fimEfetivo,
        },
        margemAntesFrames,
        margemDepoisFrames,
        fadeInFrames,
        fadeOutFrames,
        origemProcesso,
        tomadaId: tomadaId ?? null,
    };

    const campos = {
        instrument: {
            bankHash: plano.descriptorHash,
            ...(pedido.instrumentoNome ? { name: pedido.instrumentoNome } : {}),
        },
        parameters: parametrosReceita,
        sampleRate: plano.sampleRate,
        latencyFrames: plano.latencyFrames,
        tailFrames: plano.tailFrames,
    };
    const chave = (/** @type {any} */ r) => serializarCanonico({
        s: r.scoreId,
        v: r.scoreRevision,
        i: r.instrument,
        p: r.parameters,
        r: r.sampleRate,
        l: r.latencyFrames,
        t: r.tailFrames,
    });
    const alvoChave = chave({ scoreId: partitura.id, scoreRevision: partitura.revision, ...campos });
    const existente = dados.recipes.find((r) => chave(r) === alvoChave);

    let documento = intermediario.documento;
    /** @type {string} */
    let receitaId;
    if (existente) {
        receitaId = existente.id;
    } else {
        const c = criarReceita(documento, { scoreId: partitura.id, scoreRevision: partitura.revision, ...campos }, ger);
        if (!c.ok) return c;
        documento = c.documento;
        receitaId = c.recipeId;
    }
    const s = registrarSaidaReceita(documento, receitaId, saida.hash);
    if (!s.ok) return s;

    const comando = { tipo: TIPOS_COMANDO.LOTE, comandos: [...estrutura, s.direta] };
    const final = aplicarComando(projeto, comando);
    if (!final.ok) {
        return falha(CODIGOS_REGIAO.RESULTADO_INVALIDO, final.erro.mensagem, final.erro.caminho);
    }

    return {
        ok: /** @type {const} */ (true),
        comando,
        documento: final.documento,
        direta: final.direta,
        inversa: final.inversa,
        receitaId,
        receitaReaproveitada: existente !== undefined,
        fonteId: fonte.id,
        fonteReaproveitada: reaproveitada !== undefined,
        pistaId: pista.id,
        clipeId: clipeSintetizado.id,
        clipesRemovidos: clipesAfetados.map((c) => c.id),
        clipesRemanescentes: {
            antes: clipesAntes.map((c) => c.id),
            depois: clipesDepois.map((c) => c.id),
        },
        regiaoProjeto: {
            startFrame: inicioRegiaoProjeto,
            endFrame: fimRegiaoProjeto,
            inicioEfetivo: inicioEfetivoProjeto,
            fimEfetivo: fimEfetivoProjeto,
        },
        margemAntesFrames,
        margemDepoisFrames,
        fadeInFrames: fadeInClipe,
        fadeOutFrames: fadeOutClipe,
        origemProcesso,
        tomadaId: tomadaId ?? null,
        pistasAlvo: alvo.pistas.map((p) => p.id),
        ancoragemFrame: ancoragem,
    };
}

// ---------------------------------------------------------------------------
// IN15b — Validação de publicação regional (alinhamento, mídia e evidência)
// ---------------------------------------------------------------------------

/**
 * Converte a coleção de mídias disponíveis em um conjunto de hashes (ou `null` se omitida).
 * @param {Set<string> | string[] | Map<string, unknown> | undefined} midiasDisponiveis
 * @returns {Set<string> | null}
 */
function normalizarMidiasDisponiveis(midiasDisponiveis) {
    if (midiasDisponiveis === undefined || midiasDisponiveis === null) return null;
    if (midiasDisponiveis instanceof Set) return midiasDisponiveis;
    if (midiasDisponiveis instanceof Map) return new Set(midiasDisponiveis.keys());
    if (Array.isArray(midiasDisponiveis)) return new Set(midiasDisponiveis);
    return null;
}

/**
 * Valida pré-condições de publicação regional:
 * - bloqueia se o alinhamento medido exceder a tolerância (`ALINHAMENTO_INVALIDO`);
 * - bloqueia se alguma mídia necessária estiver ausente ou indisponível (`MIDIA_AUSENTE`);
 * - emite relatório explícito separando evidência `manual` vs `automatica`.
 * @param {{
 *   projeto: any,
 *   receitaId: string,
 *   alinhamentoMedidoQuadros: number,
 *   toleranciaQuadros?: number,
 *   midiasDisponiveis?: Set<string> | string[] | Map<string, unknown>,
 * }} entrada
 */
export function validarPublicacaoRegional(entrada) {
    if (!entrada || typeof entrada !== 'object') {
        return {
            ok: /** @type {const} */ (false),
            podePublicar: /** @type {const} */ (false),
            erro: { codigo: CODIGOS_REGIAO.PARAMETRO_INVALIDO, caminho: '$', mensagem: 'Informe os dados para validar a publicação regional.' },
            bloqueios: [{ codigo: CODIGOS_REGIAO.PARAMETRO_INVALIDO, caminho: '$', mensagem: 'Informe os dados para validar a publicação regional.' }],
            evidencia: null,
            midiasAusentes: /** @type {Array<{ hash: string, sourceId: string | null, motivo: string }>} */ ([]),
            alinhamento: { medidoQuadros: null, toleranciaQuadros: 1, aprovado: false },
        };
    }

    const {
        projeto,
        receitaId,
        alinhamentoMedidoQuadros,
        toleranciaQuadros = 1,
        midiasDisponiveis,
    } = entrada;

    const leitura = lerExtensaoInstrumentos(projeto);
    if (leitura.estado !== 'suportada') {
        const erro = {
            codigo: leitura.estado === 'ausente' ? CODIGOS_REGIAO.RECEITA_INEXISTENTE : CODIGOS_REGIAO.EXTENSAO_BLOQUEADA,
            caminho: 'extensions.instrumentos',
            mensagem: leitura.estado === 'ausente' ? `Receita inexistente: "${receitaId}".` : 'A extensão de instrumentos não está disponível para publicação.',
        };
        return {
            ok: /** @type {const} */ (false),
            podePublicar: /** @type {const} */ (false),
            erro,
            bloqueios: [erro],
            evidencia: null,
            midiasAusentes: /** @type {Array<{ hash: string, sourceId: string | null, motivo: string }>} */ ([]),
            alinhamento: { medidoQuadros: alinhamentoMedidoQuadros ?? null, toleranciaQuadros, aprovado: false },
        };
    }

    const dados = leitura.dados;
    const receita = dados.recipes.find((r) => r.id === receitaId);
    if (!receita) {
        const erro = { codigo: CODIGOS_REGIAO.RECEITA_INEXISTENTE, caminho: '$.receitaId', mensagem: `Receita inexistente: "${receitaId}".` };
        return {
            ok: /** @type {const} */ (false),
            podePublicar: /** @type {const} */ (false),
            erro,
            bloqueios: [erro],
            evidencia: null,
            midiasAusentes: /** @type {Array<{ hash: string, sourceId: string | null, motivo: string }>} */ ([]),
            alinhamento: { medidoQuadros: alinhamentoMedidoQuadros ?? null, toleranciaQuadros, aprovado: false },
        };
    }

    /** @type {ErroRegiao[]} */
    const bloqueios = [];

    // 1. Validação de alinhamento.
    const toleranciaValida = typeof toleranciaQuadros === 'number' && Number.isFinite(toleranciaQuadros) && toleranciaQuadros >= 0;
    const alinhamentoValido = typeof alinhamentoMedidoQuadros === 'number' && Number.isFinite(alinhamentoMedidoQuadros);
    const alinhamentoAprovado = toleranciaValida && alinhamentoValido && Math.abs(alinhamentoMedidoQuadros) <= toleranciaQuadros;
    if (!alinhamentoAprovado) {
        bloqueios.push({
            codigo: CODIGOS_REGIAO.ALINHAMENTO_INVALIDO,
            caminho: '$.alinhamentoMedidoQuadros',
            mensagem: alinhamentoValido
                ? `Erro de alinhamento medido (${alinhamentoMedidoQuadros} quadros) excede a tolerância de ${toleranciaQuadros} quadro(s).`
                : 'Alinhamento medido ausente ou inválido.',
            detalhes: { alinhamentoMedidoQuadros, toleranciaQuadros },
        });
    }

    // 2. Validação de disponibilidade de mídias (fontes usadas por clipes + saídas da receita).
    const disponiveis = normalizarMidiasDisponiveis(midiasDisponiveis);
    /** @type {Array<{ hash: string, sourceId: string | null, motivo: string }>} */
    const midiasAusentes = [];
    const registradasAusentes = new Set();

    const registrarAusente = (/** @type {string} */ hash, /** @type {string | null} */ sourceId, /** @type {string} */ motivo) => {
        const chave = `${hash}:${sourceId ?? ''}`;
        if (registradasAusentes.has(chave)) return;
        registradasAusentes.add(chave);
        midiasAusentes.push({ hash, sourceId, motivo });
    };

    const fontesPorId = new Map((projeto.sources ?? []).map((/** @type {any} */ f) => [f.id, f]));
    const fontesPorHash = new Map((projeto.sources ?? []).map((/** @type {any} */ f) => [f.hash, f]));

    // Fontes referenciadas pelos clipes do projeto.
    const fontesUsadasIds = new Set((projeto.clips ?? []).map((/** @type {any} */ c) => c.sourceId));
    for (const sourceId of fontesUsadasIds) {
        const fonte = fontesPorId.get(sourceId);
        if (!fonte) {
            registrarAusente('', sourceId, `Fonte "${sourceId}" inexistente no projeto.`);
            continue;
        }
        if (fonte.availability !== DISPONIBILIDADE_FONTE.DISPONIVEL) {
            registrarAusente(fonte.hash, fonte.id, `Fonte "${fonte.id}" marcada como "${fonte.availability}".`);
        } else if (disponiveis !== null && !disponiveis.has(fonte.hash)) {
            registrarAusente(fonte.hash, fonte.id, `Mídia "${fonte.hash}" da fonte "${fonte.id}" ausente no armazenamento.`);
        }
    }

    // Saídas da receita regional.
    if (!Array.isArray(receita.outputHashes) || receita.outputHashes.length === 0) {
        registrarAusente('', null, `Receita "${receita.id}" não possui mídia de saída registrada.`);
    } else {
        for (const hash of receita.outputHashes) {
            const fonte = fontesPorHash.get(hash);
            if (!fonte) {
                registrarAusente(hash, null, `Nenhuma fonte do projeto corresponde à saída "${hash}" da receita.`);
            } else if (fonte.availability !== DISPONIBILIDADE_FONTE.DISPONIVEL) {
                registrarAusente(hash, fonte.id, `Saída "${hash}" marcada como "${fonte.availability}".`);
            } else if (disponiveis !== null && !disponiveis.has(hash)) {
                registrarAusente(hash, fonte.id, `Mídia "${hash}" da receita ausente no armazenamento.`);
            }
        }
    }

    if (midiasAusentes.length > 0) {
        bloqueios.push({
            codigo: CODIGOS_REGIAO.MIDIA_AUSENTE,
            caminho: '$.midiasDisponiveis',
            mensagem: `Publicação bloqueada: ${midiasAusentes.length} mídia(s) ausente(s) ou indisponível(is).`,
            detalhes: { midiasAusentes },
        });
    }

    // 3. Separação explícita de evidência manual vs automática.
    const params = /** @type {Record<string, any>} */ (receita.parameters ?? {});
    const origemProcesso = params.origemProcesso === 'automatica' ? /** @type {const} */ ('automatica') : /** @type {const} */ ('manual');
    const tomadaId = typeof params.tomadaId === 'string' ? params.tomadaId : null;
    const tomada = tomadaId ? (dados.takes.find((t) => t.id === tomadaId) ?? null) : null;

    if (origemProcesso === 'automatica') {
        if (!tomada) {
            bloqueios.push({
                codigo: CODIGOS_REGIAO.TOMADA_INEXISTENTE,
                caminho: '$.tomadaId',
                mensagem: `A receita automática "${receita.id}" referencia a tomada inexistente "${tomadaId ?? ''}".`,
            });
        } else if (tomada.evaluation === 'rejeitada') {
            bloqueios.push({
                codigo: CODIGOS_REGIAO.TOMADA_REJEITADA,
                caminho: '$.tomadaId',
                mensagem: `A tomada "${tomada.id}" da receita automática foi rejeitada.`,
            });
        }
    }

    const baseEvidencia = {
        receitaId: receita.id,
        scoreId: receita.scoreId,
        scoreRevision: receita.scoreRevision,
        regiao: params.regiao ?? null,
        margemAntesFrames: params.margemAntesFrames ?? 0,
        margemDepoisFrames: params.margemDepoisFrames ?? 0,
        fadeInFrames: params.fadeInFrames ?? 0,
        fadeOutFrames: params.fadeOutFrames ?? 0,
        alinhamentoMedidoQuadros,
        toleranciaQuadros,
    };

    const evidencia = {
        tipo: origemProcesso,
        manual: origemProcesso === 'manual' ? baseEvidencia : null,
        automatica: origemProcesso === 'automatica'
            ? {
                ...baseEvidencia,
                tomadaId,
                tomadaAvaliacao: tomada?.evaluation ?? null,
                ferramenta: tomada?.tool ?? null,
                modelo: tomada?.model ?? null,
                pesosHash: tomada?.weightsHash ?? null,
            }
            : null,
    };

    const alinhamento = {
        medidoQuadros: alinhamentoMedidoQuadros,
        toleranciaQuadros,
        aprovado: alinhamentoAprovado,
    };

    if (bloqueios.length > 0) {
        return {
            ok: /** @type {const} */ (false),
            podePublicar: /** @type {const} */ (false),
            erro: bloqueios[0],
            bloqueios,
            evidencia,
            midiasAusentes,
            alinhamento,
        };
    }

    return {
        ok: /** @type {const} */ (true),
        podePublicar: /** @type {const} */ (true),
        bloqueios: /** @type {ErroRegiao[]} */ ([]),
        evidencia,
        midiasAusentes: /** @type {Array<{ hash: string, sourceId: string | null, motivo: string }>} */ ([]),
        alinhamento,
    };
}
