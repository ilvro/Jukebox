// @ts-check
// A composição adaptativa no Jukebox, sem o Studio: o runtime único da página, o preparo do pacote a partir das
// publicações guardadas neste navegador e o adaptador de cenas (`scenes.js:registrarCenasAdaptativas`). Carregado pelo
// boot do catálogo de publicações (`studio/catalogo-boot.js`).

import { criarRuntimeAdaptativo } from './runtime.js';
import { criarPreparador } from './preparo.js';
import { pedidoDeSessao, verificarPacote } from './pacote.js';
import { escolhaDaCena } from './cena.mjs';
import { converterTaxaOffline, decodificarWavPcm } from '../studio/decodificacao.js';
import { abrirSaidaDeSessao } from '../mixing/audio-context.js';
import { registrarSessaoAdaptativa, remotoAtivo } from '../mesa.js';
import { registrarCenasAdaptativas } from '../scenes.js';

const CHAVE = '__jukeboxCenasAdaptativas';

/** @typedef {{ publicacaoId: string, versao: number }} ChavePacote */

/**
 * Liga as cenas adaptativas uma vez por página.
 * @param {{ servico: ReturnType<typeof import('../studio/publicacao.js').criarServicoPublicacoes> }} p
 */
export function ligarCenasAdaptativas({ servico }) {
    const alvo = /** @type {any} */ (globalThis);
    if (alvo[CHAVE]) return alvo[CHAVE];
    const adaptador = criarAdaptadorCenas({
        servico,
        abrirSaida: abrirSaidaDeSessao,
        registrarNaMesa: registrarSessaoAdaptativa,
        remotoAtivo,
    });
    const soltar = registrarCenasAdaptativas(adaptador);
    alvo[CHAVE] = { adaptador, soltar };
    return alvo[CHAVE];
}

/**
 * O WAV publicado em PCM na taxa do contexto (o pacote é gravado na taxa do projeto).
 * @param {Blob} blob @param {number} taxa @param {AbortSignal} [signal]
 */
async function decodificarCanal(blob, taxa, signal) {
    const pcm = decodificarWavPcm(new Uint8Array(await blob.arrayBuffer()));
    const convertido = pcm.sampleRate === taxa ? pcm : await converterTaxaOffline(pcm, taxa, { signal });
    return { canais: convertido.canais, sampleRate: convertido.sampleRate };
}

/**
 * @param {{
 *   servico: ReturnType<typeof import('../studio/publicacao.js').criarServicoPublicacoes>,
 *   abrirSaida: () => { contexto: any, entrada: any },
 *   registrarNaMesa?: Parameters<typeof criarRuntimeAdaptativo>[0]['registrarNaMesa'],
 *   remotoAtivo?: () => boolean,
 *   decodificar?: (blob: Blob, taxa: number, signal?: AbortSignal) => Promise<{ canais: Float32Array[], sampleRate: number }>,
 *   agendarRepeticao?: import('./sessao.js').AgendarRepeticao,
 *   esperar?: (ms: number) => Promise<void>,
 * }} opcoes
 */
