/**
 * Geometria do recorte e do papel (identidade da Mesa, prancha v10). Puro: sem DOM.
 * A sequência de sorteios é a da prancha: a mesma semente dá o mesmo desenho.
 */
export type Ponto = [number, number];
/** Semente estável a partir de um texto. */
export declare function semente(txt: string): number;
/** Gerador pseudoaleatório determinístico (0 a 1) a partir de uma semente. */
export declare function aleatorio(seed: number): () => number;
export interface OpcoesDoRecorte {
    canto?: number;
    desvio?: number;
}
/**
 * Polígono de 12 vértices em px: cada canto é cortado num ângulo próprio (alguns quase inteiros)
 * e cada lado tem um vértice no meio levemente fora da reta.
 */
export declare function cortarRecorte(w: number, h: number, s: number, { canto, desvio }?: OpcoesDoRecorte): Ponto[];
/** `polygon(Xpx Ypx, ...)` com uma casa decimal, para `clip-path`. */
export declare function poligonoCss(pts: readonly Ponto[]): string;
/** Regras do recorte de uma peça (botão, tarja, item): o polígono e o giro leve, em graus. */
export declare function corteDaPeca(w: number, h: number, s: number): {
    corte: string;
    giro: number;
};
/**
 * Borda rasgada de uma capa (o `#rasgo-p` da v10 sem filtro): um ponto a cada ~3,5 px em volta do retângulo,
 * recuado 1,5 px, com uma onda curta de ±1 px e um serrilhado fino por cima. Cantos quase retos.
 */
export declare function corteRasgado(w: number, h: number, s: number): string;
export interface PontoDeContorno {
    x: number;
    y: number;
    nx: number;
    ny: number;
    c: number;
}
/**
 * Densifica o polígono em pontos (com a normal para dentro e a distância ao vértice), com uma onda
 * bem leve no meio dos lados e nenhuma perto dos vértices.
 */
export declare function contornoRecorte(r: () => number, vs: readonly Ponto[], amp: number): PontoDeContorno[];
/** Caminho SVG `d` com segmentos retos. */
export declare const reto: (pts: readonly Ponto[]) => string;
/** Faixa de tinta: entre o contorno e uma cópia recuada por uma largura que varia, mais grossa nos cantos. */
export declare function faixaReta(r: () => number, pts: readonly PontoDeContorno[], base: number, recuo: number): string;
export interface DesenhoDoPapel {
    /** Margem em px entre a caixa e o papel (o SVG tem a caixa inteira). */
    margem: number;
    /** Caminho `d` do papel. */
    papel: string;
    /** Caminho `d` da faixa de tinta junto à borda (usar com `fill-rule: evenodd`). */
    faixa: string;
    /** Segunda faixa, mais fina e recuada; `null` no modo leve. */
    faixa2: string | null;
}
/** O miolo de `papel(el)` da v10. `leve` vale para cartões pequenos (canto e faixa menores, sem segunda faixa). */
export declare function desenhoDoPapel(w: number, h: number, s: number, { leve }?: {
    leve?: boolean;
}): DesenhoDoPapel;
