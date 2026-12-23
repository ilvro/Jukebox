/**
 * Ponto de entrada opcional do núcleo puro do Editor de Fluxos (`#mesa/fluxos`).
 *
 * Mantido separado de `index.ts` para não carregar o motor de fluxos onde não é usado,
 * e sem qualquer dependência de Preact ou DOM (compatível com Node, testes e Worker).
 */
export * from './fluxos/formato.ts';
export * from './fluxos/conversao.ts';
export * from './fluxos/validacao.ts';
export * from './fluxos/variaveis.ts';
export * from './fluxos/paralelismo.ts';
export * from './fluxos/grupos.ts';
export * from './fluxos/motor.ts';
export * from './fluxos/simulador.ts';
export * from './fluxos/acompanhamento.ts';
export * from './fluxos/percurso.ts';
export * from './fluxos/conformidade.ts';
