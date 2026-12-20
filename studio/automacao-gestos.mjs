// @ts-check
// Planejamento puro da edição de envelopes de automação: criar, mover, apagar e editar pontos viram
// comandos de `comandos.mjs` (mover vários = um `lote`, um passo de desfazer). Nada aqui grava.

import { TIPOS_COMANDO } from './comandos.mjs';
import { CODIGOS_GESTO } from './gestos.mjs';
import {
    INTERPOLACOES_AUTOMACAO,
    PARAMETROS_AUTOMACAO,
    avaliarVertices,
    ehValorAutomacaoValido,
    pontosDoParametro,
    verticesDaAutomacao,
} from './automacao.mjs';
import { ehQuadroValido } from './tempo.mjs';

export const CODIGOS_AUTOMACAO_GESTO = Object.freeze({
    PISTA_INEXISTENTE: 'PISTA_INEXISTENTE',
    PONTO_INEXISTENTE: 'PONTO_INEXISTENTE',
    COLISAO: 'COLISAO',
});

/** Faixa de valores desenhada na lane; o ganho acima do máximo é só recortado na vista. */
export const FAIXA_AUTOMACAO = Object.freeze({
    gain: Object.freeze({ min: 0, max: 2 }),
    pan: Object.freeze({ min: -1, max: 1 }),
});

/** @typedef {import('./projeto.mjs').ProjetoStudioV1} Projeto */
/** @typedef {import('./automacao.mjs').PontoAutomacao} Ponto */
/** @typedef {'gain' | 'pan'} Parametro */

/** @param {string} codigo @param {string} mensagem */
function recusa(codigo, mensagem) {
    return { ok: /** @type {const} */ (false), erro: { codigo, mensagem } };
}

/** @param {Record<string, any>} comandos */
function lote(comandos) {
    return comandos.length === 1 ? comandos[0] : { tipo: TIPOS_COMANDO.LOTE, comandos };
}

const arredondar = (/** @type {number} */ v) => Math.round(v * 1000) / 1000;

/** @param {Parametro} parametro @param {number} valor @param {number} altura */
export function valorParaY(parametro, valor, altura) {
    const { min, max } = FAIXA_AUTOMACAO[parametro];
    return (1 - (Math.min(max, Math.max(min, valor)) - min) / (max - min)) * altura;
}

/** Valor sob um y (recortado à lane e arredondado a 3 casas). */
export function yParaValor(/** @type {Parametro} */ parametro, /** @type {number} */ y, /** @type {number} */ altura) {
    const { min, max } = FAIXA_AUTOMACAO[parametro];
    return arredondar(min + (1 - Math.min(altura, Math.max(0, y)) / altura) * (max - min));
}

/**
 * @param {Projeto} projeto
 * @param {string} pistaId
 * @param {string} parametro
 */
function localizar(projeto, pistaId, parametro) {
    const pista = projeto.tracks.find((p) => p.id === pistaId);
    if (!pista) return recusa(CODIGOS_AUTOMACAO_GESTO.PISTA_INEXISTENTE, `Pista "${pistaId}" não existe.`);
    if (!PARAMETROS_AUTOMACAO.includes(parametro)) return recusa(CODIGOS_GESTO.PROPRIEDADE_INVALIDA, 'Parâmetro de automação inválido.');
    return { ok: /** @type {const} */ (true), pista };
}

/**
 * Cria (ou substitui) um ponto.
 * @param {Projeto} projeto
 * @param {{ pistaId: string, parametro: Parametro, frame: number, valor: number, interpolacao?: 'degrau' | 'linear' }} entrada
 */
