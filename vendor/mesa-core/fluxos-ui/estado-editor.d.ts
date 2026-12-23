/**
 * Estado e operações puras do Editor de Fluxos (FG04 e FG05).
 *
 * Sem dependências de DOM ou Preact — 100% testável em Node puro.
 */
import { type CatalogoDeFluxo, type CategoriaNoFluxo, type DefinicaoNoCatalogo, type DocumentoFluxo, type PosicaoNo, type ValorParametro } from '../fluxos/formato.ts';
export type EstadoDestaqueNo = 'ativo' | 'ok' | 'erro' | 'ignorado';
export interface ViewportEditor {
    readonly x: number;
    readonly y: number;
    readonly zoom: number;
}
export type ModoAlinhamento = 'horizontal' | 'vertical' | 'distribuir';
export interface EstadoEditorFluxo {
    readonly documento: DocumentoFluxo;
    readonly passado: readonly DocumentoFluxo[];
    readonly futuro: readonly DocumentoFluxo[];
    readonly selecao: readonly string[];
    readonly selecaoConexaoId?: string;
    readonly viewport: ViewportEditor;
    readonly destaqueNoId?: string;
    readonly destaqueSaidaId?: string;
    readonly nosEmDestaque?: Readonly<Record<string, EstadoDestaqueNo>>;
    readonly modoListaTeclado: boolean;
}
export type AcaoCompativelSaida = {
    readonly tipo: 'no-existente';
    readonly noId: string;
    readonly rotulo: string;
    readonly categoria: CategoriaNoFluxo;
    readonly entradaId: string;
    readonly entradaRotulo: string;
} | {
    readonly tipo: 'criar-no';
    readonly tipoNo: string;
    readonly rotulo: string;
    readonly categoria: CategoriaNoFluxo;
    readonly entradaId: string;
    readonly entradaRotulo: string;
    readonly descricao?: string;
};
export declare const LARGURA_NO_PADRAO = 224;
export declare const ALTURA_NO_PADRAO = 104;
export declare const ZOOM_MINIMO = 0.25;
export declare const ZOOM_MAXIMO = 2.5;
export declare const LIMITE_HISTORICO_EDITOR = 100;
export declare function criarEstadoEditorFluxo(documento: DocumentoFluxo, opcoes?: {
    readonly modoListaTeclado?: boolean;
    readonly viewport?: ViewportEditor;
    readonly nosEmDestaque?: Readonly<Record<string, EstadoDestaqueNo>>;
}): EstadoEditorFluxo;
export declare function podeDesfazer(estado: EstadoEditorFluxo): boolean;
export declare function podeRefazer(estado: EstadoEditorFluxo): boolean;
export declare function desfazerNoEditor(estado: EstadoEditorFluxo): EstadoEditorFluxo;
export declare function refazerNoEditor(estado: EstadoEditorFluxo): EstadoEditorFluxo;
export declare function obterPosicaoNo(doc: DocumentoFluxo, noId: string, indiceFallback?: number): PosicaoNo;
export declare function selecionarNosNoEditor(estado: EstadoEditorFluxo, ids: readonly string[], adicionar?: boolean): EstadoEditorFluxo;
export declare function selecionarConexaoNoEditor(estado: EstadoEditorFluxo, conexaoId?: string): EstadoEditorFluxo;
export declare function alternarModoListaTeclado(estado: EstadoEditorFluxo, ativo?: boolean): EstadoEditorFluxo;
export declare function atualizarViewportNoEditor(estado: EstadoEditorFluxo, viewport: ViewportEditor): EstadoEditorFluxo;
export declare function atualizarDestaquesNoEditor(estado: EstadoEditorFluxo, nosEmDestaque?: Readonly<Record<string, EstadoDestaqueNo>>): EstadoEditorFluxo;
/**
 * Aplica zoom mantendo o ponto do mundo sob `(cursorX, cursorY)` fixo na tela.
 */
export declare function aplicarZoomAncorado(viewport: ViewportEditor, fator: number, cursorX: number, cursorY: number): ViewportEditor;
/**
 * Ajusta pan e zoom para enquadrar todos os nós ou apenas a seleção atual.
 * Não altera o documento nem o histórico.
 */
export declare function enquadrarFluxo(estado: EstadoEditorFluxo, larguraViewport: number, alturaViewport: number, apenasSelecao?: boolean): EstadoEditorFluxo;
/**
 * Centraliza o viewport em um nó específico e marca destaque visual (usado em "Localizar").
 */
