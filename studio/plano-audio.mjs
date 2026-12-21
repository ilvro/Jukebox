// @ts-check
// Plano comum de eventos de áudio do Studio (ST07a), para a prévia e o render. Domínio puro, em quadros inteiros.

import { DISPONIBILIDADE_FONTE } from './projeto.mjs';
import { estimarBytesPcm } from './recursos.mjs';
import { criarCurvaDoClipe, recortarCurva } from './curvas.mjs';
import { pontosDoParametro } from './automacao.mjs';
import { CATALOGO_EFEITOS, efeitoHabilitado, resolverParametros, resumoDaCadeia } from './efeitos-catalogo.mjs';
import { ehIntervaloValido, intersecaoIntervalos } from './tempo.mjs';

export const MODO_PLANO = Object.freeze({
    ESCUTA: /** @type {const} */ ('escuta'),
    PUBLICACAO: /** @type {const} */ ('publicacao'),
});

export const CODIGOS_PLANO = Object.freeze({
    INTERVALO_INVALIDO: 'INTERVALO_INVALIDO',
    MODO_INVALIDO: 'MODO_INVALIDO',
    FONTE_AUSENTE: 'FONTE_AUSENTE',
    FONTE_INDISPONIVEL: 'FONTE_INDISPONIVEL',
    PISTA_AUSENTE: 'PISTA_AUSENTE',
    EFEITO_BLOQUEADO: 'EFEITO_BLOQUEADO',
});

export const MOTIVO_OMISSAO = Object.freeze({
    MUDO: 'mudo',
    FORA_DO_SOLO: 'fora-do-solo',
});

/**
 * @typedef {import('./curvas.mjs').CurvaClipe} CurvaClipe
 *
 * @typedef {Object} EventoAudio
 * @property {string} clipId
 * @property {string} sourceId
 * @property {string} trackId
 * @property {number} inicioFrame Início relativo à origem da seleção (>= 0; silêncio inicial preservado).
 * @property {number} offsetFonteFrame Offset na variante da fonte (quadros do projeto).
 * @property {number} duracaoFrames
 * @property {CurvaClipe} curva Curva em quadros locais ao evento (0 = `inicioFrame`).
 * @property {number} canais Canais da fonte (1 ou 2).
 * @property {{ id: string, gain: number, pan: number, grupos: { id: string, gain: number }[] }} pista
 *   `grupos`: ancestrais do mais próximo da pista até a raiz.
 *
 * @typedef {Object} PistaDoPlano
 * @property {string} id
 * @property {number} gain
 * @property {number} pan
 * @property {number} canais Canais do barramento da pista: máximo dos canais das fontes dos seus eventos, limitado a 2.
 * @property {{ id: string, gain: number }[]} grupos Ancestrais do mais próximo até a raiz.
 * @property {{ gain: PontoAutomacao[], pan: PontoAutomacao[] }} automacao Pontos da pista por parâmetro, ordenados, com
 *   `frame` relativo à origem da seleção (pode ser negativo). `gain`/`pan` da pista são o valor base.
 *
 * @property {import('./efeitos-catalogo.mjs').EfeitoDoPlano[]} efeitos Cadeia ativa (sem bypass), depois de ganho/pan e antes dos grupos.
 * @property {number} latenciaFrames Atraso conhecido da cadeia; o grafo adianta a pista por esse valor, sem mexer nos clipes.
 *
 * @typedef {import('./automacao.mjs').PontoAutomacao} PontoAutomacao
 *
 * @typedef {Object} ProblemaPlano
 * @property {string} codigo
 * @property {string} clipId
 * @property {string} sourceId
 * @property {string} mensagem
 * @property {string} [disponibilidade]
 * @property {string} [trackId] Só em `EFEITO_BLOQUEADO` (com `clipId` e `sourceId` vazios).
 * @property {string} [efeitoId]
 *
 * @typedef {Object} RecursosPlano
 * @property {string[]} fontesPin Fontes a fixar no cache PCM antes de tocar (ordem de primeiro uso).
 * @property {{ sourceId: string, quadros: number, canais: number, bytes: number | null }[]} porFonte
 * @property {number} bytesPcmEstimados Soma das estimativas Float32 das fontes fixadas.
 *
 * @typedef {Object} PlanoAudio
 * @property {true} ok
 * @property {'escuta' | 'publicacao'} modo
 * @property {number} sampleRate
 * @property {number} inicioFrame Início absoluto da seleção na timeline.
 * @property {number} fimFrame
 * @property {number} duracaoFrames `fimFrame - inicioFrame`.
 * @property {EventoAudio[]} eventos Ordenados por início, pista e clipe.
 * @property {PistaDoPlano[]} pistas Pistas com eventos, na ordem do documento (barramentos do grafo).
 * @property {{ clipId: string, trackId: string, motivo: string }[]} omitidos Clipes na seleção que não soam.
 * @property {ProblemaPlano[]} problemas
 * @property {boolean} bloqueado `true` quando há problema; a render deve recusar.
 * @property {RecursosPlano} recursos
 *
 * @typedef {{ ok: false, erro: { codigo: string, mensagem: string } }} PlanoRecusado
 */

