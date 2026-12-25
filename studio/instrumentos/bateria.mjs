// @ts-check
// Domínio puro para bateria (IN16a e IN16b): detecção de ataques preservando microtempo e dinâmica,
// revisão explícita de peças/duplicatas/batidas fracas sem descarte silencioso, conversão para partitura GM
// (canal 9), comparação de kit em contexto e planejamento reversível de substituição ou reforço por peça.
// Sem DOM, Web Audio ou I/O.

import { aplicarComando, TIPOS_COMANDO } from '../comandos.mjs';
import { criarClipe, criarFonte, criarPista } from '../projeto.mjs';
import { ehInteiroSeguro, ehQuadroValido, ehTaxaAmostragemValida } from '../tempo.mjs';
import { lerExtensaoInstrumentos } from './documento.mjs';
import { serializarCanonico } from './derivados.mjs';
import { criarReceita, registrarSaidaReceita } from './revisoes.mjs';
import { resolverAlvoTroca } from './troca.mjs';

export const PECAS_KIT = Object.freeze([
    'bumbo',
    'caixa',
    'chimbal',
    'prato-ataque',
    'prato-conducao',
    'tom',
    'indefinida',
]);

export const MAPA_GM_BATERIA = Object.freeze({
    bumbo: 36,
    caixa: 38,
    chimbal: 42,
    'prato-ataque': 49,
    'prato-conducao': 51,
    tom: 45,
});

export const MODOS_KIT = Object.freeze(['substituicao', 'reforco']);

export const CODIGOS_BATERIA = Object.freeze({
    PARAMETRO_INVALIDO: 'PARAMETRO_INVALIDO',
    PECA_INVALIDA: 'PECA_INVALIDA',
    MODO_KIT_INVALIDO: 'MODO_KIT_INVALIDO',
    SEM_ACOMPANHAMENTO_LIMPO: 'SEM_ACOMPANHAMENTO_LIMPO',
    ACAO_INVALIDA: 'ACAO_INVALIDA',
    EVENTO_INEXISTENTE: 'EVENTO_INEXISTENTE',
    EXTENSAO_BLOQUEADA: 'EXTENSAO_BLOQUEADA',
    PARTITURA_INEXISTENTE: 'PARTITURA_INEXISTENTE',
    PLANO_DESATUALIZADO: 'PLANO_DESATUALIZADO',
    SAIDA_INCONSISTENTE: 'SAIDA_INCONSISTENTE',
    SEM_AUDIO: 'SEM_AUDIO',
    ANCORAGEM_INVALIDA: 'ANCORAGEM_INVALIDA',
    RESULTADO_INVALIDO: 'RESULTADO_INVALIDO',
});

const CANAL_GM_BATERIA = 9;
const PITCH_INDEFINIDA_GM = 37;

/** @typedef {'bumbo' | 'caixa' | 'chimbal' | 'prato-ataque' | 'prato-conducao' | 'tom' | 'indefinida'} PecaKit */
/** @typedef {'substituicao' | 'reforco'} ModoKit */
/** @typedef {import('./documento.mjs').Partitura} Partitura */
/** @typedef {import('./documento.mjs').Nota} Nota */
/** @typedef {import('./sintese-plano.mjs').PlanoSintese} PlanoSintese */
/** @typedef {import('./troca.mjs').AlvoTroca} AlvoTroca */

/**
 * @typedef {Object} ErroBateria
 * @property {string} codigo
 * @property {string} caminho
 * @property {string} mensagem
 * @property {ModoKit} [modoSugerido]
 */

/**
 * @typedef {Object} ParametrosReceitaBateria
 * @property {number} sensibilidade
 * @property {number} toleranciaDuplicacaoMs
 * @property {number} [limiarFracoDb]
 */

/**
 * @typedef {Object} EventoAtaqueBateria
 * @property {string} id
 * @property {number} frame Quadro exato do ataque (microtempo preservado).
 * @property {number} picoAmplitude Amplitude de pico linear no transiente.
 * @property {number} amplitudeDb Amplitude de pico em dBFS.
 * @property {number} velocity Intensidade MIDI 1..127.
 * @property {PecaKit} pecaSugerida Sugestão por banda/energia (nunca definitiva).
 * @property {PecaKit} peca Peça atribuída atual (editável na revisão).
 * @property {false} identidadePorAlturaConfiavel Regra explícita: altura estimada não identifica peça de bateria.
 * @property {boolean} requerRevisao
 * @property {boolean} revisado
 * @property {boolean} fraca
 * @property {boolean} [fracaConfirmada]
 * @property {boolean} duplicataSuspeita
 * @property {string | null} duplicataDeId
 */

/**
 * @typedef {{ tipo: 'remapar-peca', eventoId: string, peca: PecaKit }
 *   | { tipo: 'remover-duplicata', eventoId: string }
 *   | { tipo: 'confirmar-fraca', eventoId: string }
 *   | { tipo: 'ajustar-ataque', eventoId: string, frame?: number, velocity?: number }} AcaoRevisaoBateria
 */

/** @param {string} codigo @param {string} mensagem @param {string} [caminho] @param {ModoKit} [modoSugerido] @returns {{ ok: false, erro: ErroBateria }} */
const falha = (codigo, mensagem, caminho = '$', modoSugerido = undefined) => ({
    ok: false,
    erro: { codigo, caminho, mensagem, ...(modoSugerido ? { modoSugerido } : {}) },
});

