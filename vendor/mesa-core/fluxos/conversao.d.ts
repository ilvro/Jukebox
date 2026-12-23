/**
 * Núcleo puro do Editor de Fluxos — Conversão bidirecional e equivalência semântica (FG02).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 */
import { type CatalogoDeFluxo, type DocumentoFluxo, type NoFluxo } from './formato.ts';
export interface MotivoImpeditivoSimples {
    readonly noId: string;
    readonly motivo: string;
    readonly codigo?: string;
}
export interface PreviaSimplificada<TSimples> {
    readonly simples: TSimples;
    readonly descartados: readonly string[];
}
export type ResultadoConversaoParaSimples<TSimples> = {
    readonly ok: true;
    readonly simples: TSimples;
} | {
    readonly ok: false;
    readonly nosImpeditivos: readonly MotivoImpeditivoSimples[];
    readonly previaSimplificada?: PreviaSimplificada<TSimples>;
};
export type ResultadoAnaliseVoltaSimples<TSimples> = {
    readonly ok: true;
    readonly simples: TSimples;
    readonly equivalente: true;
} | {
    readonly ok: false;
    readonly nosImpeditivos: readonly MotivoImpeditivoSimples[];
    readonly previaSimplificada?: PreviaSimplificada<TSimples>;
};
export interface AdaptadorSimples<TSimples> {
    readonly appId: string;
    paraFluxo(simples: TSimples, catalogo: CatalogoDeFluxo): DocumentoFluxo;
    paraSimples(fluxo: DocumentoFluxo, catalogo: CatalogoDeFluxo): ResultadoConversaoParaSimples<TSimples>;
    descreverPreviaSimplificada?(fluxo: DocumentoFluxo, catalogo: CatalogoDeFluxo): PreviaSimplificada<TSimples> | undefined;
}
export interface ResultadoComparacaoSemantica {
    readonly equivalente: boolean;
    readonly diferencas: readonly string[];
}
/**
 * Compara a semântica de dois documentos de fluxo, ignorando layout (`posicoes`,
 * `comentarios`), grupos visuais, revisões, rascunhos e ordem irrelevante nos arrays.
 * Verifica equivalência de aplicativo, política, entrada, nós, parâmetros e conexões por saída.
 */
export declare function compararSemanticaFluxo(a: DocumentoFluxo, b: DocumentoFluxo): ResultadoComparacaoSemantica;
export interface CadeiaLinearSimples {
    readonly entrada: NoFluxo;
    readonly condicoes: readonly NoFluxo[];
    readonly acoes: readonly NoFluxo[];
    readonly fim?: NoFluxo;
    readonly passos: readonly NoFluxo[];
}
export type ResultadoExtracaoLinear = {
    readonly ok: true;
    readonly cadeia: CadeiaLinearSimples;
} | {
    readonly ok: false;
    readonly nosImpeditivos: readonly MotivoImpeditivoSimples[];
};
/**
 * Inspeciona genericamente se o grafo contém elementos incompatíveis com o modo simples:
 * - nós fora do conjunto suportado pelo simples;
 * - paralelismo (múltiplas conexões saindo da mesma porta);
 * - ramo alternativo útil em condições (saída falsa levando a nó não-terminal).
 */
export declare function detectarImpeditivosGenericosSimples(fluxo: DocumentoFluxo, catalogo: CatalogoDeFluxo): readonly MotivoImpeditivoSimples[];
/**
 * Extrai uma cadeia linear compatível com editor simples (1 evento -> condições -> ações -> fim),
 * rejeitando ramos alternativos úteis, condições após ações ou bifurcações.
 */
export declare function extrairCadeiaLinearSimples(fluxo: DocumentoFluxo, catalogo: CatalogoDeFluxo): ResultadoExtracaoLinear;
/**
 * Analisa se um `DocumentoFluxo` pode voltar com segurança ao editor simples de um aplicativo,
 * garantindo preservação de efeitos, ordem, condições e política (via round-trip semântico).
 *
 * Nunca muta o documento de entrada e nunca descarta ramos automaticamente.
 */
export declare function analisarVoltaParaSimples<TSimples>(fluxo: DocumentoFluxo, adaptador: AdaptadorSimples<TSimples>, catalogo: CatalogoDeFluxo): ResultadoAnaliseVoltaSimples<TSimples>;
