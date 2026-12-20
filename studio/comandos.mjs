// @ts-check
// Comandos reversíveis de edição de clipes do Studio (domínio puro: sem DOM, I/O ou relógio).
//
// `aplicarComando(documento, comando, opcoes)` não muta a entrada, valida o resultado com
// `validarProjeto` e devolve `{ ok: true, documento, inversa, direta, criados }` ou
// `{ ok: false, erro }`. `inversa` é um comando `patch` (diferença de clipes por ID/índice,
// sem PCM nem blobs): aplicá-lo restaura o documento musical e produz a `direta` como inversa.
//
// Formatos dos comandos (`tipo`):
//   mover    { clipeId, startFrame, trackId? }
//   dividir  { clipeId, quadro }                      quadro absoluto do projeto, dentro de (início, fim)
//   reunir   { clipeIds: [esquerdo, direito] }        inverso lógico de dividir (contíguos, mesma fonte/pista/ganho)
//   aparar   { clipeId, inicioFrame?, fimFrame? }     novo intervalo [início, fim) no projeto
//   copiar   { clipeIds, destinoFrame, trackId? }     cópias com IDs novos; o clipe mais cedo vai a destinoFrame
//   duplicar { clipeIds }                             cópias logo após o fim da seleção, mesmas pistas
//   excluir  { clipeIds }
//   alinhar  { clipeIds, quadro? }                    início de todos em `quadro` (padrão: início do primeiro)
//   crossfade { clipeIds: [a, b], curva? }         dois clipes sobrepostos na mesma pista; fade-out de um e fade-in do outro cobrem a sobreposição
//   lote     { comandos: [...] }                      composto atômico (um arrasto de grupo = um comando)
//   mixer    { ajustes: [{ alvo: 'pista' | 'grupo', id, campo: 'gain' | 'pan' | 'muted', valor }] }   ganho/pan/mudo de pistas e grupos (pan só em pistas)
//   patch    { remover: string[], inserir: { indice, clipe }[] }   usado pelas inversas

import { clonarProjeto, criarClipe } from './projeto.mjs';
import { validarProjeto } from './validacao.mjs';
import { ehDuracaoQuadrosValida, ehQuadroValido } from './tempo.mjs';
import { FORMAS_CURVA } from './curvas.mjs';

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

/**
 * @param {unknown} v
 * @returns {v is Record<string, any>}
 */
function ehObjeto(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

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
 * Diferença de `de` para `para` (clipes comparados por ID): remove o que sumiu ou mudou e
 * reinsere o que surgiu ou mudou na posição final (`indice` em `para`).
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
        throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, caminho, 'patch exige remover[] e inserir[].');
    }
    const fora = new Set(comando.remover);
    const resto = clipes.filter((c) => !fora.has(c.id));
    const entradas = [...comando.inserir].sort((a, b) => a.indice - b.indice);
    for (const entrada of entradas) {
        if (!ehObjeto(entrada) || !ehQuadroValido(entrada.indice) || entrada.indice > resto.length || !ehObjeto(entrada.clipe)) {
            throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, `${caminho}.inserir`, 'Entrada de patch inválida.');
        }
        resto.splice(entrada.indice, 0, /** @type {ClipeProjeto} */ (structuredClone(entrada.clipe)));
    }
    clipes.length = 0;
    clipes.push(...resto);
}

/**
/** Campos da mix editáveis por comando `mixer` (o solo é monitoração e fica fora do documento). */
export const CAMPOS_MIXER = Object.freeze({ pista: ['gain', 'pan', 'muted'], grupo: ['gain', 'muted'] });

/**
 * Valores de pistas e grupos que diferem entre `de` e `para`, no formato de `ajustes` do comando `mixer`
 * (os valores de `de`: aplicá-los em `para` volta ao estado `de`).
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
 * @typedef {{ clipes: ClipeProjeto[], pistas: ProjetoStudioV1['tracks'], grupos: ProjetoStudioV1['groups'], gerarId: (prefixo?: string) => string, criados: string[] }} Estado
 */

/**
 * @param {Estado} estado
 * @param {string} id
 * @param {string} caminho
 */
