import {
    MAX_THUMBNAIL_CACHE,
    getOrderedSongStates,
    getSongState,
    reorderSongState
} from './song-state.mjs';
import { openDialog } from './scenes.js';

// Filtering + virtualized grid ================================================================================================
const songGrid = document.getElementById('song-grid');
const scrollContainer = songGrid.closest('.song-grid-container');
const genreMenu = document.getElementById('filter-dropdown');
const filterDimmer = document.getElementById('filter-dimmer');
const viewModeButton = document.getElementById('view-mode-button');
const folderButton = document.getElementById('folder-dropdown-button');
const folderList = document.getElementById('folder-list');
const activeFilters = new Set();
const OVERSCAN_ROWS = 3;
const FALLBACK_ROW_HEIGHT = 221;
const COMPACT_ROW_HEIGHT = 64;
const MOBILE_COMPACT_ROW_HEIGHT = 68;
const MIN_COLUMN_WIDTH = 250;
const MAX_GRID_COLUMNS = 4;
// Versioned so the earlier auto-mobile experiment cannot leave an old
// "compact" value making the new grid-first default look broken.
const VIEW_MODE_STORAGE_KEY = 'jukebox-grid-view-mode-v2';
const mobileViewQuery = window.matchMedia('(max-width: 620px)');

let allSongs = [];
let filteredSongs = [];
let pendingFilterFrame = null;
let pendingRenderFrame = null;
let rowHeight = FALLBACK_ROW_HEIGHT;
let renderedStart = -1;
let renderedEnd = -1;
let renderedColumns = -1;
let renderedSignature = '';
let isCompactView = false;
// Folders live inside the loaded preset: each card stores its folder name in
// data-folder. Empty folders only exist for the current session.
let folders = [];
let activeFolder = null; // null shows every folder

const topSpacer = document.createElement('div');
topSpacer.className = 'virtual-grid-spacer virtual-grid-spacer-top';
topSpacer.setAttribute('aria-hidden', 'true');

const gridWindow = document.createElement('div');
gridWindow.className = 'virtual-grid-window';

const bottomSpacer = document.createElement('div');
bottomSpacer.className = 'virtual-grid-spacer virtual-grid-spacer-bottom';
bottomSpacer.setAttribute('aria-hidden', 'true');

function ensureVirtualGridShell() {
    if (
        topSpacer.parentElement === songGrid &&
        gridWindow.parentElement === songGrid &&
        bottomSpacer.parentElement === songGrid
    ) return;

    // Songs are owned by the central registry. Detaching a card only removes
    // its rendering cost; its element, audio and settings remain available.
    songGrid.replaceChildren(topSpacer, gridWindow, bottomSpacer);
}

function cacheSongFilterData(song) {
    song.dataset.searchTitle = (song.querySelector('.title-input')?.value || '').toLowerCase();
    song._filterTokens = new Set([
        ...(song.getAttribute('data-genres') || '').split(','),
        ...(song.getAttribute('data-tags') || '').split(',')
    ].filter(Boolean));
}

function updateAllSongs() {
    allSongs = getOrderedSongStates()
        .map(state => state.element)
        .filter(song => song?.classList.contains('song-item'));
    allSongs.forEach(cacheSongFilterData);
    allSongs.forEach(song => {
        const folder = song.dataset.folder;
        if (folder && !folders.includes(folder)) folders.push(folder);
    });
    renderFolderMenu();
    ensureVirtualGridShell();
}

function getColumnCount() {
    if (isCompactView) return 1;
    const cols = getComputedStyle(gridWindow).gridTemplateColumns;
    if (cols && cols !== 'none') {
        const count = cols.trim().split(/\s+/).length;
        if (count >= 1) return Math.min(MAX_GRID_COLUMNS, count);
    }
    const width = gridWindow.clientWidth || Math.max(1, songGrid.clientWidth - 40);
    return Math.min(MAX_GRID_COLUMNS, Math.max(1, Math.floor(width / MIN_COLUMN_WIDTH)));
}

