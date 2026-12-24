// @ts-check
// Comandos reversíveis de edição de clipes (domínio puro).
//
// `aplicarComando(documento, comando)` não muta a entrada, valida o resultado com `validarProjeto` e
// devolve `{ ok: true, documento, inversa, direta, criados }` ou `{ ok: false, erro }`. `inversa` é um
// `patch` (diferença de clipes, sem PCM nem blobs) cuja aplicação produz a `direta` como inversa.
//
// Comandos (`tipo`):
//   mover     { clipeId, startFrame, trackId? }
//   dividir   { clipeId, quadro }                    quadro absoluto, estritamente dentro do clipe
//   reunir    { clipeIds: [esq, dir] }               inverso de dividir (contíguos, mesma fonte/pista/ganho)
//   aparar    { clipeId, inicioFrame?, fimFrame? }   novo intervalo [início, fim) no projeto
//   copiar    { clipeIds, destinoFrame, trackId? }   o clipe mais cedo vai a destinoFrame
//   duplicar  { clipeIds }                           cópias logo após o fim da seleção
//   excluir   { clipeIds }
//   alinhar   { clipeIds, quadro? }                  início de todos em `quadro` (padrão: o do primeiro)
//   crossfade { clipeIds: [a, b], curva? }           dois clipes parcialmente sobrepostos na mesma pista
//   mixer     { ajustes: [{ alvo: 'pista' | 'grupo', id, campo: 'gain' | 'pan' | 'muted', valor }] }   pan só em pistas
//   ponto-automacao         { pistaId, parametro: 'gain' | 'pan', frame, valor, interpolacao?: 'degrau' | 'linear' }
//                           define o ponto do quadro (substitui o que já existir ali); padrão `linear`
//   remover-ponto-automacao { pistaId, parametro, frame }
//   automacao               { pistaId, pontos }   substitui a lista inteira (usado pelas inversas e pelo lote da UI)
//   efeitos                 { pistaId, efeitos }   substitui a cadeia inteira (inversas e lotes da UI)
//   efeito-adicionar        { pistaId, efeito: { tipo, id?, bypass?, parametros? }, indice? }   parâmetros faltantes ficam no padrão do catálogo
//   efeito-remover          { pistaId, efeitoId }
//   efeito-mover            { pistaId, efeitoId, indice }   nova posição na cadeia (ordem de processamento)
//   efeito-bypass           { pistaId, efeitoId, bypass }
//   efeito-parametro        { pistaId, efeitoId, parametro, valor }
//   inserir-estrutura       { fontes?, grupos?, pistas?, clipes?, indices? }   acrescenta itens novos (ids livres); `indices` { fontes?, grupos?, pistas?, clipes? }
//                           opcional, posição final de cada item (usado pelas inversas); sem ele, no fim da lista
//   remover-estrutura       { fontes?, grupos?, pistas?, clipes? }   remove por id; recusa se algo que fica ainda referencia o removido
//                           (pista com clipes que ficam, grupo pai de pistas/grupos que ficam, fonte usada por clipes que ficam):
//                           remover uma pista exige remover seus clipes no mesmo comando
//   extensao-instrumentos   { envelope }   substitui (ou remove, com null) extensions.instrumentos (inversas e operações de instrumentos)
//   extensao-adaptativa    { envelope }   substitui (ou remove, com null) extensions.adaptativa; recusa envelope com problemas estruturais ou extensão futura
//   lote      { comandos }                           composto atômico
//   patch     { remover: string[], inserir: { indice, clipe }[] }   usado pelas inversas

import { clonarProjeto, criarClipe } from './projeto.mjs';
import { ehObjetoSimples, validarProjeto } from './validacao.mjs';
import { ehDuracaoQuadrosValida, ehQuadroValido } from './tempo.mjs';
import { FORMAS_CURVA } from './curvas.mjs';
import { PARAMETROS_AUTOMACAO, problemasDePontos } from './automacao.mjs';
import { problemasDoEfeito, resolverParametros } from './efeitos-catalogo.mjs';
import { TIPO_COMANDO_EXTENSAO_INSTRUMENTOS, aplicarComandoExtensaoInstrumentos } from './instrumentos/revisoes.mjs';
import { TIPO_COMANDO_EXTENSAO_ADAPTATIVA, aplicarComandoExtensaoAdaptativa, problemasNovosAdaptativa } from './adaptativa/comando.mjs';

/** @typedef {import('./projeto.mjs').ProjetoStudioV1} ProjetoStudioV1 */
/** @typedef {import('./projeto.mjs').ClipeProjeto} ClipeProjeto */
/** @typedef {{ codigo: string, caminho: string, mensagem: string, problemas?: Array<{ codigo: string, caminho: string, mensagem: string }> }} ErroComando */
/**
 * @typedef {{ ok: true, documento: ProjetoStudioV1, inversa: Record<string, any>, direta: Record<string, any>, criados: string[] }
 *   | { ok: false, erro: ErroComando }} ResultadoComando
 */

