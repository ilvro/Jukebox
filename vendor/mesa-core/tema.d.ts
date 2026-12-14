/**
 * Tema compartilhado: a escolha vive em `localStorage['mesa:tema']`, na origem comum de todos os aplicativos,
 * e o evento `storage` avisa as outras abas. Os mesmos tokens CSS valem em todo aplicativo.
 */
export declare const CHAVE_TEMA = "mesa:tema";
export declare const TEMAS_BASE: readonly ['atlas', 'mesa', 'ordem', 'vigilia', 'neutro'];
export type TemaId = (typeof TEMAS_BASE)[number];
export type Transicao = 'glitch' | 'tinta' | 'fade';
export interface Tema {
    id: TemaId;
    /** Cor de destaque própria (#rrggbb). Sem ela, vale a do tema. */
    acento?: string;
}
/** Superfícies da interface: fundo da página, painéis, painéis elevados e linhas. Cada tema as tinge à sua maneira. */
interface Superficies {
    fundo: string;
    superficie: string;
    superficie2: string;
    linha: string;
}
interface Base {
    nome: string;
    acento: string;
    painel: string;
    titulo: string;
    transicao: Transicao;
    fundo: string;
    superficies: Superficies;
}
export declare const TEMAS: Readonly<Record<TemaId, Base>>;
export declare const idDoTema: (id: string) => TemaId;
export declare const TEMA_PADRAO: Tema;
export declare const ehHex: (v: unknown) => v is string;
/** Luminância relativa (WCAG), de 0 a 1. */
export declare function luminancia(hex: string): number;
/** Texto legível sobre o destaque: quase preto sobre destaques médios e claros, branco sobre os escuros. */
export declare const textoSobre: (hex: string) => string;
export declare const escurecer: (hex: string, t: number) => string;
export type Tokens = Record<`--${string}`, string>;
/** Os tokens CSS de um tema. Puro: serve ao runtime, aos testes e a quem não tem DOM. */
export declare function tokensDoTema(tema: Tema): Tokens;
export declare const TEMAS_DA_PLATAFORMA: readonly ['ardosia', 'floresta', 'abissal', 'ceu', 'vinho', 'papel', 'linho', 'pergaminho'];
export type TemaDaPlataforma = (typeof TEMAS_DA_PLATAFORMA)[number];
export declare const TEMA_DA_PLATAFORMA_PADRAO: TemaDaPlataforma;
/** Preferência do usuário (não da campanha), na origem comum: o evento `storage` leva a troca aos espaços embutidos. */
export declare const CHAVE_TEMA_PLATAFORMA = "mesa:tema-plataforma";
export interface DadosDoTemaDaPlataforma {
    nome: string;
    descricao: string;
    claro: boolean;
    /** Três cores para a amostra do seletor: fundo, massa e destaque. */
    amostra: readonly [string, string, string];
    /** Tokens próprios do tema (cores base). */
    tokens: Readonly<Tokens>;
}
export declare const DADOS_DOS_TEMAS: Readonly<Record<TemaDaPlataforma, DadosDoTemaDaPlataforma>>;
/** Id desconhecido (ou vazio) vira `ardosia`. */
export declare const idDoTemaDaPlataforma: (id: unknown) => TemaDaPlataforma;
/**
 * Tokens da plataforma para um tema: as cores base, os derivados (`color-mix` sobre os próprios tokens, válidos no `:root`),
 * os elementos, a arte, as fontes, a escala e os apelidos dos nomes antigos (`--acento`, `--vidro`, `--superficie`...).
 * Sem argumento, vale `ardosia`. `--sombra` segue como sombra de caixa pronta (compatível com o CSS antigo);
 * a cor da sombra do tema fica em `--sombra-cor`.
 */
export declare function tokensDaPlataforma(tema?: TemaDaPlataforma): Tokens;
/** Os tokens da plataforma no tema padrão (`ardosia`). */
export declare const TOKENS_DA_PLATAFORMA: Readonly<Tokens>;
declare const lerIdDaPlataforma: (armazenamento: Pick<Storage, 'getItem'>) => TemaDaPlataforma;
export declare const lerTemaDaPlataforma: typeof lerIdDaPlataforma;
export declare function gravarTemaDaPlataforma(armazenamento: Pick<Storage, 'setItem'>, tema: TemaDaPlataforma): void;
/** Chama `aoMudar` quando outra aba (ou um espaço embutido) troca o tema da plataforma. Devolve a função que cancela. */
export declare function observarTemaDaPlataforma(janela: Pick<Window, 'addEventListener' | 'removeEventListener'>, armazenamento: Pick<Storage, 'getItem'>, aoMudar: (tema: TemaDaPlataforma) => void): () => void;
export interface AlvoDaPlataforma {
    style: {
        setProperty(nome: string, valor: string): void;
    };
    dataset: Record<string, string | undefined>;
}
/** Põe os tokens, `dataset.tema` e `dataset.claro` (presente só nos temas claros) e o `color-scheme`. */
export declare function aplicarTemaDaPlataforma(alvo: AlvoDaPlataforma, tema?: TemaDaPlataforma): void;
/** Fundo da plataforma: a arte da campanha ou um liso. Ajuste do usuário, por isso `--fundo-arte` não é token fixo. */
export type FundoDaPlataforma = 'arte' | 'liso';
/** `--fundo-arte`: `url(...)` na arte; `none` no liso ou quando não há URL. */
export declare function tokensDoFundo(fundo: FundoDaPlataforma, urlDaArte?: string): Tokens;
/** `padrao` vale quando nada foi escolhido ainda: cada aplicativo pode ter a sua cor de partida (o Atlas, turquesa; a Mesa, violeta). */
export declare function lerTema(armazenamento: Pick<Storage, 'getItem'>, padrao?: Tema): Tema;
export declare function gravarTema(armazenamento: Pick<Storage, 'setItem'>, tema: Tema): void;
export interface AlvoDeTema {
    style: {
        setProperty(nome: string, valor: string): void;
    };
    dataset: Record<string, string | undefined>;
}
export declare function aplicarTema(alvo: AlvoDeTema, tema: Tema): void;
/** Chama `aoMudar` quando outra aba troca o tema. Devolve a função que cancela. */
export declare function observarTema(janela: Pick<Window, 'addEventListener' | 'removeEventListener'>, armazenamento: Pick<Storage, 'getItem'>, aoMudar: (tema: Tema) => void): () => void;
export {};