function readStoredViewMode() {
    try {
        const storedMode = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
        if (storedMode === 'compact') return true;
        if (storedMode === 'grid') return false;
    } catch {
        // Fall through to the default.
    }
    return false;
}

function getCompactRowHeight() {
    return mobileViewQuery.matches ? MOBILE_COMPACT_ROW_HEIGHT : COMPACT_ROW_HEIGHT;
}

function getGridPaddingTop() {
    return parseFloat(getComputedStyle(songGrid).paddingTop) || 0;
}

function getRowGap() {
    return parseFloat(getComputedStyle(gridWindow).rowGap) || 0;
}

function getViewportBounds() {
    if (!scrollContainer) return { top: 0, bottom: window.innerHeight };
    const top = scrollContainer.getBoundingClientRect().top + scrollContainer.clientTop;
    return { top, bottom: top + scrollContainer.clientHeight };
}

function storeViewMode() {
    try {
        localStorage.setItem(VIEW_MODE_STORAGE_KEY, isCompactView ? 'compact' : 'grid');
    } catch {
        // The view still works when storage is unavailable (for example in a
        // restrictive private window); it simply will not persist.
    }
}

function setCompactView(enabled, { persist = true } = {}) {
    const previousColumns = getColumnCount();
    const previousRowHeight = rowHeight + getRowGap();
    const previousGridRect = songGrid.getBoundingClientRect();
    const previousPaddingTop = getGridPaddingTop();
    const previousVisibleOffset = Math.max(0, getViewportBounds().top - previousGridRect.top - previousPaddingTop);
    const anchorIndex = Math.min(
        Math.max(0, filteredSongs.length - 1),
        Math.floor(previousVisibleOffset / previousRowHeight) * previousColumns
    );

    isCompactView = enabled;
    songGrid.classList.toggle('compact-view', enabled);
    rowHeight = enabled ? getCompactRowHeight() : FALLBACK_ROW_HEIGHT;

    if (viewModeButton) {
        viewModeButton.textContent = enabled ? 'Grade' : 'Lista compacta';
        viewModeButton.title = enabled
            ? 'Mostra as músicas em cartões grandes com a arte'
            : 'Mostra mais músicas em uma lista compacta';
        viewModeButton.setAttribute('aria-pressed', String(enabled));
    }

    // The number of columns and card height change together, so recalculate
    // the window even if it happens to contain the same song IDs.
    renderedColumns = -1;
    if (persist) storeViewMode();
    scheduleVirtualRender();

    // Keep roughly the same first visible song on screen when switching far
    // down a large library instead of jumping to a different part of it.
    if (persist && previousVisibleOffset > 0) {
        const nextColumns = getColumnCount();
        const nextVisibleOffset = Math.floor(anchorIndex / nextColumns) * (rowHeight + getRowGap());
        requestAnimationFrame(() => {
            (scrollContainer || window).scrollBy(0, nextVisibleOffset - previousVisibleOffset);
        });
    }
}

function scheduleVirtualRender() {
    if (pendingRenderFrame !== null) return;
    pendingRenderFrame = requestAnimationFrame(() => {
        pendingRenderFrame = null;
        renderVirtualGrid();
    });
}

const thumbnailUrlCache = new Map(); // songId -> blobUrl (insertion order = LRU)

function evictThumbnailCacheEntry(songId) {
    const url = thumbnailUrlCache.get(songId);
    if (!url) return;
    thumbnailUrlCache.delete(songId);
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    const state = getSongState(songId);
    if (state && state.thumbnailBlobUrl === url) {
        state.thumbnailBlobUrl = null;
    }
}

function clearThumbnailUrlCache() {
    for (const [songId, url] of thumbnailUrlCache.entries()) {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url);
        const state = getSongState(songId);
        if (state && state.thumbnailBlobUrl === url) {
            state.thumbnailBlobUrl = null;
        }
    }
    thumbnailUrlCache.clear();
}

