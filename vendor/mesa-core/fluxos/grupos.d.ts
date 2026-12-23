/**
 * Núcleo puro do Editor de Fluxos — Grupos visuais e modelos reutilizáveis (FG10).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 */
import { type CatalogoDeFluxo, type ConexaoFluxo, type DocumentoFluxo, type NoFluxo, type PosicaoNo, type TipoPorta } from './formato.ts';
export interface PortaGrupoModelo {
    readonly id: string;
    readonly rotulo: string;
    readonly noInternoId: string;
    readonly portaInternaId: string;
    readonly tipo: TipoPorta;
}
export interface AlvoPendenteModelo {
    readonly noId: string;
    readonly parametro: string;
    readonly rotulo: string;
    readonly tipoAlvo?: string;
}
export interface ModeloDeGrupoFluxo {
    readonly id: string;
    readonly nome: string;
    readonly descricao?: string;
    readonly catalogoApp?: string;
    readonly nos: readonly NoFluxo[];
    readonly conexoes: readonly ConexaoFluxo[];
    readonly entradas: readonly PortaGrupoModelo[];
    readonly saidas: readonly PortaGrupoModelo[];
    readonly alvosParaAssociar: readonly AlvoPendenteModelo[];
    readonly posicoesRelativas?: Readonly<Record<string, PosicaoNo>>;
}
export interface ResultadoInsercaoModelo {
    readonly documento: DocumentoFluxo;
    readonly mapaIds: Readonly<Record<string, string>>;
    readonly alvosPendentes: readonly AlvoPendenteModelo[];
    readonly grupoId?: string;
}
/** Cria um novo grupo visual em um `DocumentoFluxo` sem mutar o original. */
export declare function criarGrupoNoFluxo(fluxo: DocumentoFluxo, grupo: {
    readonly id: string;
    readonly rotulo: string;
    readonly noIds: readonly string[];
    readonly cor?: string;
}): DocumentoFluxo;
/** Alterna o estado `recolhido` de um grupo visual sem mutar o documento. */
export declare function alternarRecolhidoGrupo(fluxo: DocumentoFluxo, grupoId: string, recolhido?: boolean): DocumentoFluxo;
/**
 * Salva um grupo existente do fluxo como modelo local reutilizável.
 * Limpa referências privadas (alvos de mapa/campanha) e registra `alvosParaAssociar`
 * para que o uso em outro mapa nunca reutilize referências privadas por acidente.
 */
export declare function salvarModeloDeGrupo(fluxo: DocumentoFluxo, grupoId: string, catalogo: CatalogoDeFluxo, metadados: {
    readonly id: string;
    readonly nome: string;
    readonly descricao?: string;
}): ModeloDeGrupoFluxo;
/**
 * Insere um modelo de grupo no fluxo como cópia independente com novos IDs únicos.
 * Editar a cópia nunca altera o modelo original, e alvos sem associação retornam
 * em `alvosPendentes` para o mestre vincular ao mapa/campanha atual.
 */
export declare function inserirModeloDeGrupo(fluxo: DocumentoFluxo, modelo: ModeloDeGrupoFluxo, opcoes?: {
    readonly prefixoId?: string;
    readonly offset?: PosicaoNo;
    /** Mapa `"noOriginalId.parametro"` -> valor do alvo escolhido pelo mestre. */
    readonly associacoesAlvos?: Readonly<Record<string, string>>;
    readonly criarGrupoVisual?: boolean;
    readonly rotuloGrupo?: string;
}): ResultadoInsercaoModelo;
/**
 * Modelos locais prontos previstos em FG10:
 * "Primeira visita", "Última saída" e "Decisão do mestre".
 */
export declare const MODELOS_DE_GRUPO_PADRAO: Readonly<Record<'primeira-visita' | 'ultima-saida' | 'decisao-mestre', ModeloDeGrupoFluxo>>;
