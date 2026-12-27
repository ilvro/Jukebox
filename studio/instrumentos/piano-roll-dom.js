// @ts-check
// Pequenos construtores de DOM compartilhados pelo piano roll e seus painéis (classes `studio__pr-*`).

let contadorIds = 0;

/** Id único de elemento com o prefixo dado. @param {string} prefixo */
export const novoIdDom = (prefixo) => `${prefixo}-${++contadorIds}`;

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag @param {string} [classe] @param {string} [texto]
 * @returns {HTMLElementTagNameMap[K]}
 */
export function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
}

/** @param {string} texto @param {string} acao @param {string} [titulo] */
export function botao(texto, acao, titulo) {
    const b = el('button', 'mc-botao-leve studio__pr-btn', texto);
    b.type = 'button';
    b.dataset.studioPr = acao;
    if (titulo) b.title = titulo;
    return b;
}

/** @param {string} texto @param {HTMLElement} controle @param {string} [classe] */
export function rotulado(texto, controle, classe = 'studio__pr-campo') {
    const id = controle.id || novoIdDom('studio-pr');
    controle.id = id;
    const l = el('label', classe);
    l.htmlFor = id;
    l.append(el('span', 'studio__pr-campo-rotulo', texto), controle);
    return l;
}

/** @param {string} acao @param {string} texto */
export function caixa(acao, texto) {
    const c = el('input');
    c.type = 'checkbox';
    c.dataset.studioPr = acao;
    const l = el('label', 'studio__pr-check');
    l.append(c, ` ${texto}`);
    return { l, c };
}
