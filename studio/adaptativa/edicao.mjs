// @ts-check
// Operações puras de edição da composição adaptativa. Cada uma devolve `{ ok: true, comando, ... }` com o comando
// `extensao-adaptativa` pronto para `criarSessaoEdicao().executar`, ou `{ ok: false, erro }`. Nunca muta o documento.
// IDs vêm de `gerarId`, nunca do nome; nomes repetidos são permitidos. `revision` não muda aqui (é da publicação).

import { criarDadosAdaptativaVazios, criarEnvelopeAdaptativa, MODOS_CAMADA } from '../../adaptativa/documento.mjs';
import { lerExtensaoAdaptativa, validarComposicao } from '../../adaptativa/validacao.mjs';
import { clonarProjeto } from '../projeto.mjs';
import { CODIGOS_EDICAO_ADAPTATIVA as C, TIPO_COMANDO_EXTENSAO_ADAPTATIVA } from './comando.mjs';

/** @typedef {import('../../adaptativa/documento.mjs').DadosAdaptativa} Dados */
/** @typedef {import('./comando.mjs').ErroEdicao & { dependencias?: Dependencia[] }} ErroOperacao */
/**
 * @typedef {Object} Dependencia
 * @property {'transicao' | 'estado-inicial' | 'saida' | 'ganho'} tipo
 * @property {string} descricao Texto para a UI mostrar antes de confirmar.
 * @property {string} [id] Transição (ID) ou, em `ganho`, o estado.
 * @property {string} [camadaId] Em `ganho`, a camada.
 */
/** @typedef {{ ok: true, comando: { tipo: string, envelope: any } } & Record<string, any>} Sucesso */
/** @typedef {Sucesso | { ok: false, erro: ErroOperacao }} ResultadoOperacao */
/** @typedef {{ gerarId?: (prefixo?: string) => string }} OpcoesId */

/** @param {string} codigo @param {string} mensagem @param {Partial<ErroOperacao>} [extra] @returns {{ ok: false, erro: ErroOperacao }} */
const erro = (codigo, mensagem, extra = {}) => ({ ok: false, erro: { codigo, caminho: '$', mensagem, ...extra } });
const ehTexto = (/** @type {unknown} */ v) => typeof v === 'string' && v.trim().length > 0;

/** @param {Dados} dados @param {string} prefixo @param {OpcoesId} opcoes */
function novoId(dados, prefixo, opcoes) {
    const usados = new Set([...dados.states, ...dados.layers, ...dados.markers, ...dados.transitions].map((x) => x.id));
    for (let i = 0; i < 1000; i++) {
        const id = opcoes.gerarId ? opcoes.gerarId(prefixo) : `${prefixo}-${globalThis.crypto.randomUUID()}`;
        if (!usados.has(id)) return id;
    }
    throw new Error('O gerador de IDs não produziu um ID livre.');
}

/**
 * Lê a composição, aplica `mutar` numa cópia, valida (só estruturais) e monta o comando.
 * @param {any} documento
 * @param {(dados: Dados) => ({ erro: ErroOperacao } | Record<string, any> | void)} mutar
 * @param {{ criar?: { id: string } }} [opcoes] `criar`: parte de uma composição vazia se a extensão não existir.
 * @returns {ResultadoOperacao}
 */
function transacao(documento, mutar, opcoes = {}) {
    const leitura = lerExtensaoAdaptativa(documento);
    if (leitura.estado === 'futura') return erro(C.SOMENTE_LEITURA, 'A composição adaptativa é de uma versão futura: somente leitura.');
    if (leitura.estado === 'invalida') return erro(C.EXTENSAO_INVALIDA, leitura.problemas[0].mensagem, { caminho: leitura.problemas[0].caminho, problemas: leitura.problemas });
    if (leitura.estado === 'ausente' && !opcoes.criar) return erro(C.SEM_COMPOSICAO, 'O projeto ainda não tem composição adaptativa.');
    const dados = leitura.estado === 'valida' ? clonarProjeto(leitura.envelope.data) : criarDadosAdaptativaVazios({ id: /** @type {{ id: string }} */ (opcoes.criar).id });
    const extra = mutar(dados) ?? {};
    if ('erro' in extra) return { ok: false, erro: /** @type {ErroOperacao} */ (extra.erro) };
    const { estruturais } = validarComposicao(dados, { projeto: documento });
    if (estruturais.length > 0) return erro(C.RESULTADO_INVALIDO, estruturais[0].mensagem, { caminho: estruturais[0].caminho, problemas: estruturais });
    return { ok: true, comando: { tipo: TIPO_COMANDO_EXTENSAO_ADAPTATIVA, envelope: criarEnvelopeAdaptativa(dados) }, ...extra };
}