export declare function localizarNoNoEditor(estado: EstadoEditorFluxo, noId: string, larguraViewport: number, alturaViewport: number, saidaId?: string): EstadoEditorFluxo;
/**
 * Adiciona um nó ao documento e o posiciona no layout.
 */
export declare function adicionarNoNoEditor(estado: EstadoEditorFluxo, tipo: string, posicao: PosicaoNo, catalogo?: CatalogoDeFluxo, opcoes?: {
    readonly id?: string;
    readonly rotulo?: string;
    readonly parametros?: Readonly<Record<string, ValorParametro>>;
}): EstadoEditorFluxo;
/**
 * Move nós alterando exclusivamente `layout.posicoes`, sem modificar `nos` ou `conexoes`
 * (portanto nunca altera a ordem lógica de execução).
 */
export declare function moverNosNoEditor(estado: EstadoEditorFluxo, posicoes: Readonly<Record<string, PosicaoNo>>): EstadoEditorFluxo;
/**
 * Conecta uma porta de saída de `origemNo` a uma porta de entrada de `destinoNo`.
 * Valida compatibilidade contra o catálogo quando informado.
 */
export declare function conectarPortasNoEditor(estado: EstadoEditorFluxo, origemNo: string, origemSaida: string, destinoNo: string, destinoEntrada: string, catalogo?: CatalogoDeFluxo): EstadoEditorFluxo;
/**
 * Insere um novo nó no meio de uma conexão existente (`origem -> novoNo -> destino`)
 * em uma única entrada de histórico — desfazer restaura a conexão original intacta.
 */
export declare function inserirNoNaConexao(estado: EstadoEditorFluxo, conexaoId: string, tipoNo: string, catalogo?: CatalogoDeFluxo, opcoes?: {
    readonly rotulo?: string;
    readonly parametros?: Readonly<Record<string, ValorParametro>>;
    readonly entradaNovoNo?: string;
    readonly saidaNovoNo?: string;
}): EstadoEditorFluxo;
/**
 * Reconecta o destino de uma conexão existente para outro nó/entrada compatível.
 */
export declare function reconectarNoEditor(estado: EstadoEditorFluxo, conexaoId: string, novoDestinoNo: string, novoDestinoEntrada: string, catalogo?: CatalogoDeFluxo): EstadoEditorFluxo;
/**
 * Duplica os nós selecionados e as conexões internas entre eles com novos IDs.
 */
export declare function duplicarSelecaoNoEditor(estado: EstadoEditorFluxo, deslocamento?: PosicaoNo): EstadoEditorFluxo;
/**
 * Exclui os nós selecionados (e conexões ligadas a eles) ou uma conexão específica.
 */
export declare function excluirSelecaoNoEditor(estado: EstadoEditorFluxo, conexaoId?: string): EstadoEditorFluxo;
export declare function atualizarParametroNoEditor(estado: EstadoEditorFluxo, noId: string, chave: string, valor: ValorParametro): EstadoEditorFluxo;
export declare function atualizarRotuloNoEditor(estado: EstadoEditorFluxo, noId: string, rotulo: string): EstadoEditorFluxo;
/**
 * Alinha ou distribui os nós selecionados alterando apenas `layout.posicoes`.
 */
export declare function alinharSelecaoNoEditor(estado: EstadoEditorFluxo, modo: ModoAlinhamento): EstadoEditorFluxo;
export declare function adicionarComentarioNoEditor(estado: EstadoEditorFluxo, texto: string, posicao: PosicaoNo, noId?: string): EstadoEditorFluxo;
export declare function atualizarComentarioNoEditor(estado: EstadoEditorFluxo, comentarioId: string, mudancas: {
    readonly texto?: string;
    readonly x?: number;
    readonly y?: number;
    readonly noId?: string | null;
}): EstadoEditorFluxo;
export declare function removerComentarioNoEditor(estado: EstadoEditorFluxo, comentarioId: string): EstadoEditorFluxo;
/**
 * Lista todas as ações compatíveis para conectar a partir de `(origemNo, origemSaida)`:
 * 1) nós existentes no fluxo com porta de entrada compatível;
 * 2) novos nós do catálogo que podem ser criados já conectados a essa saída.
 */
export declare function acoesCompativeisParaSaida(catalogo: CatalogoDeFluxo, fluxo: DocumentoFluxo, origemNo: string, origemSaida: string): readonly AcaoCompativelSaida[];
/**
 * Lista tipos do catálogo compatíveis para inserção no meio de uma conexão existente.
 */
export declare function tiposCompativeisParaInserir(catalogo: CatalogoDeFluxo, fluxo: DocumentoFluxo, conexaoId: string): readonly DefinicaoNoCatalogo[];
