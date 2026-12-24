// @ts-check
// Grafo de áudio da composição: fonte(s) -> ganho da camada -> ganho da composição -> destino.
// Recebe contexto e destino prontos (privado da escuta ou saída da sessão); não importa `mixing/` nem o Studio.
// `descartar()` desconecta só os nós criados aqui e nunca fecha o contexto nem mexe no destino.

/**
 * @param {{ contexto: any, destino: any, layerIds: Iterable<string>, ganhoComposicao?: number }} params
 */
export function criarGrafoComposicao({ contexto, destino, layerIds, ganhoComposicao = 1 }) {
    let descartado = false;
    const composicao = contexto.createGain();
    composicao.gain.value = ganhoComposicao;
    composicao.connect(destino);
    /** @type {Map<string, any>} */
    const camadas = new Map();
    for (const id of layerIds) {
        if (camadas.has(id)) continue;
        const no = contexto.createGain();
        no.gain.value = 0;
        no.connect(composicao);
        camadas.set(id, no);
    }

    function vivo() {
        if (descartado) throw new Error('O grafo da composição foi descartado.');
    }

    /** @param {string} layerId */
    function noDaCamada(layerId) {
        vivo();
        const no = camadas.get(layerId);
        if (!no) throw new Error(`Camada desconhecida no grafo da composição: ${layerId}`);
        return no;
    }

    return {
        /** @param {string} layerId */
        entradaDaCamada: (layerId) => noDaCamada(layerId),
        /** @param {string} layerId */
        ganhoDaCamada: (layerId) => noDaCamada(layerId).gain,
        get ganhoComposicao() { vivo(); return composicao.gain; },
        /** @param {number} valor @param {number} [quando] */
        definirGanhoComposicao(valor, quando) {
            vivo();
            if (quando !== undefined && typeof composicao.gain.setValueAtTime === 'function') composicao.gain.setValueAtTime(valor, quando);
            else composicao.gain.value = valor;
        },
        /** @param {{ canais: Float32Array[], sampleRate: number, frames: number }} pcm */
        criarBuffer(pcm) {
            vivo();
            const buffer = contexto.createBuffer(pcm.canais.length, pcm.frames, pcm.sampleRate);
            pcm.canais.forEach((canal, i) => {
                if (typeof buffer.copyToChannel === 'function') buffer.copyToChannel(canal, i);
                else buffer.getChannelData(i).set(canal);
            });
            return buffer;
        },
        descartado: () => descartado,
        descartar() {
            if (descartado) return;
            descartado = true;
            for (const no of camadas.values()) { try { no.disconnect(); } catch { /* já desconectado */ } }
            try { composicao.disconnect(); } catch { /* já desconectado */ }
            camadas.clear();
        },
    };
}