function resolveSongThumbnailUrl(songId) {
    const state = getSongState(songId);
    if (!state) return null;
    if (state.thumbnailStaticUrl) return state.thumbnailStaticUrl;

    const fileOrBlob = state.thumbnailFile || state.imageSource;
    if (!fileOrBlob) return null;

    if (thumbnailUrlCache.has(songId)) {
        const cached = thumbnailUrlCache.get(songId);
        thumbnailUrlCache.delete(songId);
        thumbnailUrlCache.set(songId, cached);
        return cached;
    }

    const blobUrl = URL.createObjectURL(fileOrBlob);
    thumbnailUrlCache.set(songId, blobUrl);
    state.thumbnailBlobUrl = blobUrl;

    while (thumbnailUrlCache.size > MAX_THUMBNAIL_CACHE) {
        const oldestKey = thumbnailUrlCache.keys().next().value;
        evictThumbnailCacheEntry(oldestKey);
    }

    return blobUrl;
}

function applyVisibleThumbnails(songsToRender) {
    const visibleSet = new Set(songsToRender);
    for (const child of gridWindow.children) {
        if (!visibleSet.has(child)) {
            const img = child.querySelector('img');
            if (img && img.hasAttribute('src')) {
                img.removeAttribute('src');
            }
        }
    }

    for (const card of songsToRender) {
        const img = card.querySelector('img');
        if (!img) continue;
        const url = resolveSongThumbnailUrl(card.dataset.songId);
        if (url) {
            if (img.getAttribute('src') !== url) img.src = url;
        } else if (img.hasAttribute('src')) {
            img.removeAttribute('src');
        }
    }
}

document.addEventListener('jukeboxSongsCleared', clearThumbnailUrlCache);
document.addEventListener('jukeboxSongRemoved', event => {
    const songId = event?.detail?.songId;
    if (songId) evictThumbnailCacheEntry(songId);
});

function renderVirtualGrid() {
    ensureVirtualGridShell();

    const columns = getColumnCount();
    const totalRows = Math.ceil(filteredSongs.length / columns);
    const rowStride = rowHeight + getRowGap();
    const totalHeight = Math.max(0, totalRows * rowStride - getRowGap());
    const viewport = getViewportBounds();
    const gridRect = songGrid.getBoundingClientRect();
    const gridTop = gridRect.top + getGridPaddingTop();
    const visibleTop = Math.max(0, Math.min(totalHeight, viewport.top - gridTop));
    const visibleBottom = Math.max(visibleTop, Math.min(totalHeight, viewport.bottom - gridTop));
    const firstVisibleRow = Math.floor(visibleTop / rowStride);
    const lastVisibleRow = Math.ceil(visibleBottom / rowStride);
    const startRow = Math.min(Math.max(0, totalRows - 1), Math.max(0, firstVisibleRow - OVERSCAN_ROWS));
    const endRow = Math.min(totalRows, lastVisibleRow + OVERSCAN_ROWS);
    const start = startRow * columns;
    const end = Math.min(filteredSongs.length, endRow * columns);
    const songsToRender = filteredSongs.slice(start, end);
    const signature = songsToRender.map(song => song.dataset.songId).join('|');

    topSpacer.style.height = `${startRow * rowStride}px`;
    bottomSpacer.style.height = `${Math.max(0, totalRows - endRow) * rowStride}px`;

    if (
        start === renderedStart &&
        end === renderedEnd &&
        columns === renderedColumns &&
        signature === renderedSignature
    ) {
        applyVisibleThumbnails(songsToRender);
        measureRenderedRows(columns);
        return;
    }

    renderedStart = start;
    renderedEnd = end;
    renderedColumns = columns;
    renderedSignature = signature;
    applyVisibleThumbnails(songsToRender);
    gridWindow.replaceChildren(...songsToRender);
    measureRenderedRows(columns);
}

function measureRenderedRows(columns) {
    // Measure the real card height after the first render. Titles and images
    // keep a stable row size, but this avoids relying on a magic CSS height.
    requestAnimationFrame(() => {
        const firstRow = [...gridWindow.children].slice(0, columns);
        const measuredHeight = Math.max(0, ...firstRow.map(item => item.getBoundingClientRect().height));
        if (measuredHeight > 0 && Math.abs(measuredHeight - rowHeight) > 1) {
            rowHeight = measuredHeight;
            scheduleVirtualRender();
        }
    });
}

