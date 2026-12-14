/**
 * O recorte ativo de filtros e abas desliza do item antigo para o novo (identidade da Mesa, movimento).
 *
 * Um só `MutationObserver` de atributo (`aria-pressed`) na raiz: quando, no mesmo grupo, um item perde e outro ganha
 * o `aria-pressed="true"`, um fantasma de osso (`.mc-deslize`) sai do lugar do antigo e assenta no novo (FLIP, só
 * `transform`). Enquanto isso, o `::before` do novo fica escondido (`data-mc-chegando`). O fantasma vai no fim do
 * grupo com `z-index: -1`: fica sob o texto dos itens e some ao chegar.
 */
export const SELETOR_DO_GRUPO = '.mc-filtros, .mc-abas';
export const SELETOR_DO_ITEM = '.mc-filtros button, .mc-abas > .mc-botao-leve';
const DURACAO = 320;
/** O FLIP: onde o fantasma começa, relativo ao item novo (deslocamento e escala). */
export function inicioDoDeslize(a, b) {
    const sx = b.width ? a.width / b.width : 1, sy = b.height ? a.height / b.height : 1;
    return `translate(${(a.left - b.left).toFixed(1)}px, ${(a.top - b.top).toFixed(1)}px) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
}
export function ligarDeslize(raiz) {
    const doc = raiz.ownerDocument, janela = doc.defaultView;
    const reduzido = janela.matchMedia('(prefers-reduced-motion: reduce)');
    const emCurso = new WeakMap();
    const acabar = (grupo) => {
        const c = emCurso.get(grupo);
        if (!c)
            return;
        c.anim?.cancel();
        c.fantasma.remove();
        c.novo.removeAttribute('data-mc-chegando');
        emCurso.delete(grupo);
    };
    function deslizar(grupo, velho, novo) {
        acabar(grupo);
        const a = velho.getBoundingClientRect(), b = novo.getBoundingClientRect(), g = grupo.getBoundingClientRect();
        if (!a.width || !b.width || typeof novo.animate !== 'function')
            return;
        if (janela.getComputedStyle(grupo).position === 'static')
            grupo.style.position = 'relative';
        const fantasma = doc.createElement('span');
        fantasma.className = 'mc-deslize';
        fantasma.setAttribute('aria-hidden', 'true');
        const corte = novo.style.getPropertyValue('--corte');
        fantasma.style.cssText = `left:${b.left - g.left - grupo.clientLeft + grupo.scrollLeft}px;top:${b.top - g.top - grupo.clientTop + grupo.scrollTop}px;width:${b.width}px;height:${b.height}px;${corte ? `clip-path:${corte};` : ''}`;
        grupo.append(fantasma);
        novo.setAttribute('data-mc-chegando', '');
        const anim = fantasma.animate([{ transform: inicioDoDeslize(a, b) }, { transform: 'none' }], { duration: DURACAO, easing: 'cubic-bezier(.2, .7, .2, 1)' });
        emCurso.set(grupo, { fantasma, novo, anim });
        anim.onfinish = () => { if (emCurso.get(grupo)?.anim === anim)
            acabar(grupo); };
    }
    const mo = new MutationObserver(registros => {
        if (reduzido.matches)
            return;
        const saiu = new Map(), entrou = new Map();
        for (const r of registros) {
            const el = r.target;
            if (el.nodeType !== 1 || !el.matches(SELETOR_DO_ITEM))
                continue;
            const grupo = el.parentElement?.closest(SELETOR_DO_GRUPO);
            if (!grupo)
                continue;
            const agora = el.getAttribute('aria-pressed') === 'true', antes = r.oldValue === 'true';
            if (agora && !antes)
                entrou.set(grupo, el);
            else if (!agora && antes)
                saiu.set(grupo, el);
        }
        for (const [grupo, novo] of entrou) {
            const velho = saiu.get(grupo);
            if (velho?.isConnected && novo.isConnected)
                deslizar(grupo, velho, novo);
        }
    });
    mo.observe(raiz, { attributes: true, attributeFilter: ['aria-pressed'], attributeOldValue: true, subtree: true });
    return () => {
        mo.disconnect();
        raiz.querySelectorAll('.mc-deslize').forEach(f => f.remove());
        raiz.querySelectorAll('[data-mc-chegando]').forEach(el => el.removeAttribute('data-mc-chegando'));
    };
}