/** @param {Dados} dados @param {'estados' | 'camadas'} colecao @param {string} id @param {string} rotulo */
function achar(dados, colecao, id, rotulo) {
    const lista = /** @type {Array<{ id: string }>} */ (colecao === 'estados' ? dados.states : dados.layers);
    const indice = lista.findIndex((x) => x.id === id);
    return indice < 0 ? { erro: /** @type {ErroOperacao} */ ({ codigo: C.INEXISTENTE, caminho: '$', mensagem: `${rotulo} "${id}" não existe.` }) } : { indice, item: /** @type {any} */ (lista[indice]) };
}

const nomeValido = (/** @type {unknown} */ nome) => (ehTexto(nome) ? null : { erro: /** @type {ErroOperacao} */ ({ codigo: C.PARAMETRO_INVALIDO, caminho: '$.name', mensagem: 'O nome não pode ser vazio.' }) });

// ---------------------------------------------------------------------------
// Composição, estados
// ---------------------------------------------------------------------------

/** Cria a extensão vazia; recusa se já existe composição. @param {any} doc @param {{ id?: string } & OpcoesId} [opcoes] */
export function criarComposicao(doc, opcoes = {}) {
    if (lerExtensaoAdaptativa(doc).estado === 'valida') return erro(C.JA_EXISTE, 'O projeto já tem uma composição adaptativa.');
    const id = opcoes.id ?? (opcoes.gerarId ? opcoes.gerarId('composicao') : `composicao-${globalThis.crypto.randomUUID()}`);
    return transacao(doc, () => {}, { criar: { id } });
}

/** @param {any} doc @param {{ name: string, icon?: string | null, copiarDe?: string } & OpcoesId} p */
export function criarEstado(doc, { name, icon = null, copiarDe, ...opcoes }) {
    return transacao(doc, (dados) => {
        const ruim = nomeValido(name);
        if (ruim) return ruim;
        let gains = {};
        if (copiarDe !== undefined) {
            const o = achar(dados, 'estados', copiarDe, 'Estado');
            if (o.erro) return o;
            gains = clonarProjeto(o.item.gains);
        }
        const id = novoId(dados, 'estado', opcoes);
        dados.states.push({ id, name, icon, gains });
        return { id };
    });
}

/** @param {any} doc @param {string} id @param {string} name */
export function renomearEstado(doc, id, name) {
    return transacao(doc, (dados) => {
        const ruim = nomeValido(name);
        if (ruim) return ruim;
        const o = achar(dados, 'estados', id, 'Estado');
        if (o.erro) return o;
        o.item.name = name;
    });
}

/** @param {any} doc @param {string} id @param {string | null} icon */
export function definirIconeEstado(doc, id, icon) {
    return transacao(doc, (dados) => {
        const o = achar(dados, 'estados', id, 'Estado');
        if (o.erro) return o;
        o.item.icon = icon;
    });
}

/** @param {any} doc @param {string} id @param {number} indice Posição final (0..n-1). */
export function moverEstado(doc, id, indice) {
    return transacao(doc, (dados) => {
        const o = achar(dados, 'estados', id, 'Estado');
        if (o.erro) return o;
        if (!Number.isInteger(indice) || indice < 0 || indice >= dados.states.length) return { erro: { codigo: C.PARAMETRO_INVALIDO, caminho: '$.indice', mensagem: 'Posição fora da lista de estados.' } };
        dados.states.splice(o.indice, 1);
        dados.states.splice(indice, 0, o.item);
    });
}

/** @param {any} doc @param {string | null} id */
export function definirEstadoInicial(doc, id) {
    return transacao(doc, (dados) => {
        if (id !== null) {
            const o = achar(dados, 'estados', id, 'Estado');
            if (o.erro) return o;
        }
        dados.initialStateId = id;
    });
}

