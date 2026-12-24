// @ts-check
// Validação da composição adaptativa (domínio puro). Nunca muta nem preenche padrões no `data` recebido.
// `estruturais`: rascunho inválido, não pode ser salvo. `publicacao`: rascunho salvável, publicação bloqueada.

import { ehObjetoSimples as ehObjetoEstrito } from '../studio/validacao.mjs';
import { ehInteiroSeguro, ehQuadroValido, ehTaxaAmostragemValida } from '../studio/tempo.mjs';
import { lerExtensaoInstrumentos } from '../studio/instrumentos/documento.mjs';
import {
    CHAVES_PROIBIDAS, CODIGOS_ADAPTATIVA as C, CURVAS, FALLBACKS_MARCADOR, FRONTEIRAS,
    GANHO_MAXIMO_CAMADA, GANHO_MAXIMO_ESTADO, MODOS_CAMADA, NAMESPACE_ADAPTATIVA, VERSAO_ESQUEMA_ADAPTATIVA,
} from './documento.mjs';
import { clonarProjeto } from '../studio/projeto.mjs';
import { verificarAlinhamento } from './camadas.mjs';
import { problemasEstruturaisRegras, problemasPublicacaoRegras } from './transicoes.mjs';

const BASE = `extensions.${NAMESPACE_ADAPTATIVA}.data`;
const ehObjetoSimples = /** @type {(v: unknown) => v is Record<string, any>} */ (ehObjetoEstrito);
const ehTexto = (/** @type {unknown} */ v) => typeof v === 'string' && v.trim().length > 0;
const ehPotenciaDe2 = (/** @type {unknown} */ v) => ehInteiroSeguro(v) && v >= 1 && v <= 64 && (v & (v - 1)) === 0;
const ehGanho = (/** @type {unknown} */ v, /** @type {number} */ max) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;

/**
 * @typedef {import('./documento.mjs').ProblemaAdaptativa} Problema
 * @typedef {{ estruturais: Problema[], publicacao: Problema[] }} ResultadoComposicao
 * @typedef {Object} ContextoComposicao
 * @property {any} [projeto] Documento do projeto (fontes, taxa, grupos IN03).
 * @property {Record<string, number>} [picosPorCamada] Pico linear amostral por camada, já com ganho de preparo 1.
 */

/** Varre chaves proibidas e blob: URLs, ignorando `advancedRules` (opaco). */
function varrer(/** @type {unknown} */ valor, /** @type {string} */ caminho, /** @type {Problema[]} */ out, prof = 0) {
    if (prof > 40) return;
    if (typeof valor === 'string') {
        if (valor.startsWith('blob:')) out.push({ codigo: C.CHAVE_PROIBIDA, caminho, mensagem: 'URLs blob: não são identidade durável.' });
    } else if (Array.isArray(valor)) valor.forEach((v, i) => varrer(v, `${caminho}[${i}]`, out, prof + 1));
    else if (ehObjetoSimples(valor)) {
        for (const [k, v] of Object.entries(valor)) {
            if (caminho === BASE && k === 'advancedRules') continue;
            if (CHAVES_PROIBIDAS.includes(k)) out.push({ codigo: C.CHAVE_PROIBIDA, caminho: `${caminho}.${k}`, mensagem: `A chave "${k}" (estado de UI, ensaio, job ou blob) não pertence à definição.` });
            else varrer(v, `${caminho}.${k}`, out, prof + 1);
        }
    }
}

/** @param {unknown} v @param {number} [prof] @returns {boolean} */
function ehJsonPuro(v, prof = 0) {
    if (prof > 40) return false;
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return true;
    if (typeof v === 'number') return Number.isFinite(v);
    if (Array.isArray(v)) return v.every((x) => ehJsonPuro(x, prof + 1));
    return ehObjetoSimples(v) && Object.values(v).every((x) => ehJsonPuro(x, prof + 1));
}

/**
 * @param {unknown} data
 * @param {ContextoComposicao} [contexto]
 * @returns {ResultadoComposicao}
 */
