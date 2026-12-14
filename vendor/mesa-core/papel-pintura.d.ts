/**
 * Pintura do papel em canvas 2D, sem DOM: roda num worker (OffscreenCanvas) ou, sem ele, no próprio documento.
 *
 * Reproduz a imagem da prancha v10 sem filtros SVG:
 * - massa com sombra (`shadowBlur`, os dois `drop-shadow` da v10);
 * - faixa de tinta e segunda faixa (painéis grandes);
 * - tinta seca: uma máscara de ruído fractal com o mesmo limiar das matrizes de cor de `#seca` e `#seca-forte`
 *   (alfa = 3,4 − 5·ruído e 4,2 − 7·ruído), aplicada por `destination-in`.
 *
 * As funções daqui são serializadas com `toString()` para montar o worker: não podem importar nada nem usar nomes
 * de fora delas além das outras funções deste arquivo, que vão juntas.
 */
export interface PedidoDePintura {
    id: number;
    /** Tamanho do papel (sem margem), em px CSS. */
    w: number;
    h: number;
    /** Margem em volta, para a sombra caber. */
    margem: number;
    dpr: number;
    papel: string;
    faixa: string;
    faixa2: string | null;
    cores: {
        papel: string;
        tinta: string;
        sombra: string;
        sinal: string;
    };
    leve: boolean;
    seca: boolean;
    /** Pintar só a faixa, na cor do sinal (o cartão aceso ao passar o mouse). */
    acesa: boolean;
}
type Tela = HTMLCanvasElement | OffscreenCanvas;
/** Ruído fractal de valor, tileável, com alfa = clamp(a − b·ruído). Lado em px CSS; `escala` é o tamanho da célula. */
export declare function ruidoSeco(criar: (w: number, h: number) => Tela, lado: number, escala: number, oitavas: number, a: number, b: number, semente: number): Tela;
/** Pinta um papel e devolve a tela pronta. `ruidos` guarda as máscaras entre pedidos. */
export declare function pintarPapel(criar: (w: number, h: number) => Tela, p: PedidoDePintura, ruidos: {
    seca?: Tela;
    forte?: Tela;
}): Tela;
/** O código do worker: recebe `PedidoDePintura`, devolve `{ id, blob }` (PNG). */
export declare function codigoDoTrabalhador(): string;
export {};
