/**
 * Núcleo puro do Editor de Fluxos — Validação estrutural e rascunhos (FG03).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 */
import { type CatalogoDeFluxo, type DocumentoFluxo, type LimitesCatalogo } from './formato.ts';
export type SeveridadeDiagnostico = 'erro' | 'aviso';
export type CodigoDiagnosticoFluxo = 'versao-nao-suportada' | 'catalogo-incompativel' | 'catalogo-mais-novo' | 'sem-entrada' | 'multiplas-entradas' | 'no-id-duplicado' | 'no-tipo-desconhecido' | 'parametro-obrigatorio-ausente' | 'parametro-tipo-invalido' | 'parametro-fora-do-intervalo' | 'parametro-opcao-invalida' | 'parametro-desconhecido' | 'conexao-id-duplicado' | 'conexao-origem-inexistente' | 'conexao-destino-inexistente' | 'conexao-saida-inexistente' | 'conexao-entrada-inexistente' | 'conexao-tipos-incompativeis' | 'conexao-duplicada' | 'saida-multipla-nao-permitida' | 'saida-obrigatoria-desconectada' | 'entrada-obrigatoria-desconectada' | 'ciclo-detectado' | 'termino-inalcancavel' | 'no-solto' | 'limite-nos-excedido' | 'limite-conexoes-excedido' | 'limite-profundidade-excedido' | 'limite-passos-excedido';
export interface DiagnosticoFluxo {
    readonly codigo: CodigoDiagnosticoFluxo;
    readonly severidade: SeveridadeDiagnostico;
    readonly mensagem: string;
    readonly noId?: string;
    readonly saida?: string;
    readonly conexaoId?: string;
}
export interface ResultadoValidacaoFluxo {
    readonly valido: boolean;
    readonly erros: readonly DiagnosticoFluxo[];
    readonly avisos: readonly DiagnosticoFluxo[];
    readonly diagnosticos: readonly DiagnosticoFluxo[];
}
export interface ResultadoSalvarRascunho {
    readonly documento: DocumentoFluxo;
    readonly validacao: ResultadoValidacaoFluxo;
    readonly ativado: boolean;
}
/**
 * Valida estruturalmente um `DocumentoFluxo` contra um `CatalogoDeFluxo`.
 * Não muta o documento nem o catálogo.
 */
export declare function validarFluxo(fluxo: DocumentoFluxo, catalogo: CatalogoDeFluxo, limitesOverride?: Partial<LimitesCatalogo>): ResultadoValidacaoFluxo;
/**
 * Indica se um documento de fluxo pode ser ativado/publicado para execução.
 * Bloqueia ativação sempre que houver qualquer erro estrutural.
 */
export declare function podeAtivarFluxo(fluxo: DocumentoFluxo, catalogo: CatalogoDeFluxo, limitesOverride?: Partial<LimitesCatalogo>): boolean;
/**
 * Salva um rascunho de fluxo:
 * - Se for válido, promove o rascunho para a revisão ativa (`ativo.revisao + 1`) e remove `rascunhoInvalido`.
 * - Se tiver erros, preserva integralmente a revisão ativa publicada (`ativo`) e guarda o rascunho
 *   em `rascunhoInvalido` para retomada posterior.
 * Nunca muta `ativo` nem `rascunho`.
 */
export declare function salvarRascunhoFluxo(ativo: DocumentoFluxo, rascunho: DocumentoFluxo, catalogo: CatalogoDeFluxo, opcoes?: {
    readonly agora?: string;
    readonly motivo?: string;
    readonly limites?: Partial<LimitesCatalogo>;
}): ResultadoSalvarRascunho;