function obterClipe(estado, id, caminho) {
    if (typeof id !== 'string' || id === '') {
        throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, caminho, 'ID de clipe inválido.');
    }
    const clipe = estado.clipes.find((c) => c.id === id);
    if (!clipe) {
        throw new ErroDeComando(CODIGOS_COMANDO.CLIPE_INEXISTENTE, caminho, `Clipe inexistente: "${id}".`);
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
        throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, caminho, 'clipeIds deve ser uma lista não vazia sem repetições.');
    }
    return ids.map((id, i) => obterClipe(estado, id, `${caminho}[${i}]`));
}

/**
 * @param {unknown} valor
 * @param {string} caminho
 * @returns {number}
 */
function exigirQuadro(valor, caminho) {
    if (!ehQuadroValido(valor)) {
        throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, caminho, 'Esperado quadro inteiro seguro >= 0.');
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
    throw new ErroDeComando(CODIGOS_COMANDO.COMANDO_INVALIDO, '$', 'O gerador de IDs não produziu um ID livre.');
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
        throw new ErroDeComando(CODIGOS_COMANDO.COMANDO_INVALIDO, caminho, 'Comando deve ser um objeto com `tipo`.');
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
            const fim = clipe.startFrame + clipe.durationFrames;
            if (quadro <= clipe.startFrame || quadro >= fim) {
                throw new ErroDeComando(CODIGOS_COMANDO.QUADRO_FORA_DO_CLIPE, `${caminho}.quadro`, 'O quadro de divisão deve estar estritamente dentro do clipe.');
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
            const [esq, dir] = obterClipes(estado, comando.clipeIds, `${caminho}.clipeIds`);
            if (!dir || comando.clipeIds.length !== 2) {
                throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, `${caminho}.clipeIds`, 'reunir exige exatamente dois clipes.');
            }
            const contiguos = esq.trackId === dir.trackId && esq.sourceId === dir.sourceId && esq.gain === dir.gain &&
                esq.startFrame + esq.durationFrames === dir.startFrame &&
                esq.sourceOffsetFrame + esq.durationFrames === dir.sourceOffsetFrame;
            if (!contiguos) {
                throw new ErroDeComando(CODIGOS_COMANDO.CLIPES_NAO_REUNIVEIS, `${caminho}.clipeIds`, 'Clipes devem ser contíguos no projeto e na fonte, com mesma pista, fonte e ganho.');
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
                throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, caminho, 'aparar exige inicioFrame e/ou fimFrame.');
            }
            const fimAtual = clipe.startFrame + clipe.durationFrames;
            const inicio = comando.inicioFrame === undefined ? clipe.startFrame : exigirQuadro(comando.inicioFrame, `${caminho}.inicioFrame`);
            const fim = comando.fimFrame === undefined ? fimAtual : exigirQuadro(comando.fimFrame, `${caminho}.fimFrame`);
            if (fim <= inicio) {
                throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, caminho, 'Intervalo aparado vazio ou invertido.');
            }
            clipe.sourceOffsetFrame += inicio - clipe.startFrame;
            clipe.startFrame = inicio;
            clipe.durationFrames = fim - inicio;
            if (!ehDuracaoQuadrosValida(clipe.durationFrames) || clipe.sourceOffsetFrame < 0) {
                throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, caminho, 'Aparo resulta em intervalo de fonte inválido.');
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
            const maior = Math.max(...originais.map((c) => c.startFrame + c.durationFrames));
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
            const alvos = obterClipes(estado, comando.clipeIds, `${caminho}.clipeIds`);
            if (alvos.length !== 2) {
                throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, `${caminho}.clipeIds`, 'crossfade exige exatamente dois clipes.');
            }
            const curva = comando.curva ?? 'linear';
            if (typeof curva !== 'string' || !Object.hasOwn(FORMAS_CURVA, curva)) {
                throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, `${caminho}.curva`, `curva deve ser: ${Object.keys(FORMAS_CURVA).join(', ')}.`);
            }
            const [primeiro, segundo] = alvos[0].startFrame <= alvos[1].startFrame ? alvos : [alvos[1], alvos[0]];
            const fimPrimeiro = primeiro.startFrame + primeiro.durationFrames;
            const fimSegundo = segundo.startFrame + segundo.durationFrames;
            if (primeiro.trackId !== segundo.trackId || segundo.startFrame <= primeiro.startFrame || segundo.startFrame >= fimPrimeiro || fimSegundo <= fimPrimeiro) {
                throw new ErroDeComando(CODIGOS_COMANDO.CLIPES_NAO_SOBREPOSTOS, `${caminho}.clipeIds`, 'Crossfade exige dois clipes da mesma pista que se sobreponham parcialmente (o segundo começa dentro do primeiro e termina depois).');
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
                throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, `${caminho}.ajustes`, 'mixer exige lista não vazia de ajustes.');
            }
            comando.ajustes.forEach((/** @type {any} */ a, /** @type {number} */ i) => {
                const c = `${caminho}.ajustes[${i}]`;
                if (!ehObjeto(a) || (a.alvo !== 'pista' && a.alvo !== 'grupo') || typeof a.id !== 'string') {
                    throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, c, 'Ajuste de mixer inválido.');
                }
                const lista = a.alvo === 'pista' ? estado.pistas : estado.grupos;
                const item = /** @type {Record<string, any> | undefined} */ (lista.find((x) => x.id === a.id));
                if (!item) throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, `${c}.id`, `${a.alvo === 'pista' ? 'Pista' : 'Grupo'} "${a.id}" não existe.`);
                if (!CAMPOS_MIXER[/** @type {'pista' | 'grupo'} */ (a.alvo)].includes(a.campo)) {
                    throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, `${c}.campo`, `Campo "${a.campo}" não é editável em ${a.alvo}.`);
                }
                const ok = a.campo === 'muted'
                    ? typeof a.valor === 'boolean'
                    : (typeof a.valor === 'number' && Number.isFinite(a.valor) && (a.campo === 'gain' ? a.valor >= 0 : Math.abs(a.valor) <= 1));
                if (!ok) throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, `${c}.valor`, `Valor inválido para ${a.campo}.`);
                item[a.campo] = a.valor;
            });
            return;
        }
        case TIPOS_COMANDO.LOTE: {
            if (!Array.isArray(comando.comandos) || comando.comandos.length === 0) {
                throw new ErroDeComando(CODIGOS_COMANDO.PARAMETRO_INVALIDO, `${caminho}.comandos`, 'lote exige lista não vazia de comandos.');
            }
            comando.comandos.forEach((sub, i) => executar(estado, sub, `${caminho}.comandos[${i}]`));
            return;
        }
        case TIPOS_COMANDO.PATCH:
            aplicarPatch(estado.clipes, comando, caminho);
            return;
        default:
            throw new ErroDeComando(CODIGOS_COMANDO.COMANDO_INVALIDO, `${caminho}.tipo`, `Tipo de comando desconhecido: "${comando.tipo}".`);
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
        const antigos = structuredClone(copia.clips);
        const antesMixer = clonarProjeto(documento);
        const estado = {
            clipes: copia.clips,
            pistas: copia.tracks,
            grupos: copia.groups,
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
        const inversaClipes = diferencaClipes(copia.clips, antigos);
        const diretaClipes = diferencaClipes(antigos, copia.clips);
        const ajustesInversos = diferencaMixer(antesMixer, copia);
        const ajustesDiretos = diferencaMixer(copia, antesMixer);
        if (ajustesInversos.length === 0) {
            return { ok: true, documento: copia, inversa: inversaClipes, direta: diretaClipes, criados: estado.criados };
        }
        // Com mudança de mix, a inversa restaura os valores antigos de pistas/grupos (e os clipes, se também mudaram).
        const clipesMudaram = inversaClipes.remover.length > 0 || inversaClipes.inserir.length > 0;
        /** @param {Record<string, any>} patch @param {unknown[]} ajustes */
        const compor = (patch, ajustes) => (clipesMudaram
            ? { tipo: TIPOS_COMANDO.LOTE, comandos: [patch, { tipo: TIPOS_COMANDO.MIXER, ajustes }] }
            : { tipo: TIPOS_COMANDO.MIXER, ajustes });
        return {
            ok: true,
            documento: copia,
            inversa: compor(inversaClipes, ajustesInversos),
            direta: compor(diretaClipes, ajustesDiretos),
            criados: estado.criados,
        };
    } catch (erro) {
        if (erro instanceof ErroDeComando) {
            return { ok: false, erro: { codigo: erro.codigo, caminho: erro.caminho, mensagem: erro.message } };
        }
        throw erro;
    }
}
