// @ts-check
// Auxiliares mínimos de DOM compartilhados pelas seções novas do painel adaptativo (classes `studio__ad-*`).

let contador = 0;

/** @param {string} tag @param {string} [classe] @param {string} [texto] @returns {HTMLElement} */
export function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
}

/**
 * @param {AbortSignal} signal
 * @returns {(pai: HTMLElement, rotulo: string, acao: string, fn: () => void, desabilitado?: boolean, aria?: string) => HTMLButtonElement}
 */
export function criarBotao(signal) {
    return (pai, rotulo, acao, fn, desabilitado = false, aria) => {
        const b = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve studio__ad-botao', rotulo));
        b.type = 'button';
        b.dataset.studioAdaptativa = acao;
        b.disabled = desabilitado;
        if (aria) b.setAttribute('aria-label', aria);
        b.addEventListener('click', fn, { signal });
        pai.appendChild(b);
        return b;
    };
}

/** Rótulo associado ao controle; `acao` marca o controle para testes. @param {HTMLElement} pai @param {string} rotulo @param {HTMLElement} controle @param {string} [acao] @param {string} [erro] */
export function campo(pai, rotulo, controle, acao, erro) {
    controle.id = `studio-adaptativa-c${++contador}`;
    if (acao) controle.dataset.studioAdaptativa = acao;
    const l = /** @type {HTMLLabelElement} */ (el('label', 'studio__ad-campo', rotulo));
    l.htmlFor = controle.id;
    l.appendChild(controle);
    pai.appendChild(l);
    if (erro) {
        controle.setAttribute('aria-invalid', 'true');
        const p = el('p', 'studio__ad-aviso', erro);
        p.dataset.studioAdaptativa = 'erro-campo';
        p.setAttribute('role', 'alert');
        pai.appendChild(p);
    }
}

/** @param {string} valor @param {string} aria @param {string} [tipo] */
export function entrada(valor, aria, tipo = 'text') {
    const i = /** @type {HTMLInputElement} */ (el('input'));
    i.type = tipo;
    i.value = valor;
    i.setAttribute('aria-label', aria);
    return i;
}

/** @param {Array<{ valor: string, rotulo: string, desabilitado?: boolean }>} opcoes @param {string} valor */
export function seletor(opcoes, valor) {
    const s = /** @type {HTMLSelectElement} */ (el('select'));
    for (const o of opcoes) {
        const op = /** @type {HTMLOptionElement} */ (el('option', undefined, o.rotulo));
        op.value = o.valor;
        if (o.desabilitado) op.disabled = true;
        s.appendChild(op);
    }
    s.value = valor;
    return s;
}