// ---------------------------------------------------------------------------
// Camadas e ganhos
// ---------------------------------------------------------------------------

/** @param {any} doc @param {{ name: string, sourceId: string | null, mode?: 'additive' | 'exclusive', exclusiveGroupId?: string } & OpcoesId} p */
export function criarCamada(doc, { name, sourceId, mode = 'additive', exclusiveGroupId, ...opcoes }) {
    return transacao(doc, (dados) => {
        const ruim = nomeValido(name);
        if (ruim) return ruim;
        if (!MODOS_CAMADA.includes(mode)) return { erro: { codigo: C.PARAMETRO_INVALIDO, caminho: '$.mode', mensagem: 'Modo de camada inválido.' } };
        const id = novoId(dados, 'camada', opcoes);
        dados.layers.push({ id, name, sourceId, gain: 1, mode, ...(mode === 'exclusive' && exclusiveGroupId !== undefined ? { exclusiveGroupId } : {}), offsetFrames: 0 });
        return { id };
    });
}

/** @param {any} doc @param {string} id @param {string} name */
export function renomearCamada(doc, id, name) {
    return transacao(doc, (dados) => {
        const ruim = nomeValido(name);
        if (ruim) return ruim;
        const o = achar(dados, 'camadas', id, 'Camada');
        if (o.erro) return o;
        o.item.name = name;
    });
}

/** @param {any} doc @param {string} id @param {'additive' | 'exclusive'} mode @param {string} [exclusiveGroupId] Só vale em `exclusive`; em `additive` é removido. */
export function definirModoCamada(doc, id, mode, exclusiveGroupId) {
    return transacao(doc, (dados) => {
        const o = achar(dados, 'camadas', id, 'Camada');
        if (o.erro) return o;
        if (!MODOS_CAMADA.includes(mode)) return { erro: { codigo: C.PARAMETRO_INVALIDO, caminho: '$.mode', mensagem: 'Modo de camada inválido.' } };
        o.item.mode = mode;
        if (mode === 'exclusive' && ehTexto(exclusiveGroupId)) o.item.exclusiveGroupId = exclusiveGroupId;
        else delete o.item.exclusiveGroupId;
    });
}

/** @param {any} doc @param {string} id @param {string | null} sourceId */
export function definirFonteCamada(doc, id, sourceId) {
    return transacao(doc, (dados) => {
        const o = achar(dados, 'camadas', id, 'Camada');
        if (o.erro) return o;
        o.item.sourceId = sourceId;
        delete o.item.analysis; // mudar a fonte invalida a medição
    });
}

/** @param {any} doc @param {string} layerId @param {import('../../adaptativa/documento.mjs').AnaliseCamada} analysis Medição após decodificar (validada como estrutural). */
export function registrarAnalise(doc, layerId, analysis) {
    return transacao(doc, (dados) => {
        const o = achar(dados, 'camadas', layerId, 'Camada');
        if (o.erro) return o;
        if (o.item.sourceId === null) return { erro: /** @type {ErroOperacao} */ ({ codigo: C.PARAMETRO_INVALIDO, caminho: '$.sourceId', mensagem: 'A camada não tem fonte para medir.' }) };
        o.item.analysis = clonarProjeto(analysis);
    });
}

/** @param {any} doc @param {string} stateId @param {string} layerId @param {number | null} ganho Linear; `null` remove a chave (silêncio). */
export function definirGanho(doc, stateId, layerId, ganho) {
    return transacao(doc, (dados) => {
        const e = achar(dados, 'estados', stateId, 'Estado');
        if (e.erro) return e;
        const c = achar(dados, 'camadas', layerId, 'Camada');
        if (c.erro) return c;
        if (ganho === null) delete e.item.gains[layerId];
        else e.item.gains[layerId] = ganho;
    });
}

// ---------------------------------------------------------------------------
// Dependências e remoção
// ---------------------------------------------------------------------------

/**
 * O que referencia o item. Extensão ausente/inválida/futura: lista vazia.
 * @param {any} doc @param {{ tipo: 'estado' | 'camada', id: string }} alvo
 * @returns {Dependencia[]}
 */