/**
 * Compila os eventos de áudio audíveis em `[inicioFrame, fimFrame)`.
 * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @param {{
 *   inicioFrame: number,
 *   fimFrame: number,
 *   modo: 'escuta' | 'publicacao',
 *   solo?: Iterable<string>,
 *   mudoPrivado?: Iterable<string>,
 *   disponibilidade?: Record<string, string> | Map<string, string>,
 * }} opcoes
 * @returns {PlanoAudio | PlanoRecusado}
 */
export function compilarPlano(projeto, opcoes) {
    const { inicioFrame, fimFrame, modo } = opcoes;
    if (modo !== MODO_PLANO.ESCUTA && modo !== MODO_PLANO.PUBLICACAO) {
        return recusa(CODIGOS_PLANO.MODO_INVALIDO, `Modo desconhecido: ${String(modo)}`);
    }
    if (!ehIntervaloValido(inicioFrame, fimFrame) || fimFrame <= inicioFrame) {
        return recusa(CODIGOS_PLANO.INTERVALO_INVALIDO, 'A seleção precisa ser um intervalo [início, fim) não vazio em quadros.');
    }

    const fontes = new Map(projeto.sources.map((f) => [f.id, f]));
    const pistas = new Map(projeto.tracks.map((p) => [p.id, p]));
    const grupos = new Map(projeto.groups.map((g) => [g.id, g]));
    const ordemPista = new Map(projeto.tracks.map((p, i) => [p.id, i]));
    const solo = modo === MODO_PLANO.ESCUTA && opcoes.solo ? new Set(opcoes.solo) : new Set();
    // Mudo privado (monitoração, fora do documento): como o solo, só vale na escuta e nunca na publicação.
    const mudoPrivado = modo === MODO_PLANO.ESCUTA && opcoes.mudoPrivado ? new Set(opcoes.mudoPrivado) : new Set();
    const consultarDisp = (/** @type {string} */ id) =>
        opcoes.disponibilidade instanceof Map ? opcoes.disponibilidade.get(id) : opcoes.disponibilidade?.[id];

    /** @type {EventoAudio[]} */
    const eventos = [];
    /** @type {PlanoAudio['omitidos']} */
    const omitidos = [];
    /** @type {ProblemaPlano[]} */
    const problemas = [];

    for (const clipe of projeto.clips) {
        const fim = clipe.startFrame + clipe.durationFrames;
        const inter = intersecaoIntervalos(inicioFrame, fimFrame, clipe.startFrame, fim);
        if (!inter) continue;

        const pista = pistas.get(clipe.trackId);
        if (!pista) {
            problemas.push({ codigo: CODIGOS_PLANO.PISTA_AUSENTE, clipId: clipe.id, sourceId: clipe.sourceId, mensagem: `Pista ${clipe.trackId} não existe.` });
            continue;
        }

        // Cadeia de grupos ancestrais (do mais próximo à raiz), com guarda contra ciclo.
        /** @type {{ id: string, gain: number, muted: boolean }[]} */
        const cadeia = [];
        const visitados = new Set();
        for (let id = pista.parentGroupId; id && !visitados.has(id); ) {
            visitados.add(id);
            const g = grupos.get(id);
            if (!g) break;
            cadeia.push({ id: g.id, gain: g.gain, muted: g.muted });
            id = g.parentGroupId;
        }

        if (pista.muted || mudoPrivado.has(pista.id) || cadeia.some((g) => g.muted)) {
            omitidos.push({ clipId: clipe.id, trackId: pista.id, motivo: MOTIVO_OMISSAO.MUDO });
            continue;
        }
        if (solo.size > 0 && !solo.has(pista.id)) {
            omitidos.push({ clipId: clipe.id, trackId: pista.id, motivo: MOTIVO_OMISSAO.FORA_DO_SOLO });
            continue;
        }

        const fonte = fontes.get(clipe.sourceId);
        if (!fonte) {
            problemas.push({ codigo: CODIGOS_PLANO.FONTE_AUSENTE, clipId: clipe.id, sourceId: clipe.sourceId, mensagem: `Fonte ${clipe.sourceId} não está no projeto.` });
            continue;
        }
        const disp = consultarDisp(fonte.id) ?? fonte.availability;
        if (disp !== DISPONIBILIDADE_FONTE.DISPONIVEL) {
            problemas.push({
                codigo: CODIGOS_PLANO.FONTE_INDISPONIVEL,
                clipId: clipe.id,
                sourceId: fonte.id,
                disponibilidade: disp,
                mensagem: `Fonte ${fonte.id} sem mídia disponível (${disp}).`,
            });
            continue;
        }

        const deslocamento = inter.inicioFrame - clipe.startFrame;
        eventos.push({
            clipId: clipe.id,
            sourceId: fonte.id,
            trackId: pista.id,
            inicioFrame: inter.inicioFrame - inicioFrame,
            offsetFonteFrame: clipe.sourceOffsetFrame + deslocamento,
            duracaoFrames: inter.fimFrame - inter.inicioFrame,
            canais: fonte.channels,
            curva: recortarCurva(criarCurvaDoClipe(clipe, { tipoFadeIn: clipe.fadeInCurve, tipoFadeOut: clipe.fadeOutCurve }), deslocamento),
            pista: { id: pista.id, gain: pista.gain, pan: pista.pan, grupos: cadeia.map((g) => ({ id: g.id, gain: g.gain })) },
        });
    }

    eventos.sort(
        (a, b) =>
            a.inicioFrame - b.inicioFrame ||
            (ordemPista.get(a.trackId) ?? 0) - (ordemPista.get(b.trackId) ?? 0) ||
            (a.clipId < b.clipId ? -1 : a.clipId > b.clipId ? 1 : 0)
    );

    /** @type {Map<string, PistaDoPlano>} */
    const mapaPistas = new Map();
    for (const e of eventos) {
        const atual = mapaPistas.get(e.trackId);
        const canais = Math.min(2, Math.max(1, e.canais));
        if (atual) atual.canais = Math.max(atual.canais, canais);
        else {
            const pontos = /** @type {import('./projeto.mjs').PistaProjeto} */ (pistas.get(e.trackId)).automation;
            const relativos = (/** @type {'gain' | 'pan'} */ nome) => pontosDoParametro(pontos, nome).map((p) => ({ ...p, frame: p.frame - inicioFrame }));
            mapaPistas.set(e.trackId, { id: e.pista.id, gain: e.pista.gain, pan: e.pista.pan, canais, grupos: e.pista.grupos, automacao: { gain: relativos('gain'), pan: relativos('pan') }, efeitos: [], latenciaFrames: 0 });
        }
    }
    for (const [trackId, pistaPlano] of mapaPistas) {
        for (const ef of /** @type {import('./projeto.mjs').PistaProjeto} */ (pistas.get(trackId)).effects ?? []) {
            const e = /** @type {import('./efeitos-catalogo.mjs').EfeitoDocumento} */ (ef);
            if (e.bypass) continue;
            if (efeitoHabilitado(e.tipo)) {
                pistaPlano.efeitos.push({ id: e.id, tipo: e.tipo, parametros: resolverParametros(e.tipo, e.parametros) });
                continue;
            }
            const c = CATALOGO_EFEITOS[e.tipo];
            problemas.push({
                codigo: CODIGOS_PLANO.EFEITO_BLOQUEADO, clipId: '', sourceId: '', trackId, efeitoId: e.id,
                mensagem: `Efeito "${c?.nome ?? e.tipo}" da pista ${trackId} está bloqueado: ${c?.motivoBloqueio ?? 'tipo desconhecido'}`,
            });
        }
        pistaPlano.latenciaFrames = resumoDaCadeia(pistaPlano.efeitos, projeto.sampleRate).latenciaFrames;
    }
    const pistasPlano = projeto.tracks.filter((p) => mapaPistas.has(p.id)).map((p) => /** @type {PistaDoPlano} */ (mapaPistas.get(p.id)));

    const fontesPin = [...new Set(eventos.map((e) => e.sourceId))];
    const porFonte = fontesPin.map((id) => {
        const f = /** @type {import('./projeto.mjs').FonteProjeto} */ (fontes.get(id));
        return { sourceId: id, quadros: f.projectFrames, canais: f.channels, bytes: estimarBytesPcm(f.projectFrames, f.channels) };
    });

    return {
        ok: true,
        modo,
        sampleRate: projeto.sampleRate,
        inicioFrame,
        fimFrame,
        duracaoFrames: fimFrame - inicioFrame,
        eventos,
        pistas: pistasPlano,
        omitidos,
        problemas,
        bloqueado: problemas.length > 0,
        recursos: { fontesPin, porFonte, bytesPcmEstimados: porFonte.reduce((s, f) => s + (f.bytes ?? 0), 0) },
    };
}

