// @ts-check
// Mixer do Studio (ST08b): ganho em dB (linear no documento), pan, mudo, solo de monitoração, grupos
// e medidores de PICO DE AMOSTRA com peak hold. Todo ajuste confirmado é um comando `mixer` pela
// sessão de edição (reversível). Os medidores só leem: nunca registram comando nem disparam autosave.
// O solo é monitoração e fica fora do documento (conjunto fornecido pelo editor ao transporte).

import {
    criarPeakHold,
    avisoDeSaturacao,
    formatarDb,
    formatarPan,
    formatarPico,
    lerDbDigitado,
    lerPanDigitado,
    planejarAjusteMixer,
} from './mixer.mjs';

/**
 * @typedef {Object} OpcoesMixer
 * @property {HTMLElement} host
 * @property {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @property {ReturnType<typeof import('./gestos.mjs').criarSessaoEdicao> | null} sessao
 * @property {() => boolean} editavel
 * @property {{ ids: Set<string>, aoMudar: () => void }} solo
 * @property {{
 *   lerPicos: () => ({ mestre: number, pistas: Record<string, number> } | null),
 *   obterEstado: () => { estado: string },
 *   aoMudarEstado: (fn: (s: any) => void) => () => void,
 * } | null} reproducao
 * @property {(texto: string, erro?: boolean) => void} mensagem
 * @property {(documento: import('./projeto.mjs').ProjetoStudioV1) => void} aoEditar
 * @property {AbortSignal} signal
 */

/**
 * @param {string} tag
 * @param {string} [classe]
 * @param {string} [texto]
 * @returns {HTMLElement}
 */
function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
}

/**
 * @param {OpcoesMixer} opcoes
 */
