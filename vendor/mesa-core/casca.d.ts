import { type AppId, type Ref } from './refs.ts';
/**
 * Casca da Mesa: o protocolo entre a Mesa (que hospeda os aplicativos em `iframe`s da mesma origem) e o aplicativo embutido.
 * O parâmetro `?casca=1` marca a página como embutida na casca. Não confundir com `?embutido=1` do Atlas, que é o Modo Sessão.
 */
export declare const CANAL_CASCA = "mesa:casca";
export declare const VERSAO_CASCA = 1;
/** Atalhos globais da casca que o aplicativo embutido repassa ao pai (o `iframe` focado come o teclado). */
export type AtalhoDaCasca = 'busca';
export interface AcaoDaCasca {
    id: string;
    rotulo: string;
    tipo?: 'normal' | 'destaque' | 'perigo';
    ativa?: boolean;
}
export interface DadosDaCasca {
    'casca.pronto': {
        app: AppId;
    };
    'casca.titulo': {
        titulo: string;
        subtitulo?: string;
    };
    'casca.acoes': {
        acoes: AcaoDaCasca[];
    };
    'casca.abrir': {
        ref: Ref;
    };
    'casca.ola': {
        app?: AppId;
    };
    'casca.navegar': {
        ref: Ref;
    };
    'casca.acao': {
        id: string;
    };
    'casca.atalho': {
        atalho: AtalhoDaCasca;
    };
}
export type TipoDaCasca = keyof DadosDaCasca;
export type MensagemDaCasca = {
    [T in TipoDaCasca]: {
        canal: typeof CANAL_CASCA;
        versao: typeof VERSAO_CASCA;
        tipo: T;
        dados: DadosDaCasca[T];
    };
}[TipoDaCasca];
export interface JanelaMinima {
    addEventListener(tipo: 'message', ouvinte: (e: {
        data: unknown;
        origin: string;
        source: unknown;
    }) => void): void;
    removeEventListener(tipo: 'message', ouvinte: (e: {
        data: unknown;
        origin: string;
        source: unknown;
    }) => void): void;
}
export interface AlvoMinimo {
    postMessage(msg: unknown, origem: string): void;
}
/** Devolve a mensagem se for do canal, da versão e de um tipo conhecido, com dados válidos; senão `null`. Nunca lança. */
export declare function validarMensagemDaCasca(v: unknown): MensagemDaCasca | null;
/** `?casca=1` no endereço: a página está dentro da casca da Mesa. */
export declare function ehEmbutidoNaCasca(busca?: string): boolean;
/**
 * Repassa um atalho global (Ctrl K) à casca, sem precisar de `conectarACasca`. Só envia se a página está num `iframe`
 * (pai diferente da própria janela); devolve se enviou.
 */
export declare function avisarAtalhoDaCasca(atalho: AtalhoDaCasca, opcoes?: {
    pai?: AlvoMinimo;
    janela?: unknown;
    origem?: string;
}): boolean;
export interface OpcoesDoApp {
    app: AppId;
    aoNavegar?(ref: Ref): void;
    aoAcao?(id: string): void;
    aoOla?(): void;
    janela?: JanelaMinima;
    /** Padrão: `window.parent`. Sem pai (janela de topo), tudo vira no-op. */
    pai?: AlvoMinimo;
    /** Padrão: `location.origin`. */
    origem?: string;
}
export interface ConexaoComACasca {
    titulo(titulo: string, subtitulo?: string): void;
    acoes(lista: AcaoDaCasca[]): void;
    abrir(ref: Ref): void;
    atalho(atalho: AtalhoDaCasca): void;
    recebeuOla(): boolean;
    fechar(): void;
}
/** Lado do aplicativo: avisa a casca que está pronto e passa a ouvi-la. Só aceita mensagens do pai, da mesma origem. */
export declare function conectarACasca(opcoes: OpcoesDoApp): ConexaoComACasca;
export interface OpcoesDaCasca {
    /** O `contentWindow` do `iframe` atual, ou `null` se não houver. */
    alvo: () => AlvoMinimo | null;
    aoPronto?(app: AppId): void;
    aoTitulo?(titulo: string, subtitulo?: string): void;
    aoAcoes?(acoes: AcaoDaCasca[]): void;
    aoAbrir?(ref: Ref): void;
    aoAtalho?(atalho: AtalhoDaCasca): void;
    janela?: JanelaMinima;
    origem?: string;
}
export interface HospedagemDaCasca {
    navegar(ref: Ref): void;
    acao(id: string): void;
    fechar(): void;
}
/** Lado da casca: ouve o `iframe` (só a mesma origem e só o alvo atual) e responde `casca.ola` ao `casca.pronto`. */
export declare function hospedarNaCasca(opcoes: OpcoesDaCasca): HospedagemDaCasca;
