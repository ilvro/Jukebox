// @ts-check
// Revisão de separação (IN08a e IN08b): comparação sincronizada com resíduo, diagnóstico localizado
// de vazamento/perda de fundo, e planos reversíveis de reparo e avaliação de tomadas.
// Domínio puro: sem DOM, sem Web Audio e sem I/O. Nunca muta buffers originais nem sobrescreve
// tomadas inferidas ou partituras/notas corrigidas.

import { aplicarComando, TIPOS_COMANDO } from '../comandos.mjs';
import { clonarProjeto, criarClipe, criarFonte, criarPista } from '../projeto.mjs';
import { ehDuracaoQuadrosValida, ehQuadroValido } from '../tempo.mjs';
import {
    criarEnvelopeInstrumentos,
    lerExtensaoInstrumentos,
    validarDadosInstrumentos,
} from './documento.mjs';
import { medirAtraso } from './alinhamento.mjs';
import { novoId } from './revisoes.mjs';

/** @typedef {import('./documento.mjs').DadosInstrumentos} DadosInstrumentos */
/** @typedef {import('./documento.mjs').Tomada} Tomada */
/** @typedef {{ codigo: string, caminho: string, mensagem: string, problemas?: unknown[] }} ErroRevisaoSeparacao */

export const MODOS_FUNDO = Object.freeze(['soma-canais', 'subtracao-alinhada']);
export const TIPOS_OPERACAO_REPARO = Object.freeze(['atenuacao-parcial', 'reparo-regiao', 'importar-canal-melhor']);
export const AVALIACOES_DECISAO = Object.freeze(['aceita', 'rejeitada']);

export const AVISO_CANCELAMENTO_QUALIDADE = 'cancelamento de sinal não comprova qualidade de separação';

export const CODIGOS_REVISAO_SEPARACAO = Object.freeze({
    PARAMETRO_INVALIDO: 'PARAMETRO_INVALIDO',
    MODO_FUNDO_INVALIDO: 'MODO_FUNDO_INVALIDO',
    EXTENSAO_BLOQUEADA: 'EXTENSAO_BLOQUEADA',
    TOMADA_INEXISTENTE: 'TOMADA_INEXISTENTE',
    FONTE_INEXISTENTE: 'FONTE_INEXISTENTE',
    HASH_DIVERGENTE: 'HASH_DIVERGENTE',
    OPERACAO_INVALIDA: 'OPERACAO_INVALIDA',
    AVALIACAO_INVALIDA: 'AVALIACAO_INVALIDA',
    RESULTADO_INVALIDO: 'RESULTADO_INVALIDO',
});

/**
 * @typedef {{ tipo: 'atenuacao-parcial', ganhoDb: number, startFrame?: number, endFrame?: number }} OperacaoAtenuacaoParcial
 * @typedef {{ tipo: 'reparo-regiao', startFrame: number, endFrame: number, ganhoAlvo: number, fadeInFrames: number, fadeOutFrames: number }} OperacaoReparoRegiao
 * @typedef {{ tipo: 'importar-canal-melhor', sourceId: string, sourceHash: string }} OperacaoImportarCanalMelhor
 * @typedef {OperacaoAtenuacaoParcial | OperacaoReparoRegiao | OperacaoImportarCanalMelhor} OperacaoReparo
 */

/**
 * @typedef {Object} NivelMonitoracao
 * @property {number} rms
 * @property {number} rmsDbfs
 * @property {number} ganhoLinear
 * @property {number} ganhoDb
 */

/**
 * @typedef {Object} JanelaDiagnostico
 * @property {number} startFrame
 * @property {number} endFrame
 * @property {number} rmsRefAlvo
 * @property {number} rmsEstAlvo
 * @property {number} rmsRefFundo
 * @property {number} rmsEstFundo
 * @property {number} rmsErroAlvo
 * @property {number} correlacaoErroFundo
 * @property {number} vazamentoDb
 * @property {number} perdaFundoDb
 * @property {boolean} vazamento
 * @property {boolean} perdaDeFundo
 */

/** @param {string} codigo @param {string} mensagem @param {string} [caminho] @returns {{ ok: false, erro: ErroRevisaoSeparacao }} */
const falha = (codigo, mensagem, caminho = '$') => ({ ok: false, erro: { codigo, caminho, mensagem } });

/** @param {unknown} v @returns {v is string} */
const ehTexto = (v) => typeof v === 'string' && v.trim().length > 0;

/** @param {Float32Array} sinal @param {number} [inicio] @param {number} [fim] */
function calcularRms(sinal, inicio = 0, fim = sinal.length) {
    const n = fim - inicio;
    if (n <= 0) return 0;
    let soma = 0;
    for (let i = inicio; i < fim; i++) {
        const v = sinal[i];
        soma += v * v;
    }
    return Math.sqrt(soma / n);
}

