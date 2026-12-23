// @ts-check
// Adaptador puro da música para o motor de fluxos compartilhado (FG14). Resolve uma regra em UMA intenção
// musical `{ destino, quando }` e para por aí: tempo, compasso e reprodução são do transporte. Sem esperas no
// catálogo (a transição "no próximo compasso" é uma intenção, não uma espera). Não importa player, Web Audio,
// DOM nem armazenamento; a ligação com o transporte é MA17.

import { criarCatalogoBaseMinimo, percorrerFluxo } from '../../vendor/mesa-core/fluxos.js';

/**
 * Fotografia musical que a regra enxerga.
 * @typedef {Object} EstadoMusical
 * @property {string} estado Estado/cena atual (ex.: `exploracao`, `combate`).
 * @property {number} intensidade Intensidade atual, 0 a 1.
 * @property {string} [marcador] Marcador alcançado, se o disparo veio de um marcador.
 */

/**
 * @typedef {'proximo-compasso' | 'marcador' | 'imediato'} QuandoTransicao
 * @typedef {{ destino: string, quando: QuandoTransicao, marcador?: string }} IntencaoMusical
 * @typedef {{ ok: true, intencao: IntencaoMusical | null, caminho: readonly string[] } | { ok: false, motivos: string[] }} ResultadoIntencao
 */

export const APP_ID_MUSICA = 'jukebox';
export const VERSAO_CATALOGO_MUSICA = 1;
export const QUANDO_TRANSICAO = Object.freeze(['proximo-compasso', 'marcador', 'imediato']);

/** @typedef {import('../../vendor/mesa-core/fluxos.js').DefinicaoPorta} Porta */
/** @type {Porta} */
const ENTRADA = { id: 'entrada', rotulo: 'Entrada', tipo: 'fluxo', multipla: true };
/** @type {Porta} */
const PROXIMO = { id: 'proximo', rotulo: 'Próximo', tipo: 'fluxo', obrigatoria: true };
/** @type {Porta[]} */
const SIM_NAO = [
  { id: 'sim', rotulo: 'Sim', tipo: 'fluxo', obrigatoria: true },
  { id: 'nao', rotulo: 'Não', tipo: 'fluxo', obrigatoria: true },
];

/** Catálogo mínimo: sem esperas, paralelismo, sorteio nem mutações; a única ação é uma intenção de transição. */
export const CATALOGO_MUSICAL = criarCatalogoBaseMinimo(APP_ID_MUSICA, VERSAO_CATALOGO_MUSICA, [
  {
    tipo: 'musica.troca-de-estado',
    categoria: 'evento',
    rotulo: 'Troca de estado ou marcador',
    entradas: [],
    saidas: [PROXIMO],
    parametros: [
      { chave: 'estado', rotulo: 'Estado de origem', tipo: 'texto' },
      { chave: 'marcador', rotulo: 'Marcador', tipo: 'texto' },
    ],
  },
  {
    tipo: 'musica.condicao-estado',
    categoria: 'condicao',
    rotulo: 'Estado atual',
    entradas: [ENTRADA],
    saidas: SIM_NAO,
    parametros: [{ chave: 'estado', rotulo: 'Estado', tipo: 'texto', obrigatorio: true }],
  },
  {
    tipo: 'musica.condicao-intensidade',
    categoria: 'condicao',
    rotulo: 'Intensidade mínima',
    entradas: [ENTRADA],
    saidas: SIM_NAO,
    parametros: [{ chave: 'minimo', rotulo: 'Mínimo', tipo: 'numero', obrigatorio: true, minimo: 0, maximo: 1 }],
  },
  {
    tipo: 'musica.escolher-transicao',
    categoria: 'acao',
    rotulo: 'Escolher transição',
    entradas: [ENTRADA],
    saidas: [PROXIMO],
    parametros: [
      { chave: 'destino', rotulo: 'Versão ou estado de destino', tipo: 'texto', obrigatorio: true },
      { chave: 'quando', rotulo: 'Quando', tipo: 'opcao', opcoes: [...QUANDO_TRANSICAO], padrao: 'proximo-compasso' },
      { chave: 'marcador', rotulo: 'Marcador de destino', tipo: 'texto' },
    ],
  },
]);

/**
 * @param {import('../../vendor/mesa-core/fluxos.js').NoFluxo} no
 * @param {Readonly<Record<string, unknown>>} contexto
 * @returns {import('../../vendor/mesa-core/fluxos.js').ResultadoCondicao}
 */
function avaliarCondicaoMusical(no, contexto) {
  const musical = /** @type {EstadoMusical} */ (/** @type {unknown} */ (contexto));
  if (no.tipo === 'musica.condicao-estado') {
    return { estado: musical.estado === no.parametros.estado ? 'verdadeiro' : 'falso' };
  }
  if (no.tipo === 'musica.condicao-intensidade') {
    if (typeof musical.intensidade !== 'number') return { estado: 'desconhecido', motivo: 'Intensidade indisponível.' };
    return { estado: musical.intensidade >= Number(no.parametros.minimo) ? 'verdadeiro' : 'falso' };
  }
  return { estado: 'erro', motivo: `Condição desconhecida: ${no.tipo}.` };
}

/**
 * Resolve a regra em no máximo uma intenção musical. Não toca em áudio: devolve dados para o transporte.
 * Recusa versão futura, tipos fora do catálogo, falha de validação e regras com mais de uma transição.
 *
 * @param {unknown} documento
 * @param {EstadoMusical} estadoMusical
 * @returns {ResultadoIntencao}
 */
export function resolverIntencao(documento, estadoMusical) {
  const percurso = percorrerFluxo(documento, CATALOGO_MUSICAL, /** @type {any} */ (estadoMusical), {
    avaliarCondicao: avaliarCondicaoMusical,
  });
  if (percurso.estado !== 'ok') {
    return { ok: false, motivos: percurso.motivos.length ? [...percurso.motivos] : [`Regra não aplicável (${percurso.estado}).`] };
  }
  if (percurso.intencoes.length > 1) {
    return { ok: false, motivos: ['A regra escolhe mais de uma transição; deixe apenas uma por caminho.'] };
  }
  const it = percurso.intencoes[0];
  if (!it) return { ok: true, intencao: null, caminho: percurso.caminho };
  const destino = String(it.parametros.destino ?? '').trim();
  if (!destino) return { ok: false, motivos: [`Transição do nó "${it.noId}" sem destino.`] };
  const quando = /** @type {QuandoTransicao} */ (it.parametros.quando ?? 'proximo-compasso');
  const marcador = typeof it.parametros.marcador === 'string' && it.parametros.marcador.trim() ? it.parametros.marcador.trim() : undefined;
  if (quando === 'marcador' && marcador === undefined) {
    return { ok: false, motivos: [`Transição do nó "${it.noId}" espera um marcador.`] };
  }
  return { ok: true, intencao: { destino, quando, ...(marcador !== undefined ? { marcador } : {}) }, caminho: percurso.caminho };
}