export function criarAdaptadorCenas({ servico, abrirSaida, registrarNaMesa, remotoAtivo: remoto = () => false, decodificar = decodificarCanal, agendarRepeticao, esperar }) {
    const preparador = criarPreparador({
        decodificar: async (hash, taxa, signal) => {
            const blob = await servico.obterArquivoAdaptativo(hash);
            if (!blob) throw new Error('O áudio desta camada não está neste navegador.');
            return decodificar(blob, taxa, signal);
        },
    });
    const runtime = criarRuntimeAdaptativo({ abrirSaida, preparador, registrarNaMesa, agendarRepeticao, esperar });

    /** Pacote preparado (o único que a sessão guarda), em preparo, e falhas por versão. */
    /** @type {ChavePacote | null} */
    let preparado = null;
    /** @type {{ chave: ChavePacote, promessa: Promise<void> } | null} */
    let emPreparo = null;
    /** @type {Map<string, string>} */
    const falhas = new Map();
    /** @type {Set<() => void>} */
    const aoMudarPreparo = new Set();

    /** @param {any} cena @returns {ChavePacote} */
    const chaveDe = (cena) => ({ publicacaoId: cena.adaptativa.publicacaoId, versao: cena.adaptativa.versao });
    /** @param {ChavePacote | null | undefined} a @param {ChavePacote} b */
    const mesma = (a, b) => Boolean(a && a.publicacaoId === b.publicacaoId && a.versao === b.versao);
    /** @param {ChavePacote} c */
    const texto = (c) => `${c.publicacaoId}@${c.versao}`;
    const avisar = () => { for (const fn of [...aoMudarPreparo]) { try { fn(); } catch { /* idem */ } } };

    /**
     * Estado do pacote de uma cena: já tocando ou preparado conta como pronto.
     * @param {any} cena
     * @returns {{ pacote: import('./cena.mjs').EstadoDoPacote, motivo: string | null }}
     */
    function classificar(cena) {
        const c = chaveDe(cena);
        const tocando = runtime.referencia();
        if ((tocando && mesma(tocando, c)) || mesma(preparado, c)) return { pacote: 'pronto', motivo: null };
        if (emPreparo && mesma(emPreparo.chave, c)) return { pacote: 'preparando', motivo: null };
        const falha = falhas.get(texto(c));
        if (falha) return { pacote: 'falhou', motivo: falha };
        return { pacote: 'nao-carregado', motivo: null };
    }

    /**
     * Confere o pacote publicado e decodifica os canais, sem tocar. Preparar outra cena substitui esta (a sessão
     * guarda um pacote pronto por vez); a conclusão de um preparo substituído não vale.
     * @param {any} cena
     * @returns {Promise<void>}
     */
    function preparar(cena) {
        const c = chaveDe(cena);
        if (emPreparo && mesma(emPreparo.chave, c)) return emPreparo.promessa;
        if (classificar(cena).pacote === 'pronto') return Promise.resolve();
        falhas.delete(texto(c));
        const meu = { chave: c, promessa: /** @type {Promise<void>} */ (Promise.resolve()) };
        meu.promessa = (async () => {
            const motivo = await prepararPacote(c);
            if (emPreparo !== meu) return;
            emPreparo = null;
            if (motivo === null) preparado = c;
            else if (motivo !== 'CANCELADO') falhas.set(texto(c), motivo);
            avisar();
        })();
        emPreparo = meu;
        avisar();
        return meu.promessa;
    }

    /** @param {ChavePacote} c @returns {Promise<string | null>} Motivo da falha, `CANCELADO` ou `null`. */
    async function prepararPacote(c) {
        try {
            const versao = (await servico.listarVersoes({ publicacaoId: c.publicacaoId })).find((v) => v.versao === c.versao);
            if (!versao?.adaptativa) return 'A publicação desta composição não está neste navegador.';
            const conferido = await verificarPacote({ manifesto: versao.adaptativa, obterArquivo: (a) => servico.obterArquivoAdaptativo(a.hash) });
            if (!conferido.ok) return conferido.problemas[0]?.mensagem ?? 'O pacote da composição está incompleto.';
            const r = await runtime.preparar({ ...pedidoDeSessao(conferido.manifesto), escolha: 'completo' });
            if (!r.ok) return r.codigo === 'CANCELADO' ? 'CANCELADO' : (r.mensagem ?? 'A composição não pôde ser preparada.');
            return null;
        } catch (e) {
            return e instanceof Error ? e.message : String(e);
        }
    }

    return {
        runtime,
        classificar,
        preparar,
        remotoAtivo: remoto,
        escolha: escolhaDaCena,
        /** @param {() => void} fn @returns {() => void} */
        aoMudarPreparo(fn) {
            aoMudarPreparo.add(fn);
            return () => { aoMudarPreparo.delete(fn); };
        },
        descartar() {
            emPreparo = null;
            preparado = null;
            aoMudarPreparo.clear();
            runtime.descartar();
        },
    };
}