/**
 * @param {string} codigo
 * @param {string} mensagem
 * @returns {PlanoRecusado}
 */
function recusa(codigo, mensagem) {
    return { ok: false, erro: { codigo, mensagem } };
}

/**
 * Indica se o barramento da pista precisa de `StereoPannerNode`: pan diferente de zero, ou fonte mono
 * (a lei de pan de potência constante também define o centro mono, -3 dB por canal).
 * Barramento estéreo com pan 0 e sem automação de pan é identidade e dispensa o nó.
 * @param {{ pan: number, canais: number, automacao?: { pan: unknown[] } }} pista
 * @returns {boolean}
 */
export function pistaPrecisaPanner(pista) {
    return pista.pan !== 0 || pista.canais === 1 || (pista.automacao?.pan.length ?? 0) > 0;
}

/**
 * Isola um alvo do plano para render de stems: a mix inteira, uma pista ou um grupo (com todas as pistas
 * descendentes). Origem, duração e roteamento (ganho/pan da pista e grupos ancestrais) permanecem os do plano,
 * então a soma dos stems de pistas disjuntas reproduz a mix. Alvo sem eventos gera plano silencioso.
 * @param {PlanoAudio} plano
 * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @param {{ tipo: 'mix' } | { tipo: 'pista', id: string } | { tipo: 'grupo', id: string }} alvo
 * @returns {PlanoAudio | PlanoRecusado}
 */
