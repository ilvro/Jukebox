/**
 * Criação, canonização, hash SHA-256 e validação de envelopes e anexos.
 * Usa apenas Web Crypto (`crypto.subtle`) e APIs padrão ES2023.
 */
import { type Ref } from '../refs.ts';
import { type AnexoBinario, type AnexoRef, type CompatibilidadeEnvelope, type EnvelopeRevisao, type EspacoSincronizacao, type LimitesSincronizacao } from './tipos.ts';
/** Serialização JSON determinística (chaves ordenadas recursivamente) para cálculo de hash. */
export declare function jsonCanonico(valor: unknown): string;
export declare function bytesUtf8(texto: string): number;
export declare function hashBytesSha256(dados: Uint8Array): Promise<string>;
export declare function hashTextoSha256(texto: string): Promise<string>;
export declare function criarAnexoBinario(mime: string, dados: Uint8Array): Promise<AnexoBinario>;
export declare function validarLimitesAnexo(anexo: Pick<AnexoRef, 'hash' | 'mime' | 'bytes'>, limites?: LimitesSincronizacao): void;
export declare function validarLimitesEnvelope(envelope: EnvelopeRevisao, limites?: LimitesSincronizacao): void;
export declare function calcularHashConteudo(dados: {
    operacao: 'snapshot' | 'exclusao';
    versaoDocumento: number;
    anexos: readonly AnexoRef[];
    payload?: unknown;
    restauradoDe?: string;
}): Promise<string>;
export interface OpcoesSnapshot {
    ref: Ref;
    espaco: EspacoSincronizacao;
    pais: readonly string[];
    dispositivoId: string;
    versaoDocumento: number;
    payload: unknown;
    anexos?: readonly AnexoRef[];
    revisaoId?: string;
    criadoEm?: string;
    restauradoDe?: string;
    limites?: LimitesSincronizacao;
}
export declare function criarSnapshot(opcoes: OpcoesSnapshot): Promise<EnvelopeRevisao>;
export interface OpcoesExclusao {
    ref: Ref;
    espaco: EspacoSincronizacao;
    pais: readonly string[];
    dispositivoId: string;
    versaoDocumento: number;
    revisaoId?: string;
    criadoEm?: string;
    limites?: LimitesSincronizacao;
}
/** Cria uma marca de exclusão (tombstone) com `pais`, impedindo que aparelhos offline ressuscitem o item. */
export declare function criarMarcaExclusao(opcoes: OpcoesExclusao): Promise<EnvelopeRevisao>;
/** Restaurar uma revisão antiga (ou uma exclusão) cria sempre uma NOVA revisão apontando para as pontas atuais. */
export declare function criarRestauracao(opcoes: {
    origem: EnvelopeRevisao;
    pontasAtuais: readonly string[];
    dispositivoId: string;
    revisaoId?: string;
    criadoEm?: string;
    limites?: LimitesSincronizacao;
}): Promise<EnvelopeRevisao>;
export declare function ehEspacoValido(valor: unknown): valor is EspacoSincronizacao;
export declare function validarEnvelopeEstrutural(valor: unknown): asserts valor is EnvelopeRevisao;
export declare function verificarIntegridadeEnvelope(envelope: EnvelopeRevisao): Promise<boolean>;
/**
 * Avalia se o cliente atual pode editar este envelope sem descartar campos de uma versão futura.
 * Cliente antigo preserva documentos de versão desconhecida e impede edição incompatível.
 */
export declare function verificarCompatibilidadeEnvelope(envelope: EnvelopeRevisao, versaoDocumentoSuportada: number, versaoEnvelopeSuportada?: number): CompatibilidadeEnvelope;
export declare function anexosObrigatoriosFaltantes(envelope: EnvelopeRevisao, hashesDisponiveis: ReadonlySet<string>): readonly string[];
