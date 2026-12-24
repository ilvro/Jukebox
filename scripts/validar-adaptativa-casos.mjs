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
        const pcm = (await ctx.startRendering()).getChannelData(0);
        // Agrupa o que soou: em fase, cada ciclo é um único impulso com a soma das camadas.
        /** @type {Array<{ onde: number, pico: number, fim: number }>} */
        const grupos = [];
        for (let i = 0; i < pcm.length; i += 1) {
            const v = Math.abs(pcm[i]);
            if (v < 1e-3) continue;
            const g = grupos.at(-1);
            if (!g || i - g.fim > 8) grupos.push({ onde: i, pico: v, fim: i });
            else { g.fim = i; if (v > g.pico) { g.pico = v; g.onde = i; } }
        }
        const menorPico = Math.min(...grupos.map((g) => g.pico));
        const largura = Math.max(...grupos.map((g) => g.fim - g.onde));
        const desvio = Math.max(...grupos.map((g, k) => Math.abs(g.onde - esperado(k))));
        const mesmaTaxa = taxaCtx === TAXA;
        // O WebKitGTK às vezes perde blocos de 128 quadros e atrasa a música inteira (mais no render offline, que corre
        // muito acima do tempo real); as camadas entre si não podem se separar.
        const emFase = grupos.length === ciclos && (mesmaTaxa ? largura === 0 && Math.abs(menorPico - 0.875) < 1e-3 : menorPico > 0.4);
        return {
            ok: emFase && desvio <= 4096,
            medida: `${grupos.length}/${ciclos} ciclos, contexto ${taxaCtx} Hz: camadas ${emFase ? 'em fase' : 'SEPARADAS'} (pico mínimo da soma ${menorPico.toFixed(4)}), desvio do relógio até ${desvio.toFixed(2)} quadro(s)`,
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
