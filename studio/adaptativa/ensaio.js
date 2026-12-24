// @ts-check
// Ensaio: escuta privada da composição com o mesmo motor da sessão (`criarExecucaoAdaptativa`), mas outro dono. Usa só o
// contexto/destino da escuta privada do Studio (nunca o contexto do player, `abrirSaidaDeSessao`, mix, prontidão ou
// pedidos à Mesa). Editar a composição não muda o que já toca: o próximo "Ouvir" recomeça com a versão nova.

import { congelarComposicao } from '../../adaptativa/pedidos.mjs';
import { criarExecucaoAdaptativa } from '../../adaptativa/sessao.js';

let contador = 0;

/**
 * @typedef {Object} OpcoesEnsaio
 * @property {{ iniciar: Function, obterContexto: () => any, obterDestino: () => any, registrarDescartavel: (fn: () => void, escopo?: string) => () => void }} escuta
 * @property {import('../grafo-audio.js').FontesPcm} fontesPcm
 * @property {() => void} [aoMudar] Fase, estado ou pedido pendente mudou.
 * @property {() => void} [aoTique] Só o tempo passou (contagem).
 * @property {import('../../adaptativa/sessao.js').AgendarRepeticao} [agendarRepeticao]
 */

/** Tudo que muda o som ou as regras; nomes e ícones ficam de fora. @param {number} taxa @param {import('../../adaptativa/documento.mjs').DadosAdaptativa} d */
const assinatura = (taxa, d) => JSON.stringify([
    taxa, d.grid, d.loop, d.markers.map((m) => [m.id, m.frame]), d.transitions, d.exit,
    d.layers.map((c) => [c.id, c.sourceId, c.gain, c.offsetFrames ?? 0]), d.states.map((s) => [s.id, s.gains]),
]);