/** @param {number} db */
const dbParaLinear = (db) => Math.pow(10, db / 20);

/** @param {number} amp */
const linearParaDb = (amp) => (amp > 0 ? 20 * Math.log10(amp) : -Infinity);

/** @param {unknown} v @returns {v is PecaKit} */
function ehPecaValida(v) {
    return typeof v === 'string' && PECAS_KIT.includes(/** @type {PecaKit} */ (v));
}

/** @param {unknown} v @returns {v is ModoKit} */
function ehModoKitValido(v) {
    return typeof v === 'string' && MODOS_KIT.includes(/** @type {ModoKit} */ (v));
}

// ---------------------------------------------------------------------------
// IN16a — Detecção de ataques, classificação sugestiva e revisão explícita
// ---------------------------------------------------------------------------

/**
 * Mistura canais PCM para mono sem mutar a entrada.
 * @param {ArrayLike<number>[]} canais
 * @returns {Float32Array}
 */
function misturarParaMono(canais) {
    if (!Array.isArray(canais) || canais.length === 0) return new Float32Array(0);
    let maxLen = 0;
    for (const c of canais) {
        if (c && c.length > maxLen) maxLen = c.length;
    }
    const mono = new Float32Array(maxLen);
    const inv = 1 / canais.length;
    for (let ch = 0; ch < canais.length; ch++) {
        const buf = canais[ch];
        if (!buf) continue;
        for (let i = 0; i < buf.length; i++) mono[i] += buf[i] * inv;
    }
    return mono;
}

/**
 * Classifica uma sugestão de peça apenas por distribuição de energia em bandas e taxa de cruzamento por zero.
 * Nunca trata altura estimada como identidade confiável.
 * @param {Float32Array} mono
 * @param {number} inicio
 * @param {number} fim
 * @param {number} sampleRate
 * @returns {PecaKit}
 */
function sugerirPecaPorBanda(mono, inicio, fim, sampleRate) {
    const janelaCurta = Math.min(fim, inicio + Math.max(64, Math.round(sampleRate * 0.03)));
    const len = janelaCurta - inicio;
    if (len < 8) return 'indefinida';

    // Filtros de 1 polo simples: LPF ~200 Hz (graves) e HPF ~3500 Hz (agudos).
    const rcLow = 1 / (2 * Math.PI * 200);
    const dt = 1 / sampleRate;
    const alphaLow = dt / (rcLow + dt);
    const rcHigh = 1 / (2 * Math.PI * 3500);
    const alphaHigh = rcHigh / (rcHigh + dt);

    let yLow = 0;
    let yHigh = 0;
    let prevX = mono[inicio];
    let eTotal = 0;
    let eLow = 0;
    let eHigh = 0;
    let cruzamentos = 0;

    for (let i = inicio; i < janelaCurta; i++) {
        const x = mono[i];
        yLow = yLow + alphaLow * (x - yLow);
        yHigh = alphaHigh * (yHigh + x - prevX);
        if (i > inicio && ((prevX >= 0 && x < 0) || (prevX < 0 && x >= 0))) cruzamentos++;
        prevX = x;
        eTotal += x * x;
        eLow += yLow * yLow;
        eHigh += yHigh * yHigh;
    }

    if (eTotal <= 1e-12) return 'indefinida';

    const razaoGrave = eLow / eTotal;
    const razaoAguda = eHigh / eTotal;
    const razaoMedia = Math.max(0, 1 - razaoGrave - razaoAguda);
    const zcr = cruzamentos / len;

    if (razaoGrave >= 0.45 && zcr < 0.04) return 'bumbo';

    if (razaoAguda >= 0.40 || zcr >= 0.25) {
        // Distingue chimbal (cauda curta) de prato de ataque (cauda sustentada).
        const posCauda = Math.min(fim, inicio + Math.round(sampleRate * 0.08));
        const posFimCauda = Math.min(fim, inicio + Math.round(sampleRate * 0.14));
        if (posFimCauda - posCauda >= 32) {
            let eInicio = 0;
            let eCauda = 0;
            const nIni = Math.min(len, Math.round(sampleRate * 0.02));
            for (let i = inicio; i < inicio + nIni; i++) eInicio += mono[i] * mono[i];
            for (let i = posCauda; i < posFimCauda; i++) eCauda += mono[i] * mono[i];
            const rmsIni = Math.sqrt(eInicio / Math.max(1, nIni));
            const rmsCauda = Math.sqrt(eCauda / (posFimCauda - posCauda));
            if (rmsIni > 0 && rmsCauda / rmsIni >= 0.22) return 'prato-ataque';
        }
        return 'chimbal';
    }

    if (razaoGrave >= 0.22 && zcr < 0.06) return 'tom';
    if (razaoMedia >= 0.15 || razaoAguda >= 0.10) return 'caixa';
    return 'indefinida';
}