/** @param {number} linear */
const linearParaDb = (linear) => (linear > 0 ? 20 * Math.log10(linear) : -Infinity);

/** @param {number} db */
const dbParaLinear = (db) => 10 ** (db / 20);

/**
 * Copia um buffer para um novo `Float32Array` de tamanho `comprimento` (preenche resto com zero).
 * @param {Float32Array} origem
 * @param {number} comprimento
 * @returns {Float32Array}
 */
function copiarBuffer(origem, comprimento) {
    const copia = new Float32Array(comprimento);
    copia.set(origem.subarray(0, Math.min(origem.length, comprimento)));
    return copia;
}

/**
 * Desloca o sinal `alvo` em `atrasoQuadros` (positivo = atraso do alvo em relação à mistura,
 * logo `saida[n] = alvo[n + atrasoQuadros]`) sem mutar a entrada.
 * @param {Float32Array} alvo
 * @param {number} atrasoQuadros
 * @param {number} comprimento
 * @returns {Float32Array}
 */
function deslocarSinal(alvo, atrasoQuadros, comprimento) {
    const saida = new Float32Array(comprimento);
    for (let n = 0; n < comprimento; n++) {
        const j = n + atrasoQuadros;
        if (j >= 0 && j < alvo.length) saida[n] = alvo[j];
    }
    return saida;
}

// ---------------------------------------------------------------------------
// IN08a — Comparação sincronizada, resíduo e diagnóstico por janela
// ---------------------------------------------------------------------------

/**
 * Mede atraso inteiro (quadros) e ganho escalar ótimo (`<mistura, alvoDeslocado> / <alvoDeslocado, alvoDeslocado>`)
 * antes de qualquer subtração. Não muta os buffers recebidos.
 * @param {Float32Array} mistura
 * @param {Float32Array} alvo
 * @param {{ janelaAtrasoQuadros?: number }} [opcoes]
 * @returns {{ ganho: number, atrasoQuadros: number, confianca: number | null, energiaAlvo: number }}
 */
export function estimarGanhoEAtraso(mistura, alvo, opcoes = {}) {
    if (!(mistura instanceof Float32Array) || !(alvo instanceof Float32Array)) {
        throw new TypeError('mistura e alvo devem ser Float32Array.');
    }
    const n = Math.min(mistura.length, alvo.length);
    const janela = opcoes.janelaAtrasoQuadros ?? Math.min(256, Math.max(0, Math.floor(n / 4)));
    if (!ehQuadroValido(janela)) {
        throw new RangeError(`janelaAtrasoQuadros inválida: ${janela}`);
    }
    const medicao = medirAtraso(mistura, alvo, { janelaMaxima: janela });
    const atrasoQuadros = medicao.atrasoFrames ?? 0;

    let produto = 0;
    let energiaAlvo = 0;
    for (let i = 0; i < mistura.length; i++) {
        const j = i + atrasoQuadros;
        if (j < 0 || j >= alvo.length) continue;
        const a = alvo[j];
        produto += mistura[i] * a;
        energiaAlvo += a * a;
    }
    const ganho = energiaAlvo > 0 ? produto / energiaAlvo : 0;
    return {
        ganho,
        atrasoQuadros,
        confianca: medicao.confianca,
        energiaAlvo,
    };
}

/**
 * Monta os sinais de comparação sincronizada (`original`, `alvo`, `fundo`, `soma`, `residuo`)
 * e ganhos de monitoração não destrutivos para o transporte privado comum.
 * Nunca muta os buffers de entrada.
 * @param {{
 *   original: Float32Array,
 *   alvo: Float32Array,
 *   demaisCanais?: Float32Array[],
 *   modoFundo?: 'soma-canais' | 'subtracao-alinhada',
 *   janelaAtrasoQuadros?: number,
 *   alvoRmsDbfs?: number,
 * }} pedido
 */
