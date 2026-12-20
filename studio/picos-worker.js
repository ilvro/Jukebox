// Worker de módulo da varredura de picos (ST05b). Recebe uma CÓPIA do PCM (buffers transferidos
// pelo chamador, nunca o buffer em uso pelo transporte) e devolve a pirâmide com buffers transferidos.
import { construirPiramide } from './picos.mjs';

const escopo = /** @type {any} */ (globalThis);

escopo.onmessage = (/** @type {MessageEvent} */ evento) => {
    const { id, canais } = evento.data;
    try {
        const piramide = construirPiramide(canais);
        /** @type {ArrayBuffer[]} */
        const transferir = [];
        for (const nivel of piramide.niveis) {
            for (const a of nivel.min) transferir.push(a.buffer);
            for (const a of nivel.max) transferir.push(a.buffer);
        }
        escopo.postMessage({ id, piramide }, transferir);
    } catch (erro) {
        escopo.postMessage({ id, erro: String(erro && /** @type {any} */ (erro).message || erro) });
    }
};