export function montarMixer(opcoes) {
    const { host, signal } = opcoes;
    let projeto = opcoes.projeto;
    let destruido = false;
    /** @type {Map<string, ReturnType<typeof criarPeakHold>>} */
    const holds = new Map();
    /** @type {Map<string, { preenchimento: HTMLElement, leitura: HTMLElement }>} */
    let refs = new Map();
    let rafId = 0;
    let rodando = false;

    const raiz = el('div', 'studio__mx');
    raiz.dataset.studioMixer = 'raiz';
    const aviso = el('p', 'studio__mx-aviso');
    aviso.setAttribute('role', 'status');
    aviso.setAttribute('aria-live', 'polite');
    aviso.hidden = true;
    const corpo = el('div', 'studio__mx-corpo');
    raiz.append(aviso, corpo);
    host.appendChild(raiz);

    /** @param {string} id */
    function holdDe(id) {
        let h = holds.get(id);
        if (!h) {
            h = criarPeakHold();
            holds.set(id, h);
        }
        return h;
    }

    /**
     * Executa o ajuste pela sessão; devolve verdadeiro se confirmado.
     * @param {{ alvo: 'pista' | 'grupo', id: string, campo: 'gain' | 'pan' | 'muted', valor: number | boolean }} ajuste
     */
    function ajustar(ajuste) {
        if (!opcoes.sessao || !opcoes.editavel()) {
            opcoes.mensagem('Projeto somente leitura: o mixer não pode ser alterado.', true);
            return false;
        }
        const plano = planejarAjusteMixer(projeto, ajuste);
        if (!plano.ok) {
            if (plano.erro.codigo !== 'SEM_MUDANCA') opcoes.mensagem(plano.erro.mensagem, true);
            return false;
        }
        const r = opcoes.sessao.executar(plano.comando, 'Mixer');
        if (!r.ok) {
            opcoes.mensagem(r.erro.mensagem, true);
            return false;
        }
        opcoes.aoEditar(r.documento);
        return true;
    }

    /**
     * @param {HTMLElement} linha
     * @param {string} rotulo
     * @param {string} valor
     * @param {(texto: string) => { ok: boolean, mensagem?: string, aplicar?: () => boolean }} interpretar
     */
    function campo(linha, rotulo, valor, interpretar) {
        const l = el('label', 'studio__mx-campo', `${rotulo} `);
        const i = /** @type {HTMLInputElement} */ (el('input', 'studio__tl-input studio__mx-input'));
        i.type = 'text';
        i.value = valor;
        i.setAttribute('aria-label', rotulo);
        i.disabled = !opcoes.sessao || !opcoes.editavel();
        const aplicar = () => {
            if (i.value === valor) return;
            const r = interpretar(i.value);
            i.setAttribute('aria-invalid', r.ok ? 'false' : 'true');
            if (!r.ok) {
                opcoes.mensagem(r.mensagem ?? 'Valor inválido.', true);
                i.value = valor;
                return;
            }
            if (!r.aplicar?.()) i.value = valor;
        };
        i.addEventListener('change', aplicar, { signal });
        i.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                aplicar();
            }
        }, { signal });
        l.appendChild(i);
        linha.appendChild(l);
    }

    /**
     * @param {HTMLElement} linha
     * @param {string} rotulo
     * @param {boolean} ativo
     * @param {(novo: boolean) => void} aoAlternar
     * @param {boolean} [desabilitar]
     */
    function alternador(linha, rotulo, ativo, aoAlternar, desabilitar = false) {
        const b = /** @type {HTMLButtonElement} */ (el('button', 'studio__tl-btn studio__mx-alternador', rotulo));
        b.type = 'button';
        b.setAttribute('aria-pressed', ativo ? 'true' : 'false');
        b.disabled = desabilitar;
        b.addEventListener('click', () => aoAlternar(!ativo), { signal });
        linha.appendChild(b);
    }

    /** @param {string} id @param {string} rotulo @returns {HTMLElement} */
    function medidor(id, rotulo) {
        const caixa = el('div', 'studio__mx-medidor');
        const barra = el('div', 'studio__mx-barra');
        barra.setAttribute('role', 'img');
        barra.setAttribute('aria-label', `Medidor de pico de amostra: ${rotulo}`);
        const preenchimento = el('div', 'studio__mx-preenchimento');
        barra.appendChild(preenchimento);
        const leitura = el('span', 'studio__mx-leitura');
        caixa.append(barra, leitura);
        refs.set(id, { preenchimento, leitura });
        pintar(id);
        return caixa;
    }

    /** Atualiza só o DOM do medidor (nunca o documento). @param {string} id */
    function pintar(id) {
        const r = refs.get(id);
        if (!r) return;
        const h = holdDe(id).obter();
        const escala = Math.min(1.25, h.atual) / 1.25;
        r.preenchimento.style.width = `${(escala * 100).toFixed(1)}%`;
        r.preenchimento.dataset.saturado = h.atual > 1 ? '1' : '0';
        r.leitura.textContent = `pico de amostra ${formatarPico(h.atual)} · máx ${formatarPico(h.maximo)}`;
        r.leitura.dataset.saturou = h.saturou ? '1' : '0';
    }

    function atualizarAviso() {
        const texto = avisoDeSaturacao(holdDe('#mestre').obter().maximo);
        aviso.hidden = !texto;
        aviso.textContent = texto ?? '';
    }

    function renderizar() {
        corpo.textContent = '';
        refs = new Map();

        const mestre = el('div', 'studio__mx-linha studio__mx-mestre');
        mestre.append(el('span', 'studio__mx-nome', 'Mestre'), medidor('#mestre', 'mestre'));
        const reset = /** @type {HTMLButtonElement} */ (el('button', 'studio__tl-btn', 'Zerar picos'));
        reset.type = 'button';
        reset.setAttribute('aria-label', 'Zerar os picos máximos de todos os medidores');
        reset.addEventListener('click', () => {
            for (const h of holds.values()) h.resetar();
            for (const id of refs.keys()) pintar(id);
            atualizarAviso();
            opcoes.mensagem('Picos zerados.');
        }, { signal });
        mestre.appendChild(reset);
        corpo.appendChild(mestre);

        for (const g of projeto.groups) {
            const linha = el('div', 'studio__mx-linha');
            linha.dataset.studioGrupo = g.id;
            linha.appendChild(el('span', 'studio__mx-nome', `Grupo ${g.name}`));
            alternador(linha, 'Mudo', g.muted, (novo) => ajustar({ alvo: 'grupo', id: g.id, campo: 'muted', valor: novo }), !opcoes.sessao || !opcoes.editavel());
            campo(linha, 'Ganho (dB)', formatarDb(g.gain).replace(' dB', ''), (t) => {
                const r = lerDbDigitado(t);
                return r.ok ? { ok: true, aplicar: () => ajustar({ alvo: 'grupo', id: g.id, campo: 'gain', valor: r.linear }) } : r;
            });
            corpo.appendChild(linha);
        }

        for (const p of projeto.tracks) {
            const linha = el('div', 'studio__mx-linha');
            linha.dataset.studioPista = p.id;
            linha.appendChild(el('span', 'studio__mx-nome', p.name));
            alternador(linha, 'Mudo', p.muted, (novo) => ajustar({ alvo: 'pista', id: p.id, campo: 'muted', valor: novo }), !opcoes.sessao || !opcoes.editavel());
            alternador(linha, 'Solo', opcoes.solo.ids.has(p.id), (novo) => {
                if (novo) opcoes.solo.ids.add(p.id);
                else opcoes.solo.ids.delete(p.id);
                opcoes.solo.aoMudar();
                renderizar();
            });
            campo(linha, 'Ganho (dB)', formatarDb(p.gain).replace(' dB', ''), (t) => {
                const r = lerDbDigitado(t);
                return r.ok ? { ok: true, aplicar: () => ajustar({ alvo: 'pista', id: p.id, campo: 'gain', valor: r.linear }) } : r;
            });
            campo(linha, 'Pan', formatarPan(p.pan), (t) => {
                const r = lerPanDigitado(t);
                return r.ok ? { ok: true, aplicar: () => ajustar({ alvo: 'pista', id: p.id, campo: 'pan', valor: r.pan }) } : r;
            });
            linha.appendChild(medidor(p.id, p.name));
            corpo.appendChild(linha);
        }
        atualizarAviso();
    }

    function quadro() {
        rafId = 0;
        if (destruido || !rodando) return;
        const picos = opcoes.reproducao?.lerPicos();
        if (picos) {
            holdDe('#mestre').atualizar(picos.mestre);
            pintar('#mestre');
            for (const p of projeto.tracks) {
                holdDe(p.id).atualizar(picos.pistas[p.id] ?? 0);
                pintar(p.id);
            }
            atualizarAviso();
        }
        rafId = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(quadro) : 0;
    }

    function sincronizarLoop() {
        const tocando = opcoes.reproducao?.obterEstado().estado === 'tocando';
        if (tocando && !rodando) {
            rodando = true;
            if (typeof requestAnimationFrame === 'function') rafId = requestAnimationFrame(quadro);
        } else if (!tocando && rodando) {
            rodando = false;
            if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
            rafId = 0;
            // O pico atual volta a 0; o máximo (hold) permanece até "Zerar picos".
            for (const id of refs.keys()) {
                holdDe(id).atualizar(0);
                pintar(id);
            }
        }
    }

    const cancelarEstado = opcoes.reproducao ? opcoes.reproducao.aoMudarEstado(sincronizarLoop) : null;

    function destruir() {
        if (destruido) return;
        destruido = true;
        rodando = false;
        if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
        cancelarEstado?.();
        host.textContent = '';
    }
    signal.addEventListener('abort', destruir, { once: true });

    renderizar();
    sincronizarLoop();

    return {
        /** @param {import('./projeto.mjs').ProjetoStudioV1} novo */
        atualizarProjeto(novo) {
            if (destruido) return;
            projeto = novo;
            const solo = opcoes.solo.ids;
            for (const id of [...solo]) if (!novo.tracks.some((p) => p.id === id)) solo.delete(id);
            renderizar();
        },
        destruir,
    };
}
