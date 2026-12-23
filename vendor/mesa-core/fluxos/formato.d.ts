/**
 * Núcleo puro do Editor de Fluxos — Formato de dados e catálogos (FG01).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 * Roda em Node, testes unitários e Worker da Mesa.
 */
export declare const VERSAO_FORMATO_FLUXO: 1;
export type CategoriaNoFluxo = 'evento' | 'condicao' | 'acao' | 'controle' | 'variavel' | 'integracao' | 'fim';
export type TipoPorta = 'fluxo' | 'booleano' | 'texto' | 'numero' | 'alvo';
export type TipoParametro = 'texto' | 'numero' | 'booleano' | 'opcao' | 'alvo' | 'lista' | 'objeto';
export type ValorParametro = string | number | boolean | null | readonly unknown[] | Readonly<Record<string, unknown>>;
export interface DefinicaoPorta {
    readonly id: string;
    readonly rotulo: string;
    readonly tipo: TipoPorta;
    /** Em saídas: exige ao menos uma conexão saindo desta porta. Em entradas: exige ao menos uma entrada ligada. */
    readonly obrigatoria?: boolean;
    /** Se a porta aceita múltiplas conexões simultâneas. */
    readonly multipla?: boolean;
    /** Indica que esta porta pode encerrar o percurso sem exigir um nó `fim` explícito. */
    readonly terminal?: boolean;
}
export interface DefinicaoParametro {
    readonly chave: string;
    readonly rotulo: string;
    readonly tipo: TipoParametro;
    readonly obrigatorio?: boolean;
    readonly padrao?: ValorParametro;
    readonly opcoes?: readonly string[];
    readonly minimo?: number;
    readonly maximo?: number;
    /** Tipo semântico do alvo quando `tipo === 'alvo'` (ex.: `'porta'`, `'luz'`, `'cena'`, `'fato'`). */
    readonly tipoAlvo?: string;
    readonly descricao?: string;
}
export interface DefinicaoNoCatalogo {
    readonly tipo: string;
    readonly categoria: CategoriaNoFluxo;
    readonly rotulo: string;
    readonly descricao?: string;
    readonly entradas: readonly DefinicaoPorta[];
    readonly saidas: readonly DefinicaoPorta[];
    readonly parametros: readonly DefinicaoParametro[];
    /** Indica se este nó pode ser representado no editor simples do aplicativo. */
    readonly suportadoNoSimples?: boolean;
    /** Indica se este nó encerra o fluxo (além de `categoria === 'fim'`). */
    readonly terminal?: boolean;
    /** Indica que a intenção deste nó altera o estado do aplicativo (exige `capacidades.mutacoes`). */
    readonly mutaciona?: boolean;
}
export interface CapacidadesCatalogo {
    readonly esperas?: boolean;
    readonly paralelismo?: boolean;
    readonly sorteio?: boolean;
    readonly variaveisLocais?: boolean;
    readonly modelosReutilizaveis?: boolean;
    readonly confirmacao?: boolean;
    /** Permite nós que declaram `mutaciona` (alteram o estado do aplicativo ao serem aplicados). */
    readonly mutacoes?: boolean;
}
export interface LimitesCatalogo {
    readonly maxNos: number;
    readonly maxConexoes: number;
    readonly maxPassosExecucao: number;
    readonly maxProfundidade: number;
}
export declare const LIMITES_PADRAO_FLUXO: LimitesCatalogo;
export interface CatalogoDeFluxo {
    readonly appId: string;
    readonly versaoCatalogo: number;
    readonly nos: readonly DefinicaoNoCatalogo[];
    readonly capacidades?: CapacidadesCatalogo;
    readonly limites?: Partial<LimitesCatalogo>;
}
export interface NoFluxo {
    readonly id: string;
    readonly tipo: string;
    readonly parametros: Readonly<Record<string, ValorParametro>>;
    readonly rotulo?: string;
}
export interface ConexaoFluxo {
    readonly id: string;
    readonly origemNo: string;
    readonly origemSaida: string;
    readonly destinoNo: string;
    readonly destinoEntrada: string;
}
export interface PosicaoNo {
    readonly x: number;
    readonly y: number;
}
export interface ComentarioFluxo {
    readonly id: string;
    readonly texto: string;
    readonly x: number;
    readonly y: number;
    readonly noId?: string;
}
/** Metadados visuais mantidos separados da semântica executável do fluxo. */
export interface LayoutFluxo {
    readonly posicoes: Readonly<Record<string, PosicaoNo>>;
    readonly comentarios?: readonly ComentarioFluxo[];
}
export interface GrupoFluxo {
    readonly id: string;
    readonly rotulo: string;
    readonly noIds: readonly string[];
    readonly recolhido?: boolean;
    readonly cor?: string;
}
export interface PoliticaExecucaoFluxo {
    readonly repeticao?: string;
    readonly confirmacao?: boolean;
    readonly extra?: Readonly<Record<string, ValorParametro>>;
}
export interface RascunhoInvalidoFluxo {
    readonly salvoEm: string;
    readonly revisaoBase: number;
    readonly nos: readonly NoFluxo[];
    readonly conexoes: readonly ConexaoFluxo[];
    readonly layout?: LayoutFluxo;
    readonly grupos?: readonly GrupoFluxo[];
    readonly motivo?: string;
}
export interface DocumentoFluxo {
    readonly versao: number;
    readonly catalogoApp: string;
    readonly versaoCatalogo: number;
    readonly revisao: number;
    readonly idRegra?: string;
    readonly politica?: PoliticaExecucaoFluxo;
    readonly nos: readonly NoFluxo[];
    readonly conexoes: readonly ConexaoFluxo[];
    readonly layout?: LayoutFluxo;
    readonly grupos?: readonly GrupoFluxo[];
    readonly rascunhoInvalido?: RascunhoInvalidoFluxo;
}
export type ResultadoLeituraFluxo = {
    readonly tipo: 'ok';
    readonly documento: DocumentoFluxo;
} | {
    readonly tipo: 'versao-futura';
    readonly versao: number;
    readonly bruto: unknown;
} | {
    readonly tipo: 'invalido';
    readonly motivo: string;
};
export declare function clonarValorParametro(valor: ValorParametro): ValorParametro;
/**
 * Lê um documento de fluxo desconhecido sem mutar a entrada.
 * Versões futuras (`versao > VERSAO_FORMATO_FLUXO`) são preservadas em leitura protegida
 * para evitar perda de dados em aplicativos desatualizados.
 */
export declare function lerDocumentoFluxo(valor: unknown): ResultadoLeituraFluxo;
/** Cria uma cópia profunda e independente de um `DocumentoFluxo`. */
export declare function clonarDocumentoFluxo(doc: DocumentoFluxo): DocumentoFluxo;
/** Indexa as definições de nós de um catálogo por `tipo`. */
export declare function indexarCatalogo(catalogo: CatalogoDeFluxo): ReadonlyMap<string, DefinicaoNoCatalogo>;
/**
 * Nós mínimos de referência (evento, condição, ação e fim) que podem compor
 * catálogos base para testes, exemplos e prototipagem entre aplicativos.
 */
export declare const NOS_BASE_REFERENCIA: readonly DefinicaoNoCatalogo[];
/**
 * Monta um catálogo mínimo para um aplicativo, incluindo os nós base de referência
 * mais quaisquer nós específicos declarados pelo aplicativo.
 */
export declare function criarCatalogoBaseMinimo(appId: string, versaoCatalogo?: number, nosExtras?: readonly DefinicaoNoCatalogo[], opcoes?: {
    readonly capacidades?: CapacidadesCatalogo;
    readonly limites?: Partial<LimitesCatalogo>;
}): CatalogoDeFluxo;
