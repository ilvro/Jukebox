/**
 * Papel e recorte desenhados no DOM (identidade da Mesa, ficha RC4). DOM vanilla, sem Preact:
 * serve a qualquer aplicativo com uma chamada, `iniciarIdentidade()`.
 *
 * - Injeta uma vez os filtros SVG `#rasgo` e `#rasgo-p` (para peças pequenas dos apps; o papel não os usa mais).
 * - Em cada papel (`SELETOR_DO_PAPEL`) põe uma camada `.mc-pf` com o bitmap da massa e das faixas de tinta.
 * - Em cada peça de recorte (`SELETOR_DO_RECORTE`) põe `--corte` (e `--giro`, nas peças que giram).
 *
 * - Liga o deslize do recorte ativo em filtros e abas (`deslize.ts`).
 * - Em `.mc-rasgado` e `.mc-cartao__capa` põe em `--corte` uma borda rasgada (polígono denso, sem filtro).
 *
 * Desempenho: cada papel é ASSADO num bitmap. Um worker (OffscreenCanvas, `papel-pintura.ts`) pinta massa, faixas,
 * tinta seca e sombra, com as cores do tema já resolvidas, e devolve um PNG (`blob:`); a página mostra um `<img>`
 * comum. Rolar e animar não recalculam filtro nenhum (no WebKitGTK os filtros SVG rodam na CPU, a cada repintura).
 * Trocar de tema redesenha.
 * Um `MutationObserver` (em lote, por quadro), um `ResizeObserver` e um `IntersectionObserver` para a página inteira.
 * Só desenha o que está à vista e só redesenha quando o tamanho muda `LIMIAR_DE_REDESENHO` px ou mais. A camada é
 * `position: absolute` com `inset: 0`, então não altera o tamanho do papel e não dispara o `ResizeObserver`.
 * No Modo leve e com `prefers-reduced-motion`, a faixa fica sem a tinta seca e a entrada escalonada some.
 */
import { corteDaPeca, corteRasgado, desenhoDoPapel, semente } from './recorte.js';
import { codigoDoTrabalhador, pintarPapel } from './papel-pintura.js';
import { ligarDeslize } from './deslize.js';
/** Elementos que ganham papel com faixa de tinta (o gabarito é `.papel` da v10). */
export const SELETOR_DO_PAPEL = '.mc-papel, .mc-painel, .mc-menu, .mc-dialogo, .mc-aviso, .mc-cartao';
/** Elementos que ganham recorte (`.recorte`, `.corta` e os filtros da v10). */
export const SELETOR_DO_RECORTE = '.mc-botao, .mc-tarja, .mc-num, .mc-campo, .mc-seletor, .mc-abas > .mc-botao-leve, .mc-filtros button, .mc-cartao__capa, .mc-rasgado';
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
  <filter id="rasgo-p" x="-8%" y="-15%" width="116%" height="130%" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency=".06" numOctaves="3" seed="8" result="n"/>
    <feDisplacementMap in="SourceGraphic" in2="n" scale="4.5" xChannelSelector="R" yChannelSelector="G"/>
  </filter>