export const TIPOS_COMANDO = Object.freeze({
    MOVER: 'mover',
    DIVIDIR: 'dividir',
    REUNIR: 'reunir',
    APARAR: 'aparar',
    COPIAR: 'copiar',
    DUPLICAR: 'duplicar',
    EXCLUIR: 'excluir',
    ALINHAR: 'alinhar',
    CROSSFADE: 'crossfade',
    MIXER: 'mixer',
    PONTO_AUTOMACAO: 'ponto-automacao',
    REMOVER_PONTO_AUTOMACAO: 'remover-ponto-automacao',
    AUTOMACAO: 'automacao',
    EFEITOS: 'efeitos',
    EFEITO_ADICIONAR: 'efeito-adicionar',
    EFEITO_REMOVER: 'efeito-remover',
    EFEITO_MOVER: 'efeito-mover',
    EFEITO_BYPASS: 'efeito-bypass',
    EFEITO_PARAMETRO: 'efeito-parametro',
    EXTENSAO_INSTRUMENTOS: TIPO_COMANDO_EXTENSAO_INSTRUMENTOS,
    EXTENSAO_ADAPTATIVA: TIPO_COMANDO_EXTENSAO_ADAPTATIVA,
    INSERIR_ESTRUTURA: 'inserir-estrutura',
    REMOVER_ESTRUTURA: 'remover-estrutura',
    LOTE: 'lote',
    PATCH: 'patch',
});

export const CODIGOS_COMANDO = Object.freeze({
    COMANDO_INVALIDO: 'COMANDO_INVALIDO',
    PARAMETRO_INVALIDO: 'PARAMETRO_INVALIDO',
    CLIPE_INEXISTENTE: 'CLIPE_INEXISTENTE',
    QUADRO_FORA_DO_CLIPE: 'QUADRO_FORA_DO_CLIPE',
    CLIPES_NAO_REUNIVEIS: 'CLIPES_NAO_REUNIVEIS',
    CLIPES_NAO_SOBREPOSTOS: 'CLIPES_NAO_SOBREPOSTOS',
    PROJETO_INVALIDO: 'PROJETO_INVALIDO',
    ID_EXISTENTE: 'ID_EXISTENTE',
    ESTRUTURA_INEXISTENTE: 'ESTRUTURA_INEXISTENTE',
    REFERENCIA_PENDENTE: 'REFERENCIA_PENDENTE',
});

class ErroDeComando extends Error {
    /**
     * @param {string} codigo
     * @param {string} caminho
     * @param {string} mensagem
     */
    constructor(codigo, caminho, mensagem) {
        super(mensagem);
        this.codigo = codigo;
        this.caminho = caminho;
    }
}

const ehObjeto = /** @type {(v: unknown) => v is Record<string, any>} */ (ehObjetoSimples);

/**
 * @param {string} codigo
 * @param {string} caminho
 * @param {string} mensagem
 * @returns {never}
 */
function falhar(codigo, caminho, mensagem) {
    throw new ErroDeComando(codigo, caminho, mensagem);
}

/**
 * @param {string} caminho
 * @param {string} mensagem
 * @returns {never}
 */
function parametroInvalido(caminho, mensagem) {
    return falhar(CODIGOS_COMANDO.PARAMETRO_INVALIDO, caminho, mensagem);
}

/** @param {ClipeProjeto} c */
const fimDe = (c) => c.startFrame + c.durationFrames;

/**
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function iguais(a, b) {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => iguais(/** @type {any} */ (a)[k], /** @type {any} */ (b)[k]));
}

/**
 * Patch de `de` para `para` (clipes por ID): remove o que sumiu ou mudou e reinsere o que surgiu
 * ou mudou na posição final (`indice` em `para`).
 * @param {ClipeProjeto[]} de
 * @param {ClipeProjeto[]} para
 */
function diferencaClipes(de, para) {
    const antes = new Map(de.map((c) => [c.id, c]));
    const depois = new Map(para.map((c) => [c.id, c]));
    /** @type {string[]} */
    const remover = [];
    for (const c of de) {
        const novo = depois.get(c.id);
        if (!novo || !iguais(c, novo)) remover.push(c.id);
    }
    /** @type {{ indice: number, clipe: ClipeProjeto }[]} */
    const inserir = [];
    para.forEach((c, indice) => {
        const antigo = antes.get(c.id);
        if (!antigo || !iguais(antigo, c)) inserir.push({ indice, clipe: structuredClone(c) });
    });
    return { tipo: TIPOS_COMANDO.PATCH, remover, inserir };
}

/**
 * @param {ClipeProjeto[]} clipes
 * @param {Record<string, any>} comando
 * @param {string} caminho
 */
function aplicarPatch(clipes, comando, caminho) {
    if (!Array.isArray(comando.remover) || !Array.isArray(comando.inserir)) {
        parametroInvalido(caminho, 'patch exige remover[] e inserir[].');
    }
    const fora = new Set(comando.remover);
    const resto = clipes.filter((c) => !fora.has(c.id));
    const entradas = [...comando.inserir].sort((a, b) => a.indice - b.indice);
    for (const entrada of entradas) {
        if (!ehObjeto(entrada) || !ehQuadroValido(entrada.indice) || entrada.indice > resto.length || !ehObjeto(entrada.clipe)) {
            parametroInvalido(`${caminho}.inserir`, 'Entrada de patch inválida.');
        }
        resto.splice(entrada.indice, 0, /** @type {ClipeProjeto} */ (structuredClone(entrada.clipe)));
    }
    clipes.length = 0;
    clipes.push(...resto);
}

/** Coleções estruturais: chave do comando -> propriedade do documento. Clipes ficam por último (referenciam as demais). */
const COLECOES_ESTRUTURA = /** @type {const} */ ([['fontes', 'sources'], ['grupos', 'groups'], ['pistas', 'tracks'], ['clipes', 'clips']]);

/**
 * @param {Estado} estado
 * @param {Record<string, any>} comando
 * @param {string} caminho
 */
