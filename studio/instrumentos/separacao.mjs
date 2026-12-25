// @ts-check
// Planejamento de amostras, montagem com compensação de latência, estimativa de custo/orçamento ST03
// e ampliação em janelas sobrepostas para separação de instrumentos (IN07a e IN07b).
// Domínio puro: não importa DOM, Web Audio, armazenamento nem os monolitos player.js/upload-song.js.

import {
    ehDuracaoQuadrosValida,
    ehInteiroSeguro,
    ehIntervaloValido,
    ehQuadroValido,
    ehTaxaAmostragemValida,
    somarQuadrosSeguros,
} from '../tempo.mjs';
import {
    estimarBytesPcm,
    LIMITE_BYTES_ARQUIVO_DECODE,
    LIMITE_BYTES_TRABALHO_PCM,
} from '../recursos.mjs';
import { TOLERANCIA_DERIVA_PADRAO } from './alinhamento.mjs';

export const DURACAO_AMOSTRA_MIN_SEG = 10;
export const DURACAO_AMOSTRA_MAX_SEG = 30;

export const POLITICAS_JANELA_SEPARACAO = Object.freeze([
    'hann-overlap-add',
    'crossfade-linear',
]);

/** @typedef {'hann-overlap-add' | 'crossfade-linear'} PoliticaJanelaSeparacao */

export const CODIGOS_SEPARACAO = Object.freeze({
    PARAMETRO_INVALIDO: /** @type {const} */ ('PARAMETRO_INVALIDO'),
    SELECAO_FORA_DA_FAIXA: /** @type {const} */ ('SELECAO_FORA_DA_FAIXA'),
    SELECAO_FORA_DA_FONTE: /** @type {const} */ ('SELECAO_FORA_DA_FONTE'),
    CONVERSAO_CANAIS_NAO_DECLARADA: /** @type {const} */ ('CONVERSAO_CANAIS_NAO_DECLARADA'),
    CANAL_INCOMPATIVEL: /** @type {const} */ ('CANAL_INCOMPATIVEL'),
    COMPENSACAO_INVALIDA: /** @type {const} */ ('COMPENSACAO_INVALIDA'),
    BUFFER_INSUFICIENTE: /** @type {const} */ ('BUFFER_INSUFICIENTE'),
    ERRO_ALINHAMENTO_EXCEDIDO: /** @type {const} */ ('ERRO_ALINHAMENTO_EXCEDIDO'),
    ORCAMENTO_EXCEDIDO: /** @type {const} */ ('ORCAMENTO_EXCEDIDO'),
    AMPLIACAO_SEM_REVISAO: /** @type {const} */ ('AMPLIACAO_SEM_REVISAO'),
    JANELAS_INVALIDAS: /** @type {const} */ ('JANELAS_INVALIDAS'),
    POLITICA_JANELA_INVALIDA: /** @type {const} */ ('POLITICA_JANELA_INVALIDA'),
});

/** @typedef {typeof CODIGOS_SEPARACAO[keyof typeof CODIGOS_SEPARACAO]} CodigoSeparacao */

/**
 * @typedef {{
 *   codigo: CodigoSeparacao,
 *   mensagem: string,
 *   detalhes?: Record<string, unknown>,
 * }} ErroSeparacao
 */

/**
 * @typedef {{
 *   startFrame: number,
 *   endFrame: number,
 *   durationFrames: number,
 * }} IntervaloSeparacao
 */

/**
 * @typedef {{
 *   id?: string,
 *   windowFrames?: number,
 *   overlapFrames?: number,
 *   contextBeforeFrames?: number,
 *   contextAfterFrames?: number,
 *   maxLatencyFrames?: number,
 *   numStems?: number,
 *   fatorTempoCpu?: number,
 *   fatorTempoGpu?: number,
 * }} EspecificacaoModeloSeparacao
 */

/**
 * @typedef {{
 *   origemIntervalo: IntervaloSeparacao,
 *   janelaComContexto: IntervaloSeparacao,
 *   projetoIntervalo: IntervaloSeparacao,
 *   contextBeforeFrames: number,
 *   contextAfterFrames: number,
 *   contextoAntesSolicitado: number,
 *   contextoDepoisSolicitado: number,
 *   coladaNoInicio: boolean,
 *   coladaNoFim: boolean,
 *   fonteMenorQueMinimo: boolean,
 *   duracaoFonteFrames: number,
 *   origemProjetoFrame: number,
 *   sampleRate: number,
 *   channels: number,
 *   modelo: {
 *     id: string | null,
 *     windowFrames: number,
 *     overlapFrames: number,
 *     maxLatencyFrames: number | null,
 *   },
 *   avisos: string[],
 * }} PlanoAmostraSeparacao
 */

/**
 * @typedef {{
 *   indice: number,
 *   startFrame: number,
 *   endFrame: number,
 *   durationFrames: number,
 *   overlapAntesFrames: number,
 *   overlapDepoisFrames: number,
 * }} JanelaAmpliacao
 */

/**
 * @typedef {{
 *   ok: true,
 *   cabeNoOrcamento: boolean,
 *   codigoBloqueio: CodigoSeparacao | null,
 *   dispositivo: 'cpu' | 'gpu',
 *   duracaoFrames: number,
 *   duracaoSeg: number,
 *   tempoEstimadoSeg: number,
 *   tempoEstimadoMs: number,
 *   fatorTempoUsado: number,
 *   estimativaAproximada: true,
 *   bytesPcmEntrada: number,
 *   bytesPcmSaidaTotal: number,
 *   bytesPcmTrabalhoTotal: number,
 *   bytesArquivo: number | null,
 *   limiteBytesTrabalho: number,
 *   limiteBytesArquivo: number,
 *   trechoSugeridoFrames: number | null,
 *   trechoSugeridoSeg: number | null,
 *   avisos: string[],
 * }} EstimativaCustoSeparacao
 */

