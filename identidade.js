// A identidade de recorte da plataforma (Fase 11 da Mesa, RC18): tema da plataforma (avulso e embutido, seguindo a Mesa
// pelo localStorage) e o desenho dos papéis e recortes. Carregado no <head>, para o tema valer antes da primeira pintura.
import { aplicarTemaDaPlataforma, iniciarIdentidade, lerTemaDaPlataforma, observarTemaDaPlataforma } from './vendor/mesa-core/index.js';

const raiz = document.documentElement;
const armazenamento = (() => {
    try { return window.localStorage; } catch { return { getItem: () => null }; }
})();

aplicarTemaDaPlataforma(raiz, lerTemaDaPlataforma(armazenamento));
observarTemaDaPlataforma(window, armazenamento, tema => aplicarTemaDaPlataforma(raiz, tema));
iniciarIdentidade();