export function isolarAlvo(plano, projeto, alvo) {
    if (alvo.tipo === 'mix') return plano;
    /** @type {(p: PistaDoPlano) => boolean} */
    let pertence;
    if (alvo.tipo === 'pista') {
        if (!projeto.tracks.some((p) => p.id === alvo.id)) return recusa(CODIGOS_PLANO.PISTA_AUSENTE, `Pista ${alvo.id} não existe.`);
        pertence = (p) => p.id === alvo.id;
    } else if (alvo.tipo === 'grupo') {
        if (!projeto.groups.some((g) => g.id === alvo.id)) return recusa(CODIGOS_PLANO.PISTA_AUSENTE, `Grupo ${alvo.id} não existe.`);
        pertence = (p) => p.grupos.some((g) => g.id === alvo.id);
    } else {
        return recusa(CODIGOS_PLANO.MODO_INVALIDO, 'Alvo de render desconhecido.');
    }
    const pistas = plano.pistas.filter(pertence);
    const ids = new Set(pistas.map((p) => p.id));
    const eventos = plano.eventos.filter((e) => ids.has(e.trackId));
    const fontesPin = [...new Set(eventos.map((e) => e.sourceId))];
    const porFonte = plano.recursos.porFonte.filter((f) => fontesPin.includes(f.sourceId));
    return {
        ...plano,
        eventos,
        pistas,
        omitidos: plano.omitidos.filter((o) => ids.has(o.trackId)),
        recursos: { fontesPin, porFonte, bytesPcmEstimados: porFonte.reduce((s, f) => s + (f.bytes ?? 0), 0) },
    };
}

/**
 * Texto de recusa quando o plano tem clipes sem mídia (`plano.bloqueado`).
 * @param {{ problemas: ProblemaPlano[] }} plano
 * @returns {string}
 */
export function mensagemPlanoBloqueado(plano) {
    const efeitos = plano.problemas.filter((p) => p.codigo === CODIGOS_PLANO.EFEITO_BLOQUEADO);
    if (efeitos.length === plano.problemas.length) return `Há ${efeitos.length} efeito(s) incompatível(is) com prévia e render: ${efeitos[0].mensagem}`;
    const midia = plano.problemas.filter((p) => p.codigo !== CODIGOS_PLANO.EFEITO_BLOQUEADO);
    return `Há ${midia.length} clipe(s) sem mídia disponível: ${midia[0].mensagem}`;
}

/**
 * Quadros que a saída precisa ALÉM da seleção para conter a cauda da cadeia de cada pista (último evento da pista
 * mais a cauda acumulada, limitada a 30 s). Só o áudio da seleção gera cauda; clipes depois do fim não entram.
 * @param {PlanoAudio} plano
 * @returns {{ frames: number, segundos: number, truncada: boolean }}
 */
export function calcularCauda(plano) {
    let frames = 0;
    let truncada = false;
    for (const pista of plano.pistas) {
        if (pista.efeitos.length === 0) continue;
        const r = resumoDaCadeia(pista.efeitos, plano.sampleRate);
        const ultimoFim = Math.max(...plano.eventos.filter((e) => e.trackId === pista.id).map((e) => e.inicioFrame + e.duracaoFrames));
        const extra = ultimoFim + Math.ceil(r.caudaSegundos * plano.sampleRate) - plano.duracaoFrames;
        if (extra > 0) truncada ||= r.caudaTruncada;
        frames = Math.max(frames, extra);
    }
    return { frames, segundos: frames / plano.sampleRate, truncada };
}
