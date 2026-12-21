// @ts-check
// Adaptador da troca de instrumento (IN14a): renderiza pelo sintetizador (cache por receita + plano), codifica WAV
// PCM16, registra a mídia por hash (guardas ST03 do `registroMidias`) e executa o lote do planejador puro por uma
// única entrada de histórico (`sessao.executar`). Sem UI: o piano roll / painel de stems chamam `trocar`.
//
// Formato do WAV: o Studio só tem codificador PCM16 (`studio/wav.mjs`); o decodificador lê 16/24/32 e float32, mas
// não há codificador float ou 24-bit. O render é feito em float e quantizado em PCM16 sem dither ao gravar; o
// clipe soa exatamente o WAV registrado. Um codificador float32/24-bit é preferível para material que será
// reprocessado (efeitos/publicação) e fica como evolução; não foi criado aqui (fora do escopo e dos limites ST03).
// Sem normalização: pico acima de 0 dBFS exige confirmação explícita e nunca é corrigido em silêncio.

import { analisarPicos, codificarWavPcm16 } from '../wav.mjs';
import { lerExtensaoInstrumentos } from './documento.mjs';
import { CODIGOS_TROCA, planejarTroca, verificarOrcamentoTroca } from './troca.mjs';

export const CODIGOS_TROCA_ADAPTADOR = Object.freeze({
    CLIPPING_NAO_CONFIRMADO: 'CLIPPING_NAO_CONFIRMADO',
    MIDIA_NAO_REGISTRADA: 'MIDIA_NAO_REGISTRADA',
    WAV_INVALIDO: 'WAV_INVALIDO',
    SOMENTE_LEITURA: 'SOMENTE_LEITURA',
});

/**
 * @param {{
 *   sintetizador: ReturnType<typeof import('./sintese.js').criarSintetizador>,
 *   registroMidias: { registrarMidia: (entrada: { nome: string, mimeType?: string, bytes: Uint8Array, origem?: Record<string, unknown> | null }, opcoes?: { signal?: AbortSignal }) => Promise<{ entrada: { hash: string | null, tamanhoBytes: number }, deduplicada: boolean }> },
 *   sessao: { executar: (comando: Record<string, any>, rotulo?: string) => { ok: true, documento: any } | { ok: false, erro: { codigo: string, mensagem: string } } },
 *   obterProjeto: () => any,
 *   gerarId?: (prefixo?: string) => string,
 * }} deps
 */
