// Casos medidos no navegador real (ver `validar-adaptativa.mjs`). Não roda no Node.

import { criarRelogio } from '../adaptativa/tempo.mjs';
import { criarTransporteAdaptativo } from '../adaptativa/transporte.js';

/** Roda no navegador. Cada caso devolve `{ nome, ok, medida }`. */
export async function executarCasos() {
    const resultados = [];
    const caso = async (nome, fn) => {
        try { resultados.push({ nome, ...(await fn()) }); } catch (e) { resultados.push({ nome, ok: false, medida: String(e?.stack ?? e) }); }
    };

    /** Impulso em cada camada no mesmo quadro do material: em fase, as amplitudes somam num quadro só. */
    async function impulsos(taxaCtx, ciclos) {
        const TAXA = 48000; const L = 24000; const INTRO = 4800; const IMPULSO = INTRO + 1000;
        const amp = [0.5, 0.25, 0.125];
        const ctx = new OfflineAudioContext(1, Math.ceil(((INTRO + L * ciclos) / TAXA + 0.11) * taxaCtx), taxaCtx);
        const canais = amp.map((v, i) => {
            // A terceira camada tem deslocamento próprio: prova que a fase vem do material, não do arquivo.
            const offsetFrames = i === 2 ? 480 : 0;
            const dados = new Float32Array(INTRO + L - offsetFrames);
            dados[IMPULSO - offsetFrames] = v;
            return { layerId: `c${i}`, offsetFrames, pcm: { canais: [dados], sampleRate: TAXA, frames: dados.length } };
        });
        const t = criarTransporteAdaptativo({ contexto: ctx, destino: ctx.destination, relogio: criarRelogio({ grid: null, loop: { startFrame: INTRO, endFrame: INTRO + L } }, TAXA), canais });
        const r = t.iniciar({ ganhos: { c0: 1, c1: 1, c2: 1 } });
        if (!r.ok) throw new Error(r.mensagem);
        const esperado = (k) => t.instanteDoQuadro(IMPULSO + k * L) * taxaCtx;
        const alvos = Array.from({ length: ciclos }, (_, k) => esperado(k));
        const pcm = (await ctx.startRendering()).getChannelData(0);
        let maiorDesvio = 0; let menorPico = Infinity; let fora = 0;
        const perto = new Uint8Array(pcm.length);
        for (const a of alvos) {
            let melhor = 0; let onde = -1;
            for (let i = Math.floor(a) - 8; i <= a + 8; i += 1) { perto[i] = 1; if (Math.abs(pcm[i]) > melhor) { melhor = Math.abs(pcm[i]); onde = i; } }
            maiorDesvio = Math.max(maiorDesvio, onde < 0 ? Infinity : Math.abs(onde - a));
            menorPico = Math.min(menorPico, melhor);
        }
        for (let i = 0; i < pcm.length; i += 1) if (!perto[i] && Math.abs(pcm[i]) > 1e-3) fora += 1;
        const mesmaTaxa = taxaCtx === TAXA;
        return {
            ok: maiorDesvio <= 1 && fora === 0 && (!mesmaTaxa || Math.abs(menorPico - 0.875) < 1e-3),
            medida: `${ciclos} ciclos, contexto ${taxaCtx} Hz: desvio máximo ${maiorDesvio.toFixed(4)} quadro(s), pico mínimo da soma ${menorPico.toFixed(4)}, ${fora} amostra(s) fora do lugar`,
        };
    }
    await caso('impulsos em fase, 48 kHz', () => impulsos(48000, 100));
    await caso('impulsos em fase, projeto 48 kHz em contexto 44,1 kHz', () => impulsos(44100, 100));
    return resultados;
}