export function planejarCriarPonto(projeto, entrada) {
    const { pistaId, parametro, frame, valor, interpolacao = 'linear' } = entrada;
    const l = localizar(projeto, pistaId, parametro);
    if (!l.ok) return l;
    if (!ehQuadroValido(frame)) return recusa(CODIGOS_GESTO.PROPRIEDADE_INVALIDA, 'O quadro deve ser um inteiro, 0 ou maior.');
    if (!ehValorAutomacaoValido(valor, parametro)) {
        return recusa(CODIGOS_GESTO.PROPRIEDADE_INVALIDA, parametro === 'gain' ? 'O ganho não pode ser negativo.' : 'O pan deve estar entre -1 e 1.');
    }
    if (!INTERPOLACOES_AUTOMACAO.includes(interpolacao)) return recusa(CODIGOS_GESTO.PROPRIEDADE_INVALIDA, 'Interpolação inválida.');
    const atual = l.pista.automation.find((p) => p.parametro === parametro && p.frame === frame);
    if (atual && atual.valor === valor && atual.interpolacao === interpolacao) return recusa(CODIGOS_GESTO.SEM_MUDANCA, 'Sem mudança.');
    return { ok: /** @type {const} */ (true), comando: { tipo: TIPOS_COMANDO.PONTO_AUTOMACAO, pistaId, parametro, frame, valor, interpolacao } };
}

/**
 * Pontos selecionados (por quadro) de um parâmetro, ordenados; recusa se algum não existe.
 * @param {Projeto} projeto
 * @param {string} pistaId
 * @param {string} parametro
 * @param {number[]} frames
 */
function selecionar(projeto, pistaId, parametro, frames) {
    const l = localizar(projeto, pistaId, parametro);
    if (!l.ok) return l;
    const unicos = [...new Set(frames)].sort((a, b) => a - b);
    if (unicos.length === 0) return recusa(CODIGOS_GESTO.SEM_SELECAO, 'Nenhum ponto selecionado.');
    const existentes = pontosDoParametro(l.pista.automation, /** @type {Parametro} */ (parametro));
    const pontos = unicos.map((f) => existentes.find((p) => p.frame === f));
    const falta = unicos.find((_, i) => !pontos[i]);
    if (falta !== undefined) return recusa(CODIGOS_AUTOMACAO_GESTO.PONTO_INEXISTENTE, `Não há ponto no quadro ${falta}.`);
    return { ok: /** @type {const} */ (true), existentes, pontos: /** @type {Ponto[]} */ (pontos) };
}

/**
 * Move pontos de um parâmetro por `deltaFrames`/`deltaValor` (um `lote` = um passo de desfazer).
 * O deslocamento é limitado ao quadro 0 e aos limites do valor; `snapAlvos` ajusta o primeiro ponto
 * ao alvo mais próximo dentro de `toleranciaFrames`. Cair sobre um ponto não selecionado é recusado.
 * @param {Projeto} projeto
 * @param {{ pistaId: string, parametro: Parametro, frames: number[], deltaFrames: number, deltaValor?: number, snapAlvos?: number[] | null, toleranciaFrames?: number }} entrada
 */
