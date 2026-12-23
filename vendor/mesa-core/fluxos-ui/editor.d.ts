/**
 * Interface gráfica compartilhada do Editor de Fluxos (FG04 e FG05).
 *
 * Implementada em TypeScript + DOM/SVG padrão (zero Preact) para funcionar
 * em Atlas, Mesa, Dossiê e Jukebox sem acoplar framework.
 */
import { type CatalogoDeFluxo, type CategoriaNoFluxo, type DocumentoFluxo } from '../fluxos/formato.ts';
import { type EstadoDestaqueNo } from './estado-editor.ts';
export type ModoEditorFluxo = 'edicao' | 'simulacao' | 'ao-vivo';
export interface AlvoInspecionadoFluxo {
    readonly noId: string;
    readonly chave: string;
    readonly valor: string;
    readonly tipoAlvo?: string;
}
export interface MotivoImpeditivoUI {
    readonly noId: string;
    readonly motivo: string;
}
export interface OpcoesEditorDeFluxo {
    readonly documento: DocumentoFluxo;
    readonly catalogo: CatalogoDeFluxo;
    readonly titulo?: string;
    readonly modo?: ModoEditorFluxo;
    readonly aoSalvar: (doc: DocumentoFluxo) => void;
    readonly aoCancelar: () => void;
    readonly aoTestar?: (doc: DocumentoFluxo) => void;
    readonly aoVoltarSimples?: (doc: DocumentoFluxo) => void;
    readonly aoInspecionarAlvo?: (alvo: AlvoInspecionadoFluxo) => void;
    readonly aoPassarPorNo?: (noId: string | null) => void;
    readonly podeVoltarSimples?: boolean;
    readonly motivosImpeditivos?: readonly MotivoImpeditivoUI[];
    /** Tema do anfitrião: variáveis CSS (`--mf-*`) aplicadas só na raiz do editor. */
    readonly tema?: TemaEditorFluxo;
    /** Textos do anfitrião; o que faltar usa o português padrão. */
    readonly textos?: TextosEditorFluxoParcial;
    /** Ícones do anfitrião por categoria de nó (caminho SVG `d` em viewBox 16x16). */
    readonly icones?: Readonly<Partial<Record<CategoriaNoFluxo, string>>>;
}
export interface TemaEditorFluxo {
    /** Classe(s) extra(s) adicionada(s) à raiz do editor. */
    readonly classe?: string;
    /** Variáveis CSS; chaves com ou sem `--` (ex.: `mf-sinal` ou `--mf-sinal`). */
    readonly variaveis?: Readonly<Record<string, string>>;
}
export interface TextosEditorFluxo {
    readonly titulo: string;
    readonly blocos: string;
    readonly buscarBloco: string;
    readonly desfazer: string;
    readonly refazer: string;
    readonly enquadrar: string;
    readonly enquadrarSelecao: string;
    readonly alinharH: string;
    readonly alinharV: string;
    readonly distribuir: string;
    readonly comentario: string;
    readonly simular: string;
    readonly voltarSimples: string;
    readonly cancelar: string;
    readonly salvar: string;
    readonly rotulo: string;
    readonly duplicar: string;
    readonly excluir: string;
    readonly categorias: Readonly<Record<CategoriaNoFluxo, string>>;
    readonly modos: Readonly<Record<ModoEditorFluxo, string>>;
    readonly destaques: Readonly<Record<EstadoDestaqueNo, string>>;
}
export type TextosEditorFluxoParcial = Readonly<Partial<Omit<TextosEditorFluxo, 'categorias' | 'modos' | 'destaques'>> & {
    categorias?: Readonly<Partial<Record<CategoriaNoFluxo, string>>>;
    modos?: Readonly<Partial<Record<ModoEditorFluxo, string>>>;
    destaques?: Readonly<Partial<Record<EstadoDestaqueNo, string>>>;
}>;
export interface ControladorEditorDeFluxo {
    destruir(): void;
    obterDocumento(): DocumentoFluxo;
    atualizarDestaques(mapa?: Readonly<Record<string, EstadoDestaqueNo>>): void;
    definirModo(modo: ModoEditorFluxo): void;
    localizarNo(noId: string, saidaId?: string): void;
    focarSelecao(): void;
}
export declare const TEXTOS_PADRAO_EDITOR_FLUXO: TextosEditorFluxo;
export declare function resolverTextosEditorFluxo(parcial?: TextosEditorFluxoParcial): TextosEditorFluxo;
/**
 * Monta o Editor de Fluxos completo em `container` e retorna um controlador com
 * limpeza isolada de todos os listeners (`destruir()`).
 */
export declare function montarEditorDeFluxo(container: HTMLElement, opcoes: OpcoesEditorDeFluxo): ControladorEditorDeFluxo;