</defs>`;
/** Margem do bitmap em volta do papel, para a sombra caber. */
const MARGEM_DA_SOMBRA = 44;
// ---------- Pintura fora do thread principal ----------
// Um worker (OffscreenCanvas) pinta o papel e devolve o PNG; sem worker, a mesma função pinta no documento.
let trabalhador;
let proximoId = 1;
const esperando = new Map();
const ruidosLocais = {};
function obterTrabalhador() {
    if (trabalhador !== undefined)
        return trabalhador;
    trabalhador = null;
    try {
        if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined')
            return null;
        const url = URL.createObjectURL(new Blob([codigoDoTrabalhador()], { type: 'text/javascript' }));
        const w = new Worker(url);
        w.onmessage = (e) => { esperando.get(e.data.id)?.(e.data.blob); esperando.delete(e.data.id); };
        // Se o worker falhar (CSP, navegador antigo), o que estava pendente e o resto passam a ser pintados aqui.
        w.onerror = () => { trabalhador = null; for (const [, f] of esperando)
            f(null); esperando.clear(); };
        trabalhador = w;
    }
    catch {
        trabalhador = null;
    }
    return trabalhador;
}
async function pintarAqui(p) {
    const criar = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; };
    const t = pintarPapel(criar, { ...p, id: 0 }, ruidosLocais);
    return new Promise(res => t.toBlob(res));
}
/** Pinta o papel (no worker, se der) e devolve um `blob:` PNG, ou `null`. */
async function pintar(p) {
    let blob = null;
    const w = obterTrabalhador();
    if (w) {
        const id = proximoId++;
        blob = await new Promise(res => { esperando.set(id, res); w.postMessage({ ...p, id }); });
    }
    if (!blob)
        blob = await pintarAqui(p);
    return blob ? URL.createObjectURL(blob) : null;
}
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
    /** Os registrados, para redesenhar todos quando o tema muda. */
    const registrados = new Set();
    const html = doc.documentElement;
    const reduzido = janela.matchMedia('(prefers-reduced-motion: reduce)');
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
        let estatico = false, cores = null;
        if (est.tipo === 'papel') {
            const cs = janela.getComputedStyle(h), v = (n) => cs.getPropertyValue(n).trim();
            estatico = !est.desenhado && cs.position === 'static';
            cores = { papel: v('--papel-cor') || v('--massa') || '#1a1d1e', tinta: v('--tinta') || 'rgba(236,233,226,.66)', sombra: v('--sombra-cor') || 'rgba(0,0,0,.55)', sinal: v('--sinal') || '#c63f2c' };
        }
        return { el: h, est, w, h: alt, texto: h.textContent ?? '', estatico, cores };
    }
    function escrever(m) {
        const { el, est, w, h, texto } = m;
        est.w = w;
        est.h = h;
        est.desenhado = true;
        if (est.tipo === 'recorte') {
            const s = sementeDoRecorte(el.dataset.semente, texto);
            if (el.matches('.mc-cartao__capa, .mc-rasgado')) {
                el.style.setProperty('--corte', corteRasgado(w, h, s));
                return;
            }
            const { corte, giro } = corteDaPeca(w, h, s);
            el.style.setProperty('--corte', corte);
            if (el.matches(SELETOR_DO_GIRO) && !el.style.getPropertyValue('--giro'))
                el.style.setProperty('--giro', `${giro}deg`);
            return;
        }
        const leve = el.matches(SELETOR_DO_LEVE);
        const s = sementeDoPapel(el.dataset.semente, texto, w);
        const d = desenhoDoPapel(w, h, s, { leve });
        let camada = el.querySelector(':scope > .mc-pf');
        if (!camada) {
            camada = doc.createElement('div');
            camada.setAttribute('aria-hidden', 'true');
            el.prepend(camada);
        }
        if (m.estatico)
            el.style.position = 'relative';
        camada.className = leve ? 'mc-pf mc-pf--leve' : 'mc-pf';
        const seca = html.style.getPropertyValue('--mc-seca') !== 'none';
        const acesa = el.matches('.mc-cartao');
        const vez = ++est.vez;
        const pedido = { w, h, margem: MARGEM_DA_SOMBRA, dpr: Math.min(2, janela.devicePixelRatio || 1), papel: d.papel, faixa: d.faixa, faixa2: d.faixa2, cores: m.cores, leve, seca, acesa: false };
        const pedidos = acesa ? [pedido, { ...pedido, acesa: true }] : [pedido];
        void Promise.all(pedidos.map(pintar)).then(async (urls) => {
            if (est.vez !== vez || !camada.isConnected) {
                urls.forEach(u => u && URL.revokeObjectURL(u));
                return;
            }
            const M = MARGEM_DA_SOMBRA, estilo = `left:${-M}px;top:${-M}px;width:${w + 2 * M}px;height:${h + 2 * M}px`;
            const imgs = urls.map((u, i) => {
                if (!u)
                    return null;
                const img = doc.createElement('img');
                img.className = i ? 'mc-pf__acesa' : 'mc-pf__img';
                img.alt = '';
                img.decoding = 'async';
                img.setAttribute('style', estilo);
                img.src = u;
                return img;
            }).filter((i) => !!i);
            // Decodifica antes de trocar: o papel antigo só sai quando o novo já pode ser mostrado (sem quadro vazio).
            await Promise.all(imgs.map(i => i.decode().catch(() => undefined)));
            if (est.vez !== vez || !camada.isConnected) {
                urls.forEach(u => u && URL.revokeObjectURL(u));
                return;
            }
            for (const u of est.urls)
                URL.revokeObjectURL(u);
            est.urls = urls.filter((u) => !!u);
            const primeira = !('papel' in el.dataset);
            camada.classList.toggle('mc-pf--surge', primeira);
            camada.replaceChildren(...imgs);
            if (!est.urls.length)
                return;
            // A reserva em CSS (fio e sombra) só sai quando o bitmap já está pronto e, na primeira vez, já apareceu: nada pisca.
            if (primeira && !reduzido.matches)
                janela.setTimeout(() => { if (est.vez === vez)
                    el.dataset.papel = ''; }, 300);
            else
                el.dataset.papel = '';
        });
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
        registrados.add(el);
        estados.set(el, { tipo: el.matches(SELETOR_DO_PAPEL) ? 'papel' : 'recorte', visivel: false, w: 0, h: 0, desenhado: false, vez: 0, urls: [] });
        ro.observe(el);
        io.observe(el);
    }
    function esquecer(el) {
        if (!estados.has(el))
            return;
        const est = estados.get(el);
        if (est) {
            est.vez++;
            for (const u of est.urls)
                URL.revokeObjectURL(u);
        }
        estados.delete(el);
        registrados.delete(el);
        ro.unobserve(el);
        io.unobserve(el);
    }
    function varrer(no, fn) {
        if (no.nodeType !== 1 || no instanceof SVGElement || no.classList.contains('mc-pf'))
            return; // filtros e camadas de papel são nossos
        const el = no;
        if (el.matches(SELETOR_DE_TUDO))
            fn(el);
        el.querySelectorAll(SELETOR_DE_TUDO).forEach(fn);
    }
    // As mutações são tratadas em lote, uma vez por quadro: telas que mexem muito no DOM (quadro, sessão) não pagam
    // uma varredura por mudança.
    let pendentes = [], agendado = 0;
    const processar = () => {
        agendado = 0;
        const lote = pendentes;
        pendentes = [];
        for (const r of lote) {
            r.addedNodes.forEach(n => { if (n.isConnected)
                varrer(n, registrar); });
            // Nó movido (removido e posto de volta) continua ligado; só o que saiu de vez é esquecido.
            r.removedNodes.forEach(n => varrer(n, el => { if (!el.isConnected)
                esquecer(el); }));
        }
    };
    const mo = new MutationObserver(registros => {
        pendentes.push(...registros);
        if (!agendado)
            agendado = janela.requestAnimationFrame(processar);
    });
    mo.observe(raiz, { childList: true, subtree: true });
    varrer(raiz, registrar);
    // Modo leve e movimento reduzido: sem tinta seca e sem entrada escalonada.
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
    // As cores estão assadas na imagem: tema, modo claro ou Modo leve novos pedem um redesenho de tudo.
    let redesenhoAgendado = 0;
    const redesenharTudo = () => {
        redesenhoAgendado = 0;
        for (const el of registrados) {
            const est = estados.get(el);
            if (est && est.tipo === 'papel')
                est.desenhado = false;
        }
        desenhar([...registrados].filter(el => estados.get(el)?.tipo === 'papel'));
    };
    const moLeve = new MutationObserver(() => {
        aplicarModoLeve();
        if (!redesenhoAgendado)
            redesenhoAgendado = janela.requestAnimationFrame(redesenharTudo);
    });
    moLeve.observe(html, { attributes: true, attributeFilter: ['class', 'data-modo-leve', 'data-tema', 'data-claro'] });
    reduzido.addEventListener('change', aplicarModoLeve);
    const desligarDeslize = ligarDeslize(raiz);
    desligarAtual = () => {
        mo.disconnect();
        moLeve.disconnect();
        io.disconnect();
        ro.disconnect();
        desligarDeslize();
        if (agendado)
            janela.cancelAnimationFrame(agendado);
        if (redesenhoAgendado)
            janela.cancelAnimationFrame(redesenhoAgendado);
        reduzido.removeEventListener('change', aplicarModoLeve);
        for (const p of ['--mc-seca', '--mc-seca-forte', '--mc-entra-nome'])
            html.style.removeProperty(p);
        raiz.querySelectorAll('[data-papel]').forEach(el => {
            el.querySelector(':scope > .mc-pf')?.remove();
            el.removeAttribute('data-papel');
        });
        raiz.querySelectorAll(SELETOR_DO_RECORTE).forEach(el => el.style.removeProperty('--corte'));
        if (!existente)
            filtros.remove();
        desligarAtual = null;
    };
    return desligarAtual;
}
