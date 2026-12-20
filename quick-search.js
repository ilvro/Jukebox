import { getOrderedSongStates } from './song-state.mjs';
import { playSong, fadeTo, cutTo } from './player.js';
import { getScenesSnapshot, getActiveSceneId, activateSceneById } from './scenes.js';
import { rankQuickSearchItems } from './quick-search-logic.mjs';
import { rotuloDoGenero } from './rotulos.mjs';
import { avisarAtalhoDaCasca, ehEmbutidoNaCasca } from './vendor/mesa-core/index.js';
import { SUPERFICIE_STUDIO, aoMudarSuperficie, decidirAtalhoBiblioteca } from './superficie.mjs';

let overlay = null;
let input = null;
let resultsList = null;
let isOpen = false;
let currentResults = [];
let selectedIndex = 0;
let previouslyFocused = null;

function hasBlockingModalOpen() {
    if (document.querySelector('dialog[open]')) return true;
    const sceneDialog = document.getElementById('scene-dialog-overlay');
    if (sceneDialog && !sceneDialog.hidden) return true;
    const dimmer = document.getElementById('dimmer');
    if (dimmer && getComputedStyle(dimmer).visibility === 'visible' && Number(getComputedStyle(dimmer).opacity) > 0) {
        return true;
    }
    return false;
}

function collectSearchableItems() {
    const items = [];
    const activeSceneId = getActiveSceneId();

    getScenesSnapshot().forEach(scene => {
        const trackCount = Array.isArray(scene.tracks) ? scene.tracks.length : 0;
        const trackTitles = Array.isArray(scene.tracks)
            ? scene.tracks.map(track => track?.title || '').filter(Boolean)
            : [];
        items.push({
            type: 'scene',
            id: scene.id,
            title: scene.name,
            subtitle: `${trackCount} ${trackCount === 1 ? 'faixa' : 'faixas'}`,
            tags: trackTitles,
            active: scene.id === activeSceneId
        });
    });

    getOrderedSongStates().forEach(state => {
        const el = state.element;
        const title = el?.querySelector('.title-input')?.value?.trim() || state.id;
        const folder = el?.dataset?.folder || '';
        const tags = [
            ...(el?.getAttribute('data-genres') || '').split(','),
            ...(el?.getAttribute('data-tags') || '').split(',')
        ].map(tag => tag.trim()).filter(Boolean);
        const playing = state.status === 'playing' && Boolean(state.audio) && !state.audio.paused;
        const metaParts = [];
        if (folder) metaParts.push(folder);
        if (tags.length > 0) metaParts.push(tags.slice(0, 3).map(rotuloDoGenero).join(', '));

        items.push({
            type: 'song',
            id: state.id,
            title,
            folder,
            tags,
            subtitle: metaParts.join(' · '),
            playing
        });
    });

    return items;
}