/**
 * @typedef {{
 *   duracaoFonteFrames: number,
 *   sampleRate: number,
 *   channels: number,
 *   politicaJanela: PoliticaJanelaSeparacao,
 *   windowFrames: number,
 *   overlapFrames: number,
 *   hopFrames: number,
 *   janelas: JanelaAmpliacao[],
 *   estimativa: EstimativaCustoSeparacao,
 * }} PlanoAmpliacaoCompleta
 */

const FATOR_TEMPO_CPU_PADRAO = 4.0;
const FATOR_TEMPO_GPU_PADRAO = 0.35;
const NUM_STEMS_SAIDA_PADRAO = 2;
const SEGUNDOS_JANELA_PADRAO = 10;

/**
 * @param {CodigoSeparacao} codigo
 * @param {string} mensagem
 * @param {Record<string, unknown>} [detalhes]
 * @returns {{ ok: false, erro: ErroSeparacao }}
 */
function falha(codigo, mensagem, detalhes) {
    /** @type {ErroSeparacao} */
    const erro = { codigo, mensagem };
    if (detalhes !== undefined) erro.detalhes = detalhes;
    return { ok: false, erro };
}

/**
 * @param {unknown} canais
 * @returns {canais is number}
 */
function ehContagemCanaisValida(canais) {
    return ehInteiroSeguro(canais) && canais >= 1 && canais <= 32;
}

/**
 * @param {unknown} politica
 * @returns {politica is PoliticaJanelaSeparacao}
 */
function ehPoliticaJanelaValida(politica) {
    return typeof politica === 'string' && POLITICAS_JANELA_SEPARACAO.includes(/** @type {PoliticaJanelaSeparacao} */ (politica));
}

/**
 * Resolve janela, overlap e margens desejadas a partir dos parâmetros do modelo.
 * @param {EspecificacaoModeloSeparacao | undefined} modelo
 * @param {number} sampleRate
 */
function resolverParametrosModelo(modelo, sampleRate) {
    const windowFrames = ehDuracaoQuadrosValida(modelo?.windowFrames)
        ? modelo.windowFrames
        : Math.round(SEGUNDOS_JANELA_PADRAO * sampleRate);

    let overlapFrames;
    if (ehQuadroValido(modelo?.overlapFrames)) {
        overlapFrames = modelo.overlapFrames;
    } else {
        overlapFrames = Math.floor(windowFrames / 4);
    }

    const margemBase = overlapFrames > 0 ? overlapFrames : Math.max(1, Math.floor(windowFrames / 4));
    const contextoAntesSolicitado = ehQuadroValido(modelo?.contextBeforeFrames)
        ? modelo.contextBeforeFrames
        : margemBase;
    const contextoDepoisSolicitado = ehQuadroValido(modelo?.contextAfterFrames)
        ? modelo.contextAfterFrames
        : margemBase;

    const maxLatencyFrames = ehQuadroValido(modelo?.maxLatencyFrames) ? modelo.maxLatencyFrames : null;

    return {
        id: typeof modelo?.id === 'string' && modelo.id.trim().length > 0 ? modelo.id.trim() : null,
        windowFrames,
        overlapFrames,
        contextoAntesSolicitado,
        contextoDepoisSolicitado,
        maxLatencyFrames,
    };
}

// ---------------------------------------------------------------------------
// IN07a — Planejar trecho e contexto, montar saída e validar alinhamento
// ---------------------------------------------------------------------------

/**
 * Planeja uma amostra de separação validando a faixa 10–30 s (ou aceitando a fonte inteira
 * quando ela tem menos de 10 s, com aviso explícito), calculando margens de contexto clampeadas
 * nos limites da fonte e declarando coordenadas explícitas na origem e no projeto.
 *
 * @param {{
 *   selecao: { startFrame: number, endFrame: number },
 *   duracaoFonteFrames: number,
 *   sampleRate: number,
 *   channels?: number,
 *   origemProjetoFrame?: number,
 *   modelo?: EspecificacaoModeloSeparacao,
 * }} entrada
 * @returns {{ ok: true, plano: PlanoAmostraSeparacao } | { ok: false, erro: ErroSeparacao }}
 */