export function planejarMoverPontos(projeto, entrada) {
    const { pistaId, parametro, deltaValor = 0 } = entrada;
    const s = selecionar(projeto, pistaId, parametro, entrada.frames);
    if (!s.ok) return s;
    const { pontos, existentes } = s;
    let delta = Number.isFinite(entrada.deltaFrames) ? Math.round(entrada.deltaFrames) : 0;
    /** @type {number | null} */
    let snap = null;
    const alvos = entrada.snapAlvos ?? [];
    const tolerancia = entrada.toleranciaFrames ?? 0;
    if (alvos.length > 0 && tolerancia > 0) {
        const ocupados = new Set(pontos.map((p) => p.frame));
        const referencia = pontos[0].frame + delta;
        const melhor = alvos
            .filter((a) => !ocupados.has(a) && Math.abs(a - referencia) <= tolerancia)
            .sort((a, b) => Math.abs(a - referencia) - Math.abs(b - referencia))[0];
        if (melhor !== undefined) {
            snap = melhor;
            delta = melhor - pontos[0].frame;
        }
    }
    delta = Math.max(-pontos[0].frame, delta);
    while (!ehQuadroValido(pontos[pontos.length - 1].frame + delta)) delta -= 1;
    const { min, max } = FAIXA_AUTOMACAO[parametro];
    const novos = pontos.map((p) => ({
        ...p,
        frame: p.frame + delta,
        valor: deltaValor === 0 ? p.valor : arredondar(Math.min(Math.max(max, p.valor), Math.max(min, p.valor + deltaValor))),
    }));
    if (delta === 0 && novos.every((p, i) => p.valor === pontos[i].valor)) return recusa(CODIGOS_GESTO.SEM_MUDANCA, 'Sem mudança.');
    const movidos = new Set(pontos.map((p) => p.frame));
    const colide = novos.find((p) => existentes.some((o) => o.frame === p.frame && !movidos.has(o.frame)));
    if (colide) return recusa(CODIGOS_AUTOMACAO_GESTO.COLISAO, `Já existe um ponto no quadro ${colide.frame}.`);
    const comandos = [
        ...(delta === 0 ? [] : pontos.map((p) => ({ tipo: TIPOS_COMANDO.REMOVER_PONTO_AUTOMACAO, pistaId, parametro, frame: p.frame }))),
        ...novos.map((p) => ({ tipo: TIPOS_COMANDO.PONTO_AUTOMACAO, pistaId, parametro, frame: p.frame, valor: p.valor, interpolacao: p.interpolacao })),
    ];
    return { ok: /** @type {const} */ (true), comando: lote(comandos), deltaFrames: delta, frames: novos.map((p) => p.frame), snap };
}

/**
 * @param {Projeto} projeto
 * @param {string} pistaId
 * @param {Parametro} parametro
 * @param {number[]} frames
 */
export function planejarApagarPontos(projeto, pistaId, parametro, frames) {
    const s = selecionar(projeto, pistaId, parametro, frames);
    if (!s.ok) return s;
    return {
        ok: /** @type {const} */ (true),
        comando: lote(s.pontos.map((p) => ({ tipo: TIPOS_COMANDO.REMOVER_PONTO_AUTOMACAO, pistaId, parametro, frame: p.frame }))),
    };
}

/**
 * Troca a interpolação dos pontos selecionados.
 * @param {Projeto} projeto
 * @param {string} pistaId
 * @param {Parametro} parametro
 * @param {number[]} frames
 * @param {string} interpolacao
 */
export function planejarInterpolacao(projeto, pistaId, parametro, frames, interpolacao) {
    if (!INTERPOLACOES_AUTOMACAO.includes(interpolacao)) return recusa(CODIGOS_GESTO.PROPRIEDADE_INVALIDA, 'Interpolação inválida.');
    const s = selecionar(projeto, pistaId, parametro, frames);
    if (!s.ok) return s;
    const mudam = s.pontos.filter((p) => p.interpolacao !== interpolacao);
    if (mudam.length === 0) return recusa(CODIGOS_GESTO.SEM_MUDANCA, 'Sem mudança.');
    return {
        ok: /** @type {const} */ (true),
        comando: lote(mudam.map((p) => ({ tipo: TIPOS_COMANDO.PONTO_AUTOMACAO, pistaId, parametro, frame: p.frame, valor: p.valor, interpolacao }))),
    };
}

/**
 * Quadro digitado: inteiro, segundos (`1.5s`), milissegundos (`250ms`) ou `m:ss.mmm`.
 * @param {unknown} texto
 * @param {number} sampleRate
 * @returns {number | null}
 */
export function lerQuadroOuTempo(texto, sampleRate) {
    if (typeof texto === 'number') return ehQuadroValido(texto) ? texto : null;
    const t = String(texto ?? '').trim().replace(',', '.');
    /** @type {number | null} */
    let segundos = null;
    let m;
    if (/^\d{1,16}$/.test(t)) return ehQuadroValido(Number(t)) ? Number(t) : null;
    if ((m = /^(\d+(?:\.\d+)?)\s*(s|ms)$/i.exec(t))) segundos = Number(m[1]) / (m[2].toLowerCase() === 'ms' ? 1000 : 1);
    else if ((m = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(t))) segundos = Number(m[1]) * 60 + Number(m[2]);
    if (segundos === null || !Number.isSafeInteger(sampleRate) || sampleRate <= 0) return null;
    const quadro = Math.round(segundos * sampleRate);
    return ehQuadroValido(quadro) ? quadro : null;
}

