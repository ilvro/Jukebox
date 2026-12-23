/**
 * Contratos do núcleo comum de sincronização (GD1).
 * Sem dependências de UI, DOM ou APIs específicas de um provedor.
 * Cada aplicativo continua dono do seu domínio; o núcleo transporta envelopes e anexos por hash.
 */
import type { Ref } from '../refs.ts';
/** Versão do formato do envelope de sincronização (separada da versão do documento do app). */
export declare const VERSAO_ENVELOPE_ATUAL = 1;
export type ProvedorId = 'google-drive' | 'memoria' | (string & {});
export interface ContaRemota {
    provedor: ProvedorId;
    /** Identificador opaco e estável da conta no provedor (ex.: `permissionId` no Drive). */
    contaId: string;
}
export type EspacoSincronizacao = {
    tipo: 'pessoal';
} | {
    tipo: 'campanha';
    campanhaId: string;
};
export interface AnexoRef {
    /** SHA-256 em hexadecimal minúsculo (64 caracteres). */
    hash: string;
    mime: string;
    bytes: number;
    /** Por padrão `true`: um documento remoto só fica completo com anexos obrigatórios disponíveis. */
    obrigatorio?: boolean;
}
export type OperacaoRevisao = 'snapshot' | 'exclusao';
/**
 * Revisão imutável de uma entidade no DAG de sincronização.
 * Relógio (`criadoEm`) é informativo e nunca decide sozinho qual ramo vence.
 */
export interface EnvelopeRevisao {
    versaoEnvelope: number;
    /** Identificador único e imutável desta revisão (nunca reutilizado). */
    revisaoId: string;
    ref: Ref;
    espaco: EspacoSincronizacao;
    operacao: OperacaoRevisao;
    /** Revisões-base (pais no DAG): `[]` na criação, `[base]` na edição/exclusão, `[a, b]` na resolução de conflito. */
    pais: readonly string[];
    dispositivoId: string;
    criadoEm: string;
    /** Versão do esquema do documento do aplicativo dono. */
    versaoDocumento: number;
    /** SHA-256 hex do conteúdo canônico (payload + metadados essenciais + anexos). */
    hashConteudo: string;
    anexos: readonly AnexoRef[];
    /** Presente quando `operacao === 'snapshot'`; ausente em `'exclusao'`. */
    payload?: unknown;
    /** Preenchido quando uma restauração cria uma nova revisão a partir de uma revisão histórica. */
    restauradoDe?: string;
}
export interface LimitesSincronizacao {
    /** Limite do JSON do envelope (sem anexos binários). Base GD0: fichas sem imagens ~2–205 KB. */
    maxBytesEnvelopeJson: number;
    /** Limite por anexo binário individual. Base GD0: imagens grandes até ~8–12 MB. */
    maxBytesAnexo: number;
    maxAnexosPorEnvelope: number;
    /** Janela de agrupamento (debounce) antes de consolidar alterações locais numa revisão. */
    intervaloAgrupamentoMs: number;
    /** Intervalo mínimo entre envios consecutivos ao provedor remoto. */
    intervaloMinimoEnvioMs: number;
    maxTentativas: number;
    backoffBaseMs: number;
    backoffMaxMs: number;
    /** Retenção de histórico e exclusões recuperáveis (dias). */
    retencaoHistoricoDias: number;
    /** Número mínimo de revisões retidas por entidade além das pontas ativas. */
    retencaoMinRevisoes: number;
    /** Margem mínima antes de considerar um anexo órfão elegível à coleta (protege aparelhos offline). */
    margemOrfaoMs: number;
    tamanhoPaginaListagem: number;
}
export declare const LIMITES_SINCRONIZACAO_PADRAO: Readonly<LimitesSincronizacao>;
export type CompatibilidadeEnvelope = {
    compativel: true;
} | {
    compativel: false;
    motivo: 'versao-envelope-desconhecida' | 'versao-documento-desconhecida';
    versaoRecebida: number;
    versaoSuportada: number;
};
export type SituacaoEntidade = 'vazio' | 'sincronizado' | 'excluido' | 'conflito' | 'incompativel';
export interface EstadoEntidade {
    chaveRef: string;
    situacao: SituacaoEntidade;
    /** Pontas (folhas do DAG): revisões que não são pai de nenhuma outra revisão conhecida. */
    pontas: readonly EnvelopeRevisao[];
    /** Presente quando `situacao === 'sincronizado'` (exatamente 1 ponta snapshot compatível). */
    atual?: EnvelopeRevisao;
    /** Presente quando `situacao === 'excluido'` (exatamente 1 ponta exclusão). */
    exclusao?: EnvelopeRevisao;
    /** Revisões com versão de envelope ou documento acima do suportado (preservadas sem edição). */
    incompativeis: readonly EnvelopeRevisao[];
    /** Hashes de anexos obrigatórios ainda ausentes para as pontas ativas. */
    anexosFaltantes: readonly string[];
    completo: boolean;
}
export interface PastaRemota {
    id: string;
    nome: string;
    paiId?: string;
    criadoEm: string;
}
export interface ObjetoRemotoMeta {
    id: string;
    nome: string;
    pastaId: string;
    tipo: 'revisao' | 'anexo';
    /** `revisaoId` para revisões; `hash` SHA-256 para anexos. */
    chaveLogica: string;
    bytes: number;
    criadoEm: string;
}
export interface PaginaObjetos {
    itens: readonly ObjetoRemotoMeta[];
    proximoCursorPagina: string | null;
}
export interface ResultadoMudancas {
    /** Quando `true`, o cursor expirou ou ficou inválido e o motor deve fazer reconstrução completa. */
    cursorInvalido: boolean;
    novoCursor: string | null;
    itens: readonly ObjetoRemotoMeta[];
    /** IDs de objetos removidos remotamente (quando o provedor informa). */
    removidosIds?: readonly string[];
}
export interface CursorSincronizacao {
    chaveConta: string;
    chaveEspaco: string;
    valor: string | null;
    atualizadoEm: string;
}
export interface AnexoBinario {
    hash: string;
    mime: string;
    dados: Uint8Array;
}
/**
 * Contrato agnóstico de transporte remoto (implementado pelo adaptador Google Drive em GD2
 * e por provedores em memória nos testes de concorrência de GD1).
 */