export function planejarAmostraSeparacao(entrada) {
    if (!entrada || typeof entrada !== 'object') {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, 'Entrada de planejamento inválida.');
    }

    const {
        selecao,
        duracaoFonteFrames,
        sampleRate,
        channels = 2,
        origemProjetoFrame = 0,
        modelo,
    } = entrada;

    if (!ehTaxaAmostragemValida(sampleRate)) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, `Taxa de amostragem inválida: ${String(sampleRate)}.`);
    }
    if (!ehDuracaoQuadrosValida(duracaoFonteFrames)) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, `Duração da fonte inválida: ${String(duracaoFonteFrames)}.`);
    }
    if (!ehContagemCanaisValida(channels)) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, `Número de canais inválido: ${String(channels)}.`);
    }
    if (!ehQuadroValido(origemProjetoFrame)) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, `origemProjetoFrame inválido: ${String(origemProjetoFrame)}.`);
    }
    if (!selecao || typeof selecao !== 'object' || !ehIntervaloValido(selecao.startFrame, selecao.endFrame)) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, 'Seleção deve conter startFrame >= 0 e endFrame > startFrame.');
    }

    const { startFrame, endFrame } = selecao;
    if (endFrame > duracaoFonteFrames) {
        return falha(
            CODIGOS_SEPARACAO.SELECAO_FORA_DA_FONTE,
            `Seleção [${startFrame}, ${endFrame}) excede a duração da fonte (${duracaoFonteFrames} quadros).`,
            { startFrame, endFrame, duracaoFonteFrames },
        );
    }

    const duracaoSelecaoFrames = endFrame - startFrame;
    const minFrames = Math.round(DURACAO_AMOSTRA_MIN_SEG * sampleRate);
    const maxFrames = Math.round(DURACAO_AMOSTRA_MAX_SEG * sampleRate);
    /** @type {string[]} */
    const avisos = [];
    let fonteMenorQueMinimo = false;

    if (duracaoSelecaoFrames > maxFrames) {
        return falha(
            CODIGOS_SEPARACAO.SELECAO_FORA_DA_FAIXA,
            `Amostra de ${(duracaoSelecaoFrames / sampleRate).toFixed(2)} s excede o máximo permitido de ${DURACAO_AMOSTRA_MAX_SEG} s.`,
            { duracaoSelecaoFrames, minFrames, maxFrames, sampleRate },
        );
    }

    if (duracaoSelecaoFrames < minFrames) {
        if (duracaoFonteFrames < minFrames && startFrame === 0 && endFrame === duracaoFonteFrames) {
            fonteMenorQueMinimo = true;
            avisos.push(
                `A fonte completa tem ${(duracaoFonteFrames / sampleRate).toFixed(2)} s (menor que ${DURACAO_AMOSTRA_MIN_SEG} s); amostra aceita cobrindo a fonte inteira.`,
            );
        } else {
            return falha(
                CODIGOS_SEPARACAO.SELECAO_FORA_DA_FAIXA,
                `Amostra de ${(duracaoSelecaoFrames / sampleRate).toFixed(2)} s é menor que o mínimo recomendado de ${DURACAO_AMOSTRA_MIN_SEG} s.`,
                { duracaoSelecaoFrames, minFrames, maxFrames, duracaoFonteFrames, sampleRate },
            );
        }
    }

    const projInicio = somarQuadrosSeguros(origemProjetoFrame, startFrame);
    const projFim = somarQuadrosSeguros(origemProjetoFrame, endFrame);
    if (projInicio === null || projFim === null) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, 'Coordenadas no projeto excedem inteiro seguro.');
    }

    const paramsModelo = resolverParametrosModelo(modelo, sampleRate);
    if (paramsModelo.overlapFrames >= paramsModelo.windowFrames) {
        return falha(
            CODIGOS_SEPARACAO.PARAMETRO_INVALIDO,
            `overlapFrames (${paramsModelo.overlapFrames}) deve ser menor que windowFrames (${paramsModelo.windowFrames}).`,
        );
    }

    const janelaInicio = Math.max(0, startFrame - paramsModelo.contextoAntesSolicitado);
    const janelaFim = Math.min(duracaoFonteFrames, endFrame + paramsModelo.contextoDepoisSolicitado);
    const contextBeforeFrames = startFrame - janelaInicio;
    const contextAfterFrames = janelaFim - endFrame;

    const coladaNoInicio = startFrame === 0;
    const coladaNoFim = endFrame === duracaoFonteFrames;

    if (contextBeforeFrames < paramsModelo.contextoAntesSolicitado) {
        avisos.push(
            `Contexto anterior reduzido de ${paramsModelo.contextoAntesSolicitado} para ${contextBeforeFrames} quadros no limite inicial da fonte.`,
        );
    }
    if (contextAfterFrames < paramsModelo.contextoDepoisSolicitado) {
        avisos.push(
            `Contexto posterior reduzido de ${paramsModelo.contextoDepoisSolicitado} para ${contextAfterFrames} quadros no limite final da fonte.`,
        );
    }

    return {
        ok: true,
        plano: {
            origemIntervalo: {
                startFrame,
                endFrame,
                durationFrames: duracaoSelecaoFrames,
            },
            janelaComContexto: {
                startFrame: janelaInicio,
                endFrame: janelaFim,
                durationFrames: janelaFim - janelaInicio,
            },
            projetoIntervalo: {
                startFrame: projInicio,
                endFrame: projFim,
                durationFrames: duracaoSelecaoFrames,
            },
            contextBeforeFrames,
            contextAfterFrames,
            contextoAntesSolicitado: paramsModelo.contextoAntesSolicitado,
            contextoDepoisSolicitado: paramsModelo.contextoDepoisSolicitado,
            coladaNoInicio,
            coladaNoFim,
            fonteMenorQueMinimo,
            duracaoFonteFrames,
            origemProjetoFrame,
            sampleRate,
            channels,
            modelo: {
                id: paramsModelo.id,
                windowFrames: paramsModelo.windowFrames,
                overlapFrames: paramsModelo.overlapFrames,
                maxLatencyFrames: paramsModelo.maxLatencyFrames,
            },
            avisos,
        },
    };
}