function inserirEstrutura(estado, comando, caminho) {
    for (const [chave, prop] of COLECOES_ESTRUTURA) {
        const itens = comando[chave];
        if (itens === undefined) continue;
        if (!Array.isArray(itens) || !itens.every((i) => ehObjeto(i) && typeof i.id === 'string' && i.id !== '')) {
            parametroInvalido(`${caminho}.${chave}`, `${chave} deve ser uma lista de itens com id.`);
        }
        const indices = comando.indices?.[chave];
        if (indices !== undefined && (!Array.isArray(indices) || indices.length !== itens.length || !indices.every(ehQuadroValido))) {
            parametroInvalido(`${caminho}.indices.${chave}`, 'indices deve ter um quadro inteiro >= 0 por item.');
        }
        const lista = /** @type {Array<{ id: string }>} */ (/** @type {any} */ (estado.documento)[prop]);
        const vistos = new Set(lista.map((i) => i.id));
        const entradas = itens.map((item, i) => ({ item, indice: indices ? indices[i] : Infinity, ordem: i }));
        for (const { item } of entradas) {
            if (vistos.has(item.id)) falhar(CODIGOS_COMANDO.ID_EXISTENTE, `${caminho}.${chave}`, `Já existe um item com o id "${item.id}" em ${prop}.`);
            vistos.add(item.id);
        }
        entradas.sort((a, b) => (a.indice === b.indice ? a.ordem - b.ordem : a.indice - b.indice));
        for (const { item, indice } of entradas) lista.splice(Math.min(indice, lista.length), 0, structuredClone(item));
    }
}

/**
 * @param {Estado} estado
 * @param {Record<string, any>} comando
 * @param {string} caminho
 */
function removerEstrutura(estado, comando, caminho) {
    const doc = /** @type {Record<string, any>} */ (estado.documento);
    /** @type {Record<string, Set<string>>} */
    const removidos = {};
    for (const [chave, prop] of COLECOES_ESTRUTURA) {
        const ids = comando[chave];
        if (ids === undefined) continue;
        if (!Array.isArray(ids) || !ids.every((i) => typeof i === 'string' && i !== '') || new Set(ids).size !== ids.length) {
            parametroInvalido(`${caminho}.${chave}`, `${chave} deve ser uma lista de ids sem repetições.`);
        }
        const existentes = new Set(doc[prop].map((/** @type {{ id: string }} */ i) => i.id));
        for (const id of ids) if (!existentes.has(id)) falhar(CODIGOS_COMANDO.ESTRUTURA_INEXISTENTE, `${caminho}.${chave}`, `Item inexistente em ${prop}: "${id}".`);
        removidos[prop] = new Set(ids);
        doc[prop].splice(0, doc[prop].length, ...doc[prop].filter((/** @type {{ id: string }} */ i) => !removidos[prop].has(i.id)));
    }
    const pendente = (/** @type {string} */ prop, /** @type {string | null} */ id, /** @type {string} */ quem) => {
        if (id !== null && removidos[prop]?.has(id)) falhar(CODIGOS_COMANDO.REFERENCIA_PENDENTE, caminho, `${quem} ainda referencia "${id}" em ${prop}; remova-o junto ou antes.`);
    };
    for (const c of estado.documento.clips) {
        pendente('tracks', c.trackId, `O clipe "${c.id}"`);
        pendente('sources', c.sourceId, `O clipe "${c.id}"`);
    }
    for (const p of estado.documento.tracks) pendente('groups', p.parentGroupId, `A pista "${p.id}"`);
    for (const g of estado.documento.groups) pendente('groups', g.parentGroupId, `O grupo "${g.id}"`);
}

/**
 * Comandos que levam `para` (estado atual) à estrutura de `de` (alvo): remove o que só existe em `para` e
 * reinsere, nas posições de `de`, o que só existe em `de`. Clipes ficam a cargo de `patch`.
 * @param {ProjetoStudioV1} de
 * @param {ProjetoStudioV1} para
 * @returns {Record<string, any>[]}
 */
function diferencaEstrutura(de, para) {
    /** @type {Record<string, any>} */
    const remover = { tipo: TIPOS_COMANDO.REMOVER_ESTRUTURA };
    /** @type {Record<string, any>} */
    const inserir = { tipo: TIPOS_COMANDO.INSERIR_ESTRUTURA, indices: {} };
    for (const [chave, prop] of COLECOES_ESTRUTURA) {
        if (prop === 'clips') continue;
        const alvo = /** @type {Array<{ id: string }>} */ (/** @type {any} */ (de)[prop]);
        const atual = /** @type {Array<{ id: string }>} */ (/** @type {any} */ (para)[prop]);
        const idsAtual = new Set(atual.map((i) => i.id));
        const idsAlvo = new Set(alvo.map((i) => i.id));
        const sobra = atual.filter((i) => !idsAlvo.has(i.id)).map((i) => i.id);
        if (sobra.length > 0) remover[chave] = sobra;
        const falta = alvo.map((item, indice) => ({ item, indice })).filter(({ item }) => !idsAtual.has(item.id));
        if (falta.length > 0) {
            inserir[chave] = falta.map(({ item }) => structuredClone(item));
            inserir.indices[chave] = falta.map(({ indice }) => indice);
        }
    }
    return [...(Object.keys(remover).length > 1 ? [remover] : []), ...(Object.keys(inserir.indices).length > 0 ? [inserir] : [])];
}

/** Campos da mix editáveis por `mixer` (o solo é monitoração e fica fora do documento). */
const CAMPOS_MIXER = Object.freeze({ pista: ['gain', 'pan', 'muted'], grupo: ['gain', 'muted'] });