export function montarComparacaoSeparacao(pedido) {
    if (!pedido || typeof pedido !== 'object') {
        return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'Pedido de comparação inválido.');
    }
    const { original, alvo, demaisCanais = [], modoFundo = 'soma-canais', janelaAtrasoQuadros, alvoRmsDbfs } = pedido;
    if (!(original instanceof Float32Array) || original.length === 0) {
        return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'original deve ser um Float32Array não vazio.', '$.original');
    }
    if (!(alvo instanceof Float32Array) || alvo.length === 0) {
        return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'alvo deve ser um Float32Array não vazio.', '$.alvo');
    }
    if (!MODOS_FUNDO.includes(modoFundo)) {
        return falha(CODIGOS_REVISAO_SEPARACAO.MODO_FUNDO_INVALIDO, `modoFundo deve ser ${MODOS_FUNDO.join(' ou ')}.`, '$.modoFundo');
    }
    if (!Array.isArray(demaisCanais) || !demaisCanais.every((c) => c instanceof Float32Array)) {
        return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'demaisCanais deve ser uma lista de Float32Array.', '$.demaisCanais');
    }
    if (janelaAtrasoQuadros !== undefined && !ehQuadroValido(janelaAtrasoQuadros)) {
        return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'janelaAtrasoQuadros deve ser um inteiro seguro >= 0.', '$.janelaAtrasoQuadros');
    }
    if (alvoRmsDbfs !== undefined && (typeof alvoRmsDbfs !== 'number' || !Number.isFinite(alvoRmsDbfs))) {
        return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'alvoRmsDbfs deve ser um número finito.', '$.alvoRmsDbfs');
    }

    let comprimento = Math.max(original.length, alvo.length);
    if (modoFundo === 'soma-canais') {
        for (const canal of demaisCanais) comprimento = Math.max(comprimento, canal.length);
    }

    const originalCopia = copiarBuffer(original, comprimento);
    const alvoCopia = copiarBuffer(alvo, comprimento);
    const fundoAcc = new Float64Array(comprimento);

    /** @type {number | null} */
    let ganhoMedido = null;
    let atrasoQuadros = 0;
    /** @type {string | null} */
    let avisoQualidade = null;

    if (modoFundo === 'soma-canais') {
        for (const canal of demaisCanais) {
            for (let i = 0; i < canal.length; i++) fundoAcc[i] += canal[i];
        }
    } else {
        const est = estimarGanhoEAtraso(originalCopia, alvoCopia, { janelaAtrasoQuadros });
        ganhoMedido = est.ganho;
        atrasoQuadros = est.atrasoQuadros;
        avisoQualidade = AVISO_CANCELAMENTO_QUALIDADE;
        const alvoDeslocado = deslocarSinal(alvoCopia, atrasoQuadros, comprimento);
        for (let i = 0; i < comprimento; i++) {
            fundoAcc[i] = originalCopia[i] - ganhoMedido * alvoDeslocado[i];
        }
    }

    const fundo = Float32Array.from(fundoAcc);
    const somaAcc = new Float64Array(comprimento);
    const residuoAcc = new Float64Array(comprimento);
    for (let i = 0; i < comprimento; i++) {
        somaAcc[i] = alvoCopia[i] + fundo[i];
        residuoAcc[i] = originalCopia[i] - somaAcc[i];
    }
    const soma = Float32Array.from(somaAcc);
    const residuo = Float32Array.from(residuoAcc);

    const rmsOriginal = calcularRms(originalCopia);
    const rmsReferencia = alvoRmsDbfs !== undefined
        ? dbParaLinear(alvoRmsDbfs)
        : (rmsOriginal > 0 ? rmsOriginal : dbParaLinear(-18));

    /** @param {Float32Array} sinal @returns {NivelMonitoracao} */
    const nivel = (sinal) => {
        const rms = calcularRms(sinal);
        const ganhoLinear = rms > 0 && rmsReferencia > 0 ? rmsReferencia / rms : 1;
        return {
            rms,
            rmsDbfs: linearParaDb(rms),
            ganhoLinear,
            ganhoDb: linearParaDb(ganhoLinear),
        };
    };

    const normalizacaoMonitoracao = {
        alvoRmsReferencia: rmsReferencia,
        alvoRmsReferenciaDbfs: linearParaDb(rmsReferencia),
        original: nivel(originalCopia),
        alvo: nivel(alvoCopia),
        fundo: nivel(fundo),
        soma: nivel(soma),
    };

    const rmsResiduo = calcularRms(residuo);
    return {
        ok: /** @type {const} */ (true),
        modoFundo,
        original: originalCopia,
        alvo: alvoCopia,
        fundo,
        soma,
        residuo,
        ganhoMedido,
        atrasoQuadros,
        avisoQualidade,
        normalizacaoMonitoracao,
        metricas: {
            rmsOriginal,
            rmsAlvo: normalizacaoMonitoracao.alvo.rms,
            rmsFundo: normalizacaoMonitoracao.fundo.rms,
            rmsSoma: normalizacaoMonitoracao.soma.rms,
            rmsResiduo,
            residuoDbfs: linearParaDb(rmsResiduo),
        },
    };
}

/**
 * Localiza janelas `[startFrame, endFrame)` com vazamento (energia indesejada do fundo no alvo)
 * e perda de fundo (queda de energia no fundo estimado). Não muta os buffers de entrada.
 * @param {{
 *   referenciaAlvo: Float32Array,
 *   referenciaFundo: Float32Array,
 *   estimativaAlvo: Float32Array,
 *   estimativaFundo: Float32Array,
 *   tamanhoJanelaQuadros?: number,
 *   limiarVazamentoRatio?: number,
 *   limiarPerdaFundoDb?: number,
 * }} entrada
 */
