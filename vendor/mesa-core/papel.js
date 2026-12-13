/**
 * Papel e recorte desenhados no DOM (identidade da Mesa, ficha RC4). DOM vanilla, sem Preact:
 * serve a qualquer aplicativo com uma chamada, `iniciarIdentidade()`.
 *
 * - Injeta uma vez os filtros SVG da prancha v10 (`#rasgo`, `#seca`, `#seca-forte`, `#rasgo-p`).
 * - Em cada papel (`SELETOR_DO_PAPEL`) desenha um `svg.mc-pf` com a massa e as faixas de tinta.
 * - Em cada peça de recorte (`SELETOR_DO_RECORTE`) põe `--corte` (e `--giro`, nas peças que giram).
 *
 * Desempenho: um `MutationObserver`, um `ResizeObserver` e um `IntersectionObserver` para a página inteira.
 * Só desenha o que está à vista e só redesenha quando o tamanho muda `LIMIAR_DE_REDESENHO` px ou mais. O `svg` é
 * `position: absolute` com `inset: 0`, então não altera o tamanho do papel e não dispara o `ResizeObserver`.
 * No Modo leve e com `prefers-reduced-motion`, a faixa fica sem o filtro de tinta seca e a entrada escalonada some.
 */
import { corteDaPeca, desenhoDoPapel, semente } from './recorte.js';
/** Elementos que ganham papel com faixa de tinta (o gabarito é `.papel` da v10). */
export const SELETOR_DO_PAPEL = '.mc-papel, .mc-painel, .mc-menu, .mc-dialogo, .mc-aviso, .mc-cartao';
/** Elementos que ganham recorte (`.recorte`, `.corta` e os filtros da v10). */
export const SELETOR_DO_RECORTE = '.mc-botao, .mc-tarja, .mc-num, .mc-campo, .mc-seletor, .mc-abas > .mc-botao-leve, .mc-filtros button';
/** Dos de recorte, os que também giram um pouco (como o `.recorte` da v10). */
const SELETOR_DO_GIRO = '.mc-botao, .mc-tarja, .mc-num';
/** Dos de papel, os de faixa fina (`.papel.leve` da v10: cards de grade, popovers e listas). */
const SELETOR_DO_LEVE = '.mc-papel--leve, .mc-cartao, .mc-menu, .mc-aviso';
const SELETOR_DE_TUDO = `${SELETOR_DO_PAPEL}, ${SELETOR_DO_RECORTE}`;
/** Mudança de tamanho, em px, a partir da qual o papel é redesenhado. */
export const LIMIAR_DE_REDESENHO = 2;
/** `true` se o tamanho mudou `limiar` px ou mais em alguma das duas direções. */
export function mudouAlemDoLimiar(w0, h0, w, h, limiar = LIMIAR_DE_REDESENHO) {
    return Math.abs(w - w0) >= limiar || Math.abs(h - h0) >= limiar;
}
/** Semente do papel: `data-semente` ou o texto (40 primeiros caracteres) mais a largura, como na v10. */
export function sementeDoPapel(dataSemente, texto, largura) {
    return Number(dataSemente) || semente(texto.slice(0, 40)) + largura;
}
/** Semente do recorte: `data-semente` ou o texto da peça. */
export function sementeDoRecorte(dataSemente, texto) {
    return Number(dataSemente) || semente(texto);
}
const FILTROS = `
<defs>
  <filter id="rasgo" x="-3%" y="-3%" width="106%" height="106%" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency=".022" numOctaves="4" seed="3" result="n"/>
    <feDisplacementMap in="SourceGraphic" in2="n" scale="9" xChannelSelector="R" yChannelSelector="G"/>
  </filter>
  <filter id="seca" x="-2%" y="-2%" width="104%" height="104%">
    <feTurbulence type="fractalNoise" baseFrequency=".09 .11" numOctaves="3" seed="5" result="n"/>
    <feColorMatrix in="n" type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 -5 3.4" result="m"/>
    <feComposite in="SourceGraphic" in2="m" operator="in"/>
  </filter>
  <filter id="seca-forte" x="-2%" y="-2%" width="104%" height="104%">
    <feTurbulence type="fractalNoise" baseFrequency=".04" numOctaves="2" seed="9" result="n"/>
    <feColorMatrix in="n" type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 -7 4.2" result="m"/>
    <feComposite in="SourceGraphic" in2="m" operator="in"/>
  </filter>
  <filter id="rasgo-p" x="-8%" y="-15%" width="116%" height="130%" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency=".06" numOctaves="3" seed="8" result="n"/>
    <feDisplacementMap in="SourceGraphic" in2="n" scale="4.5" xChannelSelector="R" yChannelSelector="G"/>
  </filter>
</defs>`;
const NS = 'http://www.w3.org/2000/svg';
let desligarAtual = null;
/**
 * Liga a identidade de recorte em `raiz` (o `<body>` por padrão). Devolve a função de desligar.
 * Chamar de novo sem desligar devolve o mesmo desligar (só há uma identidade por documento).
 */