function scheduleFilters() {
    if (pendingFilterFrame !== null) cancelAnimationFrame(pendingFilterFrame);
    pendingFilterFrame = requestAnimationFrame(() => {
        pendingFilterFrame = null;
        applyFilters();
    });
}

function songMatchesActiveFilters(song, filters) {
    if (!song._filterTokens) cacheSongFilterData(song);
    for (const filter of filters) {
        if (filter === 'playing') {
            if (getSongState(song.dataset.songId)?.status !== 'playing') return false;
            continue;
        }
        if (!song._filterTokens.has(filter)) return false;
    }
    return true;
}

function updateLibraryCount() {
    const countEl = document.getElementById('som-contagem');
    if (!countEl) return;
    const total = allSongs.length;
    const playing = allSongs.filter(song => getSongState(song.dataset.songId)?.status === 'playing').length;
    if (total === 0) {
        countEl.textContent = '';
        return;
    }
    const visiveis = filteredSongs.length;
    const base = visiveis === total
        ? `${total} ${total === 1 ? 'faixa' : 'faixas'}`
        : `${visiveis} de ${total} faixas`;
    countEl.textContent = playing > 0 ? `${base} · ${playing} tocando` : base;
}

function applyFilters() {
    const searchQuery = document.getElementById('searchBar').value.toLowerCase();
    filteredSongs = allSongs.filter(song => {
        const matchesSearch = (song.dataset.searchTitle || '').includes(searchQuery);
        const matchesFilters = activeFilters.size === 0 || songMatchesActiveFilters(song, activeFilters);
        const matchesFolder = activeFolder === null || song.dataset.folder === activeFolder;
        return matchesSearch && matchesFilters && matchesFolder;
    });
    updateLibraryCount();
    scheduleVirtualRender();
}

function refreshSongsAndFilters() {
    updateAllSongs();
    scheduleFilters();
}

// Tracked on the document instead of with mouseleave: the folder menu
// re-renders its options under the pointer, and a removed hover target never
// delivers mouseleave to the menu.
let isFilterDimmerVisible = false;
document.addEventListener('mouseover', event => {
    const overMenu = Boolean(event.target.closest?.('.filter-dropdown'));
    if (overMenu === isFilterDimmerVisible) return;
    isFilterDimmerVisible = overMenu;
    filterDimmer.style.visibility = overMenu ? 'visible' : 'hidden';
    setTimeout(() => {
        filterDimmer.style.opacity = overMenu ? '0.4' : '0';
    }, 10);
});

document.addEventListener('songsUpdated', refreshSongsAndFilters);
document.addEventListener('genresUpdated', event => {
    const song = event.detail?.songItem;
    if (song?.classList.contains('song-item')) cacheSongFilterData(song);
    else updateAllSongs();
    scheduleFilters();
});
document.addEventListener('playbackUpdated', scheduleFilters);
document.addEventListener('input', event => {
    const input = event.target;
    if (!input.classList?.contains('title-input')) return;
    const song = input.closest('.song-item');
    if (song) {
        song.dataset.searchTitle = input.value.toLowerCase();
        scheduleFilters();
    }
});

// Capture scrolling in the library panel as well as document scrolling.
window.addEventListener('scroll', () => scheduleVirtualRender(), { capture: true, passive: true });
window.addEventListener('resize', () => scheduleVirtualRender(), { passive: true });
let observedGridWidth = 0;
new ResizeObserver(entries => {
    const nextWidth = entries[0]?.contentRect.width || 0;
    if (Math.abs(nextWidth - observedGridWidth) < 1) return;
    observedGridWidth = nextWidth;
    scheduleVirtualRender();
}).observe(songGrid);
if (scrollContainer) {
    new ResizeObserver(() => scheduleVirtualRender()).observe(scrollContainer);
}

// Folders =====================================================================================================================
export function getActiveFolder() {
    return activeFolder;
}

// Called when a different preset replaces the library.
export function resetFolders() {
    folders = [];
    activeFolder = null;
    closeFolderPicker();
    renderFolderMenu();
}