/**
 * `ajustes` de `mixer` com os valores de `de` nas pistas/grupos que diferem de `para`
 * (aplicá-los em `para` volta a `de`).
 * @param {ProjetoStudioV1} de
 * @param {ProjetoStudioV1} para
 * @returns {{ alvo: 'pista' | 'grupo', id: string, campo: string, valor: any }[]}
 */
function diferencaMixer(de, para) {
    /** @type {{ alvo: 'pista' | 'grupo', id: string, campo: string, valor: any }[]} */
    const ajustes = [];
    for (const [alvo, lista, outra, campos] of /** @type {const} */ ([
        ['pista', de.tracks, para.tracks, CAMPOS_MIXER.pista],
        ['grupo', de.groups, para.groups, CAMPOS_MIXER.grupo],
    ])) {
        const mapa = new Map(outra.map((x) => [x.id, x]));
        for (const item of lista) {
            const novo = mapa.get(item.id);
            if (!novo) continue;
            for (const campo of campos) {
                if (/** @type {any} */ (item)[campo] !== /** @type {any} */ (novo)[campo]) {
                    ajustes.push({ alvo, id: item.id, campo, valor: /** @type {any} */ (item)[campo] });
                }
            }
        }
    }
    return ajustes;
}

/**
 * Comandos `automacao` que restauram a lista de pontos de `de` nas pistas cuja automação difere em `para`.
 * @param {ProjetoStudioV1} de
 * @param {ProjetoStudioV1} para
 * @returns {Record<string, any>[]}
 */
function diferencaAutomacao(de, para) {
    const mapa = new Map(para.tracks.map((p) => [p.id, p]));
    return de.tracks
        .filter((p) => mapa.has(p.id) && !iguais(p.automation, mapa.get(p.id)?.automation))
        .map((p) => ({ tipo: TIPOS_COMANDO.AUTOMACAO, pistaId: p.id, pontos: structuredClone(p.automation) }));
}

/**
 * Comandos `efeitos` que restauram a cadeia de `de` nas pistas cuja cadeia difere em `para`.
 * @param {ProjetoStudioV1} de
 * @param {ProjetoStudioV1} para
 * @returns {Record<string, any>[]}
 */
function diferencaEfeitos(de, para) {
    const mapa = new Map(para.tracks.map((p) => [p.id, p]));
    return de.tracks
        .filter((p) => mapa.has(p.id) && !iguais(p.effects, mapa.get(p.id)?.effects))
        .map((p) => ({ tipo: TIPOS_COMANDO.EFEITOS, pistaId: p.id, efeitos: structuredClone(p.effects) }));
}

/**
 * Comando `extensao-instrumentos` que restaura a extensão de `de` se ela difere da de `para`.
 * @param {ProjetoStudioV1} de
 * @param {ProjetoStudioV1} para
 * @returns {Record<string, any>[]}
 */
function diferencaExtensaoInstrumentos(de, para) {
    const a = de.extensions?.instrumentos;
    if (iguais(a, para.extensions?.instrumentos)) return [];
    return [{ tipo: TIPOS_COMANDO.EXTENSAO_INSTRUMENTOS, envelope: a === undefined ? null : structuredClone(a) }];
}

/**
 * Comando `extensao-adaptativa` que restaura a extensão de `de` se ela difere da de `para`.
 * @param {ProjetoStudioV1} de
 * @param {ProjetoStudioV1} para
 * @returns {Record<string, any>[]}
 */
function diferencaExtensaoAdaptativa(de, para) {
    const a = de.extensions?.adaptativa;
    if (iguais(a, para.extensions?.adaptativa)) return [];
    return [{ tipo: TIPOS_COMANDO.EXTENSAO_ADAPTATIVA, envelope: a === undefined ? null : structuredClone(a) }];
}

/** Ordem canônica da lista: parâmetro (gain, pan) e quadro. */
const ordenarPontos = (/** @type {import('./automacao.mjs').PontoAutomacao[]} */ pontos) =>
    pontos.sort((a, b) => PARAMETROS_AUTOMACAO.indexOf(a.parametro) - PARAMETROS_AUTOMACAO.indexOf(b.parametro) || a.frame - b.frame);

/**
 * @param {Estado} estado
 * @param {Record<string, any>} comando
 * @param {string} caminho
 */
function obterPistaDeAutomacao(estado, comando, caminho) {
    const pista = estado.pistas.find((p) => p.id === comando.pistaId);
    if (!pista) parametroInvalido(`${caminho}.pistaId`, `Pista "${comando.pistaId}" não existe.`);
    return pista;
}

/**
 * Efeito `comando.efeitoId` da cadeia (ou erro de parâmetro).
 * @param {ProjetoStudioV1['tracks'][number]} pista
 * @param {Record<string, any>} comando
 * @param {string} caminho
 */
function obterEfeito(pista, comando, caminho) {
    const indice = pista.effects.findIndex((e) => e.id === comando.efeitoId);
    if (indice < 0) parametroInvalido(`${caminho}.efeitoId`, `Efeito "${comando.efeitoId}" não existe na pista.`);
    return { indice, efeito: pista.effects[indice] };
}

/**
 * Recusa o efeito com o primeiro problema estrutural encontrado.
 * @param {unknown} efeito
 * @param {string} caminho
 */
function exigirEfeitoValido(efeito, caminho) {
    const p = problemasDoEfeito(efeito)[0];
    if (p) parametroInvalido(p.campo ? `${caminho}.${p.campo}` : caminho, p.mensagem);
}