export function diagnosticarDiferencasPorJanela(entrada) {
    if (!entrada || typeof entrada !== 'object') {
        return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'Entrada de diagnóstico inválida.');
    }
    const {
        referenciaAlvo,
        referenciaFundo,
        estimativaAlvo,
        estimativaFundo,
        tamanhoJanelaQuadros = 1024,
        limiarVazamentoRatio = 0.05,
        limiarPerdaFundoDb = 1.5,
    } = entrada;

    for (const [nome, buf] of /** @type {const} */ ([
        ['referenciaAlvo', referenciaAlvo],
        ['referenciaFundo', referenciaFundo],
        ['estimativaAlvo', estimativaAlvo],
        ['estimativaFundo', estimativaFundo],
    ])) {
        if (!(buf instanceof Float32Array) || buf.length === 0) {
            return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, `${nome} deve ser um Float32Array não vazio.`, `$.${nome}`);
        }
    }
    if (!ehDuracaoQuadrosValida(tamanhoJanelaQuadros)) {
        return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'tamanhoJanelaQuadros deve ser um inteiro seguro > 0.', '$.tamanhoJanelaQuadros');
    }

    const totalQuadros = Math.min(referenciaAlvo.length, referenciaFundo.length, estimativaAlvo.length, estimativaFundo.length);
    const pisoRms = 1e-4;
    /** @type {JanelaDiagnostico[]} */
    const janelas = [];

    for (let startFrame = 0; startFrame < totalQuadros; startFrame += tamanhoJanelaQuadros) {
        const endFrame = Math.min(startFrame + tamanhoJanelaQuadros, totalQuadros);
        const n = endFrame - startFrame;
        let sRefAlvo = 0;
        let sEstAlvo = 0;
        let sRefFundo = 0;
        let sEstFundo = 0;
        let sErroAlvo = 0;
        let dotErroFundo = 0;

        for (let i = startFrame; i < endFrame; i++) {
            const ra = referenciaAlvo[i];
            const ea = estimativaAlvo[i];
            const rf = referenciaFundo[i];
            const ef = estimativaFundo[i];
            const err = ea - ra;
            sRefAlvo += ra * ra;
            sEstAlvo += ea * ea;
            sRefFundo += rf * rf;
            sEstFundo += ef * ef;
            sErroAlvo += err * err;
            dotErroFundo += err * rf;
        }

        const rmsRefAlvo = Math.sqrt(sRefAlvo / n);
        const rmsEstAlvo = Math.sqrt(sEstAlvo / n);
        const rmsRefFundo = Math.sqrt(sRefFundo / n);
        const rmsEstFundo = Math.sqrt(sEstFundo / n);
        const rmsErroAlvo = Math.sqrt(sErroAlvo / n);
        const denomCorr = Math.sqrt(sErroAlvo * sRefFundo);
        const correlacaoErroFundo = denomCorr > 0 ? Math.abs(dotErroFundo) / denomCorr : 0;

        const vazamentoDb = rmsRefFundo > pisoRms && rmsErroAlvo > 0 ? 20 * Math.log10(rmsErroAlvo / rmsRefFundo) : -Infinity;
        const perdaFundoDb = rmsRefFundo > pisoRms
            ? (rmsEstFundo > 0 ? 20 * Math.log10(rmsRefFundo / rmsEstFundo) : Infinity)
            : 0;

        const vazamento = rmsRefFundo > pisoRms
            && rmsErroAlvo >= limiarVazamentoRatio * rmsRefFundo
            && (rmsEstAlvo > rmsRefAlvo * 1.02 || correlacaoErroFundo >= 0.2);

        const perdaDeFundo = rmsRefFundo > pisoRms && perdaFundoDb >= limiarPerdaFundoDb;

        janelas.push({
            startFrame,
            endFrame,
            rmsRefAlvo,
            rmsEstAlvo,
            rmsRefFundo,
            rmsEstFundo,
            rmsErroAlvo,
            correlacaoErroFundo,
            vazamentoDb,
            perdaFundoDb,
            vazamento,
            perdaDeFundo,
        });
    }

    return {
        ok: /** @type {const} */ (true),
        tamanhoJanelaQuadros,
        totalQuadros,
        janelas,
        vazamentos: janelas.filter((j) => j.vazamento),
        perdasDeFundo: janelas.filter((j) => j.perdaDeFundo),
    };
}

// ---------------------------------------------------------------------------
// IN08b — Aceitação, recusa e reparos reversíveis
// ---------------------------------------------------------------------------

