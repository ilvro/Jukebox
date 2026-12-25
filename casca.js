// A ligação do Jukebox com a casca da Mesa (`?casca=1`, ver Atlas/docs/PLATAFORMA.md §13): quando embutido, esconde o cabeçalho e o fundo próprios, publica título e ações na barra da Mesa,
// atende `casca.navegar` e repassa o Ctrl K. O tema e a identidade de recorte vêm de `identidade.js`.
import { conectarACasca, ehEmbutidoNaCasca } from './vendor/mesa-core/index.js';
import { getAllSongStates } from './song-state.mjs';
import { getActiveSceneId, getScenesSnapshot } from './scenes.js';
import { pedidoDeCena, pedidoDeEfeito } from './mesa.js';
import { montarAcoes, montarSubtitulo, atenderAcao, atenderNavegacao } from './casca-estado.mjs';
import { aoMudarSuperficie, ehStudioAtivo } from './superficie.mjs';

export const embutido = ehEmbutidoNaCasca();

const aberto = id => document.getElementById(id)?.classList.contains('active') === true;
const clicar = id => document.getElementById(id)?.click();

let conexao = null;
let menu = null;
let enviarAgendado = false;
let moduloStudioPromessa = null;

function carregarModuloStudio() {
    if (!moduloStudioPromessa) {
        moduloStudioPromessa = import('./studio/editor.js').catch(erro => {
            moduloStudioPromessa = null;
            console.error('[Studio] Não foi possível carregar o editor:', erro);
            return null;
        });
    }
    return moduloStudioPromessa;
}

async function abrirOuAlternarStudio(origem = null) {
    fecharMenu();
    const mod = await carregarModuloStudio();
    if (!mod) return;
    if (mod.estaStudioMontado()) {
        mod.fecharStudio();
    } else {
        mod.abrirStudio({ origem, onFechar: agendarEnvio });
    }
    agendarEnvio();
}

async function garantirBibliotecaAntes(fn) {
    if (ehStudioAtivo()) {
        const mod = await carregarModuloStudio();
        mod?.fecharStudio();
    }
    fn();
}

function iniciarEntradaStudio() {
    document.documentElement.dataset.superficie = ehStudioAtivo() ? 'studio' : 'biblioteca';
    const botaoStudio = document.getElementById('open-studio-button');
    if (botaoStudio) {
        botaoStudio.addEventListener('click', () => {
            void abrirOuAlternarStudio(botaoStudio);
        });
    }
    window.addEventListener('jukebox:abrir-musica-studio', async (evento) => {
        const detalhe = evento instanceof CustomEvent ? evento.detail : null;
        const songId = detalhe?.songId;
        if (!songId) return;
        const mod = await carregarModuloStudio();
        if (!mod || typeof mod.abrirMusicaNoStudio !== 'function') return;
        try {
            await mod.abrirMusicaNoStudio(songId, { origem: detalhe?.origem ?? null, onFechar: agendarEnvio });
        } catch (erro) {
            console.error('[Studio] Não foi possível abrir a música no Studio:', erro);
        }
        agendarEnvio();
    });
}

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
        studioAberto: ehStudioAtivo(),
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
        player: () => { void garantirBibliotecaAntes(() => window.showPlayer?.()); },
        cenas: () => { void garantirBibliotecaAntes(() => clicar('show-scenes-button')); },
        atalhos: () => { void garantirBibliotecaAntes(() => window.toggleHotkeyPanel?.()); },
        studio: () => { void abrirOuAlternarStudio(document.activeElement instanceof HTMLElement ? document.activeElement : null); },
        ajustes: () => { void garantirBibliotecaAntes(() => clicar('settings-button')); },
        gerenciar: () => { void garantirBibliotecaAntes(alternarMenu); },
    };
    const pedidos = { pedidoDeCena, pedidoDeEfeito, cenasAbertas: () => aberto('scene-panel'), abrirCenas: () => clicar('show-scenes-button') };
    conexao = conectarACasca({
        app: 'jukebox',
        aoNavegar: ref => { atenderNavegacao(ref, pedidos); agendarEnvio(); },
        aoAcao: id => { atenderAcao(id, comandos); agendarEnvio(); },
        aoOla: agendarEnvio,
    });

    for (const evento of ['songsUpdated', 'scenesUpdated', 'sceneActivated', 'playbackUpdated']) document.addEventListener(evento, agendarEnvio);
    aoMudarSuperficie(agendarEnvio);
    const observador = new MutationObserver(agendarEnvio);
    for (const id of ['player-container', 'scene-panel', 'hotkey-panel']) {
        const el = document.getElementById(id);
        if (el) observador.observe(el, { attributes: true, attributeFilter: ['class'] });
    }
    const lista = document.getElementById('track-list');
    if (lista) observador.observe(lista, { childList: true });
    enviar();
}

iniciarEntradaStudio();
if (embutido) iniciar();