export function criarTrocaInstrumento(deps) {
    const { sintetizador, registroMidias, sessao } = deps;

    /**
     * @param {{
     *   modo: 'substituir' | 'dobrar',
     *   scoreId: string,
     *   bankHash: string,
     *   alvo: import('./troca.mjs').AlvoTroca,
     *   instrumentoNome?: string,
     *   parametros?: Record<string, unknown>,
     *   ancoragemFrame?: number,
     *   confirmarClipping?: boolean,
     *   signal?: AbortSignal,
     *   aoProgresso?: (fracao: number) => void,
     * }} p
     */
    async function trocar(p) {
        const projeto0 = deps.obterProjeto();
        const leitura = lerExtensaoInstrumentos(projeto0);
        const partitura = leitura.estado === 'suportada' ? leitura.dados.scores.find((s) => s.id === p.scoreId) : undefined;
        if (!partitura) return { ok: /** @type {const} */ (false), erro: { codigo: CODIGOS_TROCA.PARTITURA_INEXISTENTE, caminho: '$.scoreId', mensagem: `Partitura inexistente: "${p.scoreId}".` } };

        // Orçamento ANTES de alocar o render.
        const prev = sintetizador.planejar(partitura, p.bankHash);
        if (!prev.ok) return { ok: /** @type {const} */ (false), erro: { codigo: prev.codigo, caminho: '$', mensagem: prev.mensagem, ...(prev.hashes ? { hashes: prev.hashes } : {}), ...(prev.erros ? { erros: prev.erros } : {}) } };
        const canais = prev.plano.voices.reduce((m, v) => Math.max(m, /** @type {any} */ (prev.amostras.get(v.sampleHash)).canais.length), 1);
        const orc = verificarOrcamentoTroca(prev.plano, canais);
        if (!orc.ok) return orc;

        const r = await sintetizador.renderizar({ partitura, bankHash: p.bankHash, parametros: p.parametros, signal: p.signal, aoProgresso: p.aoProgresso });
        if (!r.ok) return { ok: /** @type {const} */ (false), erro: { codigo: r.codigo, caminho: '$', mensagem: r.mensagem } };

        const picos = analisarPicos(r.canais);
        if (picos.requerConfirmacao && p.confirmarClipping !== true) {
            return { ok: /** @type {const} */ (false), erro: { codigo: CODIGOS_TROCA_ADAPTADOR.CLIPPING_NAO_CONFIRMADO, caminho: '$', mensagem: `O render passa de 0 dBFS (pico ${picos.picoAmostra.toFixed(3)}) e seria cortado. Baixe o ganho do instrumento/notas ou confirme explicitamente; nada é normalizado.`, pico: picos.picoAmostra } };
        }
        const wav = codificarWavPcm16({ canais: r.canais, sampleRate: r.sampleRate });
        if (!wav.ok) return { ok: /** @type {const} */ (false), erro: { codigo: CODIGOS_TROCA_ADAPTADOR.WAV_INVALIDO, caminho: '$', mensagem: wav.mensagem } };

        const nome = `${p.instrumentoNome ?? 'instrumento'}-${partitura.id}-r${partitura.revision}.wav`;
        const reg = await registroMidias.registrarMidia({ nome, mimeType: 'audio/wav', bytes: wav.bytes, origem: { tipo: 'sintese-instrumento', scoreId: partitura.id, scoreRevision: partitura.revision, bankHash: p.bankHash, planHash: r.planHash } }, { signal: p.signal });
        const hash = reg.entrada.hash;
        if (!hash) return { ok: /** @type {const} */ (false), erro: { codigo: CODIGOS_TROCA_ADAPTADOR.MIDIA_NAO_REGISTRADA, caminho: '$', mensagem: 'O WAV renderizado não pôde ser registrado (limite de leitura/hash do Studio).' } };

        // O projeto pode ter mudado durante o render/registro: replaneja sobre o estado atual (revisão conferida).
        const plano = planejarTroca(deps.obterProjeto(), {
            modo: p.modo,
            scoreId: partitura.id,
            plano: r.plano,
            saida: { hash, channels: r.canais.length, frames: r.lengthFrames, mimeType: 'audio/wav', nome },
            alvo: p.alvo,
            instrumentoNome: p.instrumentoNome,
            parametros: p.parametros,
            ancoragemFrame: p.ancoragemFrame,
        }, { gerarId: deps.gerarId });
        if (!plano.ok) return plano;
        const exec = sessao.executar(/** @type {Record<string, any>} */ (plano.comando), p.modo === 'substituir' ? 'Substituir instrumento' : 'Dobrar instrumento');
        if (!exec.ok) return { ok: /** @type {const} */ (false), erro: { codigo: exec.erro.codigo, caminho: '$', mensagem: exec.erro.mensagem } };
        return {
            ok: /** @type {const} */ (true),
            documento: exec.documento,
            receitaId: plano.receitaId,
            fonteId: plano.fonteId,
            pistaId: plano.pistaId,
            clipeId: plano.clipeId,
            silenciadas: plano.silenciadas,
            pistasAlvo: plano.pistasAlvo,
            ancoragemFrame: plano.ancoragemFrame,
            hashSaida: hash,
            renderDoCache: r.doCache,
            pico: picos.picoAmostra,
            avisos: r.avisos,
        };
    }

    return { trocar };
}
