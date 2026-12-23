/**
 * Percurso determinístico de um fluxo (FG14): avalia sem aplicar.
 *
 * `percorrerFluxo` é puro e síncrono. Não executa ações nem espera: valida o documento e as capacidades
 * declaradas do catálogo, avalia as condições com o avaliador do adaptador e devolve as intenções das ações
 * na ordem do caminho. O adaptador decide se, quando e como aplicá-las (confirmação atômica, transporte etc.).
 * Qualquer recusa, erro ou resultado desconhecido devolve zero intenções: nunca há resultado parcial.
 */
import { type CatalogoDeFluxo, type DocumentoFluxo, type NoFluxo, type ValorParametro } from './formato.ts';
import { type ResultadoCondicao } from './motor.ts';
export type EstadoPercurso = 'ok' | 'recusado' | 'desconhecido' | 'erro';
export interface IntencaoPercurso {
    readonly noId: string;
    readonly tipo: string;
    readonly parametros: Readonly<Record<string, ValorParametro>>;
}
export interface DecisaoPercurso {
    readonly noId: string;
    readonly estado: 'verdadeiro' | 'falso' | 'desconhecido' | 'erro';
    readonly saidaEscolhida?: string;
    readonly motivo?: string;
}
export interface ResultadoPercurso {
    readonly estado: EstadoPercurso;
    readonly caminho: readonly string[];
    readonly decisoes: readonly DecisaoPercurso[];
    readonly intencoes: readonly IntencaoPercurso[];
    readonly motivos: readonly string[];
}
export interface OpcoesPercursoFluxo {
    /** Avaliador de condições do adaptador. Deve ser puro: não aplicar nada. */
    readonly avaliarCondicao: (no: NoFluxo, contexto: Readonly<Record<string, unknown>>) => ResultadoCondicao;
    readonly limitePassos?: number;
}
export interface ResultadoCapacidades {
    readonly ok: boolean;
    readonly motivos: readonly string[];
}
/**
 * Confere, no documento inteiro, os nós contra as capacidades declaradas do catálogo.
 * Capacidade ausente conta como não oferecida.
 */
export declare function validarCapacidadesFluxo(doc: DocumentoFluxo, catalogo: CatalogoDeFluxo): ResultadoCapacidades;
/**
 * Valida (versão, catálogo, capacidades) e percorre o fluxo a partir do evento de entrada.
 * `documento` aceita valor bruto: versões futuras e documentos inválidos são recusados sem tocar no conteúdo.
 */
export declare function percorrerFluxo(documento: unknown, catalogo: CatalogoDeFluxo, contexto: Readonly<Record<string, unknown>>, opcoes: OpcoesPercursoFluxo): ResultadoPercurso;