export function iniciarIdentidade(raiz = document.body) {
    if (desligarAtual)
        return desligarAtual;
    const doc = raiz.ownerDocument, janela = doc.defaultView;
    const estados = new WeakMap();
    // Os filtros, uma vez, num svg oculto.
    const existente = doc.getElementById('mc-filtros');
    const filtros = existente ?? doc.createElementNS(NS, 'svg');
    if (!existente) {
        filtros.id = 'mc-filtros';
        filtros.setAttribute('width', '0');
        filtros.setAttribute('height', '0');
        filtros.setAttribute('aria-hidden', 'true');
        filtros.style.position = 'absolute';
        filtros.innerHTML = FILTROS;
        doc.body.prepend(filtros);
    }
    function medir(el) {
        const est = estados.get(el);
        if (!est || !est.visivel)
            return null;
        const h = el;
        const w = h.offsetWidth, alt = h.offsetHeight;
        if (!w || !alt)
            return null;
        if (est.desenhado && !mudouAlemDoLimiar(est.w, est.h, w, alt))
            return null;
        const estatico = est.tipo === 'papel' && !est.desenhado && janela.getComputedStyle(h).position === 'static';
        return { el: h, est, w, h: alt, texto: h.textContent ?? '', estatico };
    }
    function escrever(m) {
        const { el, est, w, h, texto } = m;
        est.w = w;
        est.h = h;
        est.desenhado = true;
        if (est.tipo === 'recorte') {
            const s = sementeDoRecorte(el.dataset.semente, texto);
            const { corte, giro } = corteDaPeca(w, h, s);
            el.style.setProperty('--corte', corte);
            if (el.matches(SELETOR_DO_GIRO) && !el.style.getPropertyValue('--giro'))
                el.style.setProperty('--giro', `${giro}deg`);
            return;
        }
        const leve = el.matches(SELETOR_DO_LEVE);
        const s = sementeDoPapel(el.dataset.semente, texto, w);
        const d = desenhoDoPapel(w, h, s, { leve });
        let svg = el.querySelector(':scope > svg.mc-pf');
        if (!svg) {
            svg = doc.createElementNS(NS, 'svg');
            svg.setAttribute('aria-hidden', 'true');
            el.prepend(svg);
        }
        if (m.estatico)
            el.style.position = 'relative';
        svg.setAttribute('class', leve ? 'mc-pf mc-pf--leve' : 'mc-pf');
        svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
        svg.innerHTML = `<path class="mc-pf__p" d="${d.papel}"/>`
            + `<path class="mc-pf__fx" fill-rule="evenodd" d="${d.faixa}"/>`
            + (d.faixa2 ? `<path class="mc-pf__fx2" fill-rule="evenodd" d="${d.faixa2}"/>` : '');
        el.dataset.papel = '';
    }
    /** Mede todas e depois escreve todas: leituras e escritas não se misturam. */
    function desenhar(els) {
        const medidas = [];
        for (const el of els) {
            const m = medir(el);
            if (m)
                medidas.push(m);
        }
        for (const m of medidas)
            escrever(m);
    }
    const io = new IntersectionObserver(entradas => {
        const agora = [];
        for (const e of entradas) {
            const est = estados.get(e.target);
            if (!est)
                continue;
            est.visivel = e.isIntersecting;
            if (est.visivel)
                agora.push(e.target);
        }
        desenhar(agora);
    }, { rootMargin: '300px 0px' });
    const ro = new ResizeObserver(entradas => desenhar(entradas.map(e => e.target)));
    function registrar(el) {
        if (estados.has(el))
            return;
        estados.set(el, { tipo: el.matches(SELETOR_DO_PAPEL) ? 'papel' : 'recorte', visivel: false, w: 0, h: 0, desenhado: false });
        ro.observe(el);
        io.observe(el);
    }
    function esquecer(el) {
        if (!estados.has(el))
            return;
        estados.delete(el);
        ro.unobserve(el);
        io.unobserve(el);
    }
    function varrer(no, fn) {
        if (no.nodeType !== 1 || no instanceof SVGElement)
            return; // os svg (filtros e papéis) são nossos
        const el = no;
        if (el.matches(SELETOR_DE_TUDO))
            fn(el);
        el.querySelectorAll(SELETOR_DE_TUDO).forEach(fn);
    }
    const mo = new MutationObserver(registros => {
        for (const r of registros) {
            r.addedNodes.forEach(n => varrer(n, registrar));
            // Nó movido (removido e posto de volta) continua ligado; só o que saiu de vez é esquecido.
            r.removedNodes.forEach(n => varrer(n, el => { if (!el.isConnected)
                esquecer(el); }));
        }
    });
    mo.observe(raiz, { childList: true, subtree: true });
    varrer(raiz, registrar);
    // Modo leve e movimento reduzido: sem tinta seca e sem entrada escalonada.
    const html = doc.documentElement;
    const reduzido = janela.matchMedia('(prefers-reduced-motion: reduce)');
    const aplicarModoLeve = () => {
        const leve = html.classList.contains('modo-leve') || html.hasAttribute('data-modo-leve') || reduzido.matches;
        for (const p of ['--mc-seca', '--mc-seca-forte', '--mc-entra-nome']) {
            if (leve)
                html.style.setProperty(p, 'none');
            else
                html.style.removeProperty(p);
        }
    };
    aplicarModoLeve();
    const moLeve = new MutationObserver(aplicarModoLeve);
    moLeve.observe(html, { attributes: true, attributeFilter: ['class', 'data-modo-leve'] });
    reduzido.addEventListener('change', aplicarModoLeve);
    desligarAtual = () => {
        mo.disconnect();
        moLeve.disconnect();
        io.disconnect();
        ro.disconnect();
        reduzido.removeEventListener('change', aplicarModoLeve);
        for (const p of ['--mc-seca', '--mc-seca-forte', '--mc-entra-nome'])
            html.style.removeProperty(p);
        raiz.querySelectorAll('[data-papel]').forEach(el => {
            el.querySelector(':scope > svg.mc-pf')?.remove();
            el.removeAttribute('data-papel');
        });
        raiz.querySelectorAll(SELETOR_DO_RECORTE).forEach(el => el.style.removeProperty('--corte'));
        if (!existente)
            filtros.remove();
        desligarAtual = null;
    };
    return desligarAtual;
}
