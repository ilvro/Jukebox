// @ts-check
// Cartão da composição no painel de cenas e atalhos de teclado (MA11b). Lê a sessão a cada mudança e a cada tique só
// para mostrar; os comandos vão para o runtime, que agenda o áudio. Funciona com o Studio fechado.

import {
    acaoDoEstado, alterarAtalho, decidirTeclaAdaptativa, gravarAtalhosSalvos, lerAtalhosSalvos, mapearAtalhos, modeloDoCartao, rotuloDaAcao,
} from './controles.js';
import { alvoEditavel, ehStudioAtivo } from '../superficie.mjs';
import { estadoDaTransmissao, AVISOS_COMPATIBILIDADE } from './compatibilidade.mjs';

/** @typedef {ReturnType<typeof import('./runtime.js').criarRuntimeAdaptativo>} RuntimeAdaptativo */

/**
 * @param {string} tag @param {string} [classe] @param {string} [texto]
 * @returns {HTMLElement}
 */
function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
}

/**
 * Monta o cartão antes de `ancora` (a lista de cenas) e liga os atalhos. Devolve quem desmonta.
 * @param {{
 *   ancora: HTMLElement,
 *   runtime: RuntimeAdaptativo,
 *   storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
 *   remotoAtivo?: () => boolean,
 *   mensagem?: (texto: string, erro?: boolean) => void,
 *   pararReserva?: () => void,
 *   migrar?: (() => void) | null,
 * }} p `pararReserva`: no modo reserva, "Encerrar" para a cena (a reserva é uma faixa comum). `migrar`: com ouvinte
 *   remoto e o pacote tocando, troca para a reserva (pedido visível, nunca automático).
 */