export function setSongFolder(song, folder) {
    if (folder) song.dataset.folder = folder;
    else delete song.dataset.folder;
    refreshSongsAndFilters();
}

function setActiveFolder(folder) {
    activeFolder = folder;
    (scrollContainer || window).scrollTo({ top: 0 });
    renderFolderMenu();
    scheduleFilters();
}

function askFolderName(options, onConfirm) {
    openDialog({
        description: '',
        placeholder: 'Nome da pasta',
        ...options,
        onConfirm: name => {
            if (name === options.name) return;
            if (folders.includes(name)) {
                askFolderName({ ...options, description: `Já existe uma pasta chamada “${name}”.` }, onConfirm);
                return;
            }
            onConfirm(name);
        }
    });
}

function createFolder(onCreate) {
    askFolderName({ title: 'Nova pasta', confirmText: 'Criar pasta' }, name => {
        folders.push(name);
        onCreate(name);
    });
}

function renameFolder(folder) {
    askFolderName({ title: `Renomear “${folder}”`, confirmText: 'Renomear pasta', name: folder }, name => {
        folders[folders.indexOf(folder)] = name;
        allSongs.forEach(song => {
            if (song.dataset.folder === folder) song.dataset.folder = name;
        });
        if (activeFolder === folder) activeFolder = name;
        refreshSongsAndFilters();
    });
}

function deleteFolder(folder) {
    const removeFolder = () => {
        allSongs.forEach(song => {
            if (song.dataset.folder === folder) delete song.dataset.folder;
        });
        folders = folders.filter(name => name !== folder);
        if (activeFolder === folder) activeFolder = null;
        refreshSongsAndFilters();
    };

    if (!allSongs.some(song => song.dataset.folder === folder)) {
        removeFolder();
        return;
    }
    openDialog({
        title: `Excluir “${folder}”?`,
        description: 'As músicas em si não serão excluídas.',
        confirmText: 'Excluir pasta',
        destructive: true,
        showInput: false,
        onConfirm: removeFolder
    });
}

function createFolderAction(label, title, callback) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', event => {
        event.stopPropagation();
        callback();
    });
    return button;
}

function createFolderOption(label, folder, onClick) {
    const option = document.createElement('div');
    option.className = 'filter-option folder-option mc-menu__item';
    const isActive = folder !== null && folder === activeFolder;
    option.classList.toggle('selected', isActive);

    const name = document.createElement('span');
    name.className = 'folder-option-name';
    name.textContent = `${isActive ? '✓ ' : ''}${label}`;
    option.appendChild(name);
    option.addEventListener('click', onClick);
    return option;
}

function renderFolderMenu() {
    if (!folderList) return;
    const counts = new Map();
    allSongs.forEach(song => {
        const folder = song.dataset.folder;
        if (folder) counts.set(folder, (counts.get(folder) || 0) + 1);
    });

    const header = document.createElement('div');
    header.className = 'filter-category-header';
    header.textContent = 'Pastas';

    const items = [header, createFolderOption('Mostrar tudo', null, () => setActiveFolder(null))];
    folders.forEach(folder => {
        const option = createFolderOption(
            `${folder} (${counts.get(folder) || 0})`,
            folder,
            () => setActiveFolder(folder)
        );
        const actions = document.createElement('span');
        actions.className = 'folder-option-actions';
        actions.append(
            createFolderAction('✎', 'Renomear pasta', () => renameFolder(folder)),
            createFolderAction('×', 'Excluir pasta', () => deleteFolder(folder))
        );
        option.appendChild(actions);
        items.push(option);
    });
    items.push(createFolderOption('+ Nova pasta', null, () => createFolder(setActiveFolder)));
    folderList.replaceChildren(...items);

    folderButton.textContent = activeFolder ?? 'Pastas';
    folderButton.classList.toggle('selected', activeFolder !== null);
}

let folderPicker = null;

function closeFolderPicker() {
    folderPicker?.remove();
    folderPicker = null;
}

