// @ts-check
// Comando `extensao-adaptativa { envelope }` do Studio (domínio puro): substitui, ou remove com `null`,
// `extensions.adaptativa`. Imita `extensao-instrumentos`. Só problemas estruturais bloqueiam; a publicação não é validada aqui.

import { NAMESPACE_ADAPTATIVA, VERSAO_ESQUEMA_ADAPTATIVA } from '../../adaptativa/documento.mjs';
import { lerExtensaoAdaptativa, validarComposicao } from '../../adaptativa/validacao.mjs';
import { clonarProjeto } from '../projeto.mjs';
import { ehObjetoSimples } from '../validacao.mjs';

export const TIPO_COMANDO_EXTENSAO_ADAPTATIVA = 'extensao-adaptativa';

export const CODIGOS_EDICAO_ADAPTATIVA = Object.freeze({
    COMANDO_INVALIDO: 'COMANDO_INVALIDO',
    SOMENTE_LEITURA: 'SOMENTE_LEITURA',
    EXTENSAO_INVALIDA: 'EXTENSAO_INVALIDA',
    RESULTADO_INVALIDO: 'RESULTADO_INVALIDO',
    SEM_COMPOSICAO: 'SEM_COMPOSICAO',
    JA_EXISTE: 'JA_EXISTE',
    INEXISTENTE: 'INEXISTENTE',
    PARAMETRO_INVALIDO: 'PARAMETRO_INVALIDO',
    DEPENDENCIAS: 'DEPENDENCIAS',
});

/** @typedef {{ codigo: string, caminho: string, mensagem: string }} Problema */
/** @typedef {{ codigo: string, caminho: string, mensagem: string, problemas?: Problema[] }} ErroEdicao */

const chave = (/** @type {Problema} */ p) => `${p.codigo}|${p.caminho}`;

/**
 * Problemas estruturais de `depois` que não existiam em `antes` (extensão futura/ausente/válida = nenhum).
 * Documento que já estava inválido só é recusado se piorar.
 * @param {unknown} antes
 * @param {unknown} depois
 * @returns {Problema[]}
 */
export function problemasNovosAdaptativa(antes, depois) {
    const a = lerExtensaoAdaptativa(antes);
    const d = lerExtensaoAdaptativa(depois);
    if (d.estado !== 'invalida') return [];
    const existentes = new Set(a.estado === 'invalida' ? a.problemas.map(chave) : []);
    return d.problemas.filter((p) => !existentes.has(chave(p)));
}

/**
 * @param {any} documento
 * @param {{ tipo?: string, envelope?: any }} comando
 * @returns {{ ok: true, documento: any } | { ok: false, erro: ErroEdicao }}
 */
export function aplicarComandoExtensaoAdaptativa(documento, comando) {
    const C = CODIGOS_EDICAO_ADAPTATIVA;
    /** @param {string} codigo @param {string} caminho @param {string} mensagem @param {Problema[]} [problemas] */
    const falha = (codigo, caminho, mensagem, problemas) => ({ ok: /** @type {const} */ (false), erro: { codigo, caminho, mensagem, ...(problemas ? { problemas } : {}) } });
    if (comando?.tipo !== TIPO_COMANDO_EXTENSAO_ADAPTATIVA || comando.envelope === undefined) return falha(C.COMANDO_INVALIDO, '$.tipo', 'Comando de extensão adaptativa inválido.');
    if (lerExtensaoAdaptativa(documento).estado === 'futura') return falha(C.SOMENTE_LEITURA, `extensions.${NAMESPACE_ADAPTATIVA}`, 'A composição adaptativa é de uma versão futura: somente leitura.');

    const novo = clonarProjeto(documento);
    const extensoes = { ...(novo.extensions ?? {}) };
    if (comando.envelope === null) delete extensoes[NAMESPACE_ADAPTATIVA];
    else {
        const e = comando.envelope;
        if (!ehObjetoSimples(e) || e.schemaVersion !== VERSAO_ESQUEMA_ADAPTATIVA) {
            return falha(C.EXTENSAO_INVALIDA, `extensions.${NAMESPACE_ADAPTATIVA}.schemaVersion`, `O envelope deve ser da versão ${VERSAO_ESQUEMA_ADAPTATIVA}.`);
        }
        extensoes[NAMESPACE_ADAPTATIVA] = clonarProjeto(e);
    }
    novo.extensions = extensoes;
    const novos = problemasNovosAdaptativa(documento, novo);
    if (novos.length > 0) return falha(C.RESULTADO_INVALIDO, novos[0].caminho, novos[0].mensagem, novos);
    return { ok: true, documento: novo };
}
