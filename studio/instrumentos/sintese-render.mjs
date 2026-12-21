// @ts-check
// Renderizador offline puro e determinístico (IN13b): executa o plano de `compilarPlanoSintese` sobre amostras
// PCM e devolve canais Float32Array com `plano.lengthFrames` quadros. Idêntico em Node e no navegador; sem Web Audio.
//
// Convenções de execução (a escuta agenda a MESMA coisa em `sintese.js`):
// - Posição na amostra avança `playbackRate × (sampleRate da amostra / sampleRate do plano)` por quadro de saída;
//   o valor vem de `rateSegments` (degraus). Interpolação linear entre quadros da amostra.
// - Com `loop`, a posição volta de `loop.endFrame` para `loop.startFrame` (também durante o release); sem loop,
//   depois do último quadro da amostra o sinal é 0 e a voz já terminou no plano.
// - Envelope linear por partes (`pontosEnvelope`): ataque a partir de 0, decaimento até o sustain, release linear
//   a partir do nível atingido em `releaseFrame`. Ganho da voz (zona × velocidade/127) multiplica tudo.
// - O quadro `soundStartFrame` lê a posição 0: com ataque 0 o primeiro quadro da amostra cai exatamente ali.
// - Canais de saída = maior número de canais entre as amostras usadas; amostra com menos canais repete o último.
// - Soma de vozes sem limitador; `pico` informa o máximo absoluto.

import { sha256Hex } from './derivados.mjs';

export const TAMANHO_BLOCO_RENDER_PADRAO = 16384;
export const CODIGOS_RENDER = Object.freeze({
    AMOSTRA_AUSENTE: 'AMOSTRA_AUSENTE',
    ZONA_AUSENTE: 'ZONA_AUSENTE',
    CANCELADO: 'CANCELADO',
});

/**
 * @typedef {import('./sintese-plano.mjs').PlanoSintese} PlanoSintese
 * @typedef {import('./sintese-plano.mjs').Voz} Voz
 * @typedef {import('./instrumentos.mjs').DescritorInstrumento} DescritorInstrumento
 * @typedef {import('./timbres-referencia.mjs').AmostraPcm} AmostraPcm
 */

/**
 * Pontos do envelope de uma voz, em quadros absolutos de saída e nível 0-1 (sem o ganho da voz): ataque,
 * decaimento truncados no release, nível do release e fim. Linear entre pontos; dois pontos no mesmo quadro
 * formam um degrau (o último vale a partir dali).
 * @param {PlanoSintese['envelope']} env
 * @param {Pick<Voz, 'soundStartFrame' | 'releaseFrame' | 'endFrame'>} voz
 * @returns {Array<{ frame: number, valor: number }>}
 */
export function pontosEnvelope(env, voz) {
    const s = voz.soundStartFrame;
    const { attackFrames: A, decayFrames: D, sustainLevel: S, releaseFrames: R } = env;
    /** @type {Array<{ frame: number, valor: number }>} */
    const base = [{ frame: s, valor: A > 0 ? 0 : D > 0 ? 1 : S }];
    if (A > 0) base.push({ frame: s + A, valor: D > 0 ? 1 : S });
    if (D > 0) base.push({ frame: s + A + D, valor: S });
    const nivel = (/** @type {number} */ f) => {
        let n = base[0].valor;
        for (let i = 0; i < base.length; i++) {
            const p = base[i];
            if (f < p.frame) break;
            const q = base[i + 1];
            n = !q || f >= q.frame ? p.valor : p.valor + ((q.valor - p.valor) * (f - p.frame)) / (q.frame - p.frame);
        }
        return n;
    };
    const pontos = base.filter((p) => p.frame < voz.releaseFrame);
    const lr = nivel(voz.releaseFrame);
    pontos.push({ frame: voz.releaseFrame, valor: lr });
    const fimNivel = R > 0 ? lr * Math.max(0, 1 - (voz.endFrame - voz.releaseFrame) / R) : 0;
    if (voz.endFrame > voz.releaseFrame) pontos.push({ frame: voz.endFrame, valor: fimNivel });
    return pontos;
}

/**
 * Quantiza em int16 e devolve o SHA-256 do PCM de todos os canais (canal a canal): identidade do render.
 * @param {Float32Array[]} canais
 */
export function hashPcmRenderizado(canais) {
    let tamanho = 0;
    for (const c of canais) tamanho += c.length * 2;
    const bytes = new Uint8Array(tamanho);
    const vista = new DataView(bytes.buffer);
    let o = 0;
    for (const c of canais) {
        for (let i = 0; i < c.length; i++, o += 2) vista.setInt16(o, Math.max(-32768, Math.min(32767, Math.round(c[i] * 32767))), true);
    }
    return sha256Hex(bytes);
}

/**
 * @typedef {Object} OpcoesRender
 * @property {AbortSignal} [signal] Verificado a cada bloco de quadros.
 * @property {number} [tamanhoBloco] Quadros de saída por bloco (cancelamento e progresso).
 * @property {(fracao: number) => void} [aoProgresso]
 */

/**
 * @typedef {{ ok: true, canais: Float32Array[], sampleRate: number, lengthFrames: number, pico: number, planHash: string, hashPcm: string }
 *   | { ok: false, codigo: string, mensagem: string, hashes?: string[] }} ResultadoRender
 */

/**
 * Passos do render: um `yield` por bloco; o retorno é o resultado. Permite rodar por blocos cedendo o controle
 * à UI (`renderizarPlanoAssincrono`) ou de uma vez (`renderizarPlano`).
 * @param {PlanoSintese} plano
 * @param {DescritorInstrumento} descritor
 * @param {ReadonlyMap<string, AmostraPcm>} amostras Por `sampleHash`.
 * @param {OpcoesRender} [opcoes]
 * @returns {Generator<number, ResultadoRender, void>}
 */
