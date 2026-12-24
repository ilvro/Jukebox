// @ts-check
// Extensão `extensions.adaptativa` do documento do Studio e manifesto runtime V1: tipos, criação, leitura protegida.
// Domínio puro: sem DOM, Web Audio nem I/O. Posições em quadros inteiros na taxa do projeto, intervalos `[início, fim)`.
// A validação da composição fica em `validacao.mjs` (importação circular só em tempo de chamada, sem efeito no carregamento).

import { criarEnvelopeExtensao, clonarProjeto } from '../studio/projeto.mjs';
import { ehObjetoSimples as ehObjetoEstrito } from '../studio/validacao.mjs';
import { ehDuracaoQuadrosValida, ehInteiroSeguro, ehQuadroValido, ehTaxaAmostragemValida } from '../studio/tempo.mjs';

export const NAMESPACE_ADAPTATIVA = 'adaptativa';
export const VERSAO_ESQUEMA_ADAPTATIVA = 1;
export const VERSAO_FORMATO_MANIFESTO = 1;
export const GANHO_MAXIMO_CAMADA = 4;
export const GANHO_MAXIMO_ESTADO = 4;
export const MODOS_CAMADA = Object.freeze(['additive', 'exclusive']);
export const FRONTEIRAS = Object.freeze(['now', 'beat', 'bar', 'marker', 'cycle']);
export const CURVAS = Object.freeze(['linear', 'potencia-constante']);
export const FALLBACKS_MARCADOR = Object.freeze(['cycle', 'error']);

/** Estado de UI, ensaio e contadores ficam fora da definição, além dos blobs/jobs como em instrumentos. */
export const CHAVES_PROIBIDAS = Object.freeze(['blob', 'blobUrl', 'objectUrl', 'jobId', 'job', 'progress', 'progresso', 'selection', 'selecao', 'soloLayerId', 'viewState', 'rehearsal', 'cycleCounter']);

export const CODIGOS_ADAPTATIVA = Object.freeze({
    DOCUMENTO_INVALIDO: 'DOCUMENTO_INVALIDO',
    EXTENSAO_INVALIDA: 'EXTENSAO_INVALIDA',
    DADOS_INVALIDOS: 'DADOS_INVALIDOS',
    COLECAO_INVALIDA: 'COLECAO_INVALIDA',
    CAMPO_INVALIDO: 'CAMPO_INVALIDO',
    ID_INVALIDO: 'ID_INVALIDO',
    ID_DUPLICADO: 'ID_DUPLICADO',
    GRADE_INVALIDA: 'GRADE_INVALIDA',
    QUADRO_INVALIDO: 'QUADRO_INVALIDO',
    INTERVALO_INVALIDO: 'INTERVALO_INVALIDO',
    GANHO_INVALIDO: 'GANHO_INVALIDO',
    COMBINACAO_INVALIDA: 'COMBINACAO_INVALIDA',
    CHAVE_PROIBIDA: 'CHAVE_PROIBIDA',
    REGRAS_AVANCADAS_INVALIDAS: 'REGRAS_AVANCADAS_INVALIDAS',
    REFERENCIA_GRUPO_INEXISTENTE: 'REFERENCIA_GRUPO_INEXISTENTE',
    REFERENCIA_FONTE_INEXISTENTE: 'REFERENCIA_FONTE_INEXISTENTE',
    REFERENCIA_CAMADA_INEXISTENTE: 'REFERENCIA_CAMADA_INEXISTENTE',
    REFERENCIA_ESTADO_INEXISTENTE: 'REFERENCIA_ESTADO_INEXISTENTE',
    REFERENCIA_MARCADOR_INEXISTENTE: 'REFERENCIA_MARCADOR_INEXISTENTE',
    // Publicação (rascunho continua salvável)
    SEM_CAMADAS: 'SEM_CAMADAS',
    SEM_ESTADOS: 'SEM_ESTADOS',
    ESTADO_INICIAL_AUSENTE: 'ESTADO_INICIAL_AUSENTE',
    LOOP_AUSENTE: 'LOOP_AUSENTE',
    CAMADA_SEM_FONTE: 'CAMADA_SEM_FONTE',
    GRADE_AUSENTE: 'GRADE_AUSENTE',
    MARCADOR_FORA_DO_LOOP: 'MARCADOR_FORA_DO_LOOP',
    LOOP_FORA_DAS_FONTES: 'LOOP_FORA_DAS_FONTES',
    EXCLUSIVAS_SOBREPOSTAS: 'EXCLUSIVAS_SOBREPOSTAS',
    PICO_SOMA_EXCEDE: 'PICO_SOMA_EXCEDE',
    CAMADA_NAO_ANALISADA: 'CAMADA_NAO_ANALISADA',
    ANALISE_DESATUALIZADA: 'ANALISE_DESATUALIZADA',
    TAXA_DIVERGENTE: 'TAXA_DIVERGENTE',
    FONTE_FORA_DO_GRUPO: 'FONTE_FORA_DO_GRUPO',
    GRUPO_NAO_ACEITO: 'GRUPO_NAO_ACEITO',
    CAMADA_DESALINHADA: 'CAMADA_DESALINHADA',
    COMPRIMENTOS_DIVERGENTES: 'COMPRIMENTOS_DIVERGENTES',
    REGRA_MESMO_ESTADO: 'REGRA_MESMO_ESTADO',
    CONFLITO_REGRAS: 'CONFLITO_REGRAS',
    PAR_SEM_REGRA: 'PAR_SEM_REGRA',
    // Manifesto runtime
    FORMATO_FUTURO: 'FORMATO_FUTURO',
    MANIFESTO_INVALIDO: 'MANIFESTO_INVALIDO',
    HASH_AUSENTE: 'HASH_AUSENTE',
    QUADROS_INCOERENTES: 'QUADROS_INCOERENTES',
});

