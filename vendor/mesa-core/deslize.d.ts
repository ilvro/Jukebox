/**
 * O recorte ativo de filtros e abas desliza do item antigo para o novo (identidade da Mesa, movimento).
 *
 * Um só `MutationObserver` de atributo (`aria-pressed`) na raiz: quando, no mesmo grupo, um item perde e outro ganha
 * o `aria-pressed="true"`, um fantasma de osso (`.mc-deslize`) sai do lugar do antigo e assenta no novo (FLIP, só
 * `transform`). Enquanto isso, o `::before` do novo fica escondido (`data-mc-chegando`). O fantasma vai no fim do
 * grupo com `z-index: -1`: fica sob o texto dos itens e some ao chegar.
 */
export declare const SELETOR_DO_GRUPO = ".mc-filtros, .mc-abas";
export declare const SELETOR_DO_ITEM = ".mc-filtros button, .mc-abas > .mc-botao-leve";
/** O FLIP: onde o fantasma começa, relativo ao item novo (deslocamento e escala). */
export declare function inicioDoDeslize(a: {
    left: number;
    top: number;
    width: number;
    height: number;
}, b: {
    left: number;
    top: number;
    width: number;
    height: number;
}): string;
export declare function ligarDeslize(raiz: HTMLElement): () => void;
