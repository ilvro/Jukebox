// @ts-check
// Regras de transição: resolução padrão/exceção, conflitos, durações em quadros e compilação para o manifesto.
// Domínio puro. A escolha temporal real da fronteira (marcador, próximo compasso) é MA05b.

import { CODIGOS_ADAPTATIVA as C } from './documento.mjs';
import { ehInteiroSeguro, segundosParaQuadros, ehTaxaAmostragemValida } from '../studio/tempo.mjs';

const BASE = 'extensions.adaptativa.data';

/** @typedef {import('./documento.mjs').DadosAdaptativa} Dados */
/** @typedef {import('./documento.mjs').TransicaoAdaptativa} Transicao */
/** @typedef {'excecao' | 'padrao-origem' | 'padrao-destino' | 'padrao'} OrigemRegra */
/** @typedef {{ ok: true, transicao: Transicao, origem: OrigemRegra } | { ok: false, codigo: string, mensagem: string, candidatas?: Transicao[] }} ResultadoResolucao */

/** Do mais específico (3) ao curinga total (0). */
const ORIGENS = /** @type {const} */ (['padrao', 'padrao-destino', 'padrao-origem', 'excecao']);

/**
 * Resolve a regra de um par ordenado. Especificidade: (A,B) > (A,*) > (*,B) > (*,*); no mesmo nível vence a maior
 * `priority`; empate é erro de configuração (`CONFLITO_REGRAS`), nunca decidido pela ordem da lista.
 * @param {Pick<Dados, 'states' | 'transitions'>} data
 * @param {string} fromId
 * @param {string} toId
 * @returns {ResultadoResolucao}
 */
export function resolverTransicao(data, fromId, toId) {
    const falha = (/** @type {string} */ codigo, /** @type {string} */ mensagem, /** @type {Transicao[]} */ candidatas = []) => ({ ok: /** @type {const} */ (false), codigo, mensagem, ...(candidatas.length ? { candidatas } : {}) });
    if (fromId === toId) return falha('MESMO_ESTADO', 'Origem e destino iguais não são uma transição.');
    if (!data.states.some((s) => s.id === fromId) || !data.states.some((s) => s.id === toId)) return falha(C.REFERENCIA_ESTADO_INEXISTENTE, 'Estado de origem ou destino inexistente.');
    /** @type {Transicao[][]} */
    const niveis = [[], [], [], []];
    for (const t of data.transitions) {
        if ((t.from !== null && t.from !== fromId) || (t.to !== null && t.to !== toId)) continue;
        niveis[(t.from !== null ? 2 : 0) + (t.to !== null ? 1 : 0)].push(t);
    }
    // nível = 2*(from exato) + (to exato): 3 exato, 2 (A,*), 1 (*,B), 0 (*,*)
    for (let nivel = 3; nivel >= 0; nivel--) {
        const lista = niveis[nivel];
        if (lista.length === 0) continue;
        const maior = Math.max(...lista.map((t) => t.priority));
        const topo = lista.filter((t) => t.priority === maior);
        const origem = ORIGENS[nivel];
        if (topo.length > 1) return falha('CONFLITO_REGRAS', `Regras ${topo.map((t) => `"${t.id}"`).join(' e ')} têm a mesma especificidade e prioridade para ${fromId} → ${toId}.`, topo);
        return { ok: true, transicao: topo[0], origem };
    }
    return falha('SEM_REGRA', `Nenhuma regra cobre ${fromId} → ${toId}.`);
}

/**
 * Problemas estruturais das regras: `from === to` não nulos e duplicatas exatas de (from, to, priority).
 * Ignora itens malformados (a validação de campos os reporta).
 * @param {unknown} transitions
 * @returns {import('./documento.mjs').ProblemaAdaptativa[]}
 */
export function problemasEstruturaisRegras(transitions) {
    /** @type {import('./documento.mjs').ProblemaAdaptativa[]} */
    const p = [];
    if (!Array.isArray(transitions)) return p;
    /** @type {Map<string, number>} */
    const vistos = new Map();
    transitions.forEach((t, i) => {
        if (typeof t !== 'object' || t === null) return;
        const k = `${BASE}.transitions[${i}]`;
        if (t.from !== null && t.from !== undefined && t.from === t.to) p.push({ codigo: C.REGRA_MESMO_ESTADO, caminho: `${k}.to`, mensagem: 'Uma regra não pode ter origem e destino iguais.' });
        if (!Number.isSafeInteger(t.priority)) return;
        const chave = JSON.stringify([t.from ?? null, t.to ?? null, t.priority]);
        if (vistos.has(chave)) p.push({ codigo: C.CONFLITO_REGRAS, caminho: `${k}.priority`, mensagem: `A regra repete origem, destino e prioridade da transições[${vistos.get(chave)}]: ambiguidade garantida.` });
        else vistos.set(chave, i);
    });
    return p;
}

/**
 * Pares ordenados distintos sem regra resolvível, ou com conflito só visível ao resolver (níveis curinga).
 * @param {Dados} data
 * @returns {import('./documento.mjs').ProblemaAdaptativa[]}
 */
