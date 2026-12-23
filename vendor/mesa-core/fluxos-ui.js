/**
 * Ponto de entrada opcional da interface gráfica do Editor de Fluxos (`#mesa/fluxos-ui`).
 *
 * Mantido separado de `index.ts` e `fluxos.ts` para que testes em Node e o Worker da Mesa
 * nunca carreguem código de interface. Sem dependência de Preact.
 */
export * from './fluxos-ui/estado-editor.js';
export * from './fluxos-ui/editor.js';
export * from './fluxos-ui/conformidade-ui.js';
