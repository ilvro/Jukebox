// @ts-check
// Adaptador de síntese (IN13b): ponte entre o plano puro (`sintese-plano.mjs`), o renderizador puro
// (`sintese-render.mjs`), o banco local (`bancos.js`) e a escuta PRIVADA do Studio (`studio/escuta.js`).
// Nunca usa o contexto do player nem `mixing/motor.js`. O render e a escuta executam o MESMO plano: a escuta só
// agenda `AudioBufferSourceNode` + ganho com os `rateSegments` e `pontosEnvelope` que o render também usa.
// Sem hardware MIDI. Dublês de Web Audio não provam escuta nem sincronismo: homologar em navegador e WebKitGTK.

import { chaveDePartitura, chaveDeReceita } from './derivados.mjs';
import { compilarPlanoSintese, camposDeReceita } from './sintese-plano.mjs';
import { CODIGOS_RENDER, pontosEnvelope, renderizarPlanoAssincrono } from './sintese-render.mjs';

export const CODIGOS_SINTETIZADOR = Object.freeze({
    PLANO_RECUSADO: 'PLANO_RECUSADO',
    ESCUTA_INDISPONIVEL: 'ESCUTA_INDISPONIVEL',
    CANCELADO: CODIGOS_RENDER.CANCELADO,
});
export const LIMITE_CACHE_RENDER_BYTES_PADRAO = 64 * 1024 * 1024;
/** Antecedência (s) entre pedir a escuta e o primeiro quadro tocar. */
export const ANTECEDENCIA_ESCUTA_SEGUNDOS = 0.05;

/**
 * @typedef {import('./documento.mjs').Partitura} Partitura
 * @typedef {import('./sintese-plano.mjs').PlanoSintese} PlanoSintese
 * @typedef {import('./sintese-plano.mjs').OpcoesSintese} OpcoesSintese
 * @typedef {import('./sintese-plano.mjs').ProblemaSintese} ProblemaSintese
 */

/**
 * @typedef {{ ok: false, codigo: string, mensagem: string, erros?: ProblemaSintese[], hashes?: string[], avisos?: ProblemaSintese[] }} FalhaSintese
 */

/**
 * @param {{ limiteBytes?: number }} [opcoes]
 */
export function criarCacheRender(opcoes = {}) {
    const limite = opcoes.limiteBytes ?? LIMITE_CACHE_RENDER_BYTES_PADRAO;
    /** @type {Map<string, { valor: any, bytes: number }>} */
    const mapa = new Map();
    let bytes = 0;
    return {
        obter(/** @type {string} */ chave) {
            const e = mapa.get(chave);
            if (!e) return undefined;
            mapa.delete(chave);
            mapa.set(chave, e); // mais recente por último
            return e.valor;
        },
        /** @returns {boolean} Se coube no limite (entrada maior que o limite nunca entra). */
        guardar(/** @type {string} */ chave, /** @type {any} */ valor, /** @type {number} */ tamanho) {
            const antiga = mapa.get(chave);
            if (antiga) { bytes -= antiga.bytes; mapa.delete(chave); }
            if (tamanho > limite) return false;
            for (const [k, e] of mapa) {
                if (bytes + tamanho <= limite) break;
                mapa.delete(k);
                bytes -= e.bytes;
            }
            mapa.set(chave, { valor, bytes: tamanho });
            bytes += tamanho;
            return true;
        },
        limpar() { mapa.clear(); bytes = 0; },
        estatisticas: () => ({ entradas: mapa.size, bytes, limite }),
    };
}

/**
 * @param {{
 *   banco: ReturnType<typeof import('./bancos.js').criarBancoLocal>,
 *   escuta?: ReturnType<typeof import('../escuta.js').criarEscutaPrivada> | null,
 *   limiteCacheBytes?: number,
 *   ceder?: () => Promise<void>,
 * }} deps
 */