/**
 * Monta a saída final da separação: rejeita conversão estéreo→mono não declarada, remove
 * margens de contexto antes/depois e compensa `latencyFrames` validado, devolvendo canais
 * exatamente no comprimento, taxa e coordenadas do intervalo final.
 *
 * @param {{
 *   canaisBrutos: Float32Array[],
 *   plano: PlanoAmostraSeparacao,
 *   latencyFrames?: number,
 *   channelsDeclarados?: number,
 *   conversaoMonoDeclarada?: boolean,
 * }} entrada
 * @returns {{
 *   ok: true,
 *   canais: Float32Array[],
 *   sampleRate: number,
 *   channels: number,
 *   durationFrames: number,
 *   conversaoMonoAplicada: boolean,
 *   latencyFramesCompensada: number,
 *   quadrosPreenchidosSilencio: number,
 *   origemIntervalo: IntervaloSeparacao,
 *   projetoIntervalo: IntervaloSeparacao,
 * } | { ok: false, erro: ErroSeparacao }}
 */
export function montarSaidaSeparacao(entrada) {
    if (!entrada || typeof entrada !== 'object' || !entrada.plano) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, 'Entrada de montagem inválida.');
    }

    const {
        canaisBrutos,
        plano,
        latencyFrames = 0,
        channelsDeclarados,
        conversaoMonoDeclarada = false,
    } = entrada;

    if (!Array.isArray(canaisBrutos) || canaisBrutos.length === 0) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, 'canaisBrutos deve ser uma lista não vazia de Float32Array.');
    }

    const canaisEsperados = channelsDeclarados ?? plano.channels;
    if (!ehContagemCanaisValida(canaisEsperados)) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, `channelsDeclarados inválido: ${String(canaisEsperados)}.`);
    }

    const canaisRecebidos = canaisBrutos.length;
    const ehReducaoEstereoMono = canaisEsperados > 1 && canaisRecebidos === 1;
    if (ehReducaoEstereoMono && !conversaoMonoDeclarada) {
        return falha(
            CODIGOS_SEPARACAO.CONVERSAO_CANAIS_NAO_DECLARADA,
            `Conversão de ${canaisEsperados} canais para mono (1 canal) não foi declarada.`,
            { canaisEsperados, canaisRecebidos },
        );
    }
    if (canaisRecebidos !== canaisEsperados && !ehReducaoEstereoMono) {
        return falha(
            CODIGOS_SEPARACAO.CANAL_INCOMPATIVEL,
            `Número de canais incompatível: esperado ${canaisEsperados}, recebido ${canaisRecebidos}.`,
            { canaisEsperados, canaisRecebidos },
        );
    }

    if (!ehInteiroSeguro(latencyFrames)) {
        return falha(CODIGOS_SEPARACAO.COMPENSACAO_INVALIDA, `latencyFrames deve ser um inteiro seguro: ${String(latencyFrames)}.`);
    }
    if (plano.modelo.maxLatencyFrames !== null && Math.abs(latencyFrames) > plano.modelo.maxLatencyFrames) {
        return falha(
            CODIGOS_SEPARACAO.COMPENSACAO_INVALIDA,
            `latencyFrames (${latencyFrames}) excede o limite declarado do modelo (±${plano.modelo.maxLatencyFrames}).`,
            { latencyFrames, maxLatencyFrames: plano.modelo.maxLatencyFrames },
        );
    }

    const comprimentoBruto = canaisBrutos[0] instanceof Float32Array ? canaisBrutos[0].length : -1;
    for (let c = 0; c < canaisBrutos.length; c++) {
        if (!(canaisBrutos[c] instanceof Float32Array)) {
            return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, `Canal ${c} não é um Float32Array.`);
        }
        if (canaisBrutos[c].length !== comprimentoBruto) {
            return falha(
                CODIGOS_SEPARACAO.BUFFER_INSUFICIENTE,
                `Canal ${c} tem comprimento divergente (${canaisBrutos[c].length} != ${comprimentoBruto}).`,
            );
        }
    }

    const duracaoEsperadaComContexto = plano.janelaComContexto.durationFrames;
    const duracaoFinal = plano.origemIntervalo.durationFrames;

    if (comprimentoBruto < duracaoEsperadaComContexto) {
        return falha(
            CODIGOS_SEPARACAO.BUFFER_INSUFICIENTE,
            `Buffer bruto (${comprimentoBruto} quadros) menor que a janela planejada com contexto (${duracaoEsperadaComContexto} quadros).`,
            { comprimentoBruto, duracaoEsperadaComContexto },
        );
    }

    if (Math.abs(latencyFrames) >= duracaoFinal) {
        return falha(
            CODIGOS_SEPARACAO.COMPENSACAO_INVALIDA,
            `latencyFrames (${latencyFrames}) igual ou maior que a duração final (${duracaoFinal} quadros).`,
            { latencyFrames, duracaoFinal },
        );
    }

    // Atraso positivo significa que a saída chega depois da entrada (`bruto[n + latencyFrames] = sinal[n]`).
    const inicioLeitura = plano.contextBeforeFrames + latencyFrames;
    let quadrosPreenchidosSilencio = 0;

    /** @type {Float32Array[]} */
    const canais = [];
    for (let c = 0; c < canaisRecebidos; c++) {
        const origem = canaisBrutos[c];
        const destino = new Float32Array(duracaoFinal);
        let silencioNesteCanal = 0;

        for (let i = 0; i < duracaoFinal; i++) {
            const idx = inicioLeitura + i;
            if (idx >= 0 && idx < comprimentoBruto) {
                destino[i] = origem[idx];
            } else {
                destino[i] = 0;
                silencioNesteCanal += 1;
            }
        }
        if (c === 0) quadrosPreenchidosSilencio = silencioNesteCanal;
        canais.push(destino);
    }

    return {
        ok: true,
        canais,
        sampleRate: plano.sampleRate,
        channels: canaisRecebidos,
        durationFrames: duracaoFinal,
        conversaoMonoAplicada: ehReducaoEstereoMono,
        latencyFramesCompensada: latencyFrames,
        quadrosPreenchidosSilencio,
        origemIntervalo: { ...plano.origemIntervalo },
        projetoIntervalo: { ...plano.projetoIntervalo },
    };
}

