/**
 * Pintura do papel em canvas 2D, sem DOM: roda num worker (OffscreenCanvas) ou, sem ele, no próprio documento.
 *
 * Reproduz a imagem da prancha v10 sem filtros SVG:
 * - massa com sombra (`shadowBlur`, os dois `drop-shadow` da v10);
 * - faixa de tinta e segunda faixa (painéis grandes);
 * - tinta seca: uma máscara de ruído fractal com o mesmo limiar das matrizes de cor de `#seca` e `#seca-forte`
 *   (alfa = 3,4 − 5·ruído e 4,2 − 7·ruído), aplicada por `destination-in`.
 *
 * As funções daqui são serializadas com `toString()` para montar o worker: não podem importar nada nem usar nomes
 * de fora delas além das outras funções deste arquivo, que vão juntas.
 */
/** Ruído fractal de valor, tileável, com alfa = clamp(a − b·ruído). Lado em px CSS; `escala` é o tamanho da célula. */
export function ruidoSeco(criar, lado, escala, oitavas, a, b, semente) {
    let s = semente % 2147483647 || 7;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const n = Math.max(2, Math.round(lado / escala));
    const grades = [];
    for (let o = 0; o < oitavas; o++) {
        const m = n << o, g = new Float32Array(m * m);
        for (let i = 0; i < g.length; i++)
            g[i] = rnd();
        grades.push(g);
    }
    const c = criar(lado, lado), ctx = c.getContext('2d');
    const img = ctx.createImageData(lado, lado), px = img.data;
    const suave = (t) => t * t * (3 - 2 * t);
    for (let y = 0; y < lado; y++)
        for (let x = 0; x < lado; x++) {
            let v = 0, amp = 0.5, soma = 0;
            for (let o = 0; o < oitavas; o++) {
                const m = n << o, g = grades[o], fx = (x / lado) * m, fy = (y / lado) * m;
                const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = suave(fx - x0), ty = suave(fy - y0);
                const x1 = (x0 + 1) % m, y1 = (y0 + 1) % m;
                const a00 = g[y0 * m + x0], a10 = g[y0 * m + x1], a01 = g[y1 * m + x0], a11 = g[y1 * m + x1];
                v += amp * ((a00 * (1 - tx) + a10 * tx) * (1 - ty) + (a01 * (1 - tx) + a11 * tx) * ty);
                soma += amp;
                amp *= 0.5;
            }
            // O ruído de valor espalha menos que o fractalNoise do SVG: estica em volta de 0,5 para chegar perto.
            const r = 0.5 + (v / soma - 0.5) * 1.45;
            const alfa = Math.max(0, Math.min(1, a - b * r));
            const k = (y * lado + x) * 4;
            px[k] = px[k + 1] = px[k + 2] = 255;
            px[k + 3] = Math.round(alfa * 255);
        }
    ctx.putImageData(img, 0, 0);
    return c;
}
/** Pinta um papel e devolve a tela pronta. `ruidos` guarda as máscaras entre pedidos. */
export function pintarPapel(criar, p, ruidos) {
    const W = p.w + 2 * p.margem, H = p.h + 2 * p.margem;
    const tela = criar(Math.ceil(W * p.dpr), Math.ceil(H * p.dpr));
    const ctx = tela.getContext('2d');
    const base = (c) => { c.setTransform(p.dpr, 0, 0, p.dpr, p.margem * p.dpr, p.margem * p.dpr); };
    base(ctx);
    if (!p.acesa) {
        const massa = new Path2D(p.papel);
        ctx.fillStyle = p.cores.papel;
        ctx.shadowColor = p.cores.sombra;
        if (p.leve) {
            ctx.shadowOffsetY = 8 * p.dpr;
            ctx.shadowBlur = 14 * p.dpr;
            ctx.fill(massa);
        }
        else {
            ctx.shadowOffsetY = 16 * p.dpr;
            ctx.shadowBlur = 24 * p.dpr;
            ctx.fill(massa);
            ctx.shadowOffsetY = 2 * p.dpr;
            ctx.shadowBlur = 2 * p.dpr;
            ctx.fill(massa);
        }
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
    }
    // Cada faixa vai numa camada própria, recortada pela máscara de tinta seca, e depois sobre a tela.
    const faixa = (d, cor, opacidade, mascara) => {
        const camada = criar(tela.width, tela.height), c = camada.getContext('2d');
        base(c);
        c.fillStyle = cor;
        c.fill(new Path2D(d), 'evenodd');
        if (p.seca && mascara) {
            c.globalCompositeOperation = 'destination-in';
            const padrao = c.createPattern(mascara, 'repeat');
            if (padrao) {
                c.setTransform(p.dpr, 0, 0, p.dpr, 0, 0);
                c.fillStyle = padrao;
                c.fillRect(0, 0, W, H);
            }
        }
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = opacidade;
        ctx.drawImage(camada, 0, 0);
        ctx.restore();
    };
    if (p.seca && !ruidos.seca)
        ruidos.seca = ruidoSeco(criar, 256, 10, 3, 3.4, 5, 5);
    if (p.seca && !ruidos.forte && p.faixa2)
        ruidos.forte = ruidoSeco(criar, 256, 25, 2, 4.2, 7, 9);
    faixa(p.faixa, p.acesa ? p.cores.sinal : p.cores.tinta, 1, ruidos.seca);
    if (p.faixa2 && !p.acesa)
        faixa(p.faixa2, p.cores.tinta, 0.45, ruidos.forte);
    return tela;
}
/** O código do worker: recebe `PedidoDePintura`, devolve `{ id, blob }` (PNG). */
export function codigoDoTrabalhador() {
    return `${ruidoSeco.toString()}\n${pintarPapel.toString()}\n`
        + `const ruidos = {};\nconst criar = (w, h) => new OffscreenCanvas(Math.max(1, w), Math.max(1, h));\n`
        + `self.onmessage = async (e) => { const p = e.data; try { const t = ${pintarPapel.name}(criar, p, ruidos); `
        + `const blob = await t.convertToBlob({ type: 'image/png' }); self.postMessage({ id: p.id, blob }); } `
        + `catch (err) { self.postMessage({ id: p.id, blob: null }); } };`;
}
