/**
 * Geometria do recorte e do papel (identidade da Mesa, prancha v10). Puro: sem DOM.
 * A sequência de sorteios é a da prancha: a mesma semente dá o mesmo desenho.
 */
/** Semente estável a partir de um texto. */
export function semente(txt) {
    let h = 7;
    for (const c of txt)
        h = (h * 31 + c.charCodeAt(0)) % 9973;
    return h || 7;
}
/** Gerador pseudoaleatório determinístico (0 a 1) a partir de uma semente. */
export function aleatorio(seed) {
    seed = seed * 7919 % 2147483647 || 7;
    return () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
}
/**
 * Polígono de 12 vértices em px: cada canto é cortado num ângulo próprio (alguns quase inteiros)
 * e cada lado tem um vértice no meio levemente fora da reta.
 */
export function cortarRecorte(w, h, s, { canto = 8, desvio = 2 } = {}) {
    const r = aleatorio(s), u = (a, b) => a + r() * (b - a), c = () => canto * (r() < .3 ? u(.05, .3) : u(.45, 1)), j = () => u(0, desvio);
    const tl = c(), tr = c(), br = c(), bl = c();
    return [
        [j(), tl * u(.6, 1.4)], [tl * u(.6, 1.4), j()],
        [w * u(.3, .7), j() * .8],
        [w - tr * u(.6, 1.4), j()], [w - j(), tr * u(.6, 1.4)],
        [w - j() * .8, h * u(.35, .65)],
        [w - j(), h - br * u(.6, 1.4)], [w - br * u(.6, 1.4), h - j()],
        [w * u(.3, .7), h - j() * .8],
        [bl * u(.6, 1.4), h - j()], [j(), h - bl * u(.6, 1.4)],
        [j() * .8, h * u(.35, .65)],
    ];
}
/** `polygon(Xpx Ypx, ...)` com uma casa decimal, para `clip-path`. */
export function poligonoCss(pts) {
    return `polygon(${pts.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(',')})`;
}
/** Regras do recorte de uma peça (botão, tarja, item): o polígono e o giro leve, em graus. */
export function corteDaPeca(w, h, s) {
    const pts = cortarRecorte(w, h, s, { canto: Math.min(h * .3, 11), desvio: Math.min(2.5, h / 12) });
    return { corte: poligonoCss(pts), giro: Number((aleatorio(s + 3)() * 3 - 1.5).toFixed(2)) };
}
/**
 * Borda rasgada de uma capa (o `#rasgo-p` da v10 sem filtro): um ponto a cada ~3,5 px em volta do retângulo,
 * recuado 1,5 px, com uma onda curta de ±1 px e um serrilhado fino por cima. Cantos quase retos.
 */
export function corteRasgado(w, h, s) {
    const r = aleatorio(s), recuo = 1.5, amp = 1;
    // Ruído 1D suave: valores sorteados a cada ~9 px, interpolados.
    const passo = 9, n = Math.ceil((2 * (w + h)) / passo) + 2, nos = Array.from({ length: n }, () => r() * 2 - 1);
    const ruido = (t) => { const i = Math.floor(t / passo), f = t / passo - i, a = nos[i % n], b = nos[(i + 1) % n], k = f * f * (3 - 2 * f); return a + (b - a) * k + (r() - .5) * .9; };
    const pts = [];
    const lado = (x0, y0, x1, y1, nx, ny, t0) => {
        const comp = Math.hypot(x1 - x0, y1 - y0), q = Math.max(2, Math.round(comp / 3.5));
        for (let i = 0; i < q; i++) {
            const f = i / q, d = recuo + amp * ruido(t0 + f * comp);
            pts.push([x0 + (x1 - x0) * f + nx * d, y0 + (y1 - y0) * f + ny * d]);
        }
    };
    lado(0, 0, w, 0, 0, 1, 0);
    lado(w, 0, w, h, -1, 0, w);
    lado(w, h, 0, h, 0, -1, w + h);
    lado(0, h, 0, 0, 1, 0, 2 * w + h);
    return poligonoCss(pts);
}
/**
 * Densifica o polígono em pontos (com a normal para dentro e a distância ao vértice), com uma onda
 * bem leve no meio dos lados e nenhuma perto dos vértices.
 */
export function contornoRecorte(r, vs, amp) {
    const pts = [], N = vs.length;
    for (let i = 0; i < N; i++) {
        const [ax, ay] = vs[i], [bx, by] = vs[(i + 1) % N], dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len, ny = dx / len, n = Math.max(1, Math.round(len / 16)), ph = r() * 6.28;
        for (let k = 0; k < n; k++) {
            const t = k / n, cd = Math.min(t, 1 - t) * len, e = Math.min(1, cd / 26);
            const o = amp * e * (Math.sin(t * 6.28 * (len / 160) + ph) * .8 + (r() - .5) * .25);
            pts.push({ x: ax + dx * t + nx * o, y: ay + dy * t + ny * o, nx, ny, c: k === 0 ? 0 : cd });
        }
    }
    // nos vértices, a normal é a média dos dois lados
    pts.forEach((p, i) => {
        if (p.c === 0) {
            const q = pts[(i - 1 + pts.length) % pts.length], mx = p.nx + q.nx, my = p.ny + q.ny, l = Math.hypot(mx, my) || 1;
            p.nx = mx / l;
            p.ny = my / l;
        }
    });
    return pts;
}
const f1 = (n) => n.toFixed(1);
/** Caminho SVG `d` com segmentos retos. */
export const reto = (pts) => 'M' + pts.map(([x, y]) => `${f1(x)},${f1(y)}`).join('L') + 'Z';
/** Faixa de tinta: entre o contorno e uma cópia recuada por uma largura que varia, mais grossa nos cantos. */
export function faixaReta(r, pts, base, recuo) {
    const ph1 = r() * 6.28, ph2 = r() * 6.28, N = pts.length;
    const larg = pts.map((p, i) => base * (.6 + .4 * Math.sin(i / N * 6.28 * 3 + ph1) + .25 * Math.sin(i / N * 6.28 * 7 + ph2)) + base * .9 * Math.max(0, 1 - p.c / 18));
    const fora = pts.map(p => [p.x + p.nx * recuo, p.y + p.ny * recuo]);
    const dentro = pts.map((p, i) => [p.x + p.nx * (recuo + Math.max(.5, larg[i])), p.y + p.ny * (recuo + Math.max(.5, larg[i]))]).reverse();
    return reto(fora) + reto(dentro);
}
/** O miolo de `papel(el)` da v10. `leve` vale para cartões pequenos (canto e faixa menores, sem segunda faixa). */
export function desenhoDoPapel(w, h, s, { leve = false } = {}) {
    const m = 2, k = Math.min(w, h);
    const vs = cortarRecorte(w - 2 * m, h - 2 * m, s, { canto: Math.min(leve ? 11 : 15, k / 5), desvio: 2.2 }).map(([x, y]) => [x + m, y + m]);
    const r = aleatorio(s + 1), pts = contornoRecorte(r, vs, Math.min(1.6, k / 40));
    const papel = reto(pts.map(p => [p.x, p.y]));
    const faixa = faixaReta(r, pts, leve ? 1.7 : 2.4, 0);
    const faixa2 = leve ? null : faixaReta(r, pts, .9, 7);
    return { margem: m, papel, faixa, faixa2 };
}