export function criarSintetizador(deps) {
    const { banco, escuta = null } = deps;
    const cache = criarCacheRender({ limiteBytes: deps.limiteCacheBytes });

    /** @type {Set<{ fonte: any, ganho: any }>} */
    const vozesAtivas = new Set();
    /** @type {Set<() => void>} */
    const desregistros = new Set();
    /** @type {Map<string, any>} */
    const buffers = new Map();

    /**
     * Resolve banco e compila o plano; falhas são explícitas (banco ausente lista hashes).
     * @param {Partitura} partitura @param {string} bankHash @param {OpcoesSintese} [opcoes]
     * @returns {{ ok: true, plano: PlanoSintese, avisos: ProblemaSintese[], descritor: import('./instrumentos.mjs').DescritorInstrumento, amostras: ReadonlyMap<string, import('./timbres-referencia.mjs').AmostraPcm> } | FalhaSintese}
     */
    function planejar(partitura, bankHash, opcoes) {
        const b = banco.resolver(bankHash);
        if (!b.ok) return { ok: false, codigo: b.codigo, mensagem: b.mensagem, hashes: b.hashes };
        const r = compilarPlanoSintese(partitura, b.descritor, opcoes);
        if (!r.ok) return { ok: false, codigo: CODIGOS_SINTETIZADOR.PLANO_RECUSADO, mensagem: r.erros.map((e) => e.mensagem).join(' '), erros: r.erros, avisos: r.avisos };
        return { ok: true, plano: r.plano, avisos: r.avisos, descritor: b.descritor, amostras: b.amostras };
    }

    /**
     * Render offline com cache por receita + plano. Cancelamento por `signal` não deixa nada no cache.
     * @param {{ partitura: Partitura, bankHash: string, parametros?: Record<string, unknown>, opcoes?: OpcoesSintese, signal?: AbortSignal, aoProgresso?: (f: number) => void, tamanhoBloco?: number }} p
     */
    async function renderizar(p) {
        const pl = planejar(p.partitura, p.bankHash, p.opcoes);
        if (!pl.ok) return pl;
        const campos = camposDeReceita(pl.plano);
        const chave = `${chaveDeReceita({ id: 'render', scoreId: p.partitura.id, scoreRevision: p.partitura.revision, ...campos, parameters: p.parametros ?? {}, outputHashes: [] }, chaveDePartitura(p.partitura, null))}|${pl.plano.planHash}`;
        const guardado = cache.obter(chave);
        if (guardado) return { ...guardado, chave, doCache: true, avisos: pl.avisos };
        const r = await renderizarPlanoAssincrono(pl.plano, pl.descritor, pl.amostras, { signal: p.signal, aoProgresso: p.aoProgresso, tamanhoBloco: p.tamanhoBloco, ceder: deps.ceder });
        if (!r.ok) return r;
        const resultado = { ...r, plano: pl.plano };
        cache.guardar(chave, resultado, r.canais.reduce((s, c) => s + c.byteLength, 0));
        return { ...resultado, chave, doCache: false, avisos: pl.avisos };
    }

    /** Para TODAS as vozes (stop + disconnect), libera buffers e cancela registros na escuta. Idempotente. */
    function pararTudo() {
        for (const v of [...vozesAtivas]) {
            try { v.fonte.onended = null; } catch { /* nó já descartado */ }
            try { v.fonte.stop(); } catch { /* ainda não iniciada ou já parada */ }
            try { v.fonte.disconnect(); } catch { /* ignora */ }
            try { v.ganho.disconnect(); } catch { /* ignora */ }
        }
        vozesAtivas.clear();
        buffers.clear();
        for (const d of [...desregistros]) d();
        desregistros.clear();
    }

    /**
     * Escuta privada: agenda as vozes do plano cujo `soundStartFrame` cai em `[inicioFrame, fimFrame)`.
     * @param {{ partitura: Partitura, bankHash: string, inicioFrame?: number, fimFrame?: number, opcoes?: OpcoesSintese, signal?: AbortSignal, paramsEscuta?: Record<string, unknown> }} p
     * @returns {Promise<{ ok: true, vozes: number, duracaoSegundos: number, plano: PlanoSintese, avisos: ProblemaSintese[] } | FalhaSintese>}
     */
    async function ouvir(p) {
        const pl = planejar(p.partitura, p.bankHash, p.opcoes);
        if (!pl.ok) return pl;
        if (!escuta) return { ok: false, codigo: CODIGOS_SINTETIZADOR.ESCUTA_INDISPONIVEL, mensagem: 'Não há escuta privada configurada.' };
        let ctx = /** @type {any} */ (escuta.obterContexto());
        if (!ctx) {
            const ini = await escuta.iniciar(/** @type {any} */ (p.paramsEscuta ?? {}));
            if (!ini.ok) return { ok: false, codigo: CODIGOS_SINTETIZADOR.ESCUTA_INDISPONIVEL, mensagem: ini.mensagem ?? `Escuta indisponível (${ini.motivo}).` };
            ctx = escuta.obterContexto();
        }
        const destino = escuta.obterDestino();
        if (!ctx || !destino) return { ok: false, codigo: CODIGOS_SINTETIZADOR.ESCUTA_INDISPONIVEL, mensagem: 'A escuta privada não tem contexto de áudio.' };
        if (p.signal?.aborted) return { ok: false, codigo: CODIGOS_SINTETIZADOR.CANCELADO, mensagem: 'Escuta cancelada.' };

        const { plano, descritor, amostras } = pl;
        const zonas = new Map(descritor.zones.map((z) => [z.id, z]));
        const sr = plano.sampleRate;
        const inicio = p.inicioFrame ?? 0;
        const fim = p.fimFrame ?? Infinity;
        const t0 = ctx.currentTime + ANTECEDENCIA_ESCUTA_SEGUNDOS;
        const tempo = (/** @type {number} */ frame) => t0 + (frame - inicio) / sr;

        desregistros.add(escuta.registrarDescartavel(pararTudo));
        const aoAbortar = () => pararTudo();
        p.signal?.addEventListener('abort', aoAbortar, { once: true });

        let agendadas = 0;
        let ultimoFim = inicio;
        for (const voz of plano.voices) {
            if (voz.soundStartFrame < inicio || voz.soundStartFrame >= fim) continue;
            const amostra = /** @type {import('./timbres-referencia.mjs').AmostraPcm} */ (amostras.get(voz.sampleHash));
            const zona = /** @type {import('./instrumentos.mjs').ZonaAmostra} */ (zonas.get(voz.zoneId));
            let buffer = buffers.get(voz.sampleHash);
            if (!buffer) {
                buffer = ctx.createBuffer(amostra.canais.length, amostra.frames, amostra.sampleRate);
                amostra.canais.forEach((c, i) => buffer.getChannelData(i).set(c));
                buffers.set(voz.sampleHash, buffer);
            }
            const fonte = ctx.createBufferSource();
            const ganho = ctx.createGain();
            fonte.buffer = buffer;
            if (zona.loop) {
                fonte.loop = true;
                fonte.loopStart = zona.loop.startFrame / amostra.sampleRate;
                fonte.loopEnd = zona.loop.endFrame / amostra.sampleRate;
            }
            const ts = tempo(voz.soundStartFrame);
            fonte.playbackRate.value = voz.rateSegments[0].playbackRate;
            for (const s of voz.rateSegments.slice(1)) fonte.playbackRate.setValueAtTime(s.playbackRate, tempo(s.frame));
            const pontos = pontosEnvelope(plano.envelope, voz);
            pontos.forEach((pt, i) => {
                const t = tempo(pt.frame);
                const v = pt.valor * voz.gain;
                if (i === 0 || pt.frame === pontos[i - 1].frame) ganho.gain.setValueAtTime(v, t);
                else ganho.gain.linearRampToValueAtTime(v, t);
            });
            fonte.connect(ganho);
            ganho.connect(destino);
            const registro = { fonte, ganho };
            vozesAtivas.add(registro);
            fonte.onended = () => {
                vozesAtivas.delete(registro);
                try { fonte.disconnect(); ganho.disconnect(); } catch { /* ignora */ }
            };
            fonte.start(ts);
            fonte.stop(tempo(voz.endFrame));
            agendadas++;
            ultimoFim = Math.max(ultimoFim, voz.endFrame);
        }
        return { ok: true, vozes: agendadas, duracaoSegundos: (ultimoFim - inicio) / sr, plano, avisos: pl.avisos };
    }

    /**
     * Escuta de uma nota isolada (mesmo caminho: partitura de uma nota, plano, agendamento).
     * @param {{ bankHash: string, pitch: number, velocity?: number, channel?: number, duracaoMs?: number, signal?: AbortSignal }} p
     */
    function ouvirNota(p) {
        const sampleRate = 48000;
        /** @type {Partitura} */
        const partitura = {
            id: 'nota-de-teste',
            revision: 1,
            sampleRate,
            notes: [{ id: 'nota', startFrame: 0, durationFrames: Math.max(1, Math.round(((p.duracaoMs ?? 600) * sampleRate) / 1000)), pitch: p.pitch, velocity: p.velocity ?? 96, channel: p.channel ?? 0, origin: 'manual' }],
            controls: [],
        };
        return ouvir({ partitura, bankHash: p.bankHash, signal: p.signal });
    }

    return {
        planejar,
        renderizar,
        ouvir,
        ouvirNota,
        pararTudo,
        quantidadeVozesAtivas: () => vozesAtivas.size,
        cache,
    };
}