export function dependenciasDe(doc, { tipo, id }) {
    const leitura = lerExtensaoAdaptativa(doc);
    if (leitura.estado !== 'valida') return [];
    return dependenciasEmDados(leitura.envelope.data, tipo, id);
}

/** @param {Dados} d @param {'estado' | 'camada'} tipo @param {string} id @returns {Dependencia[]} */
function dependenciasEmDados(d, tipo, id) {
    /** @type {Dependencia[]} */ const out = [];
    if (tipo === 'estado') {
        for (const t of d.transitions) {
            if (t.from === id || t.to === id) out.push({ tipo: 'transicao', id: t.id, descricao: `Transição ${t.id}: ${t.from ?? 'qualquer'} → ${t.to ?? 'qualquer'}` });
        }
        if (d.initialStateId === id) out.push({ tipo: 'estado-inicial', descricao: 'É o estado inicial.' });
        if (d.exit?.stateId === id) out.push({ tipo: 'saida', descricao: 'É o estado de saída.' });
    } else {
        for (const s of d.states) if (Object.hasOwn(s.gains, id)) out.push({ tipo: 'ganho', id: s.id, camadaId: id, descricao: `Ganho no estado "${s.name}"` });
    }
    return out;
}

/** @param {any} doc @param {'estado' | 'camada'} tipo @param {string} id @param {{ confirmado?: boolean }} opcoes @param {(dados: Dados) => void} limpar */
function remover(doc, tipo, id, opcoes, limpar) {
    return transacao(doc, (dados) => {
        const o = achar(dados, tipo === 'estado' ? 'estados' : 'camadas', id, tipo === 'estado' ? 'Estado' : 'Camada');
        if (o.erro) return o;
        const dependencias = dependenciasEmDados(dados, tipo, id);
        if (dependencias.length > 0 && !opcoes.confirmado) {
            return { erro: { codigo: C.DEPENDENCIAS, caminho: '$', mensagem: `Há ${dependencias.length} referência(s) a este item; confirme para removê-las junto.`, dependencias } };
        }
        (tipo === 'estado' ? dados.states : dados.layers).splice(o.indice, 1);
        limpar(dados);
        return { removidas: dependencias };
    });
}

/** @param {any} doc @param {string} id @param {{ confirmado?: boolean }} [opcoes] */
export function removerEstado(doc, id, opcoes = {}) {
    return remover(doc, 'estado', id, opcoes, (d) => {
        d.transitions = d.transitions.filter((t) => t.from !== id && t.to !== id);
        if (d.initialStateId === id) d.initialStateId = null;
        if (d.exit?.stateId === id) d.exit = null;
    });
}

/** @param {any} doc @param {string} id @param {{ confirmado?: boolean }} [opcoes] */
export function removerCamada(doc, id, opcoes = {}) {
    return remover(doc, 'camada', id, opcoes, (d) => {
        for (const s of d.states) delete s.gains[id];
    });
}

// ---------------------------------------------------------------------------
// Tempo: loop, grade e marcadores
// ---------------------------------------------------------------------------

/** @param {any} doc @param {{ startFrame: number, endFrame: number } | null} loop Intervalo `[início, fim)` em quadros do projeto. */
export function definirLoop(doc, loop) {
    return transacao(doc, (dados) => { dados.loop = loop === null ? null : { startFrame: loop.startFrame, endFrame: loop.endFrame }; });
}

/** @param {any} doc @param {import('../../adaptativa/documento.mjs').GradeAdaptativa | null} grade `null` desliga a grade (regras de grade ficam impublicáveis, nada é apagado). */
export function definirGrade(doc, grade) {
    return transacao(doc, (dados) => { dados.grid = grade === null ? null : { ...grade }; });
}

/** @param {any} doc @param {{ name: string, frame: number } & OpcoesId} p */
export function criarMarcador(doc, { name, frame, ...opcoes }) {
    return transacao(doc, (dados) => {
        const ruim = nomeValido(name);
        if (ruim) return ruim;
        const id = novoId(dados, 'marcador', opcoes);
        dados.markers.push({ id, name, frame });
        return { id };
    });
}