// Small menu used by the song context menu to move a card between folders.
export function showFolderPicker(song) {
    closeFolderPicker();
    const picker = document.createElement('div');
    picker.className = 'folder-picker mc-menu mc-rolagem';
    picker.setAttribute('role', 'menu');
    const currentFolder = song.dataset.folder || null;

    const addOption = (label, callback) => {
        const option = document.createElement('button');
        option.type = 'button';
        option.className = 'folder-picker-option mc-menu__item';
        option.setAttribute('role', 'menuitem');
        option.textContent = label;
        option.addEventListener('click', () => {
            closeFolderPicker();
            callback();
        });
        picker.appendChild(option);
    };

    if (currentFolder) addOption('Tirar da pasta', () => setSongFolder(song, null));
    folders.forEach(folder => {
        addOption(`${folder === currentFolder ? '✓ ' : ''}${folder}`, () => setSongFolder(song, folder));
    });
    addOption('+ Nova pasta', () => createFolder(name => setSongFolder(song, name)));

    document.body.appendChild(picker);
    folderPicker = picker;

    const songRect = song.getBoundingClientRect();
    const pickerRect = picker.getBoundingClientRect();
    const margin = 8;
    picker.style.left = `${Math.max(margin, Math.min(songRect.left + 20, window.innerWidth - pickerRect.width - margin))}px`;
    picker.style.top = `${Math.max(margin, Math.min(songRect.top + 20, window.innerHeight - pickerRect.height - margin))}px`;
}

document.addEventListener('mousedown', event => {
    if (folderPicker && !folderPicker.contains(event.target)) closeFolderPicker();
});
window.addEventListener('scroll', event => {
    if (event.target !== folderPicker) closeFolderPicker();
}, { capture: true, passive: true });

// Rearranging =================================================================================================================
let draggedSongId = null;
let dropTarget = null;
let editingDragCard = null;

function clearDropTarget() {
    dropTarget?.classList.remove('virtual-drop-target');
    dropTarget = null;
}

function enableDragAndDrop() {
    // A draggable ancestor can steal the pointer gesture from a text input.
    // Disable card dragging only for the duration of an edit/selection gesture.
    songGrid.addEventListener('pointerdown', event => {
        const titleInput = event.target.closest('.title-input');
        if (!titleInput) return;
        const songItem = titleInput.closest('.song-item');
        if (songItem) {
            editingDragCard = songItem;
            songItem.draggable = false;
        }
    });

    // Disable native card dragging before the press begins, as soon as the
    // pointer enters a title. Some browsers decide the drag source before a
    // bubbling pointerdown handler gets a chance to change it.
    songGrid.addEventListener('pointerover', event => {
        const titleInput = event.target.closest('.title-input');
        if (!titleInput) return;
        const songItem = titleInput.closest('.song-item');
        if (songItem) {
            editingDragCard = songItem;
            songItem.draggable = false;
        }
    });

    songGrid.addEventListener('focusin', event => {
        if (!event.target.classList.contains('title-input')) return;
        editingDragCard = event.target.closest('.song-item');
        if (editingDragCard) editingDragCard.draggable = false;
    });

    songGrid.addEventListener('focusout', event => {
        if (!event.target.classList.contains('title-input')) return;
        const songItem = event.target.closest('.song-item');
        if (songItem) songItem.draggable = true;
        if (editingDragCard === songItem) editingDragCard = null;
    });

    const restoreCardDragging = () => {
        const focusedTitle = editingDragCard?.querySelector('.title-input:focus');
        if (editingDragCard && !focusedTitle) {
            editingDragCard.draggable = true;
            editingDragCard = null;
        }
    };
    document.addEventListener('pointerup', restoreCardDragging);
    document.addEventListener('pointercancel', restoreCardDragging);

    songGrid.addEventListener('dragstart', event => {
        if (event.target.closest('.title-input')) {
            event.preventDefault();
            return;
        }
        const songItem = event.target.closest('.song-item');
        if (!songItem?.dataset.songId) return;
        draggedSongId = songItem.dataset.songId;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', draggedSongId);
        songItem.classList.add('dragging');
    });

    songGrid.addEventListener('dragover', event => {
        if (!draggedSongId) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const target = event.target.closest('.song-item');
        if (target === dropTarget) return;
        clearDropTarget();
        if (target?.dataset.songId !== draggedSongId) {
            dropTarget = target;
            dropTarget?.classList.add('virtual-drop-target');
        }
    });

    songGrid.addEventListener('drop', event => {
        if (!draggedSongId) return;
        event.preventDefault();
        const target = event.target.closest('.song-item');
        const orderedWithoutDragged = getOrderedSongStates().filter(state => state.id !== draggedSongId);
        let targetIndex = orderedWithoutDragged.length;

        if (target?.dataset.songId && target.dataset.songId !== draggedSongId) {
            targetIndex = orderedWithoutDragged.findIndex(state => state.id === target.dataset.songId);
            const rect = target.getBoundingClientRect();
            const afterTarget = isCompactView
                ? event.clientY > rect.top + rect.height / 2
                : event.clientX > rect.left + rect.width / 2;
            if (afterTarget) targetIndex += 1;
        }

        reorderSongState(draggedSongId, targetIndex);
        getSongState(draggedSongId)?.element?.classList.remove('dragging');
        clearDropTarget();
        refreshSongsAndFilters();
    });

    songGrid.addEventListener('dragend', event => {
        event.target.closest('.song-item')?.classList.remove('dragging');
        getSongState(draggedSongId)?.element?.classList.remove('dragging');
        draggedSongId = null;
        clearDropTarget();
    });
}