export interface ProvedorRemoto {
    readonly conta: ContaRemota;
    /** Lista todas as pastas com este nome no mesmo pai (provedores como Drive permitem duplicatas). */
    listarPastas(nome: string, paiId?: string): Promise<readonly PastaRemota[]>;
    criarPasta(nome: string, paiId?: string): Promise<PastaRemota>;
    /** Listagem paginada de todos os objetos de um conjunto de pastas (reconstrução sem índice local). */
    listarObjetos(pastaIds: readonly string[], cursorPagina?: string | null, tamanhoPagina?: number): Promise<PaginaObjetos>;
    /** Listagem incremental a partir de um cursor opaco. */
    listarMudancas(pastaIds: readonly string[], cursor: string | null, tamanhoPagina?: number): Promise<ResultadoMudancas>;
    /** Envia revisão imutável. Deve ser seguro repetir com o mesmo `revisaoId`. */
    enviarRevisao(pastaId: string, envelope: EnvelopeRevisao): Promise<ObjetoRemotoMeta>;
    baixarRevisao(objetoId: string): Promise<EnvelopeRevisao>;
    /** Envia anexo imutável por hash. Deve ser seguro repetir com o mesmo `hash`. */
    enviarAnexo(pastaId: string, anexo: AnexoBinario): Promise<ObjetoRemotoMeta>;
    baixarAnexo(objetoId: string): Promise<AnexoBinario>;
    excluirObjeto?(objetoId: string): Promise<void>;
}
export type StatusItemFila = 'pendente' | 'enviando' | 'falha-temporaria' | 'falha-permanente' | 'concluido';
export interface ItemFila {
    id: string;
    chaveConta: string;
    chaveEspaco: string;
    chaveRef: string;
    envelope: EnvelopeRevisao;
    /** Binários ainda necessários para concluir o envio do envelope. */
    anexosPendentes: Readonly<Record<string, AnexoBinario>>;
    /** Hashes de anexos já confirmados no remoto (evita reenvio em caso de falha no meio). */
    anexosConfirmados: readonly string[];
    status: StatusItemFila;
    tentativas: number;
    proximaTentativaEm: number;
    criadoEm: number;
    atualizadoEm: number;
    ultimoErro?: string;
}
export type CodigoErroSincronizacao = 'limite-excedido' | 'envelope-invalido' | 'versao-incompativel' | 'anexo-incompleto' | 'hash-divergente' | 'conta-divergente' | 'transporte-temporario' | 'transporte-permanente' | 'cota-cheia' | 'nao-autorizado';
export declare class ErroSincronizacao extends Error {
    readonly codigo: CodigoErroSincronizacao;
    readonly recuperavel: boolean;
    constructor(codigo: CodigoErroSincronizacao, mensagem: string, recuperavel?: boolean);
}
export declare function chaveDaConta(conta: ContaRemota): string;
export declare function chaveDoEspaco(espaco: EspacoSincronizacao): string;
