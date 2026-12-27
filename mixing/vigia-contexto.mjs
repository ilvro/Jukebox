// Vigia do AudioContext da reprodução. O WebKitGTK (app de desktop) pode suspender o
// contexto de uma página oculta quando, naquele instante, ela não produz som. Se algo
// deveria estar tocando, a vigia retoma o contexto e grava um registro curto do que
// aconteceu. Não toca áudio silencioso: só chama resume().
// Tudo tolera ausência de documento e de armazenamento (Node, iframe sem storage).

export const CHAVE_DIAGNOSTICO = 'jukebox:diagnostico-audio';
export const LIMITE_REGISTRO = 200;

const ESTADOS_SUSPENSOS = new Set(['suspended', 'interrupted']);

function lerRegistro(armazem) {
    try {
        const bruto = armazem?.getItem?.(CHAVE_DIAGNOSTICO);
        const lista = bruto ? JSON.parse(bruto) : [];
        return Array.isArray(lista) ? lista.slice(-LIMITE_REGISTRO) : [];
    } catch {
        return [];
    }
}

/**
 * @param {object} opcoes
 * @param {any} opcoes.contexto AudioContext (ou falso com addEventListener/resume/state)
 * @param {() => boolean} [opcoes.algoTocando]
 * @param {any} [opcoes.documento] document (visibilityState, addEventListener)
 * @param {any} [opcoes.armazem] localStorage
 * @param {() => Date|number|string} [opcoes.agora]
 * @param {any} [opcoes.janela] alvo do evento focus (padrão: globalThis.window)
 */
export function vigiarContexto({ contexto, algoTocando, documento, armazem, agora, janela } = {}) {
    const linhas = lerRegistro(armazem);
    let suspensaoPropria = false;
    let desligada = false;
    const alvoFoco = janela ?? (typeof window !== 'undefined' ? window : null);
    const relogio = typeof agora === 'function' ? agora : () => new Date();

    const tocando = () => {
        try { return Boolean(algoTocando?.()); } catch { return false; }
    };
    const visivel = () => documento?.visibilityState !== 'hidden';

    function gravar(evento) {
        let t;
        try {
            const valor = relogio();
            t = valor instanceof Date ? valor.toISOString() : new Date(valor).toISOString();
        } catch {
            t = new Date().toISOString();
        }
        linhas.push({ t, evento, estado: contexto?.state ?? null, visivel: visivel(), tocando: tocando() });
        if (linhas.length > LIMITE_REGISTRO) linhas.splice(0, linhas.length - LIMITE_REGISTRO);
        try {
            armazem?.setItem?.(CHAVE_DIAGNOSTICO, JSON.stringify(linhas));
        } catch {
            // sem armazenamento: o registro fica só na memória
        }
    }

    function retomar(motivo) {
        if (desligada || suspensaoPropria) return false;
        if (!ESTADOS_SUSPENSOS.has(contexto?.state) || !tocando()) return false;
        gravar(`resume:tentativa:${motivo}`);
        let promessa;
        try {
            promessa = contexto.resume?.();
        } catch {
            gravar('resume:falhou');
            return true;
        }
        Promise.resolve(promessa).then(
            () => gravar('resume:ok'),
            () => gravar('resume:falhou'),
        );
        return true;
    }

    const aoMudarEstado = () => {
        if (contexto.state === 'running') suspensaoPropria = false;
        gravar(`statechange:${contexto.state}`);
        retomar('statechange');
    };
    const aoMudarVisibilidade = () => {
        gravar(`visibilitychange:${documento?.visibilityState ?? 'desconhecida'}`);
        if (visivel()) retomar('visibilitychange');
    };
    const aoFocar = () => {
        gravar('focus');
        retomar('focus');
    };

    contexto?.addEventListener?.('statechange', aoMudarEstado);
    documento?.addEventListener?.('visibilitychange', aoMudarVisibilidade);
    alvoFoco?.addEventListener?.('focus', aoFocar);

    return {
        /** Chame antes de contexto.suspend() de propósito, para a vigia não desfazer. */
        marcarSuspensaoPropria() { suspensaoPropria = true; },
        registro: () => linhas.slice(),
        desligar() {
            desligada = true;
            contexto?.removeEventListener?.('statechange', aoMudarEstado);
            documento?.removeEventListener?.('visibilitychange', aoMudarVisibilidade);
            alvoFoco?.removeEventListener?.('focus', aoFocar);
        },
    };
}