document.addEventListener('DOMContentLoaded', () => {
    ensureVirtualGridShell();
    setCompactView(readStoredViewMode(), { persist: false });
    updateAllSongs();
    applyFilters();
    enableDragAndDrop();

    viewModeButton?.addEventListener('click', () => {
        setCompactView(!isCompactView);
    });

    const handleMobileViewChange = event => {
        if (isCompactView) {
            rowHeight = event.matches ? MOBILE_COMPACT_ROW_HEIGHT : COMPACT_ROW_HEIGHT;
            renderedColumns = -1;
            scheduleVirtualRender();
        }
    };
    if (typeof mobileViewQuery.addEventListener === 'function') {
        mobileViewQuery.addEventListener('change', handleMobileViewChange);
    } else {
        mobileViewQuery.addListener(handleMobileViewChange);
    }

    const filterList = genreMenu.querySelectorAll('.filter-option');
    const quickFilterButtons = document.querySelectorAll('[data-quick-filter]');
    const filterLabels = new Map();
    filterList.forEach(filter => {
        filterLabels.set(filter, filter.textContent.replace('✓ ', ''));
    });

    const syncFilterUI = () => {
        filterList.forEach(option => {
            const name = option.dataset.filter;
            const rotulo = filterLabels.get(option) ?? option.textContent.replace('✓ ', '');
            const isSelected = name !== 'all' && activeFilters.has(name);
            option.classList.toggle('selected', isSelected);
            option.textContent = isSelected ? `✓ ${rotulo}` : rotulo;
        });
        quickFilterButtons.forEach(btn => {
            const name = btn.dataset.quickFilter;
            const pressed = name === 'all' ? activeFilters.size === 0 : activeFilters.has(name);
            btn.setAttribute('aria-pressed', String(pressed));
        });
    };

    filterList.forEach(filter => {
        const filterName = filter.dataset.filter;
        filter.addEventListener('click', event => {
            event.preventDefault();
            if (filterName === 'all') {
                activeFilters.clear();
            } else if (activeFilters.has(filterName)) {
                activeFilters.delete(filterName);
            } else {
                activeFilters.add(filterName);
            }
            syncFilterUI();
            scheduleFilters();
        });
    });

    quickFilterButtons.forEach(btn => {
        const filterName = btn.dataset.quickFilter;
        btn.addEventListener('click', () => {
            if (filterName === 'all') {
                activeFilters.clear();
            } else if (activeFilters.size === 1 && activeFilters.has(filterName)) {
                activeFilters.clear();
            } else {
                activeFilters.clear();
                activeFilters.add(filterName);
            }
            syncFilterUI();
            scheduleFilters();
        });
    });

    syncFilterUI();
    document.getElementById('searchBar').addEventListener('input', scheduleFilters);
});