export function* passosRender(plano, descritor, amostras, opcoes = {}) {
    const bloco = Math.max(1, Math.floor(opcoes.tamanhoBloco ?? TAMANHO_BLOCO_RENDER_PADRAO));
    const zonas = new Map(descritor.zones.map((z) => [z.id, z]));
    const faltando = [...new Set(plano.voices.map((v) => v.sampleHash).filter((h) => !amostras.has(h)))].sort();
    if (faltando.length) return { ok: false, codigo: CODIGOS_RENDER.AMOSTRA_AUSENTE, mensagem: `Faltam ${faltando.length} amostras do banco: ${faltando.join(', ')}.`, hashes: faltando };
    for (const v of plano.voices) {
        if (!zonas.has(v.zoneId)) return { ok: false, codigo: CODIGOS_RENDER.ZONA_AUSENTE, mensagem: `A zona "${v.zoneId}" do plano não existe no descritor.` };
    }
    let nCanais = 1;
    for (const v of plano.voices) nCanais = Math.max(nCanais, /** @type {AmostraPcm} */ (amostras.get(v.sampleHash)).canais.length);
    const saida = Array.from({ length: nCanais }, () => new Float32Array(plano.lengthFrames));
    const cancelado = () => opcoes.signal?.aborted === true;
    const resultadoCancelado = /** @type {ResultadoRender} */ ({ ok: false, codigo: CODIGOS_RENDER.CANCELADO, mensagem: 'Render cancelado.' });

    let feitos = 0;
    const totalQuadros = plano.voices.reduce((s, v) => s + (v.endFrame - v.soundStartFrame), 0) || 1;
    for (const voz of plano.voices) {
        const amostra = /** @type {AmostraPcm} */ (amostras.get(voz.sampleHash));
        const zona = /** @type {import('./instrumentos.mjs').ZonaAmostra} */ (zonas.get(voz.zoneId));
        const loop = zona.loop;
        const passo = amostra.sampleRate / plano.sampleRate;
        const pontos = pontosEnvelope(plano.envelope, voz);
        const segs = voz.rateSegments;
        let seg = 0;
        let ponto = 0;
        let pos = 0;
        for (let inicio = voz.soundStartFrame; inicio < voz.endFrame; inicio += bloco) {
            if (cancelado()) return resultadoCancelado;
            const fim = Math.min(voz.endFrame, inicio + bloco);
            for (let f = inicio; f < fim; f++) {
                while (seg + 1 < segs.length && f >= segs[seg + 1].frame) seg++;
                while (ponto + 1 < pontos.length && f >= pontos[ponto + 1].frame) ponto++;
                const p0 = pontos[ponto];
                const p1 = pontos[ponto + 1];
                const nivel = p1 && p1.frame > p0.frame ? p0.valor + ((p1.valor - p0.valor) * (f - p0.frame)) / (p1.frame - p0.frame) : p1 && f >= p1.frame ? p1.valor : p0.valor;
                if (loop && pos >= loop.endFrame) pos = loop.startFrame + ((pos - loop.startFrame) % (loop.endFrame - loop.startFrame));
                const i0 = Math.floor(pos);
                const frac = pos - i0;
                const ganho = voz.gain * nivel;
                if (ganho !== 0 && i0 < amostra.frames) {
                    const i1 = loop && i0 + 1 >= loop.endFrame ? loop.startFrame : i0 + 1;
                    for (let c = 0; c < nCanais; c++) {
                        const src = amostra.canais[Math.min(c, amostra.canais.length - 1)];
                        const a = src[i0];
                        const b = i1 < amostra.frames ? src[i1] : 0;
                        saida[c][f] += ganho * (a + (b - a) * frac);
                    }
                }
                pos += segs[seg].playbackRate * passo;
            }
            feitos += fim - inicio;
            opcoes.aoProgresso?.(Math.min(1, feitos / totalQuadros));
            yield feitos / totalQuadros;
        }
    }
    let pico = 0;
    for (const c of saida) for (let i = 0; i < c.length; i++) pico = Math.max(pico, Math.abs(c[i]));
    return { ok: true, canais: saida, sampleRate: plano.sampleRate, lengthFrames: plano.lengthFrames, pico, planHash: plano.planHash, hashPcm: hashPcmRenderizado(saida) };
}

/**
 * Render síncrono completo (verifica `signal` a cada bloco).
 * @param {PlanoSintese} plano @param {DescritorInstrumento} descritor @param {ReadonlyMap<string, AmostraPcm>} amostras @param {OpcoesRender} [opcoes]
 * @returns {ResultadoRender}
 */
export function renderizarPlano(plano, descritor, amostras, opcoes) {
    const g = passosRender(plano, descritor, amostras, opcoes);
    for (;;) {
        const r = g.next();
        if (r.done) return r.value;
    }
}

/**
 * Render por blocos cedendo o controle entre eles (`ceder`, por padrão um macrotask) para não travar a UI.
 * @param {PlanoSintese} plano @param {DescritorInstrumento} descritor @param {ReadonlyMap<string, AmostraPcm>} amostras
 * @param {OpcoesRender & { ceder?: () => Promise<void> }} [opcoes]
 * @returns {Promise<ResultadoRender>}
 */
export async function renderizarPlanoAssincrono(plano, descritor, amostras, opcoes = {}) {
    const ceder = opcoes.ceder ?? (() => new Promise((r) => setTimeout(r, 0)));
    const g = passosRender(plano, descritor, amostras, opcoes);
    for (;;) {
        const r = g.next();
        if (r.done) return r.value;
        await ceder();
    }
}