/**
 * @typedef {{ clipes: ClipeProjeto[], pistas: ProjetoStudioV1['tracks'], grupos: ProjetoStudioV1['groups'], documento: ProjetoStudioV1, gerarId: (prefixo?: string) => string, criados: string[] }} Estado
 */

/**
 * @param {Estado} estado
 * @param {string} id
 * @param {string} caminho
 */
function obterClipe(estado, id, caminho) {
    if (typeof id !== 'string' || id === '') {
        parametroInvalido(caminho, 'ID de clipe inválido.');
    }
    const clipe = estado.clipes.find((c) => c.id === id);
    if (!clipe) {
        falhar(CODIGOS_COMANDO.CLIPE_INEXISTENTE, caminho, `Clipe inexistente: "${id}".`);
    }
    return clipe;
}

/**
 * @param {Estado} estado
 * @param {unknown} ids
 * @param {string} caminho
 * @returns {ClipeProjeto[]}
 */
function obterClipes(estado, ids, caminho) {
    if (!Array.isArray(ids) || ids.length === 0 || new Set(ids).size !== ids.length) {
        parametroInvalido(caminho, 'clipeIds deve ser uma lista não vazia sem repetições.');
    }
    return ids.map((id, i) => obterClipe(estado, id, `${caminho}[${i}]`));
}

/**
 * @param {Estado} estado
 * @param {Record<string, any>} comando
 * @param {string} caminho
 * @returns {[ClipeProjeto, ClipeProjeto]}
 */
function obterPar(estado, comando, caminho) {
    const alvos = obterClipes(estado, comando.clipeIds, `${caminho}.clipeIds`);
    if (alvos.length !== 2) parametroInvalido(`${caminho}.clipeIds`, `${comando.tipo} exige exatamente dois clipes.`);
    return /** @type {[ClipeProjeto, ClipeProjeto]} */ (alvos);
}

/**
 * @param {unknown} valor
 * @param {string} caminho
 * @returns {number}
 */
function exigirQuadro(valor, caminho) {
    if (!ehQuadroValido(valor)) {
        parametroInvalido(caminho, 'Esperado quadro inteiro seguro >= 0.');
    }
    return /** @type {number} */ (valor);
}

/**
 * Ajusta fades para caber na duração (fadeIn tem prioridade).
 * @param {ClipeProjeto} clipe
 */
function ajustarFades(clipe) {
    clipe.fadeIn = Math.min(clipe.fadeIn, clipe.durationFrames);
    clipe.fadeOut = Math.min(clipe.fadeOut, clipe.durationFrames - clipe.fadeIn);
}

/**
 * @param {Estado} estado
 * @returns {string}
 */
function novoIdClipe(estado) {
    const usados = new Set(estado.clipes.map((c) => c.id));
    for (let i = 0; i < 1000; i += 1) {
        const id = estado.gerarId('clp');
        if (typeof id === 'string' && id !== '' && !usados.has(id)) return id;
    }
    return falhar(CODIGOS_COMANDO.COMANDO_INVALIDO, '$', 'O gerador de IDs não produziu um ID livre.');
}

/**
 * @param {Estado} estado
 * @param {ClipeProjeto[]} originais
 * @param {number} deslocamento
 * @param {string | undefined} trackId
 */
function inserirCopias(estado, originais, deslocamento, trackId) {
    for (const original of originais) {
        const copia = criarClipe({ ...original, id: novoIdClipe(estado), startFrame: original.startFrame + deslocamento, trackId: trackId ?? original.trackId });
        estado.clipes.push(copia);
        estado.criados.push(copia.id);
    }
}

/**
 * @param {Estado} estado
 * @param {Record<string, any>} comando
 * @param {string} caminho
 */
