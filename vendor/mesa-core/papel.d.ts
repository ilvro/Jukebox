/** Elementos que ganham papel com faixa de tinta (o gabarito é `.papel` da v10). */
export declare const SELETOR_DO_PAPEL = ".mc-papel, .mc-painel, .mc-menu, .mc-dialogo, .mc-aviso, .mc-cartao";
/** Elementos que ganham recorte (`.recorte`, `.corta` e os filtros da v10). */
export declare const SELETOR_DO_RECORTE = ".mc-botao, .mc-tarja, .mc-num, .mc-campo, .mc-seletor, .mc-abas > .mc-botao-leve, .mc-filtros button, .mc-cartao__capa, .mc-rasgado";
/** Mudança de tamanho, em px, a partir da qual o papel é redesenhado. */
export declare const LIMIAR_DE_REDESENHO = 2;
/** `true` se o tamanho mudou `limiar` px ou mais em alguma das duas direções. */
export declare function mudouAlemDoLimiar(w0: number, h0: number, w: number, h: number, limiar?: number): boolean;
/** Semente do papel: `data-semente` ou o texto (40 primeiros caracteres) mais a largura, como na v10. */
export declare function sementeDoPapel(dataSemente: string | undefined, texto: string, largura: number): number;
/** Semente do recorte: `data-semente` ou o texto da peça. */
export declare function sementeDoRecorte(dataSemente: string | undefined, texto: string): number;
export interface CoresDoPapel {
    papel: string;
    tinta: string;
    sombra: string;
    sinal: string;
}
/**
 * Liga a identidade de recorte em `raiz` (o `<body>` por padrão). Devolve a função de desligar.
 * Chamar de novo sem desligar devolve o mesmo desligar (só há uma identidade por documento).
 */
export declare function iniciarIdentidade(raiz?: HTMLElement): () => void;
