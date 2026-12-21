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
import { CODIGOS_TROCA, planejarReligacao, planejarTroca, verificarOrcamentoTroca } from './troca.mjs';

export const CODIGOS_TROCA_ADAPTADOR = Object.freeze({
    CLIPPING_NAO_CONFIRMADO: 'CLIPPING_NAO_CONFIRMADO',
    MIDIA_NAO_REGISTRADA: 'MIDIA_NAO_REGISTRADA',
    WAV_INVALIDO: 'WAV_INVALIDO',
    SOMENTE_LEITURA: 'SOMENTE_LEITURA',
    QUOTA_EXCEDIDA: 'QUOTA_EXCEDIDA',
    CANCELADO: 'CANCELADO',
    RENDER_FALHOU: 'RENDER_FALHOU',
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

    /** @param {unknown} e @param {string} padrao */
    const erroDeExcecao = (e, padrao) => {
        const x = /** @type {{ name?: string, codigo?: string, message?: string }} */ (e ?? {});
        const quota = x.name === 'QuotaExceededError' || x.codigo === 'QUOTA_EXCEDIDA';
        return { codigo: quota ? CODIGOS_TROCA_ADAPTADOR.QUOTA_EXCEDIDA : padrao, caminho: '$', mensagem: quota ? 'Sem espaço de armazenamento para guardar o áudio sintetizado. O projeto não foi alterado.' : (x.message ?? 'Falha inesperada.') };
    };

    /**
     * Renderiza, confere pico, codifica e registra o WAV. NADA do documento muda aqui: qualquer falha (banco, render,
     * clipping, quota) volta como erro e o projeto e as publicações anteriores permanecem como estavam.
     * @param {{ partitura: import('./documento.mjs').Partitura, bankHash: string, parametros?: Record<string, unknown>, instrumentoNome?: string, confirmarClipping?: boolean, signal?: AbortSignal, aoProgresso?: (f: number) => void }} p
     */
    async function produzirSaida(p) {
        const { partitura } = p;
        const cancelado = () => ({ ok: /** @type {const} */ (false), erro: { codigo: CODIGOS_TROCA_ADAPTADOR.CANCELADO, caminho: '$', mensagem: 'Troca cancelada; o projeto não foi alterado.' } });
        if (p.signal?.aborted) return cancelado();
        const prev = sintetizador.planejar(partitura, p.bankHash);
        if (!prev.ok) return { ok: /** @type {const} */ (false), erro: { codigo: prev.codigo, caminho: '$', mensagem: prev.mensagem, ...(prev.hashes ? { hashes: prev.hashes } : {}), ...(prev.erros ? { erros: prev.erros } : {}) } };
        const canais = prev.plano.voices.reduce((m, v) => Math.max(m, /** @type {any} */ (prev.amostras.get(v.sampleHash)).canais.length), 1);
        const orc = verificarOrcamentoTroca(prev.plano, canais);
        if (!orc.ok) return orc;

        let r;
        try {
            r = await sintetizador.renderizar({ partitura, bankHash: p.bankHash, parametros: p.parametros, signal: p.signal, aoProgresso: p.aoProgresso });
        } catch (e) {
            return { ok: /** @type {const} */ (false), erro: erroDeExcecao(e, CODIGOS_TROCA_ADAPTADOR.RENDER_FALHOU) };
        }
        if (!r.ok) return { ok: /** @type {const} */ (false), erro: { codigo: r.codigo, caminho: '$', mensagem: r.mensagem } };

        if (p.signal?.aborted) return cancelado();
        const picos = analisarPicos(r.canais);
        if (picos.requerConfirmacao && p.confirmarClipping !== true) {
            return { ok: /** @type {const} */ (false), erro: { codigo: CODIGOS_TROCA_ADAPTADOR.CLIPPING_NAO_CONFIRMADO, caminho: '$', mensagem: `O render passa de 0 dBFS (pico ${picos.picoAmostra.toFixed(3)}) e seria cortado. Baixe o ganho do instrumento/notas ou confirme explicitamente; nada é normalizado.`, pico: picos.picoAmostra } };
        }
        const wav = codificarWavPcm16({ canais: r.canais, sampleRate: r.sampleRate });
        if (!wav.ok) return { ok: /** @type {const} */ (false), erro: { codigo: CODIGOS_TROCA_ADAPTADOR.WAV_INVALIDO, caminho: '$', mensagem: wav.mensagem } };

        const nome = `${p.instrumentoNome ?? 'instrumento'}-${partitura.id}-r${partitura.revision}.wav`;
        let reg;
        try {
            reg = await registroMidias.registrarMidia({ nome, mimeType: 'audio/wav', bytes: wav.bytes, origem: { tipo: 'sintese-instrumento', scoreId: partitura.id, scoreRevision: partitura.revision, bankHash: p.bankHash, planHash: r.planHash } }, { signal: p.signal });
        } catch (e) {
            return { ok: /** @type {const} */ (false), erro: erroDeExcecao(e, CODIGOS_TROCA_ADAPTADOR.MIDIA_NAO_REGISTRADA) };
        }
        if (p.signal?.aborted) return cancelado();
        const hash = reg.entrada.hash;
        if (!hash) return { ok: /** @type {const} */ (false), erro: { codigo: CODIGOS_TROCA_ADAPTADOR.MIDIA_NAO_REGISTRADA, caminho: '$', mensagem: 'O WAV renderizado não pôde ser registrado (limite de leitura/hash do Studio).' } };
        return { ok: /** @type {const} */ (true), r, hash, nome, pico: picos.picoAmostra };
    }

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
        const leitura = lerExtensaoInstrumentos(deps.obterProjeto());
        const partitura = leitura.estado === 'suportada' ? leitura.dados.scores.find((s) => s.id === p.scoreId) : undefined;
        if (!partitura) return { ok: /** @type {const} */ (false), erro: { codigo: CODIGOS_TROCA.PARTITURA_INEXISTENTE, caminho: '$.scoreId', mensagem: `Partitura inexistente: "${p.scoreId}".` } };
        const saida = await produzirSaida({ partitura, bankHash: p.bankHash, parametros: p.parametros, instrumentoNome: p.instrumentoNome, confirmarClipping: p.confirmarClipping, signal: p.signal, aoProgresso: p.aoProgresso });
        if (!saida.ok) return saida;
        const { r, hash, nome, pico } = saida;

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
            pico,
            avisos: r.avisos,
        };
    }

    /**
     * Religa uma receita (banco disponível de novo, outro banco escolhido explicitamente ou notas editadas):
     * re-renderiza e troca a fonte dos clipes por um comando reversível. A versão anterior (receita, fonte e áudio)
     * permanece no projeto. Falha em qualquer etapa deixa o documento exatamente como estava.
     * @param {{
     *   receitaId: string,
     *   bankHash?: string,
     *   instrumentoNome?: string,
     *   clipeIds?: string[],
     *   confirmarClipping?: boolean,
     *   signal?: AbortSignal,
     *   aoProgresso?: (fracao: number) => void,
     * }} p
     */
    async function religar(p) {
        const leitura = lerExtensaoInstrumentos(deps.obterProjeto());
        const dados = leitura.estado === 'suportada' ? leitura.dados : null;
        const receita = dados?.recipes.find((x) => x.id === p.receitaId);
        const partitura = receita && dados?.scores.find((s) => s.id === receita.scoreId);
        if (!receita || !partitura) return { ok: /** @type {const} */ (false), erro: { codigo: CODIGOS_TROCA.RECEITA_INEXISTENTE, caminho: '$.receitaId', mensagem: `Receita inexistente: "${p.receitaId}".` } };
        const bankHash = p.bankHash ?? receita.instrument.bankHash;
        const saida = await produzirSaida({ partitura, bankHash, parametros: /** @type {Record<string, unknown>} */ (receita.parameters), instrumentoNome: p.instrumentoNome ?? receita.instrument.name, confirmarClipping: p.confirmarClipping, signal: p.signal, aoProgresso: p.aoProgresso });
        if (!saida.ok) return saida;
        const { r, hash, nome } = saida;
        const plano = planejarReligacao(deps.obterProjeto(), {
            receitaId: receita.id,
            plano: r.plano,
            saida: { hash, channels: r.canais.length, frames: r.lengthFrames, mimeType: 'audio/wav', nome },
            instrumentoNome: p.instrumentoNome,
            clipeIds: p.clipeIds,
        }, { gerarId: deps.gerarId });
        if (!plano.ok) return plano;
        if (plano.semMudanca) return { ok: /** @type {const} */ (true), semMudanca: /** @type {const} */ (true), receitaId: plano.receitaId, hashSaida: hash, mensagem: plano.mensagem };
        const exec = sessao.executar(/** @type {Record<string, any>} */ (plano.comando), 'Religar instrumento');
        if (!exec.ok) return { ok: /** @type {const} */ (false), erro: { codigo: exec.erro.codigo, caminho: '$', mensagem: exec.erro.mensagem } };
        return {
            ok: /** @type {const} */ (true),
            semMudanca: /** @type {const} */ (false),
            documento: exec.documento,
            receitaId: plano.receitaId,
            receitaAnteriorId: plano.receitaAnteriorId,
            fonteId: plano.fonteId,
            fontesAnteriores: plano.fontesAnteriores,
            clipes: plano.clipes,
            hashSaida: hash,
            renderDoCache: r.doCache,
        };
    }

    return { trocar, religar };
}
