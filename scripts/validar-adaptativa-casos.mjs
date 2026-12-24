// Casos medidos no navegador real (ver `validar-adaptativa.mjs`). Não roda no Node.

import { acrescentarTransicao, criarLinha, ganhoEfetivo } from '../adaptativa/curvas.mjs';
import { criarRelogio } from '../adaptativa/tempo.mjs';
import { criarTransporteAdaptativo } from '../adaptativa/transporte.js';

/** Roda no navegador. Cada caso devolve `{ nome, ok, medida }`. */
export async function executarCasos({ repeticoes = 1 } = {}) {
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
        const r = t.iniciar({ linha: criarLinha({ c0: 1, c1: 1, c2: 1 }) });
        if (!r.ok) throw new Error(r.mensagem);
        const esperado = (k) => t.instanteDoQuadro(IMPULSO + k * L) * taxaCtx;
        const alvos = Array.from({ length: ciclos }, (_, k) => esperado(k));
        const pcm = (await ctx.startRendering()).getChannelData(0);
        let maiorDesvio = 0; let menorPico = Infinity; let fora = 0;
        /** @type {string[]} */
        const exemplos = [];
        const perto = new Uint8Array(pcm.length);
        for (const a of alvos) {
            let melhor = 0; let onde = -1;
            for (let i = Math.floor(a) - 8; i <= a + 8; i += 1) { perto[i] = 1; if (Math.abs(pcm[i]) > melhor) { melhor = Math.abs(pcm[i]); onde = i; } }
            maiorDesvio = Math.max(maiorDesvio, onde < 0 ? Infinity : Math.abs(onde - a));
            menorPico = Math.min(menorPico, melhor);
        }
        for (let i = 0; i < pcm.length; i += 1) if (!perto[i] && Math.abs(pcm[i]) > 1e-3) { fora += 1; if (exemplos.length < 6) exemplos.push(`${i}:${pcm[i].toFixed(3)}`); }
        const mesmaTaxa = taxaCtx === TAXA;
        return {
            ok: maiorDesvio <= 1 && fora === 0 && (!mesmaTaxa || Math.abs(menorPico - 0.875) < 1e-3),
            medida: `${ciclos} ciclos, contexto ${taxaCtx} Hz: desvio máximo ${maiorDesvio.toFixed(4)} quadro(s), pico mínimo da soma ${menorPico.toFixed(4)}, ${fora} amostra(s) fora do lugar${exemplos.length ? ` (${exemplos.join(', ')})` : ''}`,
        };
    }
    /**
     * Tom contínuo por camada: um fade que cruza a volta do loop é interrompido no meio por outro. `aoVivo` troca a linha
     * com o render em andamento. Compara cada amostra com a função pura e mede o maior degrau.
     */
    async function fadeInterrompido(curva, aoVivo) {
        const TAXA = 48000; const L = 24000;
        const ctx = new OfflineAudioContext(1, TAXA * 2, TAXA);
        if (aoVivo && typeof ctx.suspend !== 'function') return { ok: true, medida: 'pulado: o motor não tem OfflineAudioContext.suspend' };
        ctx.addEventListener = () => {}; // a suspensão aqui é do ensaio, não do dispositivo
        // Valor constante expõe qualquer degrau; o loop inteiro é contínuo (nota sustentada).
        const canais = ['a', 'b'].map((layerId) => ({ layerId, pcm: { canais: [new Float32Array(L).fill(0.5)], sampleRate: TAXA, frames: L } }));
        const t = criarTransporteAdaptativo({ contexto: ctx, destino: ctx.destination, relogio: criarRelogio({ grid: null, loop: { startFrame: 0, endFrame: L } }, TAXA), canais });
        const um = acrescentarTransicao(criarLinha({ a: 1 }), { deFrame: 20000, duracaoFrames: 12000, curva, para: { b: 0.8 } });
        const dois = acrescentarTransicao(um, { deFrame: 27000, duracaoFrames: 9600, curva, para: { a: 0.6, b: 0.1 } });
        t.iniciar({ linha: um });
        const q0 = Math.round(t.instanteDoQuadro(0) * TAXA);
        let troca = { ok: true };
        const trocar = () => { troca = t.aplicarLinha(dois, 27000); };
        if (aoVivo) void ctx.suspend(0.55).then(() => { trocar(); return ctx.resume(); }); // meio do primeiro fade
        else trocar();
        const pcm = (await ctx.startRendering()).getChannelData(0);
        let erro = 0; let degrau = 0;
        for (let q = 1; q < pcm.length - q0; q += 1) {
            const esperado = 0.5 * (ganhoEfetivo(dois, 'a', q) + ganhoEfetivo(dois, 'b', q));
            erro = Math.max(erro, Math.abs(pcm[q0 + q] - esperado));
            degrau = Math.max(degrau, Math.abs(pcm[q0 + q] - pcm[q0 + q - 1]));
        }
        return { ok: troca.ok && erro < 1e-3 && degrau < 1e-3, medida: `erro máximo contra a função pura ${erro.toExponential(2)}, maior degrau entre amostras ${degrau.toExponential(2)}` };
    }
    await caso('fade linear interrompido na volta do loop', () => fadeInterrompido('linear', false));
    await caso('fade de potência constante interrompido', () => fadeInterrompido('potencia-constante', false));
    await caso('troca com o render em andamento, linear', () => fadeInterrompido('linear', true));
    await caso('troca com o render em andamento, potência constante', () => fadeInterrompido('potencia-constante', true));
    for (let i = 0; i < repeticoes; i += 1) await caso('impulsos em fase, 48 kHz', () => impulsos(48000, 100));
    await caso('impulsos em fase, projeto 48 kHz em contexto 44,1 kHz', () => impulsos(44100, 100));
    return resultados;
}