/**
 * Valida se o erro residual de alinhamento após compensação está dentro da tolerância (padrão: 1 quadro).
 * Erro > tolerância (ou medição ausente) impede a aceitação do grupo.
 *
 * @param {{
 *   erroQuadrosAposCompensacao: number | null | undefined,
 *   toleranciaQuadros?: number,
 * }} entrada
 * @returns {{
 *   ok: true,
 *   aceito: true,
 *   erroQuadros: number,
 *   toleranciaQuadros: number,
 * } | {
 *   ok: false,
 *   aceito: false,
 *   erroQuadros: number | null,
 *   toleranciaQuadros: number,
 *   erro: ErroSeparacao,
 * }}
 */
export function validarAlinhamentoGrupoSeparacao(entrada) {
    const toleranciaQuadros = entrada?.toleranciaQuadros ?? TOLERANCIA_DERIVA_PADRAO;
    if (typeof toleranciaQuadros !== 'number' || !Number.isFinite(toleranciaQuadros) || toleranciaQuadros < 0) {
        return {
            ok: false,
            aceito: false,
            erroQuadros: null,
            toleranciaQuadros: TOLERANCIA_DERIVA_PADRAO,
            erro: {
                codigo: CODIGOS_SEPARACAO.PARAMETRO_INVALIDO,
                mensagem: `toleranciaQuadros inválida: ${String(toleranciaQuadros)}.`,
            },
        };
    }

    const erroMedido = entrada?.erroQuadrosAposCompensacao;
    if (typeof erroMedido !== 'number' || !Number.isFinite(erroMedido)) {
        return {
            ok: false,
            aceito: false,
            erroQuadros: null,
            toleranciaQuadros,
            erro: {
                codigo: CODIGOS_SEPARACAO.ERRO_ALINHAMENTO_EXCEDIDO,
                mensagem: 'Alinhamento não medido após compensação; grupo não pode ser aceito sem verificação.',
                detalhes: { erroQuadros: null, toleranciaQuadros },
            },
        };
    }

    if (Math.abs(erroMedido) > toleranciaQuadros) {
        return {
            ok: false,
            aceito: false,
            erroQuadros: erroMedido,
            toleranciaQuadros,
            erro: {
                codigo: CODIGOS_SEPARACAO.ERRO_ALINHAMENTO_EXCEDIDO,
                mensagem: `Erro de alinhamento após compensação (${erroMedido} quadros) excede a tolerância de ±${toleranciaQuadros} quadro(s).`,
                detalhes: { erroQuadros: erroMedido, toleranciaQuadros },
            },
        };
    }

    return {
        ok: true,
        aceito: true,
        erroQuadros: erroMedido,
        toleranciaQuadros,
    };
}

// ---------------------------------------------------------------------------
// IN07b — Estimativa, orçamento ST03, ampliação e combinação de janelas
// ---------------------------------------------------------------------------

/**
 * Estima tempo (CPU vs GPU) e memória PCM via `estimarBytesPcm`, conferindo o orçamento ST03
 * (`LIMITE_BYTES_TRABALHO_PCM` e `LIMITE_BYTES_ARQUIVO_DECODE`) e sugerindo trecho menor quando exceder.
 *
 * @param {{
 *   duracaoFrames: number,
 *   sampleRate: number,
 *   channels?: number,
 *   hardware?: { cpu?: boolean, gpu?: boolean },
 *   modelo?: EspecificacaoModeloSeparacao,
 *   bytesArquivo?: number,
 *   numStemsSaida?: number,
 *   limiteBytesTrabalho?: number,
 *   limiteBytesArquivo?: number,
 * }} entrada
 * @returns {EstimativaCustoSeparacao | { ok: false, erro: ErroSeparacao }}
 */
