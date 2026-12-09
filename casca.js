// A ligação do Jukebox com a casca da Mesa (`?casca=1`, ver Atlas/docs/PLATAFORMA.md §13): esconde o cabeçalho e o fundo próprios,
// publica o título e as ações do espaço Som na barra da Mesa, atende `casca.navegar` e repassa o Ctrl K. Avulso, não faz nada.
import { conectarACasca, ehEmbutidoNaCasca, tokensDaPlataforma } from './vendor/mesa-core/index.js';
import { getAllSongStates } from './song-state.mjs';
import { getActiveSceneId, getScenesSnapshot } from './scenes.js';
import { pedidoDeCena, pedidoDeEfeito } from './mesa.js';
import { montarAcoes, montarSubtitulo, atenderAcao, atenderNavegacao } from './casca-estado.mjs';

export const embutido = ehEmbutidoNaCasca();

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
    document.addEventListener('pointerdown', foraDoMenu, true);
    document.addEventListener('keydown', teclaDoMenu, true);
    agendarEnvio();
}

function iniciar() {
    document.documentElement.dataset.casca = '1';
    for (const [nome, valor] of Object.entries(tokensDaPlataforma())) document.documentElement.style.setProperty(nome, valor);
    const estilo = document.createElement('link');
    estilo.rel = 'stylesheet';
    estilo.href = './vendor/mesa-core/estilo-base.css';
    document.head.appendChild(estilo);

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
