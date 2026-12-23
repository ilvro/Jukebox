/**
 * Núcleo puro do Editor de Fluxos — Sorteio ponderado e variáveis locais (FG08).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 */
export interface OpcaoPonderada {
    readonly saida: string;
    readonly peso: number;
    readonly rotulo?: string;
}
export type ResultadoSorteioPonderado = {
    readonly ok: true;
    readonly saida: string;
    readonly indice: number;
    readonly sementeUsada: number;
    readonly valorSorteado: number;
} | {
    readonly ok: false;
    readonly motivo: string;
};
/**
 * Gerador pseudoaleatório determinístico (Mulberry32) para sorteios reproduzíveis.
 * Retorna números em `[0, 1)`.
 */
export declare function criarPrngMulberry32(semente: number): () => number;
/**
 * Valida uma lista de opções ponderadas.
 * Recusa lista vazia, saídas vazias e pesos `<= 0`, `NaN` ou infinitos.
 */
export declare function validarPesosPonderados(opcoes: readonly OpcaoPonderada[]): string | null;
/**
 * Escolhe uma saída com probabilidade proporcional ao peso.
 * Com a mesma `semente`, escolhe sempre exatamente o mesmo ramo.
 */
export declare function escolherPonderado(opcoes: readonly OpcaoPonderada[], semente?: number): ResultadoSorteioPonderado;
export type TipoVariavelLocal = 'booleano' | 'numero' | 'texto';
export type ValorVariavelLocal = boolean | number | string;
export interface EntradaVariavelLocal {
    readonly tipo: TipoVariavelLocal;
    readonly valor: ValorVariavelLocal;
}
export type ResultadoIncrementoContador = {
    readonly ok: true;
    readonly valor: number;
    readonly atingiuLimite: boolean;
} | {
    readonly ok: false;
    readonly motivo: string;
    readonly valor: number;
};
export interface EscopoVariaveisLocais {
    definir(nome: string, tipo: TipoVariavelLocal, valor: ValorVariavelLocal): {
        readonly ok: true;
    } | {
        readonly ok: false;
        readonly motivo: string;
    };
    ler(nome: string): EntradaVariavelLocal | undefined;
    incrementarContador(nome: string, incremento?: number, limiteMaximo?: number): ResultadoIncrementoContador;
    listar(): Readonly<Record<string, EntradaVariavelLocal>>;
}
/**
 * Cria um escopo isolado de variáveis locais tipadas e contadores com limite.
 * Deve ser instanciado por ocorrência para que execuções distintas nunca herdem valores locais.
 */
export declare function criarEscopoVariaveisLocais(): EscopoVariaveisLocais;
