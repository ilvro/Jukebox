/**
 * Conformidade de acessibilidade do editor montado (FG15). Usa DOM, por isso vive em `fluxos-ui`.
 * Confere rótulos textuais do catálogo, nome acessível da raiz e o modo lista por teclado (Alt+L).
 */
import { montarEditorDeFluxo } from './editor.js';
function coletar(no, saida = []) {
    for (const c of no.children ?? []) {
        saida.push(c);
        coletar(c, saida);
    }
    return saida;
}
export function verificarAcessibilidadeDoEditor(container, catalogo, documento, extras = {}) {
    const falhas = [];
    const falha = (caso, mensagem) => {
        falhas.push({ eixo: 'edicao', caso: `acessibilidade: ${caso}`, mensagem });
    };
    for (const def of catalogo.nos) {
        if (!def.rotulo.trim())
            falha(def.tipo, 'nó do catálogo sem rótulo textual.');
        for (const p of [...def.entradas, ...def.saidas])
            if (!p.rotulo.trim())
                falha(def.tipo, `porta "${p.id}" sem rótulo.`);
        for (const p of def.parametros)
            if (!p.rotulo.trim())
                falha(def.tipo, `parâmetro "${p.chave}" sem rótulo.`);
    }
    const controlador = montarEditorDeFluxo(container, {
        documento,
        catalogo,
        aoSalvar: () => { },
        aoCancelar: () => { },
        ...extras,
    });
    try {
        const raiz = container.children[container.children.length - 1];
        if (raiz?.getAttribute?.('role') !== 'application')
            falha('raiz', 'a raiz do editor precisa de role="application".');
        if (!raiz?.getAttribute?.('aria-label'))
            falha('raiz', 'a raiz do editor precisa de aria-label.');
        const texto = raiz?.textContent ?? '';
        const defs = new Map(catalogo.nos.map((d) => [d.tipo, d]));
        for (const no of documento.nos) {
            const rotulo = no.rotulo ?? defs.get(no.tipo)?.rotulo ?? '';
            if (!rotulo || !texto.includes(rotulo))
                falha(no.id, `o nó "${no.id}" não aparece com rótulo textual no editor.`);
        }
        const lista = coletar(raiz).find((n) => n.classes?.has?.('mf-lista-teclado'));
        if (!lista) {
            falha('lista', 'o modo lista navegável por teclado não existe.');
        }
        else {
            if (!lista.getAttribute('aria-label'))
                falha('lista', 'a lista por teclado precisa de aria-label.');
            raiz.dispatchEvent({
                type: 'keydown',
                key: 'l',
                altKey: true,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                target: raiz,
                preventDefault() { },
                stopPropagation() { },
            });
            const itens = coletar(lista).filter((n) => n.tagName === 'BUTTON' || n.tagName === 'SELECT');
            if (lista.hidden || itens.length === 0)
                falha('lista', 'Alt+L não abriu a lista navegável por teclado.');
            const nomesAusentes = documento.nos.filter((n) => !lista.textContent.includes(n.id));
            if (nomesAusentes.length)
                falha('lista', `nós ausentes da lista: ${nomesAusentes.map((n) => n.id).join(', ')}.`);
        }
    }
    finally {
        controlador.destruir();
    }
    return falhas;
}