/** @param {any} projeto */
function lerDadosEditaveis(projeto) {
    const leitura = lerExtensaoInstrumentos(projeto);
    if (leitura.estado === 'futura') {
        return falha(CODIGOS_REVISAO_SEPARACAO.EXTENSAO_BLOQUEADA, 'A extensão de instrumentos é de versão futura: somente leitura.', 'extensions.instrumentos');
    }
    if (leitura.estado === 'invalida') {
        return falha(CODIGOS_REVISAO_SEPARACAO.EXTENSAO_BLOQUEADA, leitura.problemas[0].mensagem, leitura.problemas[0].caminho);
    }
    if (leitura.estado === 'ausente') {
        return falha(CODIGOS_REVISAO_SEPARACAO.TOMADA_INEXISTENTE, 'O projeto não possui tomadas de instrumentos.', 'extensions.instrumentos');
    }
    return { ok: /** @type {const} */ (true), dados: leitura.dados };
}

/**
 * Valida a lista de operações de reparo declaradas.
 * @param {unknown} operacoes
 * @returns {{ ok: true, operacoes: OperacaoReparo[] } | { ok: false, erro: ErroRevisaoSeparacao }}
 */
function validarOperacoesReparo(operacoes) {
    if (!Array.isArray(operacoes) || operacoes.length === 0) {
        return falha(CODIGOS_REVISAO_SEPARACAO.OPERACAO_INVALIDA, 'Informe ao menos uma operação de reparo.', '$.operacoes');
    }
    /** @type {OperacaoReparo[]} */
    const normalizadas = [];
    for (let i = 0; i < operacoes.length; i++) {
        const op = operacoes[i];
        const caminho = `$.operacoes[${i}]`;
        if (!op || typeof op !== 'object' || !TIPOS_OPERACAO_REPARO.includes(op.tipo)) {
            return falha(CODIGOS_REVISAO_SEPARACAO.OPERACAO_INVALIDA, `Tipo de operação inválido; use ${TIPOS_OPERACAO_REPARO.join(', ')}.`, `${caminho}.tipo`);
        }
        if (op.tipo === 'atenuacao-parcial') {
            if (typeof op.ganhoDb !== 'number' || !Number.isFinite(op.ganhoDb) || op.ganhoDb > 0) {
                return falha(CODIGOS_REVISAO_SEPARACAO.OPERACAO_INVALIDA, 'ganhoDb da atenuação parcial deve ser um número finito <= 0.', `${caminho}.ganhoDb`);
            }
            const temInicio = op.startFrame !== undefined;
            const temFim = op.endFrame !== undefined;
            if (temInicio !== temFim) {
                return falha(CODIGOS_REVISAO_SEPARACAO.OPERACAO_INVALIDA, 'Informe startFrame e endFrame juntos na atenuação parcial.', caminho);
            }
            if (temInicio && (!ehQuadroValido(op.startFrame) || !ehQuadroValido(op.endFrame) || op.startFrame >= op.endFrame)) {
                return falha(CODIGOS_REVISAO_SEPARACAO.OPERACAO_INVALIDA, 'Intervalo [startFrame, endFrame) inválido na atenuação parcial.', caminho);
            }
            /** @type {OperacaoAtenuacaoParcial} */
            const copia = { tipo: 'atenuacao-parcial', ganhoDb: op.ganhoDb };
            if (temInicio) {
                copia.startFrame = op.startFrame;
                copia.endFrame = op.endFrame;
            }
            normalizadas.push(copia);
        } else if (op.tipo === 'reparo-regiao') {
            if (!ehQuadroValido(op.startFrame) || !ehQuadroValido(op.endFrame) || op.startFrame >= op.endFrame) {
                return falha(CODIGOS_REVISAO_SEPARACAO.OPERACAO_INVALIDA, 'Intervalo [startFrame, endFrame) inválido no reparo por região.', caminho);
            }
            if (typeof op.ganhoAlvo !== 'number' || !Number.isFinite(op.ganhoAlvo) || op.ganhoAlvo < 0) {
                return falha(CODIGOS_REVISAO_SEPARACAO.OPERACAO_INVALIDA, 'ganhoAlvo deve ser um número finito >= 0.', `${caminho}.ganhoAlvo`);
            }
            if (!ehQuadroValido(op.fadeInFrames) || !ehQuadroValido(op.fadeOutFrames)) {
                return falha(CODIGOS_REVISAO_SEPARACAO.OPERACAO_INVALIDA, 'fadeInFrames e fadeOutFrames devem ser inteiros seguros >= 0.', caminho);
            }
            if (op.fadeInFrames + op.fadeOutFrames > op.endFrame - op.startFrame) {
                return falha(CODIGOS_REVISAO_SEPARACAO.OPERACAO_INVALIDA, 'fadeInFrames + fadeOutFrames não pode exceder a duração da região.', caminho);
            }
            normalizadas.push({
                tipo: 'reparo-regiao',
                startFrame: op.startFrame,
                endFrame: op.endFrame,
                ganhoAlvo: op.ganhoAlvo,
                fadeInFrames: op.fadeInFrames,
                fadeOutFrames: op.fadeOutFrames,
            });
        } else if (op.tipo === 'importar-canal-melhor') {
            if (!ehTexto(op.sourceId) || !ehTexto(op.sourceHash)) {
                return falha(CODIGOS_REVISAO_SEPARACAO.OPERACAO_INVALIDA, 'importar-canal-melhor exige sourceId e sourceHash não vazios.', caminho);
            }
            normalizadas.push({
                tipo: 'importar-canal-melhor',
                sourceId: op.sourceId,
                sourceHash: op.sourceHash,
            });
        }
    }
    return { ok: true, operacoes: normalizadas };
}