export function validarComposicao(data, contexto = {}) {
    /** @type {Problema[]} */ const est = [];
    /** @type {Problema[]} */ const pub = [];
    const e = (/** @type {string} */ codigo, /** @type {string} */ caminho, /** @type {string} */ mensagem) => void est.push({ codigo, caminho, mensagem });
    const w = (/** @type {string} */ codigo, /** @type {string} */ caminho, /** @type {string} */ mensagem) => void pub.push({ codigo, caminho, mensagem });
    if (!ehObjetoSimples(data)) {
        e(C.DADOS_INVALIDOS, BASE, 'data deve ser um objeto.');
        return { estruturais: est, publicacao: pub };
    }
    varrer(data, BASE, est);
    if (Object.hasOwn(data, 'advancedRules') && !ehJsonPuro(data.advancedRules)) e(C.REGRAS_AVANCADAS_INVALIDAS, `${BASE}.advancedRules`, 'advancedRules deve ser JSON puro (sem NaN, Infinity, undefined ou funções).');

    const projeto = contexto.projeto;
    /** @type {Map<string, number> | null} fonte -> quadros do projeto (ou NaN se desconhecido) */
    const fontes = ehObjetoSimples(projeto) && Array.isArray(projeto.sources)
        ? new Map(projeto.sources.filter(ehObjetoSimples).map((f) => [String(f.id), ehQuadroValido(f.projectFrames) ? f.projectFrames : NaN]))
        : null;
    /** @type {Set<string> | null} */
    let grupos = null;
    if (ehObjetoSimples(projeto)) {
        const ext = lerExtensaoInstrumentos(projeto);
        if (ext.estado === 'suportada') grupos = new Set(ext.dados.groups.map((g) => g.id));
    }

    /** Valida uma coleção de objetos com `id` único; devolve o conjunto de IDs válidos. */
    const colecao = (/** @type {string} */ nome, /** @type {(item: any, k: string) => void} */ cada) => {
        const ids = new Set();
        const lista = data[nome];
        if (!Array.isArray(lista)) return e(C.COLECAO_INVALIDA, `${BASE}.${nome}`, `${nome} deve ser uma lista.`), ids;
        lista.forEach((item, i) => {
            const k = `${BASE}.${nome}[${i}]`;
            if (!ehObjetoSimples(item)) return e(C.CAMPO_INVALIDO, k, 'Item deve ser um objeto.');
            if (!ehTexto(item.id)) e(C.ID_INVALIDO, `${k}.id`, 'id deve ser texto não vazio.');
            else if (ids.has(item.id)) e(C.ID_DUPLICADO, `${k}.id`, `id "${item.id}" duplicado em ${nome}.`);
            else ids.add(item.id);
            if (nome !== 'transitions' && typeof item.name !== 'string') e(C.CAMPO_INVALIDO, `${k}.name`, 'name deve ser texto.');
            cada(item, k);
        });
        return ids;
    };

    if (!ehTexto(data.id)) e(C.ID_INVALIDO, `${BASE}.id`, 'id deve ser texto não vazio.');
    if (!ehQuadroValido(data.revision)) e(C.CAMPO_INVALIDO, `${BASE}.revision`, 'revision deve ser inteiro >= 0.');
    if (data.groupId !== null && !ehTexto(data.groupId)) e(C.CAMPO_INVALIDO, `${BASE}.groupId`, 'groupId deve ser texto ou null.');
    else if (data.groupId !== null && grupos && !grupos.has(data.groupId)) e(C.REFERENCIA_GRUPO_INEXISTENTE, `${BASE}.groupId`, `Grupo "${data.groupId}" não existe em extensions.instrumentos.`);

    // Grade
    const g = data.grid;
    if (g !== null) {
        const k = `${BASE}.grid`;
        if (!ehObjetoSimples(g)) e(C.GRADE_INVALIDA, k, 'grid deve ser null ou um objeto.');
        else {
            if (typeof g.bpm !== 'number' || !Number.isFinite(g.bpm) || g.bpm <= 0) e(C.GRADE_INVALIDA, `${k}.bpm`, 'bpm deve ser finito e > 0.');
            if (!ehInteiroSeguro(g.numerator) || g.numerator < 1 || g.numerator > 64) e(C.GRADE_INVALIDA, `${k}.numerator`, 'numerator deve ser inteiro em 1..64.');
            if (!ehPotenciaDe2(g.denominator)) e(C.GRADE_INVALIDA, `${k}.denominator`, 'denominator deve ser potência de 2 em 1..64.');
            if (!ehPotenciaDe2(g.pulseUnit)) e(C.GRADE_INVALIDA, `${k}.pulseUnit`, 'pulseUnit deve ser potência de 2 em 1..64.');
            if (!ehQuadroValido(g.firstBeatFrame)) e(C.QUADRO_INVALIDO, `${k}.firstBeatFrame`, 'firstBeatFrame deve ser inteiro >= 0.');
        }
    } else if (data.grid === undefined) e(C.GRADE_INVALIDA, `${BASE}.grid`, 'grid deve ser null ou um objeto.');

    const marcadores = colecao('markers', (m, k) => {
        if (!ehQuadroValido(m.frame)) e(C.QUADRO_INVALIDO, `${k}.frame`, 'frame deve ser inteiro >= 0.');
    });

    // Loop
    const l = data.loop;
    const loop = ehObjetoSimples(l) && ehQuadroValido(l.startFrame) && ehQuadroValido(l.endFrame) && l.endFrame > l.startFrame ? l : null;
    if (l !== null && !loop) e(C.INTERVALO_INVALIDO, `${BASE}.loop`, 'loop deve ser null ou [startFrame, endFrame) inteiro com endFrame > startFrame.');

    // Camadas
    const camadas = colecao('layers', (c, k) => {
        if (c.sourceId !== null && !ehTexto(c.sourceId)) e(C.CAMPO_INVALIDO, `${k}.sourceId`, 'sourceId deve ser texto ou null.');
        else if (c.sourceId !== null && fontes && !fontes.has(c.sourceId)) e(C.REFERENCIA_FONTE_INEXISTENTE, `${k}.sourceId`, `Fonte "${c.sourceId}" não existe no projeto.`);
        if (!ehGanho(c.gain, GANHO_MAXIMO_CAMADA)) e(C.GANHO_INVALIDO, `${k}.gain`, `gain deve ser linear, finito e estar em 0..${GANHO_MAXIMO_CAMADA}.`);
        if (!MODOS_CAMADA.includes(c.mode)) e(C.CAMPO_INVALIDO, `${k}.mode`, 'mode deve ser "additive" ou "exclusive".');
        else if (c.mode === 'exclusive' && !ehTexto(c.exclusiveGroupId)) e(C.COMBINACAO_INVALIDA, `${k}.exclusiveGroupId`, 'Camada exclusive exige exclusiveGroupId.');
        else if (c.mode === 'additive' && c.exclusiveGroupId !== undefined) e(C.COMBINACAO_INVALIDA, `${k}.exclusiveGroupId`, 'Camada additive não pode ter exclusiveGroupId.');
        if (c.offsetFrames !== undefined && !ehQuadroValido(c.offsetFrames)) e(C.QUADRO_INVALIDO, `${k}.offsetFrames`, 'offsetFrames deve ser inteiro >= 0.');
        const a = c.analysis;
        if (a !== undefined) {
            if (!ehObjetoSimples(a)) e(C.CAMPO_INVALIDO, `${k}.analysis`, 'analysis deve ser um objeto.');
            else {
                if (!ehTexto(a.sourceHash)) e(C.CAMPO_INVALIDO, `${k}.analysis.sourceHash`, 'sourceHash deve ser texto não vazio.');
                if (!ehTaxaAmostragemValida(a.sampleRate)) e(C.CAMPO_INVALIDO, `${k}.analysis.sampleRate`, 'sampleRate deve ser inteiro positivo.');
                if (!ehQuadroValido(a.frames)) e(C.QUADRO_INVALIDO, `${k}.analysis.frames`, 'frames deve ser inteiro >= 0.');
                if (!ehInteiroSeguro(a.channels) || a.channels < 1 || a.channels > 32) e(C.CAMPO_INVALIDO, `${k}.analysis.channels`, 'channels deve ser inteiro em 1..32.');
                if (typeof a.peak !== 'number' || !Number.isFinite(a.peak) || a.peak < 0) e(C.CAMPO_INVALIDO, `${k}.analysis.peak`, 'peak deve ser finito >= 0.');
            }
        }
    });

    // Estados
    const estados = colecao('states', (s, k) => {
        if (s.icon !== null && typeof s.icon !== 'string') e(C.CAMPO_INVALIDO, `${k}.icon`, 'icon deve ser texto ou null.');
        if (!ehObjetoSimples(s.gains)) return e(C.CAMPO_INVALIDO, `${k}.gains`, 'gains deve ser um objeto layerId -> ganho linear.');
        for (const [camada, v] of Object.entries(s.gains)) {
            if (!camadas.has(camada)) e(C.REFERENCIA_CAMADA_INEXISTENTE, `${k}.gains.${camada}`, `Camada "${camada}" não existe.`);
            if (!ehGanho(v, GANHO_MAXIMO_ESTADO)) e(C.GANHO_INVALIDO, `${k}.gains.${camada}`, `Ganho deve ser linear, finito e estar em 0..${GANHO_MAXIMO_ESTADO}.`);
        }
    });

    const refEstado = (/** @type {unknown} */ id, /** @type {string} */ k) => {
        if (id !== null && !estados.has(id)) e(C.REFERENCIA_ESTADO_INEXISTENTE, k, `Estado "${id}" não existe.`);
    };
    if (data.initialStateId !== null && !ehTexto(data.initialStateId)) e(C.CAMPO_INVALIDO, `${BASE}.initialStateId`, 'initialStateId deve ser texto ou null.');
    else if (data.initialStateId !== undefined) refEstado(data.initialStateId, `${BASE}.initialStateId`);
    else e(C.CAMPO_INVALIDO, `${BASE}.initialStateId`, 'initialStateId deve ser texto ou null.');
    if (data.exit !== null) {
        if (!ehObjetoSimples(data.exit) || !ehTexto(data.exit.stateId)) e(C.CAMPO_INVALIDO, `${BASE}.exit`, 'exit deve ser null ou { stateId }.');
        else refEstado(data.exit.stateId, `${BASE}.exit.stateId`);
    }

    // Transições
    colecao('transitions', (t, k) => {
        for (const ponta of ['from', 'to']) {
            if (t[ponta] !== null && !ehTexto(t[ponta])) e(C.CAMPO_INVALIDO, `${k}.${ponta}`, `${ponta} deve ser id de estado ou null (curinga).`);
            else refEstado(t[ponta], `${k}.${ponta}`);
        }
        const marcador = t.boundary === 'marker';
        if (!FRONTEIRAS.includes(t.boundary)) e(C.CAMPO_INVALIDO, `${k}.boundary`, 'boundary deve ser now, beat, bar, marker ou cycle.');
        if (marcador && !ehTexto(t.markerId)) e(C.COMBINACAO_INVALIDA, `${k}.markerId`, 'boundary marker exige markerId.');
        else if (marcador && !marcadores.has(t.markerId)) e(C.REFERENCIA_MARCADOR_INEXISTENTE, `${k}.markerId`, `Marcador "${t.markerId}" não existe.`);
        else if (!marcador && t.markerId !== undefined) e(C.COMBINACAO_INVALIDA, `${k}.markerId`, 'markerId só vale com boundary marker.');
        if (t.markerFallback !== undefined && !marcador) e(C.COMBINACAO_INVALIDA, `${k}.markerFallback`, 'markerFallback só vale com boundary marker.');
        else if (t.markerFallback !== undefined && !FALLBACKS_MARCADOR.includes(t.markerFallback)) e(C.CAMPO_INVALIDO, `${k}.markerFallback`, 'markerFallback deve ser "cycle" ou "error".');
        const temF = t.durationFrames !== undefined;
        const temP = t.durationPulses !== undefined;
        if (temF === temP) e(C.COMBINACAO_INVALIDA, `${k}.durationFrames`, 'Informe exatamente um entre durationFrames e durationPulses.');
        if (temF && !ehQuadroValido(t.durationFrames)) e(C.QUADRO_INVALIDO, `${k}.durationFrames`, 'durationFrames deve ser inteiro >= 0.');
        if (temP && (typeof t.durationPulses !== 'number' || !Number.isFinite(t.durationPulses) || t.durationPulses < 0)) e(C.CAMPO_INVALIDO, `${k}.durationPulses`, 'durationPulses deve ser finito >= 0.');
        if (!CURVAS.includes(t.curve)) e(C.CAMPO_INVALIDO, `${k}.curve`, 'curve deve ser "linear" ou "potencia-constante".');
        if (!ehInteiroSeguro(t.priority)) e(C.CAMPO_INVALIDO, `${k}.priority`, 'priority deve ser inteiro.');
    });

    est.push(...problemasEstruturaisRegras(data.transitions));
    if (est.length > 0) return { estruturais: est, publicacao: pub };

    // ---- Publicação (dados já estruturalmente válidos) ----
    /** @type {any[]} */ const cams = data.layers;
    /** @type {any[]} */ const ests = data.states;
    if (cams.length === 0) w(C.SEM_CAMADAS, `${BASE}.layers`, 'Publicar exige ao menos uma camada.');
    if (ests.length === 0) w(C.SEM_ESTADOS, `${BASE}.states`, 'Publicar exige ao menos um estado.');
    if (data.initialStateId === null) w(C.ESTADO_INICIAL_AUSENTE, `${BASE}.initialStateId`, 'Publicar exige um estado inicial.');
    if (!loop) w(C.LOOP_AUSENTE, `${BASE}.loop`, 'Publicar exige um loop definido.');
    cams.forEach((c, i) => {
        if (c.sourceId === null) w(C.CAMADA_SEM_FONTE, `${BASE}.layers[${i}].sourceId`, `A camada "${c.name}" não tem fonte.`);
        else {
            const a = c.analysis;
            const k = `${BASE}.layers[${i}]`;
            if (a === undefined) w(C.CAMADA_NAO_ANALISADA, `${k}.analysis`, `A camada "${c.name}" ainda não foi medida após decodificar.`);
            else if (projeto && fontes) {
                const fonte = projeto.sources.find((/** @type {any} */ f) => f?.id === c.sourceId);
                if (fonte && fonte.hash !== a.sourceHash) w(C.ANALISE_DESATUALIZADA, `${k}.analysis.sourceHash`, `A medição da camada "${c.name}" é de outra versão da fonte.`);
                if (a.sampleRate !== projeto.sampleRate) w(C.TAXA_DIVERGENTE, `${k}.analysis.sampleRate`, `A medição está a ${a.sampleRate} Hz e o projeto a ${projeto.sampleRate} Hz.`);
            }
        }
    });
    if (projeto) pub.push(...verificarAlinhamento(data, projeto));
    pub.push(...problemasPublicacaoRegras(/** @type {any} */ (data)));
    /** @type {any[]} */ const trans = data.transitions;
    trans.forEach((t, i) => {
        const k = `${BASE}.transitions[${i}]`;
        if (!data.grid && (t.boundary === 'beat' || t.boundary === 'bar')) w(C.GRADE_AUSENTE, `${k}.boundary`, `A fronteira "${t.boundary}" exige grade.`);
        if (!data.grid && t.durationPulses !== undefined) w(C.GRADE_AUSENTE, `${k}.durationPulses`, 'Duração em pulsos exige grade.');
        if (t.boundary === 'marker' && loop && (t.markerFallback ?? 'error') === 'error') {
            const m = data.markers.find((/** @type {any} */ x) => x.id === t.markerId);
            if (m.frame < loop.startFrame || m.frame >= loop.endFrame) w(C.MARCADOR_FORA_DO_LOOP, `${k}.markerId`, `O marcador "${m.name}" está fora do loop e não há fallback: a fronteira pode ficar indefinida.`);
        }
    });
    const picos = contexto.picosPorCamada ?? {};
    ests.forEach((s, i) => {
        const k = `${BASE}.states[${i}]`;
        /** @type {Map<string, string[]>} */ const porGrupo = new Map();
        let soma = 0;
        for (const [id, ganho] of Object.entries(s.gains)) {
            const c = cams.find((x) => x.id === id);
            if (ganho > 0 && c.mode === 'exclusive') porGrupo.set(c.exclusiveGroupId, [...(porGrupo.get(c.exclusiveGroupId) ?? []), id]);
            const pico = picos[id] ?? c.analysis?.peak;
            if (typeof pico === 'number') soma += /** @type {number} */ (ganho) * c.gain * pico;
        }
        for (const [grupo, ids] of porGrupo) if (ids.length > 1) w(C.EXCLUSIVAS_SOBREPOSTAS, `${k}.gains`, `Camadas exclusivas do grupo "${grupo}" soam juntas: ${ids.join(', ')}.`);
        if (soma > 1) w(C.PICO_SOMA_EXCEDE, k, `A soma dos picos do estado "${s.name}" é ${soma.toFixed(3)} (> 1).`);
    });
    return { estruturais: est, publicacao: pub };
}