function ensureOverlay() {
    if (overlay) return;

    overlay = document.createElement('div');
    overlay.id = 'quick-search-overlay';
    overlay.className = 'quick-search-overlay';
    overlay.hidden = true;
    overlay.innerHTML = `
        <div class="quick-search-dialog mc-dialogo" role="dialog" aria-modal="true" aria-label="Busca rápida">
            <div class="quick-search-input-wrap">
                <input
                    type="text"
                    id="quick-search-input"
                    class="quick-search-input mc-campo"
                    placeholder="Buscar músicas, cenas, pastas, tags…"
                    autocomplete="off"
                    spellcheck="false"
                >
                <kbd class="quick-search-kbd mc-tecla">Esc</kbd>
            </div>
            <div class="quick-search-results mc-rolagem" id="quick-search-results" role="listbox"></div>
            <div class="quick-search-footer">
                <span><kbd class="mc-tecla">Enter</kbd> Tocar / Cena</span>
                <span><kbd class="mc-tecla">Shift+Enter</kbd> Fade to</span>
                <span><kbd class="mc-tecla">Alt+Enter</kbd> Cut to</span>
                <span><kbd class="mc-tecla">↑↓</kbd> Navegar</span>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);

    input = overlay.querySelector('#quick-search-input');
    resultsList = overlay.querySelector('#quick-search-results');

    overlay.addEventListener('mousedown', event => {
        if (event.target === overlay) closeQuickSearch();
    });

    input.addEventListener('input', () => {
        selectedIndex = 0;
        renderResults();
    });

    overlay.addEventListener('keydown', event => {
        // Prevent Jukebox song hotkeys while typing or navigating inside Quick Search.
        event.stopPropagation();

        if (event.key === 'Escape') {
            event.preventDefault();
            closeQuickSearch();
            return;
        }
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            if (currentResults.length > 0) {
                selectedIndex = (selectedIndex + 1) % currentResults.length;
                updateActiveRow();
            }
            return;
        }
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            if (currentResults.length > 0) {
                selectedIndex = (selectedIndex - 1 + currentResults.length) % currentResults.length;
                updateActiveRow();
            }
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            const chosen = currentResults[selectedIndex];
            if (!chosen) return;
            const mode = event.shiftKey ? 'fade' : event.altKey ? 'cut' : 'play';
            triggerItem(chosen, mode);
        }
    });
}

function triggerItem(item, mode = 'play') {
    closeQuickSearch();
    if (item.type === 'scene') {
        activateSceneById(item.id);
        return;
    }
    if (mode === 'fade') {
        fadeTo(item.id);
    } else if (mode === 'cut') {
        cutTo(item.id);
    } else {
        playSong(item.id);
    }
}

function updateActiveRow() {
    if (!resultsList) return;
    const rows = resultsList.querySelectorAll('.quick-search-item');
    rows.forEach((row, index) => {
        const active = index === selectedIndex;
        row.classList.toggle('selected', active);
        row.setAttribute('aria-selected', String(active));
        if (active) {
            row.scrollIntoView({ block: 'nearest' });
        }
    });
}

function renderResults() {
    if (!resultsList || !input) return;
    const allItems = collectSearchableItems();
    currentResults = rankQuickSearchItems(allItems, input.value, { limit: 30 });
    if (selectedIndex >= currentResults.length) {
        selectedIndex = Math.max(0, currentResults.length - 1);
    }

    resultsList.textContent = '';

    if (currentResults.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'quick-search-empty';
        empty.textContent = allItems.length === 0
            ? 'Nenhuma música ou cena carregada ainda.'
            : 'Nenhuma música ou cena encontrada.';
        resultsList.appendChild(empty);
        return;
    }

    const fragment = document.createDocumentFragment();
    currentResults.forEach((item, index) => {
        const row = document.createElement('div');
        row.className = 'quick-search-item';
        if (index === selectedIndex) row.classList.add('selected');
        if (item.playing || item.active) row.classList.add('is-active');
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(index === selectedIndex));

        const main = document.createElement('div');
        main.className = 'quick-search-item-main';

        const badge = document.createElement('span');
        badge.className = `quick-search-badge ${item.type === 'scene' ? 'badge-scene' : item.playing ? 'badge-playing' : 'badge-song'}`;
        badge.textContent = item.type === 'scene'
            ? (item.active ? 'Cena · Ativa' : 'Cena')
            : (item.playing ? 'Tocando' : 'Faixa');

        const textWrap = document.createElement('div');
        textWrap.className = 'quick-search-item-text';

        const titleEl = document.createElement('span');
        titleEl.className = 'quick-search-item-title';
        titleEl.textContent = item.title;
        textWrap.appendChild(titleEl);

        if (item.subtitle) {
            const subEl = document.createElement('span');
            subEl.className = 'quick-search-item-subtitle';
            subEl.textContent = item.subtitle;
            textWrap.appendChild(subEl);
        }

        main.append(badge, textWrap);
        row.appendChild(main);

        if (item.type === 'song') {
            const actions = document.createElement('div');
            actions.className = 'quick-search-item-actions';

            const fadeBtn = document.createElement('button');
            fadeBtn.type = 'button';
            fadeBtn.className = 'quick-search-action-btn mc-botao-leve';
            fadeBtn.textContent = 'Fade to';
            fadeBtn.addEventListener('click', event => {
                event.stopPropagation();
                triggerItem(item, 'fade');
            });

            const cutBtn = document.createElement('button');
            cutBtn.type = 'button';
            cutBtn.className = 'quick-search-action-btn mc-botao-leve';
            cutBtn.textContent = 'Cut';
            cutBtn.addEventListener('click', event => {
                event.stopPropagation();
                triggerItem(item, 'cut');
            });

            actions.append(fadeBtn, cutBtn);
            row.appendChild(actions);
        }

        row.addEventListener('mouseenter', () => {
            selectedIndex = index;
            updateActiveRow();
        });
        row.addEventListener('click', () => triggerItem(item, 'play'));

        fragment.appendChild(row);
    });

    resultsList.appendChild(fragment);
}

export function openQuickSearch() {
    ensureOverlay();
    if (isOpen) {
        input.focus();
        input.select();
        return;
    }
    previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    isOpen = true;
    selectedIndex = 0;
    overlay.hidden = false;
    input.value = '';
    renderResults();
    requestAnimationFrame(() => {
        input.focus();
    });
}

export function closeQuickSearch() {
    if (!isOpen || !overlay) return;
    isOpen = false;
    overlay.hidden = true;
    if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
    }
    previouslyFocused = null;
}

aoMudarSuperficie(superficie => {
    if (superficie === SUPERFICIE_STUDIO && isOpen) {
        closeQuickSearch();
    }
});

document.addEventListener('keydown', event => {
    const isCtrlK = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';

    if (isCtrlK) {
        const decisao = decidirAtalhoBiblioteca({
            key: event.key,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            altKey: event.altKey,
            target: event.target,
            activeElement: document.activeElement,
        }, {
            canal: 'busca-rapida',
            embutidoNaCasca: ehEmbutidoNaCasca(),
        });

        if (decisao.acao === 'repassar-casca') {
            event.preventDefault();
            event.stopPropagation();
            // Dentro da casca da Mesa, o Ctrl K é a busca global da casca; a `/` segue abrindo a busca de faixas e cenas.
            avisarAtalhoDaCasca('busca');
            return;
        }
        if (decisao.permitir && decisao.acao === 'executar') {
            event.preventDefault();
            event.stopPropagation();
            if (isOpen) closeQuickSearch();
            else openQuickSearch();
        }
        return;
    }

    const decisaoBarra = decidirAtalhoBiblioteca({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        target: event.target,
        activeElement: document.activeElement,
    }, {
        canal: 'busca-barra',
        buscaAberta: isOpen,
        modalBloqueante: hasBlockingModalOpen(),
    });

    if (decisaoBarra.permitir) {
        event.preventDefault();
        event.stopPropagation();
        openQuickSearch();
    }
}, true);