/**
 * @typedef {Object} ProblemaAdaptativa
 * @property {string} codigo
 * @property {string} caminho Ex.: `extensions.adaptativa.data.states[2].gains.cordas`.
 * @property {string} mensagem
 * @property {boolean} [aviso] Em `publicacao`: aviso que não bloqueia (ex. `COMPRIMENTOS_DIVERGENTES`).
 */

/**
 * Grade musical. BPM mede `pulseUnit` (4 = semínima, 8 = colcheia).
 * @typedef {Object} GradeAdaptativa
 * @property {number} bpm Finito > 0 (fracionário permitido).
 * @property {number} numerator Inteiro 1..64.
 * @property {number} denominator Potência de 2 em 1..64.
 * @property {number} pulseUnit Potência de 2 em 1..64.
 * @property {number} firstBeatFrame Quadro do primeiro tempo (>= 0).
 */

/** @typedef {{ id: string, name: string, frame: number }} MarcadorAdaptativa */
/** @typedef {{ startFrame: number, endFrame: number }} LoopAdaptativa */

/**
 * @typedef {Object} CamadaAdaptativa
 * @property {string} id
 * @property {string} name
 * @property {string | null} sourceId `null` é rascunho (bloqueia só a publicação).
 * @property {number} gain Linear, 0..GANHO_MAXIMO_CAMADA (ganho de preparo).
 * @property {'additive' | 'exclusive'} mode
 * @property {string} [exclusiveGroupId] Obrigatório se `exclusive`, proibido se `additive`.
 * @property {number} [offsetFrames] Inteiro >= 0 (padrão 0).
 * @property {AnaliseCamada} [analysis] Medição após decodificar; removida ao trocar a fonte.
 */

/**
 * Medição feita depois da decodificação, na taxa do projeto (nada reamostrado ou esticado).
 * @typedef {Object} AnaliseCamada
 * @property {string} sourceHash Hash da fonte medida.
 * @property {number} sampleRate Taxa do projeto.
 * @property {number} frames Comprimento em quadros (>= 0).
 * @property {number} channels Inteiro 1..32.
 * @property {number} peak Pico linear amostral, finito >= 0.
 */

/** @typedef {{ id: string, name: string, icon: string | null, gains: Record<string, number> }} EstadoAdaptativa */

