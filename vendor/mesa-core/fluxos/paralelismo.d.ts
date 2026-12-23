/**
 * Núcleo puro do Editor de Fluxos — Paralelismo explícito e detecção de conflitos (FG09).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 */
import { type CatalogoDeFluxo, type DefinicaoNoCatalogo, type DocumentoFluxo, type NoFluxo } from './formato.ts';
export declare const TIPO_NO_DIVIDIR: 'controle.dividir';
export declare const TIPO_NO_REUNIR: 'controle.reunir';
export interface ConflitoParalelo {
    readonly alvo: string;
    readonly noDividirId: string;
    readonly noReunirId?: string;
    readonly noA: string;
    readonly noB: string;
    readonly mensagem: string;
}
export type ExtratorAlvosEscrita = (no: NoFluxo, def: DefinicaoNoCatalogo | undefined) => readonly string[];
export declare function ehNoDividir(no: NoFluxo, def?: DefinicaoNoCatalogo): boolean;
export declare function ehNoReunir(no: NoFluxo, def?: DefinicaoNoCatalogo): boolean;
/**
 * Extrator padrão de alvos de escrita:
 * para nós de `'acao'` ou `'integracao'`, coleta valores de parâmetros declarados como
 * `tipo === 'alvo'` no catálogo (ou chave `'alvo'` / terminada em `'Id'` se o catálogo
 * não declarar tipo específico).
 */
export declare function extrairAlvosEscritaPadrao(no: NoFluxo, def: DefinicaoNoCatalogo | undefined): readonly string[];
/**
 * Analisa estaticamente todos os pares `dividir` -> `reunir` (ou ramos paralelos abertos)
 * e aponta escritas concorrentes no mesmo alvo sem ordem definida antes de ativar o fluxo.
 */
export declare function detectarConflitosParalelos(fluxo: DocumentoFluxo, catalogo: CatalogoDeFluxo, extrairAlvos?: ExtratorAlvosEscrita): readonly ConflitoParalelo[];