/**
 * Planeja um reparo de separação como NOVA camada/pista e NOVA tomada de revisão (`origin: 'manual'`),
 * referenciando a tomada anterior em `parameters.reparoDeTomadaId` sem sobrescrever a tomada inferida bruta
 * nem tocar em partituras/notas corrigidas. Devolve lote reversível compatível com `aplicarComando`/ST06.
 * @param {any} projeto
 * @param {{
 *   tomadaId: string,
 *   operacoes: OperacaoReparo[],
 *   novaFonte?: { id?: string, hash: string, name?: string, nome?: string, mimeType?: string, originalSampleRate?: number, channels?: number, originalFrames?: number },
 *   nomeCamada?: string,
 *   gerarId?: (prefixo?: string) => string,
 * }} pedido
 * @param {{ gerarId?: (prefixo?: string) => string }} [opcoes]
 */
export function planejarReparoSeparacao(projeto, pedido, opcoes = {}) {
    if (!pedido || typeof pedido !== 'object') {
        return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'Pedido de reparo inválido.');
    }
    const { tomadaId, novaFonte, nomeCamada } = pedido;
    const gerarId = pedido.gerarId ?? opcoes.gerarId;
    const fab = gerarId ? { gerarId } : {};

    if (!ehTexto(tomadaId)) {
        return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'tomadaId deve ser uma string não vazia.', '$.tomadaId');
    }

    const lida = lerDadosEditaveis(projeto);
    if (!lida.ok) return lida;

    const tomadaBase = lida.dados.takes.find((t) => t.id === tomadaId);
    if (!tomadaBase) {
        return falha(CODIGOS_REVISAO_SEPARACAO.TOMADA_INEXISTENTE, `Tomada inexistente: "${tomadaId}".`, '$.tomadaId');
    }

    const opsValidadas = validarOperacoesReparo(pedido.operacoes);
    if (!opsValidadas.ok) return opsValidadas;
    const operacoes = opsValidadas.operacoes;

    /** @type {any[]} */
    const fontesNovas = [];
    /** @type {any} */
    let fonteAlvo = null;

    if (novaFonte !== undefined) {
        if (!novaFonte || typeof novaFonte !== 'object' || !ehTexto(novaFonte.hash)) {
            return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'novaFonte deve informar hash não vazio.', '$.novaFonte');
        }
        const existente = projeto.sources.find((/** @type {any} */ f) => f.hash === novaFonte.hash || (novaFonte.id !== undefined && f.id === novaFonte.id));
        if (existente) {
            if (existente.hash !== novaFonte.hash) {
                return falha(CODIGOS_REVISAO_SEPARACAO.HASH_DIVERGENTE, `Fonte "${existente.id}" já existe com outro hash.`, '$.novaFonte.hash');
            }
            fonteAlvo = existente;
        } else {
            const baseFonte = projeto.sources.find((/** @type {any} */ f) => f.id === tomadaBase.sourceId);
            fonteAlvo = criarFonte({
                id: novaFonte.id,
                hash: novaFonte.hash,
                name: novaFonte.name ?? novaFonte.nome ?? `${nomeCamada ?? 'reparo'}.wav`,
                mimeType: novaFonte.mimeType ?? baseFonte?.mimeType ?? 'audio/wav',
                originalSampleRate: novaFonte.originalSampleRate ?? baseFonte?.originalSampleRate ?? projeto.sampleRate,
                channels: novaFonte.channels ?? baseFonte?.channels ?? 2,
                originalFrames: novaFonte.originalFrames ?? baseFonte?.originalFrames ?? (tomadaBase.endFrame - tomadaBase.startFrame),
                sampleRate: projeto.sampleRate,
            }, fab);
            fontesNovas.push(fonteAlvo);
        }
    }

    const opImportar = /** @type {OperacaoImportarCanalMelhor | undefined} */ (
        operacoes.find((op) => op.tipo === 'importar-canal-melhor')
    );
    if (opImportar) {
        const candidata = (fonteAlvo && (fonteAlvo.id === opImportar.sourceId || fonteAlvo.hash === opImportar.sourceHash))
            ? fonteAlvo
            : projeto.sources.find((/** @type {any} */ f) => f.id === opImportar.sourceId);
        if (!candidata) {
            return falha(CODIGOS_REVISAO_SEPARACAO.FONTE_INEXISTENTE, `Fonte de canal melhor inexistente: "${opImportar.sourceId}".`, '$.operacoes');
        }
        if (candidata.hash !== opImportar.sourceHash) {
            return falha(CODIGOS_REVISAO_SEPARACAO.HASH_DIVERGENTE, `sourceHash de "${opImportar.sourceId}" não coincide com o manifesto do projeto.`, '$.operacoes');
        }
        fonteAlvo = candidata;
    }

    if (!fonteAlvo) {
        fonteAlvo = projeto.sources.find((/** @type {any} */ f) => f.id === tomadaBase.sourceId);
        if (!fonteAlvo) {
            return falha(CODIGOS_REVISAO_SEPARACAO.FONTE_INEXISTENTE, `Fonte da tomada base inexistente: "${tomadaBase.sourceId}".`, '$.tomadaId');
        }
    }

    // Posiciona a nova pista no mesmo grupo do Studio do stem base, se houver.
    const grupoAssociado = lida.dados.groups.find((g) => g.members.some((m) => m.sourceId === tomadaBase.sourceId));
    const parentGroupId = grupoAssociado?.studioGroupId ?? null;

    const pista = criarPista({
        name: ehTexto(nomeCamada) ? nomeCamada.trim() : `Reparo (${tomadaBase.id})`,
        parentGroupId,
    }, fab);

    // Deriva geometria, ganho e fades do clipe da nova camada a partir das operações.
    const opRegiao = /** @type {OperacaoReparoRegiao | undefined} */ (operacoes.find((op) => op.tipo === 'reparo-regiao'));
    const opAtenuacao = /** @type {OperacaoAtenuacaoParcial | undefined} */ (operacoes.find((op) => op.tipo === 'atenuacao-parcial'));

    let clipeStart = tomadaBase.startFrame;
    let clipeDuracao = tomadaBase.endFrame - tomadaBase.startFrame;
    let clipeGain = 1;
    let clipeFadeIn = 0;
    let clipeFadeOut = 0;

    if (opAtenuacao) {
        clipeGain *= dbParaLinear(opAtenuacao.ganhoDb);
        if (opAtenuacao.startFrame !== undefined && opAtenuacao.endFrame !== undefined) {
            clipeStart = opAtenuacao.startFrame;
            clipeDuracao = opAtenuacao.endFrame - opAtenuacao.startFrame;
        }
    }
    if (opRegiao) {
        clipeStart = opRegiao.startFrame;
        clipeDuracao = opRegiao.endFrame - opRegiao.startFrame;
        clipeGain *= opRegiao.ganhoAlvo;
        clipeFadeIn = opRegiao.fadeInFrames;
        clipeFadeOut = opRegiao.fadeOutFrames;
    }

    const maxFramesFonte = fonteAlvo.projectFrames;
    const durationFrames = Math.max(1, Math.min(clipeDuracao, maxFramesFonte));
    const fadeIn = Math.min(clipeFadeIn, durationFrames);
    const fadeOut = Math.min(clipeFadeOut, Math.max(0, durationFrames - fadeIn));

    const clipe = criarClipe({
        trackId: pista.id,
        sourceId: fonteAlvo.id,
        startFrame: clipeStart,
        sourceOffsetFrame: 0,
        durationFrames,
        gain: clipeGain,
        fadeIn,
        fadeOut,
    }, fab);

    const estrutura = [{
        tipo: TIPOS_COMANDO.INSERIR_ESTRUTURA,
        ...(fontesNovas.length > 0 ? { fontes: fontesNovas } : {}),
        pistas: [pista],
        clipes: [clipe],
    }];

    const intermediarioRes = aplicarComando(projeto, { tipo: TIPOS_COMANDO.LOTE, comandos: estrutura });
    if (!intermediarioRes.ok) return { ok: /** @type {const} */ (false), erro: intermediarioRes.erro };
    const intermediario = intermediarioRes.documento;

    const dados = clonarProjeto(lida.dados);
    const usados = new Set([...dados.takes, ...dados.scores, ...dados.recipes].map((x) => x.id));
    const reparoId = novoId(fab, 'tomada', usados);

    /** @type {Tomada} */
    const tomadaReparo = {
        id: reparoId,
        sourceId: fonteAlvo.id,
        sourceHash: fonteAlvo.hash,
        startFrame: tomadaBase.startFrame,
        endFrame: tomadaBase.endFrame,
        sampleRate: tomadaBase.sampleRate,
        protocolVersion: tomadaBase.protocolVersion,
        tool: 'reparo-manual',
        parameters: {
            reparoDeTomadaId: tomadaBase.id,
            pistaId: pista.id,
            clipeId: clipe.id,
            operacoes: structuredClone(operacoes),
        },
        outputHashes: [fonteAlvo.hash],
        origin: 'manual',
        evaluation: 'pendente',
    };
    dados.takes.push(tomadaReparo);

    const problemas = validarDadosInstrumentos(dados, {
        fontes: intermediario.sources.map((/** @type {any} */ f) => ({ id: f.id, hash: f.hash })),
        sampleRate: intermediario.sampleRate,
        gruposStudio: intermediario.groups.map((/** @type {any} */ g) => g.id),
    });
    if (problemas.length > 0) {
        return {
            ok: /** @type {const} */ (false),
            erro: {
                codigo: CODIGOS_REVISAO_SEPARACAO.RESULTADO_INVALIDO,
                caminho: problemas[0].caminho,
                mensagem: problemas[0].mensagem,
                problemas,
            },
        };
    }

    const comando = {
        tipo: TIPOS_COMANDO.LOTE,
        comandos: [
            ...estrutura,
            { tipo: TIPOS_COMANDO.EXTENSAO_INSTRUMENTOS, envelope: criarEnvelopeInstrumentos(dados) },
        ],
    };
    const final = aplicarComando(projeto, comando);
    if (!final.ok) return { ok: /** @type {const} */ (false), erro: final.erro };

    return {
        ok: /** @type {const} */ (true),
        comando,
        documento: final.documento,
        direta: final.direta,
        inversa: final.inversa,
        tomadaReparo,
        pista,
        clipe,
    };
}

