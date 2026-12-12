// A ligação do Jukebox com a casca da Mesa (`?casca=1`, ver Atlas/docs/PLATAFORMA.md §13): aplica os tokens da plataforma
// (avulso e embutido) e, quando embutido, esconde o cabeçalho e o fundo próprios, publica título e ações na barra da Mesa,
// atende `casca.navegar` e repassa o Ctrl K.
import { conectarACasca, ehEmbutidoNaCasca, tokensDaPlataforma } from './vendor/mesa-core/index.js';
import { getAllSongStates } from './song-state.mjs';
import { getActiveSceneId, getScenesSnapshot } from './scenes.js';
import { pedidoDeCena, pedidoDeEfeito } from './mesa.js';
import { montarAcoes, montarSubtitulo, atenderAcao, atenderNavegacao } from './casca-estado.mjs';

export const embutido = ehEmbutidoNaCasca();

for (const [nome, valor] of Object.entries(tokensDaPlataforma())) {
    document.documentElement.style.setProperty(nome, valor);
}

const aberto = id => document.getElementById(id)?.classList.contains('active') === true;
const clicar = id => document.getElementById(id)?.click();

let conexao = null;
let menu = null;
let enviarAgendado = false;

function estadoAtual() {
    const estados = getAllSongStates();
    const idCena = getActiveSceneId();
    return {
        faixas: estados.length,
        tocando: estados.filter(s => s.status === 'playing').length,
        cenaAtiva: idCena ? (getScenesSnapshot().find(c => c.id === idCena)?.name ?? null) : null,
        noPlayer: document.querySelectorAll('#track-list > *').length,
        playerAberto: aberto('player-container'),
        cenasAbertas: aberto('scene-panel'),
        atalhosAbertos: aberto('hotkey-panel'),
        menuAberto: menu !== null,
    };
}

function enviar() {
    enviarAgendado = false;
    if (!conexao) return;
    const estado = estadoAtual();
    conexao.titulo('Som', montarSubtitulo(estado));
    conexao.acoes(montarAcoes(estado));
}

function agendarEnvio() {
    if (!conexao || enviarAgendado) return;
    enviarAgendado = true;
    queueMicrotask(enviar);
}

function fecharMenu() {
    if (!menu) return;
    menu.remove();
    menu = null;
    document.removeEventListener('pointerdown', foraDoMenu, true);
    document.removeEventListener('keydown', teclaDoMenu, true);
    agendarEnvio();
}
function foraDoMenu(e) { if (menu && !menu.contains(e.target)) fecharMenu(); }
function teclaDoMenu(e) { if (e.key === 'Escape') fecharMenu(); }

const ITENS_DA_BIBLIOTECA = [
    ['upload-song-btn', 'Enviar música'],
    ['save-preset-btn', 'Salvar preset'],
    ['load-preset-btn', 'Carregar preset'],
    ['load-sample-btn', 'Presets padrão'],
];

function posicionarMenuBiblioteca(el) {
    try {
        const botao = window.parent?.document?.querySelector('[data-testid="acao-gerenciar"]');
        const quadro = window.frameElement;
        if (botao && quadro) {
            const b = botao.getBoundingClientRect();
            const q = quadro.getBoundingClientRect();
            const largura = el.offsetWidth || 195;
            const left = Math.max(12, Math.min(b.left - q.left, window.innerWidth - largura - 12));
            el.style.left = `${Math.round(left)}px`;
            el.style.right = 'auto';
        }
    } catch {
        // Cross-origin host frame: keep CSS fallback.
    }
}

function alternarMenu() {
    if (menu) { fecharMenu(); return; }
    menu = document.createElement('div');
    menu.className = 'mc-menu casca-menu-biblioteca';
    menu.setAttribute('role', 'menu');
    for (const [id, rotulo] of ITENS_DA_BIBLIOTECA) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'mc-menu__item';
        item.setAttribute('role', 'menuitem');
        item.textContent = rotulo;
        item.addEventListener('click', () => { fecharMenu(); clicar(id); });
        menu.appendChild(item);
    }
    document.body.appendChild(menu);
    posicionarMenuBiblioteca(menu);
    document.addEventListener('pointerdown', foraDoMenu, true);
    document.addEventListener('keydown', teclaDoMenu, true);
    agendarEnvio();
}

function iniciar() {
    document.documentElement.dataset.casca = '1';

    const comandos = {
        player: () => window.showPlayer?.(),
        cenas: () => clicar('show-scenes-button'),
        atalhos: () => window.toggleHotkeyPanel?.(),
        ajustes: () => clicar('settings-button'),
        gerenciar: alternarMenu,
    };
    const pedidos = { pedidoDeCena, pedidoDeEfeito, cenasAbertas: () => aberto('scene-panel'), abrirCenas: () => clicar('show-scenes-button') };
    conexao = conectarACasca({
        app: 'jukebox',
        aoNavegar: ref => { atenderNavegacao(ref, pedidos); agendarEnvio(); },
        aoAcao: id => { atenderAcao(id, comandos); agendarEnvio(); },
        aoOla: agendarEnvio,
    });

    for (const evento of ['songsUpdated', 'scenesUpdated', 'sceneActivated', 'playbackUpdated']) document.addEventListener(evento, agendarEnvio);
    const observador = new MutationObserver(agendarEnvio);
    for (const id of ['player-container', 'scene-panel', 'hotkey-panel']) {
        const el = document.getElementById(id);
        if (el) observador.observe(el, { attributes: true, attributeFilter: ['class'] });
    }
    const lista = document.getElementById('track-list');
    if (lista) observador.observe(lista, { childList: true });
    enviar();
}

if (embutido) iniciar();