export function problemasPublicacaoRegras(data) {
    /** @type {import('./documento.mjs').ProblemaAdaptativa[]} */
    const p = [];
    const conflitosVistos = new Set();
    for (const par of resumoPares(data)) {
        if (!par.problema) continue;
        const nome = (/** @type {string} */ id) => data.states.find((s) => s.id === id)?.name ?? id;
        if (par.problema.codigo === 'SEM_REGRA') p.push({ codigo: C.PAR_SEM_REGRA, caminho: `${BASE}.transitions`, mensagem: `Nenhuma regra cobre a passagem de "${nome(par.from)}" para "${nome(par.to)}".` });
        else if (par.problema.codigo === 'CONFLITO_REGRAS') {
            const chave = (par.problema.candidatas ?? []).map((t) => t.id).sort().join('|');
            if (conflitosVistos.has(chave)) continue;
            conflitosVistos.add(chave);
            p.push({ codigo: C.CONFLITO_REGRAS, caminho: `${BASE}.transitions`, mensagem: par.problema.mensagem });
        }
    }
    return p;
}

/**
 * Matriz de todos os pares ordenados de estados distintos, com a regra resolvida (ou o problema).
 * @param {Pick<Dados, 'states' | 'transitions'>} data
 * @returns {Array<{ from: string, to: string, transicao: Transicao | null, origem: OrigemRegra | null, problema?: { codigo: string, mensagem: string, candidatas?: Transicao[] } }>}
 */
export function resumoPares(data) {
    const saida = [];
    for (const a of data.states) {
        for (const b of data.states) {
            if (a.id === b.id) continue;
            const r = resolverTransicao(data, a.id, b.id);
            saida.push(r.ok
                ? { from: a.id, to: b.id, transicao: r.transicao, origem: r.origem }
                : { from: a.id, to: b.id, transicao: null, origem: null, problema: { codigo: r.codigo, mensagem: r.mensagem, ...(r.candidatas ? { candidatas: r.candidatas } : {}) } });
        }
    }
    return saida;
}

/**
 * Duração em quadros inteiros. Pulsos convertem do total (sem acumular arredondamento):
 * `round(pulsos * sampleRate * 60 / bpm)`. Em pulsos sem grade lança `RangeError`.
 * @param {Pick<Transicao, 'durationFrames' | 'durationPulses'>} transicao
 * @param {Pick<Dados, 'grid'>} data
 * @param {number} sampleRate
 * @returns {number}
 */
export function duracaoEmQuadros(transicao, data, sampleRate) {
    if (!ehTaxaAmostragemValida(sampleRate)) throw new RangeError(`Taxa de amostragem inválida: ${sampleRate}`);
    if (transicao.durationFrames !== undefined) return transicao.durationFrames;
    if (transicao.durationPulses === undefined) throw new RangeError('A transição não declara duração.');
    if (!data.grid) throw new RangeError('Duração em pulsos exige grade.');
    const quadros = Math.round((transicao.durationPulses * sampleRate * 60) / data.grid.bpm);
    if (!ehInteiroSeguro(quadros)) throw new RangeError('Duração fora do intervalo seguro.');
    return quadros;
}

/** Segundos digitados na UI para quadros inteiros. @param {number} segundos @param {number} sampleRate */
export function segundosParaDuracaoQuadros(segundos, sampleRate) {
    return segundosParaQuadros(segundos, sampleRate);
}

/**
 * Regras compiladas para o manifesto runtime (MA10): durações já em quadros, mesmas formas, sem `durationPulses`.
 * Recusa se a composição tiver erro estrutural, fronteira de grade sem grade ou duração em pulsos sem grade.
 * @param {Dados} data
 * @param {number} sampleRate
 * @returns {{ ok: true, transitions: Array<Omit<Transicao, 'durationPulses'> & { durationFrames: number }> } | { ok: false, problemas: import('./documento.mjs').ProblemaAdaptativa[] }}
 */
export function compilarTransicoes(data, sampleRate) {
    /** @type {import('./documento.mjs').ProblemaAdaptativa[]} */
    const problemas = [];
    if (!ehTaxaAmostragemValida(sampleRate)) problemas.push({ codigo: C.CAMPO_INVALIDO, caminho: 'sampleRate', mensagem: 'sampleRate deve ser inteiro positivo.' });
    /** @type {Array<Omit<Transicao, 'durationPulses'> & { durationFrames: number }>} */
    const compiladas = [];
    data.transitions.forEach((t, i) => {
        const k = `${BASE}.transitions[${i}]`;
        if (!data.grid && (t.boundary === 'beat' || t.boundary === 'bar')) problemas.push({ codigo: C.GRADE_AUSENTE, caminho: `${k}.boundary`, mensagem: `A fronteira "${t.boundary}" exige grade.` });
        try {
            const { durationPulses, ...resto } = t;
            compiladas.push({ ...resto, durationFrames: duracaoEmQuadros(t, data, sampleRate) });
        } catch (e) {
            problemas.push({ codigo: C.GRADE_AUSENTE, caminho: `${k}.durationPulses`, mensagem: e instanceof Error ? e.message : String(e) });
        }
    });
    problemas.push(...problemasEstruturaisRegras(data.transitions));
    return problemas.length > 0 ? { ok: false, problemas } : { ok: true, transitions: compiladas };
}