export function montarCartaoAdaptativo({ ancora, runtime, storage = globalThis.localStorage ?? null, remotoAtivo = () => false, mensagem = () => {}, pararReserva = () => {}, migrar = null }) {
    const raiz = el('section', 'scene-adaptativa');
    raiz.setAttribute('aria-label', 'Composição adaptativa');
    raiz.hidden = true;
    ancora.parentElement?.insertBefore(raiz, ancora);
    /** @type {HTMLElement | null} */
    let contagem = null;
    let editando = false;

    const atalhos = () => {
        const c = runtime.composicao();
        return c ? mapearAtalhos({ estados: c.estados, salvos: lerAtalhosSalvos(storage, c.referencia.compositionId) }) : null;
    };

    function modelo() {
        const c = runtime.composicao();
        if (!c) return null;
        const map = atalhos();
        const ativa = runtime.estado().ativa;
        const aviso = estadoDaTransmissao({ remoto: remotoAtivo(), modoAtual: c.modo }) === 'divergente' ? AVISOS_COMPATIBILIDADE.DIVERGENTE : null;
        return modeloDoCartao({ nome: c.nome, modo: c.modo, estados: c.estados, execucao: c.modo === 'completo' ? ativa : null, porAcao: map?.porAcao ?? new Map(), aviso });
    }

    /** @param {import('./controles.js').AcaoAdaptativa} acao */
    function executar(acao) {
        const c = runtime.composicao();
        if (!c) return;
        if (acao === 'encerrar' && c.modo === 'reserva') { pararReserva(); return; }
        const r = acao === 'agora' ? runtime.agora()
            : acao === 'cancelar' ? runtime.cancelar()
                : acao === 'encerrar' ? runtime.encerrar()
                    : runtime.pedirEstado(acao.slice('estado:'.length), { origem: 'manual' });
        if (!r.ok) mensagem(/** @type {any} */ (r).mensagem, true);
        render();
    }

    /** @param {HTMLElement} pai @param {string} texto @param {() => void} fn @param {{ desativado?: boolean, tecla?: string | null, classe?: string }} [o] */
    function botao(pai, texto, fn, o = {}) {
        const b = /** @type {HTMLButtonElement} */ (el('button', o.classe ?? 'scene-adaptativa__acao', texto));
        b.type = 'button';
        b.disabled = Boolean(o.desativado);
        if (o.tecla) {
            b.append(' ', el('kbd', 'scene-adaptativa__tecla', o.tecla));
            b.setAttribute('aria-keyshortcuts', o.tecla);
        }
        b.addEventListener('click', fn);
        pai.appendChild(b);
        return b;
    }

    function render() {
        const m = modelo();
        raiz.hidden = !m;
        raiz.replaceChildren();
        contagem = null;
        if (!m) return;
        const cab = el('div', 'scene-adaptativa__cab');
        cab.append(el('strong', 'scene-adaptativa__nome', m.titulo), el('span', 'scene-adaptativa__modo', m.modo));
        raiz.appendChild(cab);
        if (m.limitacao) raiz.appendChild(el('p', 'scene-adaptativa__limite', m.limitacao));
        const status = el('p', 'scene-adaptativa__status', m.status);
        status.setAttribute('role', 'status');
        raiz.appendChild(status);
        // Fora do `role=status`: o leitor de tela não anuncia cada décimo de segundo.
        contagem = el('p', 'scene-adaptativa__contagem', m.contagem);
        contagem.setAttribute('aria-hidden', 'true');
        raiz.appendChild(contagem);
        if (m.aviso) {
            raiz.appendChild(el('p', 'scene-adaptativa__aviso', m.aviso));
            if (migrar) {
                const linha = el('div', 'scene-adaptativa__acoes');
                botao(linha, 'Tocar a reserva para todos', () => migrar());
                raiz.appendChild(linha);
            }
        }

        const estados = el('div', 'scene-adaptativa__estados');
        estados.setAttribute('role', 'group');
        estados.setAttribute('aria-label', 'Estados');
        for (const s of m.estados) {
            const texto = s.atual ? `${s.rotulo} (tocando)` : s.pendente ? `${s.rotulo} (a seguir)` : s.rotulo;
            const b = botao(estados, texto, () => executar(acaoDoEstado(s.id)), { desativado: s.desativado, tecla: s.tecla, classe: 'scene-adaptativa__estado' });
            b.setAttribute('aria-pressed', String(s.atual));
            b.classList.toggle('is-atual', s.atual);
            b.classList.toggle('is-pendente', s.pendente);
        }
        raiz.appendChild(estados);

        const acoes = el('div', 'scene-adaptativa__acoes');
        botao(acoes, 'Trocar agora', () => executar('agora'), m.acoes.agora);
        botao(acoes, 'Cancelar troca', () => executar('cancelar'), m.acoes.cancelar);
        botao(acoes, m.acoes.pausar.rotulo, () => {
            const r = m.acoes.pausar.rotulo === 'Retomar' ? runtime.retomar() : runtime.pausar();
            if (!r.ok) mensagem(/** @type {any} */ (r).mensagem, true);
            render();
        }, m.acoes.pausar);
        botao(acoes, 'Encerrar', () => executar('encerrar'), m.acoes.encerrar);
        raiz.appendChild(acoes);
        raiz.appendChild(editorDeAtalhos());
    }

    function editorDeAtalhos() {
        const c = /** @type {NonNullable<ReturnType<RuntimeAdaptativo['composicao']>>} */ (runtime.composicao());
        const map = /** @type {NonNullable<ReturnType<typeof atalhos>>} */ (atalhos());
        const det = /** @type {HTMLDetailsElement} */ (el('details', 'scene-adaptativa__atalhos'));
        det.open = editando;
        det.addEventListener('toggle', () => { editando = det.open; });
        det.appendChild(el('summary', undefined, 'Atalhos de teclado'));
        const dica = el('p', 'scene-adaptativa__dica', 'Uma letra por ação. Os números ficam para as faixas.');
        det.appendChild(dica);
        for (const acao of map.porAcao.keys()) {
            const rot = el('label', 'scene-adaptativa__atalho');
            const entrada = /** @type {HTMLInputElement} */ (el('input'));
            entrada.maxLength = 1;
            entrada.value = (map.porAcao.get(acao) ?? '').toUpperCase();
            entrada.setAttribute('aria-label', `Tecla de ${rotuloDaAcao(acao, c.estados)}`);
            entrada.addEventListener('change', () => {
                const r = alterarAtalho({ estados: c.estados, salvos: lerAtalhosSalvos(storage, c.referencia.compositionId), acao, tecla: entrada.value });
                if (!r.ok) { mensagem(r.motivo, true); render(); return; }
                if (!gravarAtalhosSalvos(storage, c.referencia.compositionId, r.salvos)) mensagem('Não foi possível guardar o atalho neste navegador.', true);
                render();
            });
            rot.append(el('span', undefined, rotuloDaAcao(acao, c.estados)), entrada);
            det.appendChild(rot);
        }
        return det;
    }

    function tique() {
        const m = contagem && modelo();
        if (m && contagem) contagem.textContent = m.contagem;
    }

    /** @param {KeyboardEvent} evento */
    function aoTeclar(evento) {
        const c = runtime.composicao();
        const map = c ? atalhos() : null;
        if (!c || !map) return;
        const d = decidirTeclaAdaptativa(evento, {
            studioAtivo: ehStudioAtivo(), editavel: alvoEditavel(evento.target) || alvoEditavel(document.activeElement),
            tocando: true, modo: c.modo, porTecla: map.porTecla,
        });
        if (!d) return;
        evento.preventDefault();
        if (d.recusa) { mensagem(d.recusa, true); return; }
        executar(d.acao);
    }

    const soltar = runtime.inscrever({ aoMudar: render, aoTique: tique });
    document.addEventListener('keydown', aoTeclar);
    render();
    return {
        render,
        desmontar() {
            soltar();
            document.removeEventListener('keydown', aoTeclar);
            raiz.remove();
        },
    };
}