/**
 * Valor digitado; o ganho também aceita decibéis (`-6 dB`).
 * @param {unknown} texto
 * @param {Parametro} parametro
 * @returns {number | null}
 */
export function lerValorAutomacao(texto, parametro) {
    const t = String(texto ?? '').trim().replace(',', '.');
    const db = parametro === 'gain' ? /^(-?\d+(?:\.\d+)?)\s*db$/i.exec(t) : null;
    const n = db ? 10 ** (Number(db[1]) / 20) : (t === '' ? NaN : Number(t));
    return Number.isFinite(n) && ehValorAutomacaoValido(n, parametro) ? Math.round(n * 1e6) / 1e6 : null;
}

/**
 * Edição numérica de um ponto: `campo` é `frame` (quadro ou tempo) ou `valor`.
 * @param {Projeto} projeto
 * @param {{ pistaId: string, parametro: Parametro, frame: number }} ponto
 * @param {'frame' | 'valor'} campo
 * @param {unknown} texto
 */
export function planejarPropriedadePonto(projeto, ponto, campo, texto) {
    const { pistaId, parametro } = ponto;
    const s = selecionar(projeto, pistaId, parametro, [ponto.frame]);
    if (!s.ok) return s;
    const atual = s.pontos[0];
    if (campo === 'valor') {
        const valor = lerValorAutomacao(texto, parametro);
        if (valor === null) {
            return recusa(CODIGOS_GESTO.PROPRIEDADE_INVALIDA, parametro === 'gain' ? 'Ganho linear >= 0 ou decibéis (ex.: -6 dB).' : 'Pan entre -1 e 1.');
        }
        return planejarCriarPonto(projeto, { pistaId, parametro, frame: atual.frame, valor, interpolacao: atual.interpolacao });
    }
    const quadro = lerQuadroOuTempo(texto, projeto.sampleRate);
    if (quadro === null) return recusa(CODIGOS_GESTO.PROPRIEDADE_INVALIDA, 'Use quadros inteiros, segundos (1.5s) ou m:ss.mmm.');
    if (quadro === atual.frame) return recusa(CODIGOS_GESTO.SEM_MUDANCA, 'Sem mudança.');
    return planejarMoverPontos(projeto, { pistaId, parametro, frames: [atual.frame], deltaFrames: quadro - atual.frame });
}

/**
 * Polilinha da curva na janela: valor nas bordas e vértices internos (só o visível é calculado).
 * @param {readonly Ponto[]} pontos `pista.automation`
 * @param {Parametro} parametro
 * @param {number} base Valor base da pista.
 * @param {{ inicioFrame: number, fimFrame: number }} janela
 * @returns {{ frame: number, valor: number }[]}
 */
export function curvaVisivel(pontos, parametro, base, janela) {
    const vertices = verticesDaAutomacao(pontosDoParametro(pontos, parametro), base, parametro);
    return [
        { frame: janela.inicioFrame, valor: avaliarVertices(vertices, base, janela.inicioFrame) },
        ...vertices.filter((v) => v.frame > janela.inicioFrame && v.frame < janela.fimFrame),
        { frame: janela.fimFrame, valor: avaliarVertices(vertices, base, janela.fimFrame) },
    ];
}

/**
 * Pontos de um parâmetro dentro da janela `[início, fim)`.
 * @param {readonly Ponto[]} pontos
 * @param {Parametro} parametro
 * @param {{ inicioFrame: number, fimFrame: number }} janela
 */
export function pontosVisiveis(pontos, parametro, janela) {
    return pontosDoParametro(pontos, parametro).filter((p) => p.frame >= janela.inicioFrame && p.frame < janela.fimFrame);
}