/**
 * Planeja aprovação (`'aceita'`) ou recusa (`'rejeitada'`) de uma tomada específica no projeto.
 * O escopo é estritamente local ao projeto (`escopoGlobal: false`): nunca instala alvos como
 * aprovados globalmente nem altera capacidades globais, fontes ou partituras/notas.
 * Devolve comandos `direta` e `inversa` para restauração exata via histórico ST06.
 * @param {any} projeto
 * @param {{ tomadaId: string, avaliacao: 'aceita' | 'rejeitada', motivo?: string }} pedido
 */
export function planejarAvaliacaoTomada(projeto, pedido) {
    if (!pedido || typeof pedido !== 'object') {
        return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'Pedido de avaliação inválido.');
    }
    const { tomadaId, avaliacao, motivo } = pedido;
    if (!ehTexto(tomadaId)) {
        return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'tomadaId deve ser uma string não vazia.', '$.tomadaId');
    }
    if (!AVALIACOES_DECISAO.includes(avaliacao)) {
        return falha(CODIGOS_REVISAO_SEPARACAO.AVALIACAO_INVALIDA, `avaliacao deve ser ${AVALIACOES_DECISAO.join(' ou ')}.`, '$.avaliacao');
    }
    if (motivo !== undefined && typeof motivo !== 'string') {
        return falha(CODIGOS_REVISAO_SEPARACAO.PARAMETRO_INVALIDO, 'motivo deve ser uma string.', '$.motivo');
    }

    const lida = lerDadosEditaveis(projeto);
    if (!lida.ok) return lida;

    const dados = clonarProjeto(lida.dados);
    const tomada = dados.takes.find((t) => t.id === tomadaId);
    if (!tomada) {
        return falha(CODIGOS_REVISAO_SEPARACAO.TOMADA_INEXISTENTE, `Tomada inexistente: "${tomadaId}".`, '$.tomadaId');
    }

    tomada.evaluation = avaliacao;
    tomada.parameters = {
        ...tomada.parameters,
        avaliacaoEscopo: 'projeto',
        escopoGlobal: false,
        ...(motivo !== undefined ? { motivoAvaliacao: motivo } : {}),
    };

    const problemas = validarDadosInstrumentos(dados, {
        fontes: projeto.sources.map((/** @type {any} */ f) => ({ id: f.id, hash: f.hash })),
        sampleRate: projeto.sampleRate,
        gruposStudio: projeto.groups.map((/** @type {any} */ g) => g.id),
    });
    if (problemas.length > 0) {
        return {
            ok: /** @type {const} */ (false),
            erro: {
                codigo: CODIGOS_REVISAO_SEPARACAO.RESULTADO_INVALIDO,
                caminho: problemas[0].caminho,
                mensagem: problemas[0].mensagem,
                problemas,
            },
        };
    }

    const comando = {
        tipo: TIPOS_COMANDO.EXTENSAO_INSTRUMENTOS,
        envelope: criarEnvelopeInstrumentos(dados),
    };
    const final = aplicarComando(projeto, comando);
    if (!final.ok) return { ok: /** @type {const} */ (false), erro: final.erro };

    return {
        ok: /** @type {const} */ (true),
        comando,
        documento: final.documento,
        direta: final.direta,
        inversa: final.inversa,
        tomada: structuredClone(tomada),
        escopoGlobal: /** @type {const} */ (false),
        alteraCapacidadesGlobais: /** @type {const} */ (false),
    };
}