/**
 * @typedef {Object} TransicaoAdaptativa
 * @property {string} id
 * @property {string | null} from `null` = curinga.
 * @property {string | null} to `null` = curinga.
 * @property {'now' | 'beat' | 'bar' | 'marker' | 'cycle'} boundary
 * @property {string} [markerId] Obrigatório sse `boundary === 'marker'`.
 * @property {'cycle' | 'error'} [markerFallback] Só com marcador; padrão `error`.
 * @property {number} [durationFrames] Exatamente um entre `durationFrames` e `durationPulses`.
 * @property {number} [durationPulses] Exige grade.
 * @property {'linear' | 'potencia-constante'} curve
 * @property {number} priority Inteiro.
 */

/**
 * @typedef {Object} DadosAdaptativa
 * @property {string} id
 * @property {number} revision
 * @property {string | null} groupId Grupo IN03 opcional.
 * @property {GradeAdaptativa | null} grid
 * @property {MarcadorAdaptativa[]} markers
 * @property {LoopAdaptativa | null} loop
 * @property {string | null} initialStateId
 * @property {CamadaAdaptativa[]} layers
 * @property {EstadoAdaptativa[]} states
 * @property {TransicaoAdaptativa[]} transitions
 * @property {{ stateId: string } | null} exit
 * @property {unknown} [advancedRules] Opaco; preservado sem validar além de ser JSON puro.
 */

/** @typedef {{ schemaVersion: number, data: DadosAdaptativa }} EnvelopeAdaptativa */

/**
 * @typedef {{ estado: 'ausente' }
 *   | { estado: 'invalida', problemas: ProblemaAdaptativa[] }
 *   | { estado: 'futura', somenteLeitura: true, envelope: { schemaVersion: number, data: unknown } }
 *   | { estado: 'valida', envelope: EnvelopeAdaptativa, avisosPublicacao: ProblemaAdaptativa[] }} ResultadoLeituraAdaptativa
 */

/**
 * Manifesto runtime V1 (gerado por `pacote.js`). Posições na taxa `sampleRate`; os canais cobrem
 * `[originFrame, originFrame + lengthFrames)` e `loop` usa esses mesmos quadros do projeto.
 * @typedef {Object} CanalManifesto
 * @property {string} layerId
 * @property {string} name
 * @property {number} gain Ganho de preparo, 0..GANHO_MAXIMO_CAMADA.
 * @property {string} ref Nome do arquivo dentro do pacote.
 * @property {string} hash SHA-256 dos bytes do WAV.
 * @property {'wav-pcm'} format
 * @property {number} channelCount
 * @property {number} frames Deve ser igual a `lengthFrames`.
 */

/**
 * @typedef {Object} ManifestoRuntime
 * @property {number} formatVersion
 * @property {number} catalogVersion
 * @property {number} engineVersion
 * @property {string} compositionId
 * @property {number} revision
 * @property {number} sampleRate
 * @property {number} originFrame
 * @property {number} lengthFrames
 * @property {GradeAdaptativa | null} grid
 * @property {MarcadorAdaptativa[]} markers
 * @property {CanalManifesto[]} channels
 * @property {EstadoAdaptativa[]} states
 * @property {Array<Omit<TransicaoAdaptativa, 'durationPulses'> & { durationFrames: number }>} transitions Compiladas: duração já em quadros.
 * @property {LoopAdaptativa | null} loop
 * @property {{ stateId: string } | null} exit
 * @property {string | null} initialStateId
 * @property {{ ref: string, hash: string, stateId: string, frames: number, channelCount: number } | null} fallback Reserva estéreo
 *   convencional: o loop inteiro (`frames`) no estado `stateId`, escolhido na publicação.
 */

const ehObjetoSimples = /** @type {(v: unknown) => v is Record<string, any>} */ (ehObjetoEstrito);
const ehTexto = (/** @type {unknown} */ v) => typeof v === 'string' && v.trim().length > 0;
const ehPotenciaDe2 = (/** @type {unknown} */ v) => ehInteiroSeguro(v) && v >= 1 && v <= 64 && (v & (v - 1)) === 0;

// ---------------------------------------------------------------------------
// Criação
// ---------------------------------------------------------------------------

/**
 * @param {{ id: string }} opcoes
 * @returns {DadosAdaptativa}
 */
