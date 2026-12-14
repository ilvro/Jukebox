// (Só na aparência "novo"; no "classico" aplica os tokens clássicos e nada mais.) A identidade de recorte da plataforma (Fase 11 da Mesa, RC18): tema da plataforma (avulso e embutido, seguindo a Mesa
// pelo localStorage) e o desenho dos papéis e recortes. Carregado no <head>, para o tema valer antes da primeira pintura.
import { TOKENS_CLASSICOS } from './aparencia.mjs';
import { aplicarTemaDaPlataforma, iniciarIdentidade, lerTemaDaPlataforma, observarTemaDaPlataforma } from './vendor/mesa-core/index.js';

const raiz = document.documentElement;
const armazenamento = (() => {
    try { return window.localStorage; } catch { return { getItem: () => null }; }
})();

/** O turquesa da Jukebox como sinal em todo tema (mais escuro no Papel, para ler sobre o papel claro). O perigo guarda o sinal original do tema. */
function aplicarTemaComTurquesa(tema) {
    aplicarTemaDaPlataforma(raiz, tema);
    const claro = raiz.dataset.claro !== undefined;
    raiz.style.setProperty('--perigo', raiz.style.getPropertyValue('--sinal'));
    raiz.style.setProperty('--sinal', claro ? '#0c7f72' : '#14b3ae');
    raiz.style.setProperty('--sinal-texto', claro ? '#ffffff' : '#031413');
}

if (raiz.dataset.aparencia === 'classico') {
    for (const [nome, valor] of Object.entries(TOKENS_CLASSICOS)) raiz.style.setProperty(nome, valor);
} else {
    aplicarTemaComTurquesa(lerTemaDaPlataforma(armazenamento));
    observarTemaDaPlataforma(window, armazenamento, aplicarTemaComTurquesa);
    iniciarIdentidade();
}