/** @param {OpcoesEnsaio} opcoes */
export function criarEnsaioAdaptativo(opcoes) {
    const { escuta, fontesPcm } = opcoes;
    const dono = `ensaio-adaptativo-${++contador}`;
    /** @type {{ execucao: ReturnType<typeof criarExecucaoAdaptativa>, assinatura: string, remover: () => void } | null} */
    let ativo = null;
    /** @type {any[]} */
    let pinadas = [];
    let token = 0;
    let descartado = false;
    let mensagem = /** @type {string | null} */ (null);

    const notificar = () => { try { opcoes.aoMudar?.(); } catch { /* UI não quebra o áudio */ } };

    function liberar() {
        const a = ativo;
        ativo = null;
        a?.remover();
        a?.execucao.descartar();
        for (const f of pinadas) fontesPcm.despinar(f, dono);
        pinadas = [];
    }

    /** @param {string} texto */
    const recusa = (texto) => { mensagem = texto; notificar(); return /** @type {const} */ ({ ok: false, mensagem: texto }); };

    /** @param {import('../../adaptativa/pedidos.mjs').ResultadoPedido} r */
    const responder = (r) => {
        if (r.ok) { mensagem = null; return /** @type {const} */ ({ ok: true }); }
        return recusa(r.codigo === 'SEM_REGRA' ? 'Nenhuma regra cobre esta passagem. Crie uma transição ou pare o ensaio para ouvir o estado do início.' : r.mensagem);
    };

    /**
     * Começa a ouvir no estado pedido ou, se a mesma composição já toca, pede a transição para ele.
     * @param {any} projeto Documento do projeto (fontes, taxa).
     * @param {import('../../adaptativa/documento.mjs').DadosAdaptativa} dados
     * @param {string} stateId
     * @param {{ solo?: Iterable<string>, permitirSimultaneo?: boolean }} [params]
     * @returns {Promise<{ ok: true } | { ok: false, mensagem: string }>}
     */
    async function tocarEstado(projeto, dados, stateId, params = {}) {
        if (descartado) return { ok: false, mensagem: 'O ensaio foi descartado.' };
        const taxa = projeto.sampleRate;
        const chave = assinatura(taxa, dados);
        const fase = ativo?.execucao.estado().fase;
        if (ativo && ativo.assinatura === chave && fase !== 'parado' && fase !== 'preparado') return responder(ativo.execucao.pedirEstado(stateId));

        const meu = ++token;
        liberar();
        mensagem = null;
        const estado = dados.states.find((s) => s.id === stateId);
        if (!estado) return recusa('O estado não existe.');
        if (!dados.loop) return recusa('Defina o loop da composição antes de ouvir.');
        const congelada = congelarComposicao({ ...dados, initialStateId: stateId }, taxa);
        if (!congelada.ok) return recusa(congelada.mensagem);

        /** @type {import('../../adaptativa/transporte.js').CanalTransporte[]} */
        const canais = [];
        /** @param {string} texto */
        const desistir = (texto) => { liberar(); return recusa(texto); };
        for (const camada of dados.layers) {
            // Uma camada sem áudio só impede o ensaio se soar neste estado; pedir depois um estado que a use é recusado.
            const audivel = (estado.gains[camada.id] ?? 0) * camada.gain > 0;
            const fonte = camada.sourceId === null ? null : projeto.sources.find((/** @type {any} */ f) => f.id === camada.sourceId);
            if (!fonte || fonte.availability !== 'disponivel') {
                if (audivel) return desistir(`A camada "${camada.name}" é audível neste estado, mas não tem fonte disponível.`);
                continue;
            }
            if (!fontesPcm.pinar(fonte, dono)) {
                if (audivel) return desistir(`Não foi possível reservar o áudio da camada "${camada.name}".`);
                continue;
            }
            pinadas.push(fonte);
            const variante = fontesPcm.obterPcm(fonte);
            if (!variante) {
                if (audivel) return desistir(`O áudio da camada "${camada.name}" ainda não foi decodificado. Analise a camada primeiro.`);
                fontesPcm.despinar(fonte, dono);
                pinadas.pop();
                continue;
            }
            canais.push({ layerId: camada.id, pcm: { canais: variante.canais, sampleRate: variante.sampleRate, frames: variante.convertedFrames }, offsetFrames: camada.offsetFrames ?? 0 });
        }
        if (canais.length === 0) return desistir('Nenhuma camada com áudio para ouvir.');

        const res = await escuta.iniciar({ permitirSimultaneo: params.permitirSimultaneo });
        if (descartado || meu !== token) return { ok: false, mensagem: 'A solicitação foi substituída ou cancelada.' };
        if (!res.ok) return desistir(res.mensagem ?? 'A escuta privada não pôde ser iniciada.');

        const execucao = criarExecucaoAdaptativa({
            composicao: congelada.composicao, contexto: res.contexto, destino: res.destino, canais,
            aoMudar: () => { if (ativo?.execucao === execucao) notificar(); },
            aoTique: () => opcoes.aoTique?.(),
            agendarRepeticao: opcoes.agendarRepeticao,
        });
        definirSolo(execucao, params.solo ?? []);
        const r = execucao.iniciar({ quadro: dados.loop.startFrame });
        if (!r.ok) { execucao.descartar(); return desistir(r.mensagem); }
        const remover = escuta.registrarDescartavel(() => { if (ativo?.execucao === execucao) { liberar(); notificar(); } });
        ativo = { execucao, assinatura: chave, remover };
        notificar();
        return { ok: true };
    }

    /** @param {ReturnType<typeof criarExecucaoAdaptativa>} execucao @param {Iterable<string>} solo */
    function definirSolo(execucao, solo) {
        const s = new Set(solo);
        execucao.definirMonitor(s.size > 0 ? s : null);
    }

    /** @param {'agora' | 'cancelar' | 'pausar' | 'retomar' | 'encerrar'} comando */
    function comandar(comando) {
        return ativo ? responder(ativo.execucao[comando]()) : /** @type {const} */ ({ ok: false, mensagem: 'O ensaio não está tocando.' });
    }

    function parar() {
        token++;
        liberar();
        mensagem = null;
        notificar();
    }

    return {
        tocarEstado,
        comandar,
        /** Ajusta o solo sem reiniciar. @param {Iterable<string>} solo */
        atualizarSolo(solo) { if (ativo) definirSolo(ativo.execucao, solo); },
        parar,
        estado() {
            const e = ativo?.execucao.estado() ?? null;
            const tocando = e !== null && e.fase !== 'parado' && e.fase !== 'preparado';
            return { tocando, stateId: e?.estavel ?? e?.transicao?.para ?? null, execucao: tocando ? e : null, mensagem: e?.mensagem ?? mensagem };
        },
        descartar() {
            if (descartado) return;
            descartado = true;
            token++;
            liberar();
        },
    };
}
