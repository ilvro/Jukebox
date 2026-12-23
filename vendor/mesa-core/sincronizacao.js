/**
 * Ponto de entrada independente do núcleo comum de sincronização (GD1).
 * Fora do `index.ts` de propósito para carregamento sob demanda e sem dependências de UI.
 */
export * from './sincronizacao/tipos.js';
export * from './sincronizacao/envelope.js';
export * from './sincronizacao/dag.js';
export * from './sincronizacao/fila.js';
export * from './sincronizacao/motor.js';
