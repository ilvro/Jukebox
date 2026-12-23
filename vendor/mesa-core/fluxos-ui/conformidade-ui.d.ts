/**
 * Conformidade de acessibilidade do editor montado (FG15). Usa DOM, por isso vive em `fluxos-ui`.
 * Confere rótulos textuais do catálogo, nome acessível da raiz e o modo lista por teclado (Alt+L).
 */
import type { CatalogoDeFluxo, DocumentoFluxo } from '../fluxos/formato.ts';
import { type OpcoesEditorDeFluxo } from './editor.ts';
import type { FalhaConformidade } from '../fluxos/conformidade.ts';
export declare function verificarAcessibilidadeDoEditor(container: HTMLElement, catalogo: CatalogoDeFluxo, documento: DocumentoFluxo, extras?: Partial<OpcoesEditorDeFluxo>): readonly FalhaConformidade[];