function executar(estado, comando, caminho) {
    if (!ehObjeto(comando) || typeof comando.tipo !== 'string') {
        falhar(CODIGOS_COMANDO.COMANDO_INVALIDO, caminho, 'Comando deve ser um objeto com `tipo`.');
    }
    switch (comando.tipo) {
        case TIPOS_COMANDO.MOVER: {
            const clipe = obterClipe(estado, comando.clipeId, `${caminho}.clipeId`);
            clipe.startFrame = exigirQuadro(comando.startFrame, `${caminho}.startFrame`);
            if (comando.trackId !== undefined) clipe.trackId = comando.trackId;
            return;
        }
        case TIPOS_COMANDO.DIVIDIR: {
            const clipe = obterClipe(estado, comando.clipeId, `${caminho}.clipeId`);
            const quadro = exigirQuadro(comando.quadro, `${caminho}.quadro`);
            const fim = fimDe(clipe);
            if (quadro <= clipe.startFrame || quadro >= fim) {
                falhar(CODIGOS_COMANDO.QUADRO_FORA_DO_CLIPE, `${caminho}.quadro`, 'O quadro de divisão deve estar estritamente dentro do clipe.');
            }
            const duracaoEsq = quadro - clipe.startFrame;
            const direito = { ...clipe, id: novoIdClipe(estado), startFrame: quadro, sourceOffsetFrame: clipe.sourceOffsetFrame + duracaoEsq, durationFrames: fim - quadro, fadeIn: 0 };
            clipe.durationFrames = duracaoEsq;
            clipe.fadeOut = 0;
            delete clipe.fadeOutCurve;
            delete direito.fadeInCurve;
            ajustarFades(clipe);
            ajustarFades(direito);
            estado.clipes.splice(estado.clipes.indexOf(clipe) + 1, 0, direito);
            estado.criados.push(direito.id);
            return;
        }
        case TIPOS_COMANDO.REUNIR: {
            const [esq, dir] = obterPar(estado, comando, caminho);
            const contiguos = esq.trackId === dir.trackId && esq.sourceId === dir.sourceId && esq.gain === dir.gain &&
                fimDe(esq) === dir.startFrame &&
                esq.sourceOffsetFrame + esq.durationFrames === dir.sourceOffsetFrame;
            if (!contiguos) {
                falhar(CODIGOS_COMANDO.CLIPES_NAO_REUNIVEIS, `${caminho}.clipeIds`, 'Clipes devem ser contíguos no projeto e na fonte, com mesma pista, fonte e ganho.');
            }
            esq.durationFrames += dir.durationFrames;
            esq.fadeOut = dir.fadeOut;
            if (dir.fadeOutCurve !== undefined) esq.fadeOutCurve = dir.fadeOutCurve;
            else delete esq.fadeOutCurve;
            ajustarFades(esq);
            estado.clipes.splice(estado.clipes.indexOf(dir), 1);
            return;
        }
        case TIPOS_COMANDO.APARAR: {
            const clipe = obterClipe(estado, comando.clipeId, `${caminho}.clipeId`);
            if (comando.inicioFrame === undefined && comando.fimFrame === undefined) {
                parametroInvalido(caminho, 'aparar exige inicioFrame e/ou fimFrame.');
            }
            const inicio = comando.inicioFrame === undefined ? clipe.startFrame : exigirQuadro(comando.inicioFrame, `${caminho}.inicioFrame`);
            const fim = comando.fimFrame === undefined ? fimDe(clipe) : exigirQuadro(comando.fimFrame, `${caminho}.fimFrame`);
            if (fim <= inicio) {
                parametroInvalido(caminho, 'Intervalo aparado vazio ou invertido.');
            }
            clipe.sourceOffsetFrame += inicio - clipe.startFrame;
            clipe.startFrame = inicio;
            clipe.durationFrames = fim - inicio;
            if (!ehDuracaoQuadrosValida(clipe.durationFrames) || clipe.sourceOffsetFrame < 0) {
                parametroInvalido(caminho, 'Aparo resulta em intervalo de fonte inválido.');
            }
            ajustarFades(clipe);
            return;
        }
        case TIPOS_COMANDO.COPIAR: {
            const originais = obterClipes(estado, comando.clipeIds, `${caminho}.clipeIds`);
            const destino = exigirQuadro(comando.destinoFrame, `${caminho}.destinoFrame`);
            const menor = Math.min(...originais.map((c) => c.startFrame));
            inserirCopias(estado, originais.map((c) => ({ ...c })), destino - menor, comando.trackId);
            return;
        }
        case TIPOS_COMANDO.DUPLICAR: {
            const originais = obterClipes(estado, comando.clipeIds, `${caminho}.clipeIds`);
            const menor = Math.min(...originais.map((c) => c.startFrame));
            const maior = Math.max(...originais.map(fimDe));
            inserirCopias(estado, originais.map((c) => ({ ...c })), maior - menor, undefined);
            return;
        }
        case TIPOS_COMANDO.EXCLUIR: {
            const alvos = new Set(obterClipes(estado, comando.clipeIds, `${caminho}.clipeIds`));
            estado.clipes.splice(0, estado.clipes.length, ...estado.clipes.filter((c) => !alvos.has(c)));
            return;
        }
        case TIPOS_COMANDO.ALINHAR: {
            const alvos = obterClipes(estado, comando.clipeIds, `${caminho}.clipeIds`);
            const quadro = comando.quadro === undefined ? alvos[0].startFrame : exigirQuadro(comando.quadro, `${caminho}.quadro`);
            for (const c of alvos) c.startFrame = quadro;
            return;
        }
        case TIPOS_COMANDO.CROSSFADE: {
            const alvos = obterPar(estado, comando, caminho);
            const curva = comando.curva ?? 'linear';
            if (typeof curva !== 'string' || !Object.hasOwn(FORMAS_CURVA, curva)) {
                parametroInvalido(`${caminho}.curva`, `curva deve ser: ${Object.keys(FORMAS_CURVA).join(', ')}.`);
            }
            const [primeiro, segundo] = alvos[0].startFrame <= alvos[1].startFrame ? alvos : [alvos[1], alvos[0]];
            const fimPrimeiro = fimDe(primeiro);
            const fimSegundo = fimDe(segundo);
            if (primeiro.trackId !== segundo.trackId || segundo.startFrame <= primeiro.startFrame || segundo.startFrame >= fimPrimeiro || fimSegundo <= fimPrimeiro) {
                falhar(CODIGOS_COMANDO.CLIPES_NAO_SOBREPOSTOS, `${caminho}.clipeIds`, 'Crossfade exige dois clipes da mesma pista que se sobreponham parcialmente (o segundo começa dentro do primeiro e termina depois).');
            }
            const sobreposicao = fimPrimeiro - segundo.startFrame;
            primeiro.fadeOut = sobreposicao;
            primeiro.fadeOutCurve = curva;
            segundo.fadeIn = sobreposicao;
            segundo.fadeInCurve = curva;
            return;
        }
        case TIPOS_COMANDO.MIXER: {
            if (!Array.isArray(comando.ajustes) || comando.ajustes.length === 0) {
                parametroInvalido(`${caminho}.ajustes`, 'mixer exige lista não vazia de ajustes.');
            }
            comando.ajustes.forEach((/** @type {any} */ a, /** @type {number} */ i) => {
                const c = `${caminho}.ajustes[${i}]`;
                if (!ehObjeto(a) || (a.alvo !== 'pista' && a.alvo !== 'grupo') || typeof a.id !== 'string') {
                    parametroInvalido(c, 'Ajuste de mixer inválido.');
                }
                const lista = a.alvo === 'pista' ? estado.pistas : estado.grupos;
                const item = /** @type {Record<string, any> | undefined} */ (lista.find((x) => x.id === a.id));
                if (!item) parametroInvalido(`${c}.id`, `${a.alvo === 'pista' ? 'Pista' : 'Grupo'} "${a.id}" não existe.`);
                if (!CAMPOS_MIXER[/** @type {'pista' | 'grupo'} */ (a.alvo)].includes(a.campo)) {
                    parametroInvalido(`${c}.campo`, `Campo "${a.campo}" não é editável em ${a.alvo}.`);
                }
                const ok = a.campo === 'muted'
                    ? typeof a.valor === 'boolean'
                    : (typeof a.valor === 'number' && Number.isFinite(a.valor) && (a.campo === 'gain' ? a.valor >= 0 : Math.abs(a.valor) <= 1));
                if (!ok) parametroInvalido(`${c}.valor`, `Valor inválido para ${a.campo}.`);
                item[a.campo] = a.valor;
            });
            return;
        }
        case TIPOS_COMANDO.PONTO_AUTOMACAO:
        case TIPOS_COMANDO.REMOVER_PONTO_AUTOMACAO: {
            const pista = obterPistaDeAutomacao(estado, comando, caminho);
            const ponto = { parametro: comando.parametro, frame: comando.frame, valor: comando.valor, interpolacao: comando.interpolacao ?? 'linear' };
            const remover = comando.tipo === TIPOS_COMANDO.REMOVER_PONTO_AUTOMACAO;
            const invalido = problemasDePontos([remover ? { ...ponto, valor: 0 } : ponto])[0];
            if (invalido) parametroInvalido(`${caminho}.${invalido.campo}`, invalido.mensagem);
            const indice = pista.automation.findIndex((p) => p.parametro === ponto.parametro && p.frame === ponto.frame);
            if (remover) {
                if (indice < 0) parametroInvalido(caminho, `Não há ponto de ${ponto.parametro} no quadro ${ponto.frame}.`);
                pista.automation.splice(indice, 1);
            } else if (indice >= 0) {
                pista.automation[indice] = /** @type {any} */ (ponto);
            } else {
                pista.automation.push(/** @type {any} */ (ponto));
            }
            ordenarPontos(pista.automation);
            return;
        }
        case TIPOS_COMANDO.AUTOMACAO: {
            const pista = obterPistaDeAutomacao(estado, comando, caminho);
            if (!Array.isArray(comando.pontos)) parametroInvalido(`${caminho}.pontos`, 'automacao exige a lista de pontos.');
            pista.automation = structuredClone(comando.pontos);
            return;
        }
        case TIPOS_COMANDO.EFEITOS: {
            const pista = obterPistaDeAutomacao(estado, comando, caminho);
            if (!Array.isArray(comando.efeitos)) parametroInvalido(`${caminho}.efeitos`, 'efeitos exige a lista de efeitos.');
            pista.effects = structuredClone(comando.efeitos);
            return;
        }
        case TIPOS_COMANDO.EFEITO_ADICIONAR: {
            const pista = obterPistaDeAutomacao(estado, comando, caminho);
            const dado = comando.efeito;
            if (!ehObjeto(dado)) parametroInvalido(`${caminho}.efeito`, 'efeito-adicionar exige o efeito.');
            const base = { id: dado.id ?? estado.gerarId('fx'), tipo: dado.tipo, bypass: dado.bypass ?? false };
            exigirEfeitoValido({ ...base, parametros: dado.parametros ?? {} }, `${caminho}.efeito`);
            const indice = comando.indice ?? pista.effects.length;
            if (!Number.isInteger(indice) || indice < 0 || indice > pista.effects.length) parametroInvalido(`${caminho}.indice`, 'indice fora da cadeia.');
            pista.effects.splice(indice, 0, { ...base, parametros: resolverParametros(base.tipo, dado.parametros) });
            return;
        }
        case TIPOS_COMANDO.EFEITO_REMOVER: {
            const pista = obterPistaDeAutomacao(estado, comando, caminho);
            pista.effects.splice(obterEfeito(pista, comando, caminho).indice, 1);
            return;
        }
        case TIPOS_COMANDO.EFEITO_MOVER: {
            const pista = obterPistaDeAutomacao(estado, comando, caminho);
            const { indice, efeito } = obterEfeito(pista, comando, caminho);
            if (!Number.isInteger(comando.indice) || comando.indice < 0 || comando.indice >= pista.effects.length) parametroInvalido(`${caminho}.indice`, 'indice fora da cadeia.');
            pista.effects.splice(indice, 1);
            pista.effects.splice(comando.indice, 0, efeito);
            return;
        }
        case TIPOS_COMANDO.EFEITO_BYPASS: {
            const { efeito } = obterEfeito(obterPistaDeAutomacao(estado, comando, caminho), comando, caminho);
            if (typeof comando.bypass !== 'boolean') parametroInvalido(`${caminho}.bypass`, 'bypass deve ser booleano.');
            efeito.bypass = comando.bypass;
            return;
        }
        case TIPOS_COMANDO.EFEITO_PARAMETRO: {
            const { efeito } = obterEfeito(obterPistaDeAutomacao(estado, comando, caminho), comando, caminho);
            const novo = { ...efeito, parametros: { ...efeito.parametros, [comando.parametro]: comando.valor } };
            exigirEfeitoValido(novo, caminho);
            efeito.parametros = novo.parametros;
            return;
        }
        case TIPOS_COMANDO.INSERIR_ESTRUTURA:
            inserirEstrutura(estado, comando, caminho);
            return;
        case TIPOS_COMANDO.REMOVER_ESTRUTURA:
            removerEstrutura(estado, comando, caminho);
            return;
        case TIPOS_COMANDO.EXTENSAO_INSTRUMENTOS: {
            const resultado = aplicarComandoExtensaoInstrumentos(estado.documento, /** @type {any} */ (comando));
            if (!resultado.ok) falhar(resultado.erro.codigo, `${caminho}.envelope`, resultado.erro.mensagem);
            estado.documento.extensions = resultado.documento.extensions;
            return;
        }
        case TIPOS_COMANDO.EXTENSAO_ADAPTATIVA: {
            const resultado = aplicarComandoExtensaoAdaptativa(estado.documento, /** @type {any} */ (comando));
            if (!resultado.ok) falhar(resultado.erro.codigo, `${caminho}.envelope`, resultado.erro.mensagem);
            estado.documento.extensions = resultado.documento.extensions;
            return;
        }
        case TIPOS_COMANDO.LOTE: {
            if (!Array.isArray(comando.comandos) || comando.comandos.length === 0) {
                parametroInvalido(`${caminho}.comandos`, 'lote exige lista não vazia de comandos.');
            }
            comando.comandos.forEach((sub, i) => executar(estado, sub, `${caminho}.comandos[${i}]`));
            return;
        }
        case TIPOS_COMANDO.PATCH:
            aplicarPatch(estado.clipes, comando, caminho);
            return;
        default:
            falhar(CODIGOS_COMANDO.COMANDO_INVALIDO, `${caminho}.tipo`, `Tipo de comando desconhecido: "${comando.tipo}".`);
    }
}

