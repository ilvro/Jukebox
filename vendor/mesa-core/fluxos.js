/**
 * Ponto de entrada opcional do núcleo puro do Editor de Fluxos (`#mesa/fluxos`).
 *
 * Mantido separado de `index.ts` para não carregar o motor de fluxos onde não é usado,
 * e sem qualquer dependência de Preact ou DOM (compatível com Node, testes e Worker).
 */
export * from './fluxos/formato.js';
export * from './fluxos/conversao.js';
export * from './fluxos/validacao.js';
export * from './fluxos/variaveis.js';
export * from './fluxos/paralelismo.js';
export * from './fluxos/grupos.js';
export * from './fluxos/motor.js';
export * from './fluxos/simulador.js';
export * from './fluxos/acompanhamento.js';
export * from './fluxos/percurso.js';
export * from './fluxos/conformidade.js';
