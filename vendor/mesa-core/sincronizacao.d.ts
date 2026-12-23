/**
 * Ponto de entrada independente do núcleo comum de sincronização (GD1).
 * Fora do `index.ts` de propósito para carregamento sob demanda e sem dependências de UI.
 */
export * from './sincronizacao/tipos.ts';
export * from './sincronizacao/envelope.ts';
export * from './sincronizacao/dag.ts';
export * from './sincronizacao/fila.ts';
export * from './sincronizacao/motor.ts';