/** @param {Dados} dados @param {string} id */
function achaMarcador(dados, id) {
    const m = dados.markers.find((x) => x.id === id);
    return m ? { item: m } : { erro: /** @type {ErroOperacao} */ ({ codigo: C.INEXISTENTE, caminho: '$', mensagem: `Marcador "${id}" não existe.` }) };
}

/** @param {any} doc @param {string} id @param {string} name */
export function renomearMarcador(doc, id, name) {
    return transacao(doc, (dados) => {
        const ruim = nomeValido(name);
        if (ruim) return ruim;
        const o = achaMarcador(dados, id);
        if (o.erro) return o;
        o.item.name = name;
    });
}

/** @param {any} doc @param {string} id @param {number} frame */
export function moverMarcador(doc, id, frame) {
    return transacao(doc, (dados) => {
        const o = achaMarcador(dados, id);
        if (o.erro) return o;
        o.item.frame = frame;
    });
}

/** Regras que usam o marcador. @param {any} doc @param {string} id @returns {Dependencia[]} */
export function regrasDoMarcador(doc, id) {
    const leitura = lerExtensaoAdaptativa(doc);
    if (leitura.estado !== 'valida') return [];
    return leitura.envelope.data.transitions.filter((t) => t.markerId === id).map((t) => ({ tipo: 'transicao', id: t.id, descricao: `Regra ${t.id}: ${t.from ?? 'qualquer'} → ${t.to ?? 'qualquer'}` }));
}

/** Bloqueia (`MARCADOR_EM_USO`, com a lista) enquanto alguma regra usar o marcador; troque a fronteira antes. @param {any} doc @param {string} id */
export function removerMarcador(doc, id) {
    return transacao(doc, (dados) => {
        const o = achaMarcador(dados, id);
        if (o.erro) return o;
        const dependencias = regrasDoMarcador(doc, id);
        if (dependencias.length > 0) return { erro: { codigo: 'MARCADOR_EM_USO', caminho: '$', mensagem: 'O marcador é usado por regras; troque a fronteira delas antes de removê-lo.', dependencias } };
        dados.markers = dados.markers.filter((m) => m.id !== id);
    });
}

// ---------------------------------------------------------------------------
// Regras de transição
// ---------------------------------------------------------------------------

/** @typedef {Omit<import('../../adaptativa/documento.mjs').TransicaoAdaptativa, 'id'>} CorpoTransicao */

/** @param {any} doc @param {CorpoTransicao & OpcoesId} p */
export function criarTransicao(doc, { gerarId, ...corpo }) {
    return transacao(doc, (dados) => {
        const id = novoId(dados, 'transicao', { gerarId });
        dados.transitions.push(/** @type {any} */ ({ id, ...limpar(corpo) }));
        return { id };
    });
}

/** Remove chaves `undefined` e campos que a fronteira/duração tornam inaplicáveis. @param {Record<string, any>} t */
function limpar(t) {
    const r = Object.fromEntries(Object.entries(t).filter(([, v]) => v !== undefined));
    if (r.boundary !== 'marker') { delete r.markerId; delete r.markerFallback; }
    return r;
}

/**
 * Atualiza campos da regra; `undefined` remove. Definir `durationFrames` remove `durationPulses` e vice-versa.
 * @param {any} doc @param {string} id @param {Partial<CorpoTransicao>} mudancas
 */
export function atualizarTransicao(doc, id, mudancas) {
    return transacao(doc, (dados) => {
        const i = dados.transitions.findIndex((t) => t.id === id);
        if (i < 0) return { erro: { codigo: C.INEXISTENTE, caminho: '$', mensagem: `Regra "${id}" não existe.` } };
        const novo = /** @type {Record<string, any>} */ ({ ...dados.transitions[i], ...mudancas });
        if (mudancas.durationFrames !== undefined) delete novo.durationPulses;
        if (mudancas.durationPulses !== undefined) delete novo.durationFrames;
        dados.transitions[i] = /** @type {any} */ (limpar(novo));
    });
}

/** @param {any} doc @param {string} id */
export function removerTransicao(doc, id) {
    return transacao(doc, (dados) => {
        if (!dados.transitions.some((t) => t.id === id)) return { erro: { codigo: C.INEXISTENTE, caminho: '$', mensagem: `Regra "${id}" não existe.` } };
        dados.transitions = dados.transitions.filter((t) => t.id !== id);
    });
}