export function criarDadosAdaptativaVazios({ id }) {
    return { id, revision: 0, groupId: null, grid: null, markers: [], loop: null, initialStateId: null, layers: [], states: [], transitions: [], exit: null };
}

/**
 * @param {DadosAdaptativa} dados
 * @returns {EnvelopeAdaptativa}
 */
export function criarEnvelopeAdaptativa(dados) {
    return /** @type {EnvelopeAdaptativa} */ (criarEnvelopeExtensao(VERSAO_ESQUEMA_ADAPTATIVA, dados));
}

// ---------------------------------------------------------------------------
// Manifesto runtime
// ---------------------------------------------------------------------------

/**
 * Valida o manifesto runtime V1. Devolve os problemas (vazio = válido). Formato futuro é recusado;
 * a reserva `fallback` presente não legitima um manifesto corrompido: o chamador decide usá-la.
 * @param {unknown} m
 * @returns {ProblemaAdaptativa[]}
 */
export function validarManifestoRuntime(m) {
    const C = CODIGOS_ADAPTATIVA;
    /** @type {ProblemaAdaptativa[]} */
    const p = [];
    /** @param {string} codigo @param {string} caminho @param {string} mensagem */
    const erro = (codigo, caminho, mensagem) => void p.push({ codigo, caminho, mensagem });
    if (!ehObjetoSimples(m)) return [{ codigo: C.MANIFESTO_INVALIDO, caminho: '$', mensagem: 'O manifesto deve ser um objeto JSON.' }];
    if (ehInteiroSeguro(m.formatVersion) && m.formatVersion > VERSAO_FORMATO_MANIFESTO) {
        return [{ codigo: C.FORMATO_FUTURO, caminho: 'formatVersion', mensagem: `Formato ${m.formatVersion} é posterior ao suportado (${VERSAO_FORMATO_MANIFESTO}).` }];
    }
    for (const campo of ['formatVersion', 'catalogVersion', 'engineVersion']) {
        if (!ehInteiroSeguro(m[campo]) || m[campo] < 1) erro(C.MANIFESTO_INVALIDO, campo, `${campo} deve ser um inteiro >= 1.`);
        else if (campo !== 'formatVersion' && m[campo] > 1) erro(C.FORMATO_FUTURO, campo, `${campo} ${m[campo]} é posterior ao suportado (1).`);
    }
    if (!ehTexto(m.compositionId)) erro(C.MANIFESTO_INVALIDO, 'compositionId', 'compositionId deve ser texto não vazio.');
    if (!ehQuadroValido(m.revision)) erro(C.MANIFESTO_INVALIDO, 'revision', 'revision deve ser inteiro >= 0.');
    if (!ehTaxaAmostragemValida(m.sampleRate)) erro(C.MANIFESTO_INVALIDO, 'sampleRate', 'sampleRate deve ser inteiro positivo.');
    if (!ehQuadroValido(m.originFrame)) erro(C.QUADRO_INVALIDO, 'originFrame', 'originFrame deve ser inteiro >= 0.');
    if (!ehDuracaoQuadrosValida(m.lengthFrames)) erro(C.QUADRO_INVALIDO, 'lengthFrames', 'lengthFrames deve ser inteiro > 0.');

    const idsCamada = new Set();
    if (!Array.isArray(m.channels) || m.channels.length === 0) erro(C.COLECAO_INVALIDA, 'channels', 'channels deve ser uma lista não vazia.');
    else {
        m.channels.forEach((/** @type {any} */ c, /** @type {number} */ i) => {
            const k = `channels[${i}]`;
            if (!ehObjetoSimples(c)) return erro(C.MANIFESTO_INVALIDO, k, 'Canal deve ser um objeto.');
            if (!ehTexto(c.layerId)) erro(C.ID_INVALIDO, `${k}.layerId`, 'layerId deve ser texto não vazio.');
            else if (idsCamada.has(c.layerId)) erro(C.ID_DUPLICADO, `${k}.layerId`, `layerId "${c.layerId}" duplicado.`);
            else idsCamada.add(c.layerId);
            if (typeof c.name !== 'string') erro(C.MANIFESTO_INVALIDO, `${k}.name`, 'name deve ser texto.');
            if (typeof c.gain !== 'number' || !Number.isFinite(c.gain) || c.gain < 0 || c.gain > GANHO_MAXIMO_CAMADA) erro(C.GANHO_INVALIDO, `${k}.gain`, `Ganho deve ser finito e estar em 0..${GANHO_MAXIMO_CAMADA}.`);
            if (!ehTexto(c.ref)) erro(C.MANIFESTO_INVALIDO, `${k}.ref`, 'ref deve ser texto não vazio.');
            if (!ehTexto(c.hash)) erro(C.HASH_AUSENTE, `${k}.hash`, 'O canal precisa de hash para ser verificado.');
            if (c.format !== 'wav-pcm') erro(C.MANIFESTO_INVALIDO, `${k}.format`, 'format deve ser "wav-pcm".');
            if (!ehDuracaoQuadrosValida(c.channelCount)) erro(C.MANIFESTO_INVALIDO, `${k}.channelCount`, 'channelCount deve ser inteiro > 0.');
            if (!ehDuracaoQuadrosValida(c.frames)) erro(C.QUADRO_INVALIDO, `${k}.frames`, 'frames deve ser inteiro > 0.');
            else if (c.frames !== m.lengthFrames) erro(C.QUADROS_INCOERENTES, `${k}.frames`, `frames (${c.frames}) difere de lengthFrames (${m.lengthFrames}).`);
        });
    }

    if (m.loop !== null) {
        const l = m.loop;
        if (!ehObjetoSimples(l) || !ehQuadroValido(l.startFrame) || !ehQuadroValido(l.endFrame) || l.endFrame <= l.startFrame) {
            erro(C.INTERVALO_INVALIDO, 'loop', 'loop deve ser null ou [startFrame, endFrame) inteiro com endFrame > startFrame.');
        } else if (ehQuadroValido(m.originFrame) && ehDuracaoQuadrosValida(m.lengthFrames) && (l.startFrame < m.originFrame || l.endFrame > m.originFrame + m.lengthFrames)) {
            erro(C.QUADROS_INCOERENTES, 'loop', 'loop sai do trecho coberto pelos canais.');
        }
    }

    if (m.grid !== null) {
        const g = m.grid;
        if (!ehObjetoSimples(g) || typeof g.bpm !== 'number' || !Number.isFinite(g.bpm) || g.bpm <= 0 || !ehInteiroSeguro(g.numerator) || g.numerator < 1
            || !ehPotenciaDe2(g.denominator) || !ehPotenciaDe2(g.pulseUnit) || !ehQuadroValido(g.firstBeatFrame)) erro(C.GRADE_INVALIDA, 'grid', 'grid deve ser null ou uma grade válida.');
    }
    const idsMarcador = new Set();
    if (!Array.isArray(m.markers)) erro(C.COLECAO_INVALIDA, 'markers', 'markers deve ser uma lista.');
    else {
        m.markers.forEach((/** @type {any} */ x, /** @type {number} */ i) => {
            if (!ehObjetoSimples(x) || !ehTexto(x.id) || idsMarcador.has(x.id)) erro(C.ID_INVALIDO, `markers[${i}].id`, 'Marcador precisa de id único não vazio.');
            else if (!ehQuadroValido(x.frame)) erro(C.QUADRO_INVALIDO, `markers[${i}].frame`, 'frame deve ser inteiro >= 0.');
            if (ehObjetoSimples(x)) idsMarcador.add(x.id);
        });
    }

    const idsEstado = new Set();
    if (!Array.isArray(m.states)) erro(C.COLECAO_INVALIDA, 'states', 'states deve ser uma lista.');
    else {
        m.states.forEach((/** @type {any} */ s, /** @type {number} */ i) => {
            const k = `states[${i}]`;
            if (!ehObjetoSimples(s) || !ehTexto(s.id)) return erro(C.ID_INVALIDO, k, 'Estado precisa de id não vazio.');
            if (idsEstado.has(s.id)) erro(C.ID_DUPLICADO, `${k}.id`, `Estado "${s.id}" duplicado.`);
            idsEstado.add(s.id);
            if (!ehObjetoSimples(s.gains)) return erro(C.CAMPO_INVALIDO, `${k}.gains`, 'gains deve ser um objeto.');
            for (const [camada, g] of Object.entries(s.gains)) {
                if (!idsCamada.has(camada)) erro(C.REFERENCIA_CAMADA_INEXISTENTE, `${k}.gains.${camada}`, `Canal "${camada}" não existe.`);
                if (typeof g !== 'number' || !Number.isFinite(g) || g < 0 || g > GANHO_MAXIMO_ESTADO) erro(C.GANHO_INVALIDO, `${k}.gains.${camada}`, 'Ganho deve ser finito e estar em 0..4.');
            }
        });
    }
    if (m.initialStateId !== null && !idsEstado.has(m.initialStateId)) erro(C.REFERENCIA_ESTADO_INEXISTENTE, 'initialStateId', 'initialStateId deve existir em states (o manifesto é sempre publicável).');
    if (m.exit !== null && !(ehObjetoSimples(m.exit) && idsEstado.has(m.exit.stateId))) erro(C.REFERENCIA_ESTADO_INEXISTENTE, 'exit.stateId', 'exit deve ser null ou apontar para um estado.');

    if (!Array.isArray(m.transitions)) erro(C.COLECAO_INVALIDA, 'transitions', 'transitions deve ser uma lista.');
    else {
        m.transitions.forEach((/** @type {any} */ t, /** @type {number} */ i) => {
            const k = `transitions[${i}]`;
            if (!ehObjetoSimples(t)) return erro(C.MANIFESTO_INVALIDO, k, 'Transição deve ser um objeto.');
            for (const ponta of ['from', 'to']) if (t[ponta] !== null && !idsEstado.has(t[ponta])) erro(C.REFERENCIA_ESTADO_INEXISTENTE, `${k}.${ponta}`, `Estado "${t[ponta]}" não existe.`);
            if (!ehQuadroValido(t.durationFrames) || Object.hasOwn(t, 'durationPulses')) erro(C.CAMPO_INVALIDO, `${k}.durationFrames`, 'A transição compilada usa só durationFrames inteiro >= 0.');
            if (!FRONTEIRAS.includes(t.boundary)) erro(C.CAMPO_INVALIDO, `${k}.boundary`, 'boundary inválido.');
            else if ((t.boundary === 'beat' || t.boundary === 'bar') && m.grid === null) erro(C.GRADE_AUSENTE, `${k}.boundary`, `A fronteira "${t.boundary}" exige grade.`);
            else if (t.boundary === 'marker' && !idsMarcador.has(t.markerId)) erro(C.REFERENCIA_MARCADOR_INEXISTENTE, `${k}.markerId`, `Marcador "${t.markerId}" não existe.`);
            if (!CURVAS.includes(t.curve)) erro(C.CAMPO_INVALIDO, `${k}.curve`, 'curve inválida.');
            if (!ehInteiroSeguro(t.priority)) erro(C.CAMPO_INVALIDO, `${k}.priority`, 'priority deve ser inteiro.');
        });
    }

    if (m.fallback !== null) {
        const f = m.fallback;
        if (!ehObjetoSimples(f) || !ehTexto(f.ref) || !ehTexto(f.hash)) erro(C.HASH_AUSENTE, 'fallback', 'fallback deve ser null ou ter ref e hash não vazios.');
        else {
            if (!idsEstado.has(f.stateId)) erro(C.REFERENCIA_ESTADO_INEXISTENTE, 'fallback.stateId', 'A reserva deve apontar para um estado.');
            if (!ehDuracaoQuadrosValida(f.channelCount)) erro(C.MANIFESTO_INVALIDO, 'fallback.channelCount', 'channelCount deve ser inteiro > 0.');
            if (!ehDuracaoQuadrosValida(f.frames) || (ehObjetoSimples(m.loop) && f.frames !== m.loop.endFrame - m.loop.startFrame)) erro(C.QUADROS_INCOERENTES, 'fallback.frames', 'A reserva deve ter exatamente a duração do loop.');
        }
    }
    return p;
}