export function estimarCustoSeparacao(entrada) {
    if (!entrada || typeof entrada !== 'object') {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, 'Entrada de estimativa inválida.');
    }

    const {
        duracaoFrames,
        sampleRate,
        channels = 2,
        hardware = { cpu: true, gpu: false },
        modelo,
        bytesArquivo,
        limiteBytesTrabalho = LIMITE_BYTES_TRABALHO_PCM,
        limiteBytesArquivo = LIMITE_BYTES_ARQUIVO_DECODE,
    } = entrada;

    if (!ehDuracaoQuadrosValida(duracaoFrames)) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, `duracaoFrames inválido: ${String(duracaoFrames)}.`);
    }
    if (!ehTaxaAmostragemValida(sampleRate)) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, `sampleRate inválido: ${String(sampleRate)}.`);
    }
    if (!ehContagemCanaisValida(channels)) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, `channels inválido: ${String(channels)}.`);
    }
    if (typeof limiteBytesTrabalho !== 'number' || !Number.isFinite(limiteBytesTrabalho) || limiteBytesTrabalho <= 0) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, 'limiteBytesTrabalho inválido.');
    }
    if (typeof limiteBytesArquivo !== 'number' || !Number.isFinite(limiteBytesArquivo) || limiteBytesArquivo <= 0) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, 'limiteBytesArquivo inválido.');
    }

    const bytesPcmEntrada = estimarBytesPcm(duracaoFrames, channels);
    if (bytesPcmEntrada === null) {
        return falha(CODIGOS_SEPARACAO.ORCAMENTO_EXCEDIDO, 'Estimativa PCM excede limites inteiros seguros.');
    }

    const numStems = ehDuracaoQuadrosValida(entrada.numStemsSaida)
        ? entrada.numStemsSaida
        : (ehDuracaoQuadrosValida(modelo?.numStems) ? modelo.numStems : NUM_STEMS_SAIDA_PADRAO);

    // Orçamento de trabalho: entrada + stems de saída + 1 buffer temporário de cópia/montagem.
    const fatorTrabalho = 1 + numStems + 1;
    const bytesPcmSaidaTotal = bytesPcmEntrada * numStems;
    const bytesPcmTrabalhoTotal = bytesPcmEntrada * fatorTrabalho;

    const usaGpu = Boolean(hardware?.gpu);
    const dispositivo = usaGpu ? 'gpu' : 'cpu';
    const fatorTempoCpu = typeof modelo?.fatorTempoCpu === 'number' && Number.isFinite(modelo.fatorTempoCpu) && modelo.fatorTempoCpu > 0
        ? modelo.fatorTempoCpu
        : FATOR_TEMPO_CPU_PADRAO;
    const fatorTempoGpu = typeof modelo?.fatorTempoGpu === 'number' && Number.isFinite(modelo.fatorTempoGpu) && modelo.fatorTempoGpu > 0
        ? modelo.fatorTempoGpu
        : FATOR_TEMPO_GPU_PADRAO;

    const fatorTempoUsado = usaGpu ? fatorTempoGpu : fatorTempoCpu;
    const duracaoSeg = duracaoFrames / sampleRate;
    const tempoEstimadoSeg = duracaoSeg * fatorTempoUsado;
    const tempoEstimadoMs = Math.round(tempoEstimadoSeg * 1000);

    const bytesArquivoValido = typeof bytesArquivo === 'number' && Number.isFinite(bytesArquivo) && bytesArquivo >= 0
        ? Math.floor(bytesArquivo)
        : null;

    const excedeTrabalho = !Number.isSafeInteger(bytesPcmTrabalhoTotal) || bytesPcmTrabalhoTotal > limiteBytesTrabalho;
    const excedeArquivo = bytesArquivoValido !== null && bytesArquivoValido > limiteBytesArquivo;
    const cabeNoOrcamento = !excedeTrabalho && !excedeArquivo;

    /** @type {string[]} */
    const avisos = [];
    /** @type {number | null} */
    let trechoSugeridoFrames = null;

    if (!cabeNoOrcamento) {
        const bytesPorQuadroTrabalho = channels * 4 * fatorTrabalho;
        let maxQuadros = Math.floor(limiteBytesTrabalho / bytesPorQuadroTrabalho);

        if (excedeArquivo && bytesArquivoValido !== null && bytesArquivoValido > 0) {
            const proporcaoArquivo = limiteBytesArquivo / bytesArquivoValido;
            const maxPorArquivo = Math.floor(duracaoFrames * proporcaoArquivo);
            maxQuadros = Math.min(maxQuadros, maxPorArquivo);
            avisos.push(
                `Arquivo (${bytesArquivoValido} bytes) excede o limite de decode do Studio (${limiteBytesArquivo} bytes).`,
            );
        }

        if (excedeTrabalho) {
            avisos.push(
                `Memória de trabalho PCM estimada (${bytesPcmTrabalhoTotal} bytes) excede o teto ST03 (${limiteBytesTrabalho} bytes).`,
            );
        }

        const tetoSugestao = Math.max(1, Math.min(duracaoFrames - 1, maxQuadros));
        trechoSugeridoFrames = Math.max(1, tetoSugestao);
    }

    return {
        ok: true,
        cabeNoOrcamento,
        codigoBloqueio: cabeNoOrcamento ? null : CODIGOS_SEPARACAO.ORCAMENTO_EXCEDIDO,
        dispositivo,
        duracaoFrames,
        duracaoSeg,
        tempoEstimadoSeg,
        tempoEstimadoMs,
        fatorTempoUsado,
        estimativaAproximada: true,
        bytesPcmEntrada,
        bytesPcmSaidaTotal,
        bytesPcmTrabalhoTotal,
        bytesArquivo: bytesArquivoValido,
        limiteBytesTrabalho,
        limiteBytesArquivo,
        trechoSugeridoFrames,
        trechoSugeridoSeg: trechoSugeridoFrames !== null ? trechoSugeridoFrames / sampleRate : null,
        avisos,
    };
}

/**
 * Planeja a ampliação para o arquivo completo em janelas sobrepostas.
 * Bloqueia antes de qualquer processamento se a amostra não foi revisada ou se não há autorização explícita,
 * e aplica o orçamento ST03 antes de aceitar o plano.
 *
 * @param {{
 *   duracaoFonteFrames: number,
 *   sampleRate: number,
 *   channels?: number,
 *   modelo?: EspecificacaoModeloSeparacao,
 *   amostraRevisada: boolean,
 *   autorizacaoAmpliar: boolean,
 *   hardware?: { cpu?: boolean, gpu?: boolean },
 *   politicaJanela?: PoliticaJanelaSeparacao,
 *   bytesArquivo?: number,
 *   numStemsSaida?: number,
 *   limiteBytesTrabalho?: number,
 *   limiteBytesArquivo?: number,
 * }} entrada
 * @returns {{ ok: true, plano: PlanoAmpliacaoCompleta } | { ok: false, erro: ErroSeparacao, estimativa?: EstimativaCustoSeparacao }}
 */
