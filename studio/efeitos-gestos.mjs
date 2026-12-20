// @ts-check
// Planejamento puro da edição da cadeia de efeitos de pista: cada ação da UI vira um comando de
// `comandos.mjs`. A validação de faixa e de parâmetros é do domínio (o comando recusa com a mensagem).

import { TIPOS_COMANDO } from './comandos.mjs';
import { CODIGOS_GESTO } from './gestos.mjs';
import { CATALOGO_EFEITOS, efeitoHabilitado, resumoDaCadeia } from './efeitos-catalogo.mjs';

/** @typedef {import('./projeto.mjs').ProjetoStudioV1} Projeto */

/** @param {string} codigo @param {string} mensagem */
function recusa(codigo, mensagem) {
    return { ok: /** @type {const} */ (false), erro: { codigo, mensagem } };
}

/** @param {Record<string, any>} comando */
function aceita(comando) {
    return { ok: /** @type {const} */ (true), comando };
}

/**
 * @param {Projeto} projeto
 * @param {string} pistaId
 * @param {string} [efeitoId]
 */
function localizar(projeto, pistaId, efeitoId) {
    const pista = projeto.tracks.find((p) => p.id === pistaId);
    if (!pista) return recusa('PISTA_INEXISTENTE', `Pista "${pistaId}" não existe.`);
    if (efeitoId === undefined) return { ok: /** @type {const} */ (true), pista, indice: -1 };
    const indice = pista.effects.findIndex((e) => e.id === efeitoId);
    if (indice < 0) return recusa('EFEITO_INEXISTENTE', `Efeito "${efeitoId}" não existe na pista.`);
    return { ok: /** @type {const} */ (true), pista, indice };
}

/**
 * Adiciona um efeito do catálogo no fim da cadeia; tipo bloqueado é recusado com o motivo.
 * @param {Projeto} projeto
 * @param {string} pistaId
 * @param {string} tipo
 */
export function planejarAdicionarEfeito(projeto, pistaId, tipo) {
    const l = localizar(projeto, pistaId);
    if (!l.ok) return l;
    const entrada = Object.hasOwn(CATALOGO_EFEITOS, tipo) ? CATALOGO_EFEITOS[tipo] : null;
    if (!entrada) return recusa(CODIGOS_GESTO.PROPRIEDADE_INVALIDA, `Efeito desconhecido: ${tipo}.`);
    if (!efeitoHabilitado(tipo)) return recusa('EFEITO_BLOQUEADO', `${entrada.nome} está bloqueado: ${entrada.motivoBloqueio}`);
    return aceita({ tipo: TIPOS_COMANDO.EFEITO_ADICIONAR, pistaId, efeito: { tipo } });
}

/**
 * Sobe (`-1`) ou desce (`1`) um efeito na ordem de processamento.
 * @param {Projeto} projeto
 * @param {string} pistaId
 * @param {string} efeitoId
 * @param {-1 | 1} direcao
 */
export function planejarMoverEfeito(projeto, pistaId, efeitoId, direcao) {
    const l = localizar(projeto, pistaId, efeitoId);
    if (!l.ok) return l;
    const indice = l.indice + direcao;
    if (indice < 0 || indice >= l.pista.effects.length) return recusa(CODIGOS_GESTO.SEM_MUDANCA, 'O efeito já está no limite da cadeia.');
    return aceita({ tipo: TIPOS_COMANDO.EFEITO_MOVER, pistaId, efeitoId, indice });
}

/** @param {Projeto} projeto @param {string} pistaId @param {string} efeitoId @param {boolean} bypass */
export function planejarBypassEfeito(projeto, pistaId, efeitoId, bypass) {
    const l = localizar(projeto, pistaId, efeitoId);
    if (!l.ok) return l;
    if (l.pista.effects[l.indice].bypass === bypass) return recusa(CODIGOS_GESTO.SEM_MUDANCA, 'Sem mudança.');
    return aceita({ tipo: TIPOS_COMANDO.EFEITO_BYPASS, pistaId, efeitoId, bypass });
}

/** @param {Projeto} projeto @param {string} pistaId @param {string} efeitoId */
export function planejarRemoverEfeito(projeto, pistaId, efeitoId) {
    const l = localizar(projeto, pistaId, efeitoId);
    return l.ok ? aceita({ tipo: TIPOS_COMANDO.EFEITO_REMOVER, pistaId, efeitoId }) : l;
}

/**
 * Valor digitado de um parâmetro. Fora da faixa não é recortado aqui: o comando recusa com a faixa.
 * @param {Projeto} projeto
 * @param {string} pistaId
 * @param {string} efeitoId
 * @param {string} parametro
 * @param {unknown} texto
 */
export function planejarParametroEfeito(projeto, pistaId, efeitoId, parametro, texto) {
    const l = localizar(projeto, pistaId, efeitoId);
    if (!l.ok) return l;
    const bruto = typeof texto === 'number' ? String(texto) : String(texto ?? '').trim().replace(',', '.');
    const valor = bruto === '' ? NaN : Number(bruto);
    if (!Number.isFinite(valor)) return recusa(CODIGOS_GESTO.PROPRIEDADE_INVALIDA, 'Informe um número.');
    if (l.pista.effects[l.indice].parametros[parametro] === valor) return recusa(CODIGOS_GESTO.SEM_MUDANCA, 'Sem mudança.');
    return aceita({ tipo: TIPOS_COMANDO.EFEITO_PARAMETRO, pistaId, efeitoId, parametro, valor });
}

/**
 * Latência e cauda acumuladas da cadeia (só efeitos ativos e habilitados) em texto.
 * @param {import('./projeto.mjs').PistaProjeto['effects']} efeitos
 * @param {number} sampleRate
 */
export function descreverCadeia(efeitos, sampleRate) {
    const ativos = efeitos.filter((e) => !e.bypass && efeitoHabilitado(e.tipo));
    const r = resumoDaCadeia(ativos, sampleRate);
    const ms = (r.latenciaFrames / sampleRate) * 1000;
    const numero = (/** @type {number} */ n) => String(Math.round(n * 100) / 100).replace('.', ',');
    const cauda = `cauda ${numero(r.caudaSegundos)} s`;
    return {
        ...r,
        texto: `Latência ${r.latenciaFrames} quadros (${numero(ms)} ms) · ${cauda}`,
        aviso: r.caudaTruncada ? `A cauda foi truncada: ${numero(r.caudaBrutaSegundos)} s calculados, teto de ${numero(r.caudaSegundos)} s.` : null,
    };
}
