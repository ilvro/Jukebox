// @ts-check
// Ensaio: escuta privada mínima de UM estado da composição. Usa só o contexto/destino da escuta privada do Studio
// (nunca o contexto do player, `abrirSaidaDeSessao`, mix, prontidão ou pedidos à Mesa). Trocar de estado para e reinicia:
// transições sincronizadas dependem do motor (MA06–08); nada aqui emula sincronismo com timers.

import { criarGrafoComposicao } from '../../adaptativa/grafo.js';

export const MENSAGEM_LIMITACAO_ENSAIO = 'Troca de estado no ensaio reinicia a música; transições sincronizadas chegam com o motor (MA06–08).';
/** Antecedência entre `currentTime` e o início comum das camadas. */
const ANTECEDENCIA_SEGUNDOS = 0.1;

let contador = 0;

/**
 * @typedef {Object} OpcoesEnsaio
 * @property {{ iniciar: Function, obterContexto: () => any, obterDestino: () => any, registrarDescartavel: (fn: () => void, escopo?: string) => () => void }} escuta
 * @property {import('../grafo-audio.js').FontesPcm} fontesPcm
 * @property {() => void} [aoMudar]
 */

/** @param {OpcoesEnsaio} opcoes */
export function criarEnsaioAdaptativo(opcoes) {
    const { escuta, fontesPcm } = opcoes;
    const dono = `ensaio-adaptativo-${++contador}`;
    /** @type {{ stateId: string, nos: Array<{ layerId: string, fonte: any, base: number }>, grafo: any, remover: () => void } | null} */
    let ativo = null;
    /** @type {any[]} */
    let pinadas = [];
    let token = 0;
    let descartado = false;
    let mensagem = /** @type {string | null} */ (null);

    const notificar = () => { try { opcoes.aoMudar?.(); } catch { /* UI não quebra o áudio */ } };

    function liberar() {
        if (ativo) {
            for (const n of ativo.nos) {
                try { n.fonte.stop?.(); } catch { /* já parado */ }
                try { n.fonte.disconnect?.(); } catch { /* já desconectado */ }
            }
            ativo.grafo.descartar();
            ativo.remover();
            ativo = null;
        }
        for (const f of pinadas) fontesPcm.despinar(f, dono);
        pinadas = [];
    }

    /** @param {string} texto */
    const recusa = (texto) => { mensagem = texto; notificar(); return /** @type {const} */ ({ ok: false, mensagem: texto }); };

    /**
     * @param {any} projeto Documento do projeto (fontes, taxa).
     * @param {import('../../adaptativa/documento.mjs').DadosAdaptativa} dados
     * @param {string} stateId
     * @param {{ solo?: Iterable<string>, permitirSimultaneo?: boolean }} [params]
     * @returns {Promise<{ ok: true } | { ok: false, mensagem: string }>}
     */
    async function tocarEstado(projeto, dados, stateId, params = {}) {
        if (descartado) return { ok: false, mensagem: 'O ensaio foi descartado.' };
        const meu = ++token;
        liberar();
        mensagem = null;
        const estado = dados.states.find((s) => s.id === stateId);
        if (!estado) return recusa('O estado não existe.');
        if (!dados.loop) return recusa('Defina o loop da composição antes de ouvir.');
        const solo = new Set(params.solo ?? []);
        const taxa = projeto.sampleRate;

        /** @type {Array<{ camada: any, variante: any, base: number }>} */
        const planejadas = [];
        const novasPinadas = [];
        for (const camada of dados.layers) {
            const base = (estado.gains[camada.id] ?? 0) * camada.gain;
            const fonte = camada.sourceId === null ? null : projeto.sources.find((/** @type {any} */ f) => f.id === camada.sourceId);
            const audivel = base > 0;
            if (!fonte || fonte.availability !== 'disponivel') {
                if (audivel) { for (const f of novasPinadas) fontesPcm.despinar(f, dono); return recusa(`A camada "${camada.name}" é audível neste estado, mas não tem fonte disponível.`); }
                continue;
            }
            if (!fontesPcm.pinar(fonte, dono)) {
                if (audivel) { for (const f of novasPinadas) fontesPcm.despinar(f, dono); return recusa(`Não foi possível reservar o áudio da camada "${camada.name}".`); }
                continue;
            }
            novasPinadas.push(fonte);
            const variante = fontesPcm.obterPcm(fonte);
            if (!variante) {
                if (audivel) { for (const f of novasPinadas) fontesPcm.despinar(f, dono); return recusa(`O áudio da camada "${camada.name}" ainda não foi decodificado. Analise a camada primeiro.`); }
                fontesPcm.despinar(fonte, dono);
                novasPinadas.pop();
                continue;
            }
            const inicio = dados.loop.startFrame - (camada.offsetFrames ?? 0);
            if (inicio < 0) { for (const f of novasPinadas) fontesPcm.despinar(f, dono); return recusa(`A camada "${camada.name}" está deslocada além do início do loop.`); }
            planejadas.push({ camada, variante, base });
        }
        pinadas = novasPinadas;
        if (planejadas.length === 0) return recusa('Nenhuma camada com áudio para ouvir.');

        const res = await escuta.iniciar({ permitirSimultaneo: params.permitirSimultaneo });
        if (descartado || meu !== token) { if (meu === token) liberar(); return { ok: false, mensagem: 'A solicitação foi substituída ou cancelada.' }; }
        if (!res.ok) { liberar(); return recusa(res.mensagem ?? 'A escuta privada não pôde ser iniciada.'); }
        const ctx = res.contexto;
        const destino = res.destino;

        /** @type {Array<{ layerId: string, fonte: any, base: number }>} */
        const nos = [];
        let grafo = null;
        try {
            grafo = criarGrafoComposicao({ contexto: ctx, destino, layerIds: planejadas.map((p) => p.camada.id) });
            const t0 = ctx.currentTime + ANTECEDENCIA_SEGUNDOS;
            for (const { camada, variante, base } of planejadas) {
                const fonte = ctx.createBufferSource();
                fonte.buffer = grafo.criarBuffer({ canais: variante.canais, sampleRate: variante.sampleRate, frames: variante.convertedFrames });
                const deslocamento = camada.offsetFrames ?? 0;
                // Quadros viram segundos só aqui, na borda Web Audio.
                fonte.loop = true;
                fonte.loopStart = (dados.loop.startFrame - deslocamento) / taxa;
                fonte.loopEnd = (dados.loop.endFrame - deslocamento) / taxa;
                grafo.ganhoDaCamada(camada.id).value = solo.size > 0 && !solo.has(camada.id) ? 0 : base;
                fonte.connect(grafo.entradaDaCamada(camada.id));
                nos.push({ layerId: camada.id, fonte, base });
            }
            for (const n of nos) n.fonte.start(t0, n.fonte.loopStart);
        } catch (erro) {
            for (const n of nos) { try { n.fonte.stop?.(); } catch { /* não iniciou */ } }
            grafo?.descartar();
            liberar();
            return recusa(erro instanceof Error ? erro.message : 'Falha ao preparar o ensaio.');
        }
        const remover = escuta.registrarDescartavel(() => { if (ativo?.nos === nos) { liberar(); notificar(); } });
        ativo = { stateId, nos, grafo, remover };
        notificar();
        return { ok: true };
    }

    /** Ajusta o solo sem reiniciar: só os ganhos dos nós. @param {Iterable<string>} solo */
    function atualizarSolo(solo) {
        if (!ativo) return;
        const s = new Set(solo);
        for (const n of ativo.nos) ativo.grafo.ganhoDaCamada(n.layerId).value = s.size > 0 && !s.has(n.layerId) ? 0 : n.base;
    }

    function parar() {
        token++;
        liberar();
        notificar();
    }

    return {
        tocarEstado,
        atualizarSolo,
        parar,
        estado: () => ({ tocando: ativo !== null, stateId: ativo?.stateId ?? null, mensagem }),
        descartar() {
            if (descartado) return;
            descartado = true;
            token++;
            liberar();
        },
    };
}