export function planejarAmpliacaoCompleta(entrada) {
    if (!entrada || typeof entrada !== 'object') {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, 'Entrada de ampliação inválida.');
    }

    if (!entrada.amostraRevisada || !entrada.autorizacaoAmpliar) {
        return falha(
            CODIGOS_SEPARACAO.AMPLIACAO_SEM_REVISAO,
            'A ampliação para o arquivo completo só pode ocorrer após escuta/revisão da amostra e autorização explícita.',
            {
                amostraRevisada: Boolean(entrada.amostraRevisada),
                autorizacaoAmpliar: Boolean(entrada.autorizacaoAmpliar),
            },
        );
    }

    const {
        duracaoFonteFrames,
        sampleRate,
        channels = 2,
        modelo,
        hardware,
        politicaJanela = 'hann-overlap-add',
        bytesArquivo,
        numStemsSaida,
        limiteBytesTrabalho,
        limiteBytesArquivo,
    } = entrada;

    if (!ehPoliticaJanelaValida(politicaJanela)) {
        return falha(
            CODIGOS_SEPARACAO.POLITICA_JANELA_INVALIDA,
            `Política de janela inválida: ${String(politicaJanela)}. Use uma de: ${POLITICAS_JANELA_SEPARACAO.join(', ')}.`,
        );
    }

    const estimativa = estimarCustoSeparacao({
        duracaoFrames: duracaoFonteFrames,
        sampleRate,
        channels,
        hardware,
        modelo,
        bytesArquivo,
        numStemsSaida,
        limiteBytesTrabalho,
        limiteBytesArquivo,
    });

    if (!estimativa.ok) {
        return estimativa;
    }

    if (!estimativa.cabeNoOrcamento) {
        return {
            ok: false,
            erro: {
                codigo: CODIGOS_SEPARACAO.ORCAMENTO_EXCEDIDO,
                mensagem: 'Arquivo completo excede o orçamento ST03 do Studio; prepare ou separe um trecho menor.',
                detalhes: {
                    bytesPcmTrabalhoTotal: estimativa.bytesPcmTrabalhoTotal,
                    limiteBytesTrabalho: estimativa.limiteBytesTrabalho,
                    bytesArquivo: estimativa.bytesArquivo,
                    limiteBytesArquivo: estimativa.limiteBytesArquivo,
                    trechoSugeridoFrames: estimativa.trechoSugeridoFrames,
                },
            },
            estimativa,
        };
    }

    const paramsModelo = resolverParametrosModelo(modelo, sampleRate);
    const windowFrames = Math.min(duracaoFonteFrames, paramsModelo.windowFrames);
    let overlapFrames = duracaoFonteFrames <= windowFrames
        ? 0
        : Math.min(paramsModelo.overlapFrames, Math.floor(windowFrames / 2));

    if (duracaoFonteFrames > windowFrames && overlapFrames <= 0) {
        overlapFrames = Math.max(1, Math.floor(windowFrames / 4));
    }

    const hopFrames = windowFrames - overlapFrames;
    if (hopFrames <= 0) {
        return falha(
            CODIGOS_SEPARACAO.PARAMETRO_INVALIDO,
            `hopFrames inválido (${hopFrames}) para windowFrames=${windowFrames} e overlapFrames=${overlapFrames}.`,
        );
    }

    /** @type {JanelaAmpliacao[]} */
    const janelas = [];
    let cursor = 0;
    let indice = 0;

    while (cursor < duracaoFonteFrames) {
        const endFrame = Math.min(duracaoFonteFrames, cursor + windowFrames);
        const startFrame = cursor;
        janelas.push({
            indice,
            startFrame,
            endFrame,
            durationFrames: endFrame - startFrame,
            overlapAntesFrames: 0,
            overlapDepoisFrames: 0,
        });
        if (endFrame >= duracaoFonteFrames) break;
        cursor += hopFrames;
        indice += 1;
    }

    for (let i = 0; i < janelas.length; i++) {
        if (i > 0) {
            janelas[i].overlapAntesFrames = Math.max(0, janelas[i - 1].endFrame - janelas[i].startFrame);
        }
        if (i < janelas.length - 1) {
            janelas[i].overlapDepoisFrames = Math.max(0, janelas[i].endFrame - janelas[i + 1].startFrame);
        }
    }

    return {
        ok: true,
        plano: {
            duracaoFonteFrames,
            sampleRate,
            channels,
            politicaJanela,
            windowFrames,
            overlapFrames,
            hopFrames,
            janelas,
            estimativa,
        },
    };
}

/**
 * Peso de fade-in suave em `[0, 1]` para emenda sem degrau/clique.
 * @param {number} indice
 * @param {number} comprimento
 * @param {PoliticaJanelaSeparacao} politica
 * @returns {number}
 */
function pesoFadeIn(indice, comprimento, politica) {
    if (comprimento <= 0) return 1;
    const t = (indice + 0.5) / comprimento;
    if (politica === 'crossfade-linear') {
        return t;
    }
    // hann-overlap-add (cosseno elevado): wIn(t) + wOut(t) === 1 com derivada nula nas bordas.
    return 0.5 * (1 - Math.cos(Math.PI * t));
}