/**
 * Aplica um comando sem mutar `documento`. Falha não produz mudança parcial.
 * @param {ProjetoStudioV1} documento
 * @param {Record<string, any>} comando
 * @param {{ gerarId?: (prefixo?: string) => string }} [opcoes]
 * @returns {ResultadoComando}
 */
export function aplicarComando(documento, comando, opcoes = {}) {
    try {
        const copia = clonarProjeto(documento);
        const estado = {
            clipes: copia.clips,
            pistas: copia.tracks,
            grupos: copia.groups,
            documento: copia,
            gerarId: opcoes.gerarId ?? ((prefixo = 'item') => `${prefixo}-${Math.random().toString(36).slice(2, 10)}`),
            criados: /** @type {string[]} */ ([]),
        };
        executar(estado, comando, '$');
        const validacao = validarProjeto(copia);
        if (!validacao.valido) {
            const primeiro = validacao.problemas[0];
            return {
                ok: false,
                erro: { codigo: CODIGOS_COMANDO.PROJETO_INVALIDO, caminho: primeiro.caminho, mensagem: primeiro.mensagem, problemas: validacao.problemas },
            };
        }
        // Integridade da composição adaptativa (ex.: fonte removida ainda usada por camada): só recusa o que piora.
        const novos = problemasNovosAdaptativa(documento, copia);
        if (novos.length > 0) {
            return { ok: false, erro: { codigo: CODIGOS_COMANDO.PROJETO_INVALIDO, caminho: novos[0].caminho, mensagem: novos[0].mensagem, problemas: novos } };
        }
        // `documento` não é mutado: serve de estado anterior para as diferenças.
        const inversaClipes = diferencaClipes(copia.clips, documento.clips);
        const diretaClipes = diferencaClipes(documento.clips, copia.clips);
        const clipesMudaram = inversaClipes.remover.length > 0 || inversaClipes.inserir.length > 0;
        /** Com mudança de mix ou de automação, a inversa restaura também os valores antigos das pistas/grupos. */
        const compor = (/** @type {Record<string, any>} */ patch, /** @type {unknown[]} */ ajustes, /** @type {Record<string, any>[]} */ extras) => {
            const partes = [
                ...(clipesMudaram ? [patch] : []),
                ...(ajustes.length > 0 ? [{ tipo: TIPOS_COMANDO.MIXER, ajustes }] : []),
                ...extras,
            ];
            if (partes.length === 0) return patch;
            return partes.length === 1 ? partes[0] : { tipo: TIPOS_COMANDO.LOTE, comandos: partes };
        };
        return {
            ok: true,
            documento: copia,
            inversa: compor(inversaClipes, diferencaMixer(documento, copia), [...diferencaAutomacao(documento, copia), ...diferencaEfeitos(documento, copia), ...diferencaEstrutura(documento, copia), ...diferencaExtensaoInstrumentos(documento, copia), ...diferencaExtensaoAdaptativa(documento, copia)]),
            direta: compor(diretaClipes, diferencaMixer(copia, documento), [...diferencaAutomacao(copia, documento), ...diferencaEfeitos(copia, documento), ...diferencaEstrutura(copia, documento), ...diferencaExtensaoInstrumentos(copia, documento), ...diferencaExtensaoAdaptativa(copia, documento)]),
            criados: estado.criados,
        };
    } catch (erro) {
        if (erro instanceof ErroDeComando) {
            return { ok: false, erro: { codigo: erro.codigo, caminho: erro.caminho, mensagem: erro.message } };
        }
        throw erro;
    }
}