/**
 * Detecta ataques de bateria por envelope/energia de transientes preservando microtempo e intensidade.
 * Nunca descarta silenciosamente batidas fracas nem duplicatas dentro de `toleranciaDuplicacaoMs`;
 * todas permanecem listadas e localizáveis para revisão explícita.
 * @param {{
 *   canais: ArrayLike<number>[],
 *   sampleRate: number,
 *   sensibilidade?: number,
 *   toleranciaDuplicacaoMs?: number,
 *   limiarFracoDb?: number,
 * }} entrada
 * @returns {{
 *   eventos: EventoAtaqueBateria[],
 *   parametrosReceita: { sensibilidade: number, toleranciaDuplicacaoMs: number, limiarFracoDb: number },
 *   resumo: { total: number, fracas: number, duplicatasSuspeitas: number },
 * }}
 */
export function detectarAtaquesBateria({
    canais,
    sampleRate,
    sensibilidade = 0.5,
    toleranciaDuplicacaoMs = 25,
    limiarFracoDb = -24,
}) {
    if (!ehTaxaAmostragemValida(sampleRate)) {
        throw new RangeError('sampleRate deve ser um inteiro seguro positivo.');
    }
    const sens = Math.max(0, Math.min(1, Number.isFinite(sensibilidade) ? sensibilidade : 0.5));
    const tolMs = Math.max(0, Number.isFinite(toleranciaDuplicacaoMs) ? toleranciaDuplicacaoMs : 25);
    const limFraco = Number.isFinite(limiarFracoDb) ? limiarFracoDb : -24;

    const mono = misturarParaMono(canais);
    const parametrosReceita = {
        sensibilidade: sens,
        toleranciaDuplicacaoMs: tolMs,
        limiarFracoDb: limFraco,
    };

    if (mono.length === 0) {
        return { eventos: [], parametrosReceita, resumo: { total: 0, fracas: 0, duplicatasSuspeitas: 0 } };
    }

    // Envelope RMS causal ([fim - win, fim]) com janela de ~8 ms e passo de 1 ms:
    // só começa a subir no instante exato em que o novo transiente entra na janela.
    const hop = Math.max(1, Math.round(sampleRate * 0.001));
    const win = Math.max(4, Math.round(sampleRate * 0.008));
    const numQuadros = Math.max(1, Math.ceil(mono.length / hop));
    const env = new Float64Array(numQuadros);

    // Soma prefixada de quadrados para RMS em O(N).
    const pref = new Float64Array(mono.length + 1);
    for (let i = 0; i < mono.length; i++) pref[i + 1] = pref[i] + mono[i] * mono[i];

    for (let k = 0; k < numQuadros; k++) {
        const fim = Math.min(mono.length, (k + 1) * hop);
        const ini = Math.max(0, fim - win);
        const n = Math.max(1, fim - ini);
        env[k] = Math.sqrt((pref[fim] - pref[ini]) / n);
    }

    // Limiar absoluto sensível o bastante para não descartar batidas fracas silenciosamente,
    // combinado com limiar relativo para rejeitar oscilações de decaimento sem perder duplicatas próximas.
    const limiarSensDb = -18 - sens * 48;
    const limiarAmp = Math.max(1e-4, Math.min(dbParaLinear(limiarSensDb), dbParaLinear(limFraco - 12)));
    const limiarFluxAbs = limiarAmp * 0.15;
    const limiarRelativo = 0.28 - sens * 0.12; // 0.28 (sens=0) .. 0.16 (sens=1)

    // Função de novidade sobre 2 ms (evita falso disparo por ripple de baixa frequência/ruído na cauda).
    const passoComp = 2;
    const flux = new Float64Array(numQuadros);
    const fluxRel = new Float64Array(numQuadros);
    for (let k = 0; k < numQuadros; k++) {
        const ant = k >= passoComp ? env[k - passoComp] : 0;
        const diff = env[k] - ant;
        if (diff > 0) {
            flux[k] = diff;
            fluxRel[k] = diff / Math.max(limiarAmp, ant);
        }
    }

    const sepMinQuadros = Math.max(3, Math.round(0.008 * sampleRate / hop)); // 8 ms mínimo físico de envelope

    /** @type {number[]} */
    const picosFlux = [];
    for (let k = 0; k < numQuadros; k++) {
        const v = flux[k];
        if (v < limiarFluxAbs || fluxRel[k] < limiarRelativo) continue;
        const ant = k > 0 ? flux[k - 1] : 0;
        const prox = k + 1 < numQuadros ? flux[k + 1] : 0;
        if (v < ant || v < prox) continue;
        if (v === ant && v === prox) continue;

        if (picosFlux.length > 0 && k - picosFlux[picosFlux.length - 1] < sepMinQuadros) {
            const ult = picosFlux[picosFlux.length - 1];
            if (v > flux[ult]) picosFlux[picosFlux.length - 1] = k;
        } else {
            picosFlux.push(k);
        }
    }

    // Refinamento de microtempo: recua do pico de fluxo até o pé da subida e localiza o quadro exato.
    const toleranciaFrames = Math.round((tolMs / 1000) * sampleRate);
    const buscaDepois = Math.round(sampleRate * 0.015);
    const sepMinFrames = Math.max(1, Math.round(sampleRate * 0.008));

    /** @type {Array<{ frame: number, picoAmplitude: number }>} */
    const brutos = [];
    for (let p = 0; p < picosFlux.length; p++) {
        const kPico = picosFlux[p];
        const peMinimo = flux[kPico] * 0.1;
        let kInicio = kPico;
        while (kInicio > 0 && flux[kInicio - 1] >= peMinimo) kInicio--;

        const limiteTras = brutos.length > 0 ? brutos[brutos.length - 1].frame + sepMinFrames : 0;
        const buscaIni = Math.max(limiteTras, Math.max(0, kInicio * hop));
        const proxLimite = p + 1 < picosFlux.length ? Math.min(mono.length, picosFlux[p + 1] * hop) : mono.length;
        const janelaFim = Math.min(proxLimite, buscaIni + buscaDepois);

        let pico = 0;
        let idxPico = buscaIni;
        for (let i = buscaIni; i < janelaFim; i++) {
            const a = Math.abs(mono[i]);
            if (a > pico) {
                pico = a;
                idxPico = i;
            }
        }
        if (pico < limiarAmp) continue;

        // Se o sinal antes do pé da subida já estava quase em silêncio, encontra o cruzamento exato de 12% do pico;
        // se está sobre a cauda de outro ataque, mantém o pé da subida da energia (evita puxar para a cauda anterior).
        const envAntes = kInicio > 0 ? env[kInicio - 1] : 0;
        let inicioExato = buscaIni;
        if (envAntes < pico * 0.12) {
            const corte = Math.max(limiarAmp * 0.5, pico * 0.12);
            const fimVarredura = Math.min(idxPico, buscaIni + 2 * hop);
            for (let i = buscaIni; i <= fimVarredura; i++) {
                if (Math.abs(mono[i]) >= corte) {
                    inicioExato = i;
                    break;
                }
            }
        }

        if (brutos.length > 0 && inicioExato - brutos[brutos.length - 1].frame < sepMinFrames) {
            if (pico > brutos[brutos.length - 1].picoAmplitude) {
                brutos[brutos.length - 1] = { frame: inicioExato, picoAmplitude: pico };
            }
            continue;
        }
        brutos.push({ frame: inicioExato, picoAmplitude: pico });
    }

    /** @type {EventoAtaqueBateria[]} */
    const eventos = [];
    for (let i = 0; i < brutos.length; i++) {
        const atual = brutos[i];
        const fimAnalise = i + 1 < brutos.length ? brutos[i + 1].frame : mono.length;
        const pecaSugerida = sugerirPecaPorBanda(mono, atual.frame, fimAnalise, sampleRate);
        const amplitudeDb = linearParaDb(atual.picoAmplitude);
        const velocity = Math.max(1, Math.min(127, Math.round(atual.picoAmplitude * 127)));
        const fraca = amplitudeDb <= limFraco;

        let duplicataSuspeita = false;
        /** @type {string | null} */
        let duplicataDeId = null;
        if (i > 0 && toleranciaFrames > 0) {
            const anterior = eventos[i - 1];
            if (atual.frame - anterior.frame <= toleranciaFrames) {
                duplicataSuspeita = true;
                duplicataDeId = anterior.duplicataDeId ?? anterior.id;
            }
        }

        eventos.push({
            id: `atq-${i + 1}`,
            frame: atual.frame,
            picoAmplitude: atual.picoAmplitude,
            amplitudeDb,
            velocity,
            pecaSugerida,
            peca: pecaSugerida,
            identidadePorAlturaConfiavel: false,
            requerRevisao: true,
            revisado: false,
            fraca,
            duplicataSuspeita,
            duplicataDeId,
        });
    }

    return {
        eventos,
        parametrosReceita,
        resumo: {
            total: eventos.length,
            fracas: eventos.filter((e) => e.fraca).length,
            duplicatasSuspeitas: eventos.filter((e) => e.duplicataSuspeita).length,
        },
    };
}