/** @param {ResultadoComposicao} resultado */
export function podePublicar(resultado) {
    return resultado.estruturais.length === 0 && resultado.publicacao.every((p) => p.aviso);
}

// ---------------------------------------------------------------------------
// Leitura protegida
// ---------------------------------------------------------------------------

/**
 * Lê `extensions.adaptativa`. Sem extensão = `ausente` (não é erro); `schemaVersion` futura devolve o envelope
 * opaco sem validar; `valida` traz também os avisos que só bloqueiam a publicação. Não muta o documento.
 * @param {unknown} documento
 * @returns {import('./documento.mjs').ResultadoLeituraAdaptativa}
 */
export function lerExtensaoAdaptativa(documento) {
    /** @param {string} codigo @param {string} caminho @param {string} mensagem */
    const invalida = (codigo, caminho, mensagem) => ({ estado: /** @type {const} */ ('invalida'), problemas: [{ codigo, caminho, mensagem }] });
    if (!ehObjetoSimples(documento)) return invalida(C.DOCUMENTO_INVALIDO, '$', 'O documento do projeto deve ser um objeto JSON.');
    const extensoes = documento.extensions;
    if (extensoes === undefined) return { estado: 'ausente' };
    if (!ehObjetoSimples(extensoes)) return invalida(C.EXTENSAO_INVALIDA, 'extensions', 'extensions deve ser um objeto.');
    if (!Object.hasOwn(extensoes, NAMESPACE_ADAPTATIVA)) return { estado: 'ausente' };

    const caminho = `extensions.${NAMESPACE_ADAPTATIVA}`;
    const envelope = extensoes[NAMESPACE_ADAPTATIVA];
    if (!ehObjetoSimples(envelope)) return invalida(C.EXTENSAO_INVALIDA, caminho, 'A extensão adaptativa deve ser um envelope com schemaVersion e data.');
    if (!ehInteiroSeguro(envelope.schemaVersion) || envelope.schemaVersion < 1) {
        return invalida(C.EXTENSAO_INVALIDA, `${caminho}.schemaVersion`, 'schemaVersion deve ser um inteiro seguro >= 1.');
    }
    if (!Object.hasOwn(envelope, 'data')) return invalida(C.EXTENSAO_INVALIDA, `${caminho}.data`, 'O envelope deve conter data.');
    if (envelope.schemaVersion > VERSAO_ESQUEMA_ADAPTATIVA) {
        return { estado: 'futura', somenteLeitura: true, envelope: { schemaVersion: envelope.schemaVersion, data: clonarProjeto(envelope.data) } };
    }
    const { estruturais, publicacao } = validarComposicao(envelope.data, { projeto: documento });
    if (estruturais.length > 0) return { estado: 'invalida', problemas: estruturais };
    return {
        estado: 'valida',
        envelope: /** @type {import('./documento.mjs').EnvelopeAdaptativa} */ (clonarProjeto({ schemaVersion: envelope.schemaVersion, data: envelope.data })),
        avisosPublicacao: publicacao,
    };
}