/**
 * Remonta janelas sobrepostas em um buffer contínuo de `duracaoFinalFrames` quadros,
 * preservando continuidade (sem degrau nem clique) em notas que cruzam as emendas.
 *
 * @param {ReadonlyArray<{ startFrame: number, endFrame: number, canais: Float32Array[] }>} janelas
 * @param {{
 *   duracaoFinalFrames: number,
 *   channels: number,
 *   overlapFrames: number,
 *   politicaJanela?: PoliticaJanelaSeparacao,
 * }} opcoes
 * @returns {{
 *   ok: true,
 *   canais: Float32Array[],
 *   duracaoFinalFrames: number,
 *   channels: number,
 *   politicaJanela: PoliticaJanelaSeparacao,
 * } | { ok: false, erro: ErroSeparacao }}
 */
export function combinarJanelasSobrepostas(janelas, opcoes) {
    if (!Array.isArray(janelas) || janelas.length === 0) {
        return falha(CODIGOS_SEPARACAO.JANELAS_INVALIDAS, 'É necessário ao menos uma janela para combinar.');
    }
    if (!opcoes || typeof opcoes !== 'object') {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, 'Opções de combinação inválidas.');
    }

    const {
        duracaoFinalFrames,
        channels,
        overlapFrames,
        politicaJanela = 'hann-overlap-add',
    } = opcoes;

    if (!ehDuracaoQuadrosValida(duracaoFinalFrames)) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, `duracaoFinalFrames inválido: ${String(duracaoFinalFrames)}.`);
    }
    if (!ehContagemCanaisValida(channels)) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, `channels inválido: ${String(channels)}.`);
    }
    if (!ehQuadroValido(overlapFrames)) {
        return falha(CODIGOS_SEPARACAO.PARAMETRO_INVALIDO, `overlapFrames inválido: ${String(overlapFrames)}.`);
    }
    if (!ehPoliticaJanelaValida(politicaJanela)) {
        return falha(CODIGOS_SEPARACAO.POLITICA_JANELA_INVALIDA, `Política de janela inválida: ${String(politicaJanela)}.`);
    }

    const ordenadas = [...janelas].sort((a, b) => a.startFrame - b.startFrame);

    let coberturaAtual = 0;
    for (let i = 0; i < ordenadas.length; i++) {
        const j = ordenadas[i];
        if (!j || !ehIntervaloValido(j.startFrame, j.endFrame) || j.endFrame > duracaoFinalFrames) {
            return falha(
                CODIGOS_SEPARACAO.JANELAS_INVALIDAS,
                `Janela[${i}] possui intervalo inválido [${j?.startFrame}, ${j?.endFrame}) para duração ${duracaoFinalFrames}.`,
            );
        }
        if (j.startFrame > coberturaAtual) {
            return falha(
                CODIGOS_SEPARACAO.JANELAS_INVALIDAS,
                `Lacuna entre quadros ${coberturaAtual} e ${j.startFrame} nas janelas fornecidas.`,
            );
        }
        if (!Array.isArray(j.canais) || j.canais.length !== channels) {
            return falha(
                CODIGOS_SEPARACAO.CANAL_INCOMPATIVEL,
                `Janela[${i}] deveria ter ${channels} canais, mas possui ${Array.isArray(j.canais) ? j.canais.length : 0}.`,
            );
        }
        const esperadoLen = j.endFrame - j.startFrame;
        for (let c = 0; c < channels; c++) {
            if (!(j.canais[c] instanceof Float32Array) || j.canais[c].length !== esperadoLen) {
                return falha(
                    CODIGOS_SEPARACAO.BUFFER_INSUFICIENTE,
                    `Janela[${i}] canal ${c} não possui comprimento esperado (${esperadoLen}).`,
                );
            }
        }
        coberturaAtual = Math.max(coberturaAtual, j.endFrame);
    }

    if (coberturaAtual < duracaoFinalFrames) {
        return falha(
            CODIGOS_SEPARACAO.JANELAS_INVALIDAS,
            `Janelas cobrem apenas ${coberturaAtual} de ${duracaoFinalFrames} quadros.`,
        );
    }

    const acumuladores = Array.from({ length: channels }, () => new Float64Array(duracaoFinalFrames));
    const pesosTotais = new Float64Array(duracaoFinalFrames);

    for (let i = 0; i < ordenadas.length; i++) {
        const j = ordenadas[i];
        const len = j.endFrame - j.startFrame;
        const ovAntes = i > 0 ? Math.min(overlapFrames, Math.max(0, ordenadas[i - 1].endFrame - j.startFrame)) : 0;
        const ovDepois = i < ordenadas.length - 1 ? Math.min(overlapFrames, Math.max(0, j.endFrame - ordenadas[i + 1].startFrame)) : 0;

        for (let local = 0; local < len; local++) {
            let peso = 1;
            if (ovAntes > 0 && local < ovAntes) {
                peso *= pesoFadeIn(local, ovAntes, politicaJanela);
            }
            if (ovDepois > 0 && local >= len - ovDepois) {
                const posFim = local - (len - ovDepois);
                peso *= 1 - pesoFadeIn(posFim, ovDepois, politicaJanela);
            }

            const posGlobal = j.startFrame + local;
            pesosTotais[posGlobal] += peso;
            for (let c = 0; c < channels; c++) {
                acumuladores[c][posGlobal] += j.canais[c][local] * peso;
            }
        }
    }

    const canais = acumuladores.map((acc) => {
        const out = new Float32Array(duracaoFinalFrames);
        for (let n = 0; n < duracaoFinalFrames; n++) {
            const p = pesosTotais[n];
            out[n] = p > 0 ? acc[n] / p : 0;
        }
        return out;
    });

    return {
        ok: true,
        canais,
        duracaoFinalFrames,
        channels,
        politicaJanela,
    };
}
