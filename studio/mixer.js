// @ts-check
// Mixer do Studio (ST08b): ganho em dB, pan, mudo, solo, grupos e medidores de pico de amostra com peak hold.
// Todo ajuste confirmado é um comando `mixer` pela sessão de edição. Os medidores só leem; o solo é
// monitoração e fica fora do documento.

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
import { CATALOGO_EFEITOS, efeitoHabilitado } from './efeitos-catalogo.mjs';
import {
    descreverCadeia,
    planejarAdicionarEfeito,
    planejarBypassEfeito,
    planejarMoverEfeito,
    planejarParametroEfeito,
    planejarRemoverEfeito,
} from './efeitos-gestos.mjs';
import { marcarControle } from './modo.mjs';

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
    /** Pistas com o painel de efeitos aberto (só estado visual, nunca no documento). @type {Set<string>} */
    const cadeiasAbertas = new Set();
    let rafId = 0;
    let rodando = false;
    const somenteLeitura = () => !opcoes.sessao || !opcoes.editavel();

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
        if (!opcoes.sessao || somenteLeitura()) {
            opcoes.mensagem('Este projeto não pode ser alterado.', true);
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
     * Executa um plano de comando de efeito pela sessão; devolve verdadeiro se confirmado.
     * @param {{ ok: true, comando: Record<string, any> } | { ok: false, erro: { codigo: string, mensagem: string } }} plano
     */
    function executarEfeito(plano) {
        if (!opcoes.sessao || somenteLeitura()) {
            opcoes.mensagem('Este projeto não pode ser alterado.', true);
            return false;
        }
        if (!plano.ok) {
            if (plano.erro.codigo !== 'SEM_MUDANCA') opcoes.mensagem(plano.erro.mensagem, true);
            return false;
        }
        const r = opcoes.sessao.executar(plano.comando, 'Efeitos');
        if (!r.ok) {
            opcoes.mensagem(r.erro.mensagem, true);
            return false;
        }
        opcoes.aoEditar(r.documento);
        return true;
    }

    /**
     * Cadeia de efeitos da pista: ordem, bypass, parâmetros persistidos, resumo de latência/cauda e adição.
     * @param {import('./projeto.mjs').PistaProjeto} pista
     */
    function painelEfeitos(pista) {
        const det = /** @type {HTMLDetailsElement} */ (el('details', 'studio__mx-efeitos'));
        det.dataset.studioEfeitosPista = pista.id;
        marcarControle(det, 'mixer-efeitos');
        det.open = cadeiasAbertas.has(pista.id);
        det.addEventListener('toggle', () => {
            if (det.open) cadeiasAbertas.add(pista.id);
            else cadeiasAbertas.delete(pista.id);
        }, { signal });
        det.appendChild(el('summary', 'studio__mx-efeitos-titulo', `Efeitos (${pista.effects.length})`));

        const desc = descreverCadeia(pista.effects, projeto.sampleRate);
        det.appendChild(el('p', 'studio__mx-efeitos-resumo', desc.texto));
        if (desc.aviso) {
            const av = el('p', 'studio__mx-efeitos-aviso', desc.aviso);
            av.setAttribute('role', 'status');
            det.appendChild(av);
        }

        const travado = somenteLeitura();
        if (pista.effects.length > 0) {
            const lista = el('ul', 'studio__mx-efeitos-lista');
            for (let idx = 0; idx < pista.effects.length; idx++) {
                const ef = pista.effects[idx];
                const entrada = Object.hasOwn(CATALOGO_EFEITOS, ef.tipo) ? CATALOGO_EFEITOS[ef.tipo] : null;
                const nome = entrada?.nome ?? ef.tipo;
                const li = el('li', 'studio__mx-efeito');
                li.dataset.studioEfeito = ef.id;
                if (ef.bypass) li.dataset.bypass = '1';

                const cab = el('div', 'studio__mx-efeito-cab');
                cab.appendChild(el('span', 'studio__mx-efeito-nome', nome));
                if (!efeitoHabilitado(ef.tipo)) {
                    const selo = el('span', 'studio__mx-efeito-bloqueado', 'Bloqueado');
                    selo.title = entrada?.motivoBloqueio ?? 'Efeito bloqueado.';
                    cab.appendChild(selo);
                }

                const acoes = el('div', 'studio__mx-efeito-acoes');
                const btnSubir = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve studio__tl-btn', '↑'));
                btnSubir.type = 'button';
                btnSubir.setAttribute('aria-label', `Mover ${nome} para cima`);
                btnSubir.disabled = travado || idx === 0;
                btnSubir.addEventListener('click', () => executarEfeito(planejarMoverEfeito(projeto, pista.id, ef.id, -1)), { signal });

                const btnDescer = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve studio__tl-btn', '↓'));
                btnDescer.type = 'button';
                btnDescer.setAttribute('aria-label', `Mover ${nome} para baixo`);
                btnDescer.disabled = travado || idx === pista.effects.length - 1;
                btnDescer.addEventListener('click', () => executarEfeito(planejarMoverEfeito(projeto, pista.id, ef.id, 1)), { signal });

                const btnBypass = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve studio__tl-btn studio__mx-alternador', ef.bypass ? 'Bypass' : 'Ativo'));
                btnBypass.type = 'button';
                btnBypass.setAttribute('aria-pressed', ef.bypass ? 'true' : 'false');
                btnBypass.setAttribute('aria-label', ef.bypass ? `Ativar ${nome}` : `Colocar ${nome} em bypass`);
                btnBypass.disabled = travado;
                btnBypass.addEventListener('click', () => executarEfeito(planejarBypassEfeito(projeto, pista.id, ef.id, !ef.bypass)), { signal });

                const btnRemover = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve studio__tl-btn', 'Remover'));
                btnRemover.type = 'button';
                btnRemover.setAttribute('aria-label', `Remover ${nome}`);
                btnRemover.disabled = travado;
                btnRemover.addEventListener('click', () => executarEfeito(planejarRemoverEfeito(projeto, pista.id, ef.id)), { signal });

                acoes.append(btnSubir, btnDescer, btnBypass, btnRemover);
                cab.appendChild(acoes);
                li.appendChild(cab);

                if (!efeitoHabilitado(ef.tipo) && entrada?.motivoBloqueio) {
                    li.appendChild(el('p', 'studio__mx-efeito-motivo', entrada.motivoBloqueio));
                }

                const entradasParam = Object.entries(entrada?.parametros ?? {});
                if (entradasParam.length > 0) {
                    const params = el('div', 'studio__mx-efeito-params');
                    for (const [chave, faixa] of entradasParam) {
                        const rotulo = faixa.unidade ? `${chave} (${faixa.unidade})` : chave;
                        const valorAtual = String(ef.parametros[chave] ?? faixa.padrao);
                        const lbl = el('label', 'studio__mx-campo', `${rotulo} `);
                        const inp = /** @type {HTMLInputElement} */ (el('input', 'studio__tl-input studio__mx-input'));
                        inp.type = 'text';
                        inp.inputMode = 'decimal';
                        inp.value = valorAtual;
                        inp.disabled = travado;
                        inp.setAttribute('aria-label', `${nome}: ${rotulo}`);
                        const aplicar = () => {
                            if (inp.value === valorAtual) return;
                            const plano = planejarParametroEfeito(projeto, pista.id, ef.id, chave, inp.value);
                            if (!plano.ok) {
                                if (plano.erro.codigo === 'SEM_MUDANCA') {
                                    inp.setAttribute('aria-invalid', 'false');
                                    inp.value = valorAtual;
                                    return;
                                }
                                inp.setAttribute('aria-invalid', 'true');
                                opcoes.mensagem(plano.erro.mensagem, true);
                                inp.value = valorAtual;
                                return;
                            }
                            const ok = executarEfeito(plano);
                            inp.setAttribute('aria-invalid', ok ? 'false' : 'true');
                            if (!ok) inp.value = valorAtual;
                        };
                        inp.addEventListener('change', aplicar, { signal });
                        inp.addEventListener('keydown', (e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                aplicar();
                            }
                        }, { signal });
                        lbl.appendChild(inp);
                        params.appendChild(lbl);
                    }
                    li.appendChild(params);
                }

                lista.appendChild(li);
            }
            det.appendChild(lista);
        }

        const add = el('div', 'studio__mx-efeitos-add');
        const sel = /** @type {HTMLSelectElement} */ (el('select', 'studio__tl-input studio__mx-efeitos-select'));
        sel.setAttribute('aria-label', `Adicionar efeito em ${pista.name}`);
        for (const entrada of Object.values(CATALOGO_EFEITOS)) {
            const rotulo = efeitoHabilitado(entrada.tipo) ? entrada.nome : `${entrada.nome} (bloqueado)`;
            sel.append(new Option(rotulo, entrada.tipo));
        }
        sel.disabled = travado;
        const btnAdd = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve studio__tl-btn', 'Adicionar'));
        btnAdd.type = 'button';
        btnAdd.disabled = travado;
        btnAdd.addEventListener('click', () => executarEfeito(planejarAdicionarEfeito(projeto, pista.id, sel.value)), { signal });
        add.append(sel, btnAdd);
        det.appendChild(add);
        return det;
    }

    /**
     * @param {HTMLElement} linha
     * @param {string} rotulo
     * @param {string} valor
     * @param {(texto: string) => { ok: boolean, mensagem?: string, aplicar?: () => boolean }} interpretar
     * @param {string} controle Id do controle no catálogo de `modo.mjs`.
     */
    function campo(linha, rotulo, valor, interpretar, controle) {
        const l = marcarControle(el('label', 'studio__mx-campo', `${rotulo} `), controle);
        const i = /** @type {HTMLInputElement} */ (el('input', 'studio__tl-input studio__mx-input'));
        i.type = 'text';
        i.value = valor;
        i.setAttribute('aria-label', rotulo);
        i.disabled = somenteLeitura();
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
     * @param {boolean} desabilitar
     * @param {string} controle Id do controle no catálogo de `modo.mjs`.
     */
    function alternador(linha, rotulo, ativo, aoAlternar, desabilitar, controle) {
        const b = /** @type {HTMLButtonElement} */ (marcarControle(el('button', 'mc-botao-leve studio__tl-btn studio__mx-alternador', rotulo), controle));
        b.type = 'button';
        b.setAttribute('aria-pressed', ativo ? 'true' : 'false');
        b.disabled = desabilitar;
        b.addEventListener('click', () => aoAlternar(!ativo), { signal });
        linha.appendChild(b);
    }

    /**
     * @param {HTMLElement} linha
     * @param {'pista' | 'grupo'} alvo
     * @param {{ id: string, gain: number }} item
     */
    function campoGanho(linha, alvo, item) {
        campo(linha, 'Ganho (dB)', formatarDb(item.gain).replace(' dB', ''), (t) => {
            const r = lerDbDigitado(t);
            return r.ok ? { ok: true, aplicar: () => ajustar({ alvo, id: item.id, campo: 'gain', valor: r.linear }) } : r;
        }, 'mixer-ganho');
    }

    /** @param {string} id @param {string} rotulo @returns {HTMLElement} */
    function medidor(id, rotulo) {
        const caixa = el('div', 'studio__mx-medidor');
        const barra = marcarControle(el('div', 'studio__mx-barra'), 'mixer-medidor');
        barra.setAttribute('role', 'img');
        barra.setAttribute('aria-label', `Medidor de pico de amostra: ${rotulo}`);
        const preenchimento = el('div', 'studio__mx-preenchimento');
        barra.appendChild(preenchimento);
        const leitura = marcarControle(el('span', 'studio__mx-leitura'), 'mixer-pico-leitura');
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
        r.leitura.textContent = `Pico ${formatarPico(h.atual)} · máx. ${formatarPico(h.maximo)}`;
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
        const reset = /** @type {HTMLButtonElement} */ (marcarControle(el('button', 'mc-botao-leve studio__tl-btn', 'Zerar picos'), 'mixer-zerar-picos'));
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
            alternador(linha, 'Mudo', g.muted, (novo) => ajustar({ alvo: 'grupo', id: g.id, campo: 'muted', valor: novo }), somenteLeitura(), 'mixer-mudo');
            campoGanho(linha, 'grupo', g);
            corpo.appendChild(linha);
        }

        for (const p of projeto.tracks) {
            const linha = el('div', 'studio__mx-linha');
            linha.dataset.studioPista = p.id;
            linha.appendChild(el('span', 'studio__mx-nome', p.name));
            alternador(linha, 'Mudo', p.muted, (novo) => ajustar({ alvo: 'pista', id: p.id, campo: 'muted', valor: novo }), somenteLeitura(), 'mixer-mudo');
            alternador(linha, 'Solo', opcoes.solo.ids.has(p.id), (novo) => {
                if (novo) opcoes.solo.ids.add(p.id);
                else opcoes.solo.ids.delete(p.id);
                opcoes.solo.aoMudar();
                renderizar();
            }, false, 'mixer-solo');
            campoGanho(linha, 'pista', p);
            campo(linha, 'Pan', formatarPan(p.pan), (t) => {
                const r = lerPanDigitado(t);
                return r.ok ? { ok: true, aplicar: () => ajustar({ alvo: 'pista', id: p.id, campo: 'pan', valor: r.pan }) } : r;
            }, 'mixer-pan');
            linha.appendChild(medidor(p.id, p.name));
            linha.appendChild(painelEfeitos(p));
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
            for (const id of [...cadeiasAbertas]) if (!novo.tracks.some((p) => p.id === id)) cadeiasAbertas.delete(id);
            renderizar();
        },
        destruir,
    };
}