/**
 * Aplica ações explícitas de revisão sobre ataques detectados sem mutar a entrada.
 * Nenhum evento é descartado silenciosamente: remoções ficam registradas em `descartadosExplicito`.
 * @param {EventoAtaqueBateria[]} eventos
 * @param {AcaoRevisaoBateria[]} acoes
 * @returns {{
 *   eventos: EventoAtaqueBateria[],
 *   alteracoes: Array<Record<string, unknown>>,
 *   descartadosExplicito: Array<EventoAtaqueBateria & { motivo: string }>,
 * }}
 */
export function revisarAtaquesBateria(eventos, acoes) {
    if (!Array.isArray(eventos)) throw new TypeError('eventos deve ser uma lista.');
    if (!Array.isArray(acoes)) throw new TypeError('acoes deve ser uma lista.');

    /** @type {EventoAtaqueBateria[]} */
    let lista = eventos.map((e) => ({ ...e }));
    /** @type {Array<Record<string, unknown>>} */
    const alteracoes = [];
    /** @type {Array<EventoAtaqueBateria & { motivo: string }>} */
    const descartadosExplicito = [];

    for (const acao of acoes) {
        if (!acao || typeof acao !== 'object' || typeof acao.eventoId !== 'string') {
            throw new TypeError('Ação de revisão inválida: informe tipo e eventoId.');
        }
        const idx = lista.findIndex((e) => e.id === acao.eventoId);
        if (idx < 0) {
            throw new Error(`Evento de ataque inexistente: "${acao.eventoId}".`);
        }

        if (acao.tipo === 'remapar-peca') {
            if (!ehPecaValida(acao.peca)) {
                throw new RangeError(`Peça inválida: "${String(acao.peca)}". Use ${PECAS_KIT.join(', ')}.`);
            }
            const anterior = lista[idx].peca;
            lista[idx] = { ...lista[idx], peca: acao.peca, revisado: true, requerRevisao: false };
            alteracoes.push({ tipo: acao.tipo, eventoId: acao.eventoId, de: anterior, para: acao.peca });
        } else if (acao.tipo === 'remover-duplicata') {
            const [removido] = lista.splice(idx, 1);
            descartadosExplicito.push({ ...removido, motivo: 'remover-duplicata' });
            alteracoes.push({ tipo: acao.tipo, eventoId: acao.eventoId, frame: removido.frame });
        } else if (acao.tipo === 'confirmar-fraca') {
            lista[idx] = { ...lista[idx], fracaConfirmada: true, revisado: true, requerRevisao: false };
            alteracoes.push({ tipo: acao.tipo, eventoId: acao.eventoId });
        } else if (acao.tipo === 'ajustar-ataque') {
            const atual = lista[idx];
            /** @type {Record<string, unknown>} */
            const registro = { tipo: acao.tipo, eventoId: acao.eventoId };
            let novoFrame = atual.frame;
            let novaVel = atual.velocity;
            if (acao.frame !== undefined) {
                if (!ehQuadroValido(acao.frame)) throw new RangeError('frame deve ser um inteiro seguro >= 0.');
                registro.frameAnterior = atual.frame;
                registro.frameNovo = acao.frame;
                novoFrame = acao.frame;
            }
            if (acao.velocity !== undefined) {
                if (!ehInteiroSeguro(acao.velocity) || acao.velocity < 1 || acao.velocity > 127) {
                    throw new RangeError('velocity deve ser um inteiro de 1 a 127.');
                }
                registro.velocityAnterior = atual.velocity;
                registro.velocityNova = acao.velocity;
                novaVel = acao.velocity;
            }
            lista[idx] = { ...atual, frame: novoFrame, velocity: novaVel, revisado: true, requerRevisao: false };
            alteracoes.push(registro);
        } else {
            throw new TypeError(`Tipo de ação desconhecido: "${String(/** @type {any} */ (acao).tipo)}".`);
        }
    }

    lista.sort((a, b) => a.frame - b.frame || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { eventos: lista, alteracoes, descartadosExplicito };
}

/**
 * Converte ataques revisados para `Partitura` compatível com `documento.mjs` (canal 9 GM),
 * preservando microtempo (`startFrame`) e dinâmica (`velocity`).
 * @param {{
 *   id: string,
 *   sampleRate: number,
 *   eventos: EventoAtaqueBateria[],
 *   parametrosReceita?: ParametrosReceitaBateria,
 *   duracaoPadraoFrames?: number,
 *   sourceTakeId?: string,
 * }} entrada
 * @returns {Partitura & { drumParameters?: ParametrosReceitaBateria }}
 */
export function converterAtaquesParaPartitura({
    id,
    sampleRate,
    eventos,
    parametrosReceita,
    duracaoPadraoFrames,
    sourceTakeId,
}) {
    if (typeof id !== 'string' || id.trim().length === 0) throw new TypeError('id da partitura deve ser uma string não vazia.');
    if (!ehTaxaAmostragemValida(sampleRate)) throw new RangeError('sampleRate deve ser um inteiro seguro positivo.');
    if (!Array.isArray(eventos)) throw new TypeError('eventos deve ser uma lista.');

    const duracao = duracaoPadraoFrames !== undefined
        ? Math.max(1, Math.round(duracaoPadraoFrames))
        : Math.max(1, Math.round(sampleRate * 0.05));

    const ordenados = [...eventos].sort((a, b) => a.frame - b.frame || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    /** @type {Set<string>} */
    const usados = new Set();
    /** @type {Nota[]} */
    const notes = ordenados.map((ev, i) => {
        if (!ehQuadroValido(ev.frame)) throw new RangeError(`frame inválido no evento "${ev.id}".`);
        const pitch = Object.hasOwn(MAPA_GM_BATERIA, ev.peca)
            ? MAPA_GM_BATERIA[/** @type {keyof typeof MAPA_GM_BATERIA} */ (ev.peca)]
            : PITCH_INDEFINIDA_GM;
        const velocity = Math.max(1, Math.min(127, Math.round(ev.velocity)));
        let notaId = `nota-${ev.id}`;
        if (usados.has(notaId)) notaId = `nota-${ev.id}-${i + 1}`;
        usados.add(notaId);
        return {
            id: notaId,
            startFrame: ev.frame,
            durationFrames: duracao,
            pitch,
            velocity,
            channel: CANAL_GM_BATERIA,
            origin: ev.revisado ? 'manual' : 'inferida',
        };
    });

    /** @type {Partitura & { drumParameters?: ParametrosReceitaBateria }} */
    const partitura = {
        id,
        revision: 1,
        sampleRate,
        origin: 'manual',
        notes,
        controls: [],
        ...(sourceTakeId ? { sourceTakeId } : {}),
        ...(parametrosReceita ? { drumParameters: { ...parametrosReceita } } : {}),
    };
    return partitura;
}

// ---------------------------------------------------------------------------
// IN16b — Comparação de kit em contexto e troca/reforço reversível por peça
// ---------------------------------------------------------------------------

/**
 * Normaliza buffer (Float32Array único ou array de canais) para `Float32Array[]` clonado.
 * @param {ArrayLike<number> | ArrayLike<number>[]} entrada
 * @returns {{ canais: Float32Array[], unico: boolean }}
 */
function normalizarBuffers(entrada) {
    const ehListaCanais = Array.isArray(entrada) && (entrada.length === 0 || typeof entrada[0] !== 'number');
    if (ehListaCanais) {
        const lista = /** @type {ArrayLike<number>[]} */ (entrada);
        return { canais: lista.map((c) => Float32Array.from(c)), unico: false };
    }
    return { canais: [Float32Array.from(/** @type {ArrayLike<number>} */ (entrada))], unico: true };
}

/**
 * @param {Float32Array[]} canais
 * @param {number} numCanais
 * @param {number} comprimento
 * @returns {Float32Array[]}
 */
function ajustarDimensao(canais, numCanais, comprimento) {
    /** @type {Float32Array[]} */
    const saida = [];
    for (let ch = 0; ch < numCanais; ch++) {
        const dst = new Float32Array(comprimento);
        const src = canais[ch] ?? canais[0];
        if (src) dst.set(src.subarray(0, Math.min(src.length, comprimento)));
        saida.push(dst);
    }
    return saida;
}

/**
 * Compara original, novo kit (por peça) e soma em contexto sem mutar buffers originais.
 * Recusa `substituicao` sem `acompanhamentoSemPeca` com `SEM_ACOMPANHAMENTO_LIMPO` sugerindo `reforco`.
 * @param {{
 *   original: ArrayLike<number> | ArrayLike<number>[],
 *   novoPorPeca: Record<string, ArrayLike<number> | ArrayLike<number>[]>,
 *   modoKit: ModoKit,
 *   acompanhamentoSemPeca?: ArrayLike<number> | ArrayLike<number>[] | null,
 * }} entrada
 */
export function compararKitEmContexto({ original, novoPorPeca, modoKit, acompanhamentoSemPeca }) {
    if (!ehModoKitValido(modoKit)) {
        return falha(CODIGOS_BATERIA.MODO_KIT_INVALIDO, `modoKit deve ser ${MODOS_KIT.join(' ou ')}.`, '$.modoKit');
    }
    if (!original) {
        return falha(CODIGOS_BATERIA.PARAMETRO_INVALIDO, 'Informe o áudio original para comparação.', '$.original');
    }

    const temAcomp = acompanhamentoSemPeca !== undefined && acompanhamentoSemPeca !== null
        && (Array.isArray(acompanhamentoSemPeca) ? acompanhamentoSemPeca.length > 0 : /** @type {any} */ (acompanhamentoSemPeca).length > 0);

    if (modoKit === 'substituicao' && !temAcomp) {
        return falha(
            CODIGOS_BATERIA.SEM_ACOMPANHAMENTO_LIMPO,
            'Substituição exige acompanhamento limpo sem a peça antiga; sem ele não é possível prometer remoção. Use o modo "reforco".',
            '$.acompanhamentoSemPeca',
            'reforco',
        );
    }

    const origNorm = normalizarBuffers(original);
    const acompNorm = temAcomp && acompanhamentoSemPeca ? normalizarBuffers(acompanhamentoSemPeca) : null;
    const entradasPecas = Object.entries(novoPorPeca ?? {}).map(([peca, buf]) => ({
        peca,
        norm: normalizarBuffers(buf),
    }));

    let numCanais = origNorm.canais.length;
    let maxLen = origNorm.canais.reduce((m, c) => Math.max(m, c.length), 0);
    if (acompNorm) {
        numCanais = Math.max(numCanais, acompNorm.canais.length);
        maxLen = Math.max(maxLen, acompNorm.canais.reduce((m, c) => Math.max(m, c.length), 0));
    }
    for (const p of entradasPecas) {
        numCanais = Math.max(numCanais, p.norm.canais.length);
        maxLen = Math.max(maxLen, p.norm.canais.reduce((m, c) => Math.max(m, c.length), 0));
    }

    const originalCopia = ajustarDimensao(origNorm.canais, numCanais, maxLen);
    const baseSoma = modoKit === 'substituicao' && acompNorm
        ? ajustarDimensao(acompNorm.canais, numCanais, maxLen)
        : originalCopia;

    /** @type {Float32Array[]} */
    const novo = Array.from({ length: numCanais }, () => new Float32Array(maxLen));
    for (const p of entradasPecas) {
        const pecaCanais = ajustarDimensao(p.norm.canais, numCanais, maxLen);
        for (let ch = 0; ch < numCanais; ch++) {
            const dst = novo[ch];
            const src = pecaCanais[ch];
            for (let i = 0; i < maxLen; i++) dst[i] += src[i];
        }
    }

    /** @type {Float32Array[]} */
    const soma = Array.from({ length: numCanais }, (_, ch) => {
        const dst = new Float32Array(maxLen);
        const b = baseSoma[ch];
        const n = novo[ch];
        for (let i = 0; i < maxLen; i++) dst[i] = b[i] + n[i];
        return dst;
    });

    const retornarUnico = origNorm.unico && numCanais === 1;
    return {
        ok: /** @type {const} */ (true),
        original: retornarUnico ? originalCopia[0] : originalCopia,
        novo: retornarUnico ? novo[0] : novo,
        soma: retornarUnico ? soma[0] : soma,
        pecasIncluidas: entradasPecas.map((p) => p.peca),
        evidenciaModo: {
            modoKit,
            removePecaOriginal: modoKit === 'substituicao',
            usaAcompanhamentoLimpo: modoKit === 'substituicao' && temAcomp,
        },
    };
}

/**
 * @typedef {Object} PedidoTrocaKitBateria
 * @property {AlvoTroca} alvo
 * @property {string} scoreId
 * @property {PlanoSintese} plano
 * @property {{ hash: string, channels: number, frames: number, mimeType?: string, nome?: string }} saida
 * @property {PecaKit} pecaAlvo
 * @property {ModoKit} modoKit
 * @property {boolean} temAcompanhamentoSemPecaAntiga
 * @property {{ sensibilidade: number, toleranciaDuplicacaoMs: number, limiarFracoDb?: number }} parametrosBateria
 * @property {string} [instrumentoNome]
 * @property {number} [ancoragemFrame]
 * @property {string} [nomePista]
 */

/**
 * Planeja troca (`substituicao`) ou reforço (`reforco`) de UMA peça de bateria em um único lote reversível.
 * - Sem acompanhamento limpo, recusa `substituicao` com `SEM_ACOMPANHAMENTO_LIMPO` sugerindo `reforco`.
 * - Em `reforco`, nunca silencia a pista original.
 * - Em `substituicao` com acompanhamento limpo, silencia apenas a pista da peça substituída.
 * - Desfazer o lote de uma peça conserva intactos todos os demais ataques e peças.
 * @param {any} projeto
 * @param {PedidoTrocaKitBateria} pedido
 * @param {{ gerarId?: (prefixo?: string) => string }} [opcoes]
 */
export function planejarTrocaKitBateria(projeto, pedido, opcoes = {}) {
    if (!pedido || typeof pedido !== 'object') {
        return falha(CODIGOS_BATERIA.PARAMETRO_INVALIDO, 'Informe o pedido de troca de kit.', '$');
    }
    const { modoKit, pecaAlvo, plano, saida } = pedido;
    if (!ehModoKitValido(modoKit)) {
        return falha(CODIGOS_BATERIA.MODO_KIT_INVALIDO, `Escolha explicitamente o modoKit: ${MODOS_KIT.join(' ou ')}.`, '$.modoKit');
    }
    if (!ehPecaValida(pecaAlvo)) {
        return falha(CODIGOS_BATERIA.PECA_INVALIDA, `Peça inválida: "${String(pecaAlvo)}". Use ${PECAS_KIT.join(', ')}.`, '$.pecaAlvo');
    }
    if (modoKit === 'substituicao' && !pedido.temAcompanhamentoSemPecaAntiga) {
        return falha(
            CODIGOS_BATERIA.SEM_ACOMPANHAMENTO_LIMPO,
            `Não há acompanhamento limpo sem "${pecaAlvo}" original; não é possível prometer remoção. Use o modo "reforco" identificado.`,
            '$.temAcompanhamentoSemPecaAntiga',
            'reforco',
        );
    }
    if (!pedido.alvo || typeof pedido.alvo !== 'object') {
        return falha(CODIGOS_BATERIA.PARAMETRO_INVALIDO, 'Informe o alvo da peça de bateria.', '$.alvo');
    }
    if (!saida || typeof saida.hash !== 'string' || saida.hash === '' || !Number.isSafeInteger(saida.channels) || saida.channels < 1) {
        return falha(CODIGOS_BATERIA.PARAMETRO_INVALIDO, 'A saída renderizada precisa de hash e canais.', '$.saida');
    }
    if (!pedido.parametrosBateria || typeof pedido.parametrosBateria !== 'object'
        || !Number.isFinite(pedido.parametrosBateria.sensibilidade)
        || !Number.isFinite(pedido.parametrosBateria.toleranciaDuplicacaoMs)) {
        return falha(CODIGOS_BATERIA.PARAMETRO_INVALIDO, 'Informe parametrosBateria com sensibilidade e toleranciaDuplicacaoMs.', '$.parametrosBateria');
    }

    const leitura = lerExtensaoInstrumentos(projeto);
    if (leitura.estado === 'futura') return falha(CODIGOS_BATERIA.EXTENSAO_BLOQUEADA, 'A extensão de instrumentos é de versão futura: somente leitura.', 'extensions.instrumentos');
    if (leitura.estado === 'invalida') return falha(CODIGOS_BATERIA.EXTENSAO_BLOQUEADA, leitura.problemas[0].mensagem, leitura.problemas[0].caminho);
    if (leitura.estado === 'ausente') return falha(CODIGOS_BATERIA.PARTITURA_INEXISTENTE, `Partitura inexistente: "${pedido.scoreId}".`, '$.scoreId');
    const dados = leitura.dados;

    const partitura = dados.scores.find((p) => p.id === pedido.scoreId);
    if (!partitura) return falha(CODIGOS_BATERIA.PARTITURA_INEXISTENTE, `Partitura inexistente: "${pedido.scoreId}".`, '$.scoreId');
    if (plano.scoreId !== partitura.id || plano.scoreRevision !== partitura.revision) {
        return falha(CODIGOS_BATERIA.PLANO_DESATUALIZADO, `O plano é da revisão ${plano.scoreRevision} de "${plano.scoreId}", mas a partitura está na revisão ${partitura.revision}. Renderize de novo.`, '$.plano');
    }
    if (plano.sampleRate !== projeto.sampleRate) {
        return falha(CODIGOS_BATERIA.SAIDA_INCONSISTENTE, `O plano está em ${plano.sampleRate} Hz e o projeto em ${projeto.sampleRate} Hz.`, '$.plano.sampleRate');
    }
    if (saida.frames !== plano.lengthFrames) {
        return falha(CODIGOS_BATERIA.SAIDA_INCONSISTENTE, `A saída tem ${saida.frames} quadros; o plano prevê ${plano.lengthFrames}.`, '$.saida.frames');
    }
    const duracao = plano.lengthFrames - plano.latencyFrames;
    if (plano.voices.length === 0 || duracao <= 0) {
        return falha(CODIGOS_BATERIA.SEM_AUDIO, 'A partitura de bateria não produz áudio audível para a peça.', '$.plano');
    }

    const alvo = resolverAlvoTroca(projeto, dados, pedido.alvo);
    if (!alvo.ok) return alvo;
    const ancoragem = pedido.ancoragemFrame ?? alvo.ancoragemPadrao;
    if (ancoragem === null || !ehQuadroValido(ancoragem)) {
        return falha(CODIGOS_BATERIA.ANCORAGEM_INVALIDA, 'A ancoragem deve ser um quadro inteiro >= 0.', '$.ancoragemFrame');
    }

    const ger = opcoes;
    const nomeInstrumento = pedido.instrumentoNome ?? `Kit (${pecaAlvo})`;
    const reaproveitada = projeto.sources.find((/** @type {any} */ f) => f.hash === saida.hash);
    const fonte = reaproveitada ?? criarFonte({
        hash: saida.hash,
        name: saida.nome ?? `${pecaAlvo}-${modoKit}.wav`,
        mimeType: saida.mimeType ?? 'audio/wav',
        originalSampleRate: plano.sampleRate,
        channels: saida.channels,
        originalFrames: saida.frames,
        sampleRate: projeto.sampleRate,
    }, ger);
    if (alvo.sourceId !== null && fonte.id === alvo.sourceId) {
        return falha(CODIGOS_BATERIA.SAIDA_INCONSISTENTE, 'A saída renderizada é idêntica à fonte do alvo.', '$.saida.hash');
    }

    const pista = criarPista({
        name: pedido.nomePista ?? `${nomeInstrumento} — ${pecaAlvo} (${modoKit})`,
        parentGroupId: alvo.grupoStudioId,
    }, ger);
    const clipe = criarClipe({
        trackId: pista.id,
        sourceId: fonte.id,
        startFrame: ancoragem,
        sourceOffsetFrame: plano.latencyFrames,
        durationFrames: duracao,
    }, ger);

    /** @type {Record<string, any>[]} */
    const estrutura = [{
        tipo: TIPOS_COMANDO.INSERIR_ESTRUTURA,
        ...(reaproveitada ? {} : { fontes: [fonte] }),
        pistas: [pista],
        clipes: [clipe],
    }];

    /** @type {string[]} */
    const silenciadas = [];
    if (modoKit === 'substituicao') {
        const ajustes = alvo.pistas
            .filter((p) => !p.muted)
            .map((p) => ({ alvo: 'pista', id: p.id, campo: 'muted', valor: true }));
        for (const a of ajustes) silenciadas.push(a.id);
        if (ajustes.length > 0) estrutura.push({ tipo: TIPOS_COMANDO.MIXER, ajustes });
    }

    const intermediario = aplicarComando(projeto, { tipo: TIPOS_COMANDO.LOTE, comandos: estrutura });
    if (!intermediario.ok) return { ok: false, erro: intermediario.erro };

    const parametrosReceita = {
        modoKit,
        pecaAlvo,
        sensibilidade: pedido.parametrosBateria.sensibilidade,
        toleranciaDuplicacaoMs: pedido.parametrosBateria.toleranciaDuplicacaoMs,
        ...(pedido.parametrosBateria.limiarFracoDb !== undefined ? { limiarFracoDb: pedido.parametrosBateria.limiarFracoDb } : {}),
        temAcompanhamentoSemPecaAntiga: Boolean(pedido.temAcompanhamentoSemPecaAntiga),
    };

    const campos = {
        instrument: {
            bankHash: plano.descriptorHash,
            name: nomeInstrumento,
            preset: pecaAlvo,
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
        return { ok: false, erro: { codigo: CODIGOS_BATERIA.RESULTADO_INVALIDO, caminho: final.erro.caminho, mensagem: final.erro.mensagem } };
    }

    return {
        ok: /** @type {const} */ (true),
        comando,
        documento: final.documento,
        direta: final.direta,
        inversa: final.inversa,
        modoKit,
        pecaAlvo,
        evidenciaModo: {
            modoKit,
            removePecaOriginal: modoKit === 'substituicao',
            temAcompanhamentoSemPecaAntiga: Boolean(pedido.temAcompanhamentoSemPecaAntiga),
        },
        receitaId,
        receitaReaproveitada: existente !== undefined,
        fonteId: fonte.id,
        fonteReaproveitada: reaproveitada !== undefined,
        pistaId: pista.id,
        clipeId: clipe.id,
        silenciadas,
        pistasAlvo: alvo.pistas.map((p) => p.id),
        ancoragemFrame: ancoragem,
    };
}
