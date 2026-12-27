import { rotuloDoGenero } from './rotulos.mjs';
import { decidirAtalhoBiblioteca } from './superficie.mjs';
import { addSongToPlayer, clearAllSongs, getMarkers, setMarkers, fadeIn, fadeTo, cutTo, playSong, prepareHotkeyPlayback, fadeOut, stopSong, removeSongAudio, resetSong, downloadSong, hasActiveLoopRegion, exportSongLoopRegion } from "./player.js";
import { buildSampleAssetUrls } from "./playback-guards.mjs";
import {
    LIMITE_BYTES_VERIFICAR_HASH,
    conferirCabecalhoDoItem,
    conferirHashDoItem,
    detectarFormatoDoBlob,
    executarPlanoDePreset,
    negociarMusicaRecebida,
    nomesEstaticosDoItem,
    nomesParaVerificar,
    planejarEscritaPreset,
    removerReferenciados,
    resolverArquivosDoItem
} from './studio/preset-formato.mjs';
import {
    DEFAULT_PRESETS,
    buildPresetPublicAudioUrl,
    getDefaultPresetById,
    getPresetBackgroundUrl,
    getPresetCoverUrl,
    getPresetFolderPath,
    getPresetMetadataUrl
} from "./default-presets.mjs";
import {
    findPresetBackgroundFilename,
    getAllPresetBackgroundFilenames,
    isPresetBackgroundFilename
} from "./preset-background.mjs";
import {
    getPresetBackgroundForSave,
    markPresetBackgroundSaved,
    setActivePresetBackground
} from "./settings.js";
import { deveMesclarComDisco, mesclarMetadados } from "./preset-mescla.js";
import {
    assignSongHotkey,
    clearSongHotkey,
    getAllSongStates,
    getHotkeyEntries,
    getSongIdForHotkey,
    getOrderedSongStates,
    getSongState,
    setSongHotkeyEffects
} from './song-state.mjs';
import { getActiveFolder, resetFolders, showFolderPicker } from './filters.js';
//const API_URL = 'https://jukebox-backend-16sx.onrender.com'
const API_URL = 'http://localhost:3000';

const uploadSongBtn = document.getElementById('upload-song-btn');
const uploadPopup = document.getElementById('upload-popup');
const uploadSubmit = document.getElementById('upload-submit');
const uploadCancel = document.getElementById('upload-cancel');
const youtubeLinkInput = document.getElementById('youtube-link');
const songFileInput = document.getElementById('song-file');
const thumbnailFileInput = document.getElementById('thumbnail-file');

const savePresetBtn = document.getElementById('save-preset-btn');
const loadPresetBtn = document.getElementById('load-preset-btn');
const loadSampleBtn = document.getElementById('load-sample-btn');
const defaultPresetsDialog = document.getElementById('default-presets-dialog');
const defaultPresetsList = document.getElementById('default-presets-list');
const supportsFileSystemAccess = 'showDirectoryPicker' in window;

const dimmer = document.getElementById('dimmer');
const songGrid = document.getElementById('song-grid');

// ---------------- song hotkeys (1-9) ----------------
const HOTKEY_EFFECT_CATEGORIES = [
    ['Reprodução', [['loop', 'Loop'], ['smoothLoop', 'Smooth loop'], ['reverse', 'Reverse']]],
    ['Velocidade e pitch', [['speed075', 'Velocidade 0,75x'], ['speed090', 'Velocidade 0,90x'], ['speed110', 'Velocidade 1,10x'], ['speed125', 'Velocidade 1,25x'], ['pitchShift', 'Pitch shift']]],
    ['Efeitos', [['echo', 'Echo'], ['reverb', 'Reverb'], ['tremolo', 'Tremolo']]],
    ['Filtros', [['highpass', 'High-pass'], ['lowpass', 'Low-pass']]],
    ['Presets', [['nightcore', 'Nightcore'], ['hell', 'Hell']]]
];
const VALID_HOTKEY_EFFECTS = new Set(
    HOTKEY_EFFECT_CATEGORIES.flatMap(([, effects]) => effects.map(([key]) => key))
);
let expandedHotkeyEffectsSongId = null;
const HOTKEY_MODES = ['fade', 'cut', 'insert'];
const HOTKEY_MODE_LABELS = {
    fade: 'Atalhos: Fade',
    cut: 'Atalhos: Cut',
    insert: 'Atalhos: Inserir'
};
let hotkeyMode = 'fade';

export function getHotkeyMode() {
    return hotkeyMode;
}

const hotkeyModeBtn = document.getElementById('hotkey-mode-button');
const hotkeyPanel = document.getElementById('hotkey-panel');
const hotkeyPanelList = document.getElementById('hotkey-panel-list');
const showHotkeysBtn = document.getElementById('show-hotkeys-button');

function updateHotkeyModeLabel() {
    if (hotkeyModeBtn) {
        hotkeyModeBtn.textContent = HOTKEY_MODE_LABELS[hotkeyMode];
        hotkeyModeBtn.dataset.mode = hotkeyMode;
        hotkeyModeBtn.title = hotkeyMode === 'insert'
            ? 'Toca a música atribuída sem parar nem fazer fade nas outras'
            : `Modo de atalho: ${{ fade: 'fade', cut: 'cut', insert: 'inserir' }[hotkeyMode] ?? hotkeyMode}`;
    }
}

if (hotkeyModeBtn) {
    hotkeyModeBtn.addEventListener('click', () => {
        const currentModeIndex = HOTKEY_MODES.indexOf(hotkeyMode);
        hotkeyMode = HOTKEY_MODES[(currentModeIndex + 1) % HOTKEY_MODES.length];
        updateHotkeyModeLabel();
    });
    updateHotkeyModeLabel();
}

function renderHotkeyPanel() {
    if (!hotkeyPanelList) return;

    hotkeyPanelList.innerHTML = '';

    const sortedKeys = getHotkeyEntries().map(([key]) => key).sort();

    if (sortedKeys.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'hotkey-panel-empty';
        empty.textContent = 'Nenhum atalho atribuído ainda. Clique com o botão direito em uma música para definir um.';
        hotkeyPanelList.appendChild(empty);
        return;
    }

    sortedKeys.forEach(key => {
        const songId = getSongIdForHotkey(key);
        const songItem = getSongState(songId)?.element;
        if (!songItem) {
            clearSongHotkey(songId); // song no longer exists, drop the stale entry
            return;
        }

        const entry = document.createElement('div');
        entry.className = 'hotkey-panel-entry';

        const row = document.createElement('div');
        row.className = 'hotkey-panel-row';

        const badge = document.createElement('span');
        badge.className = 'hotkey-panel-key';
        badge.textContent = key;

        const label = document.createElement('span');
        label.className = 'hotkey-panel-title';
        label.textContent = songItem.querySelector('.title-input')?.value || 'Desconhecida';

        const configuredEffects = getSongState(songId)?.hotkey.effects || [];
        const effectsButton = document.createElement('button');
        effectsButton.type = 'button';
        effectsButton.className = 'hotkey-panel-effects-button';
        effectsButton.textContent = configuredEffects.length > 0 ? `FX ${configuredEffects.length}` : 'FX';
        effectsButton.title = 'Escolha os efeitos aplicados quando este atalho iniciar a música';
        effectsButton.addEventListener('click', () => {
            expandedHotkeyEffectsSongId = expandedHotkeyEffectsSongId === songId ? null : songId;
            renderHotkeyPanel();
        });

        const clearBtn = document.createElement('span');
        clearBtn.className = 'hotkey-panel-clear';
        clearBtn.textContent = '×';
        clearBtn.title = 'Limpar atalho';
        clearBtn.addEventListener('click', () => clearHotkey(songId));

        row.appendChild(badge);
        row.appendChild(label);
        row.appendChild(effectsButton);
        row.appendChild(clearBtn);
        entry.appendChild(row);

        if (expandedHotkeyEffectsSongId === songId) {
            const effectsMenu = document.createElement('div');
            effectsMenu.className = 'hotkey-effects-menu';

            const help = document.createElement('div');
            help.className = 'hotkey-effects-help';
            help.textContent = 'Aplicado em quase toda a música antes de tocar.';
            effectsMenu.appendChild(help);

            HOTKEY_EFFECT_CATEGORIES.forEach(([categoryName, effects]) => {
                const category = document.createElement('div');
                category.className = 'hotkey-effects-category';
                category.textContent = categoryName;
                effectsMenu.appendChild(category);

                effects.forEach(([effectKey, effectName]) => {
                    const option = document.createElement('label');
                    option.className = 'hotkey-effect-option';
                    const checkbox = document.createElement('input');
                    checkbox.type = 'checkbox';
                    checkbox.checked = configuredEffects.includes(effectKey);
                    checkbox.addEventListener('change', () => {
                        const nextEffects = new Set(getSongState(songId)?.hotkey.effects || []);
                        if (checkbox.checked) {
                            if (effectKey === 'loop') nextEffects.delete('smoothLoop');
                            if (effectKey === 'smoothLoop') nextEffects.delete('loop');
                            nextEffects.add(effectKey);
                        } else {
                            nextEffects.delete(effectKey);
                        }
                        setSongHotkeyEffects(songId, [...nextEffects]);
                        renderHotkeyPanel();
                    });
                    const optionText = document.createElement('span');
                    optionText.textContent = effectName;
                    option.append(checkbox, optionText);
                    effectsMenu.appendChild(option);
                });
            });
            entry.appendChild(effectsMenu);
        }

        hotkeyPanelList.appendChild(entry);
    });
}

function toggleHotkeyPanel() {
    if (!hotkeyPanel) return;
    hotkeyPanel.classList.toggle('active');
    if (showHotkeysBtn) {
        showHotkeysBtn.textContent = hotkeyPanel.classList.contains('active') ? 'Ocultar atalhos' : 'Atalhos';
    }
    renderHotkeyPanel();
    if (hotkeyPanel.classList.contains('active')) {
        document.dispatchEvent(new CustomEvent('jukeboxPanelOpened', { detail: 'hotkeys' }));
    }
}
window.toggleHotkeyPanel = toggleHotkeyPanel;
showHotkeysBtn?.addEventListener('click', toggleHotkeyPanel);

document.addEventListener('jukeboxPanelOpened', event => {
    if (event.detail === 'hotkeys' || !hotkeyPanel?.classList.contains('active')) return;
    hotkeyPanel.classList.remove('active');
    if (showHotkeysBtn) showHotkeysBtn.textContent = 'Atalhos';
});

// keep the panel's titles fresh if it's open while someone renames a song
document.addEventListener('input', (event) => {
    if (hotkeyPanel?.classList.contains('active') && event.target.classList.contains('title-input')) {
        renderHotkeyPanel();
    }
});

function renderHotkeyBadge(songItem, key) {
    let badge = songItem.querySelector('.hotkey-badge');
    if (!badge) {
        badge = document.createElement('div');
        badge.className = 'hotkey-badge';
        songItem.appendChild(badge);
    }
    badge.textContent = key;
}

function removeHotkeyBadge(songItem) {
    const badge = songItem.querySelector('.hotkey-badge');
    if (badge) badge.remove();
}

function clearHotkey(songId) {
    const item = getSongState(songId)?.element;
    if (item) removeHotkeyBadge(item);
    clearSongHotkey(songId);
    if (expandedHotkeyEffectsSongId === songId) expandedHotkeyEffectsSongId = null;
    renderHotkeyPanel();
    document.dispatchEvent(new CustomEvent('jukeboxAtalhoMudou', { detail: { songId } }));
}

function normalizeHotkeyEffects(effectKeys) {
    if (!Array.isArray(effectKeys)) return [];
    const normalized = [...new Set(effectKeys.filter(key => VALID_HOTKEY_EFFECTS.has(key)))];
    if (normalized.includes('smoothLoop')) {
        return normalized.filter(key => key !== 'loop');
    }
    return normalized;
}

// assigns a hotkey to a song, taking it away from whoever had it before —
// shared by manual assignment and preset loading
function assignHotkey(key, songItem, effectKeys) {
    const songId = songItem.dataset.songId;
    const retainedEffects = effectKeys === undefined
        ? [...(getSongState(songId)?.hotkey.effects || [])]
        : normalizeHotkeyEffects(effectKeys);

    const previousSongId = getSongIdForHotkey(key);
    if (previousSongId && previousSongId !== songId) {
        const previousItem = getSongState(previousSongId)?.element;
        if (previousItem) removeHotkeyBadge(previousItem);
        clearSongHotkey(previousSongId);
    }
    clearHotkey(songId);

    assignSongHotkey(songId, key, retainedEffects);
    renderHotkeyBadge(songItem, key);
    renderHotkeyPanel();
    document.dispatchEvent(new CustomEvent('jukeboxAtalhoMudou', { detail: { songId } }));
}

// o catálogo de publicações do Studio (studio/integracao.js) devolve aos cartões publicados o atalho que o usuário deu
document.addEventListener('jukeboxAplicarAtalho', event => {
    const { songId, key, effects } = event.detail || {};
    const item = getSongState(songId)?.element;
    if (item && key) assignHotkey(key, item, effects);
});

function startHotkeyAssignment(songItem) {
    const hint = document.createElement('div');
    hint.className = 'hotkey-assign-hint';
    hint.textContent = 'Pressione 1–9 para atribuir um atalho (Esc cancela)';
    document.body.appendChild(hint);

    const cleanup = () => {
        document.removeEventListener('keydown', onKeyDown);
        hint.remove();
    };

    const onKeyDown = (event) => {
        const decisao = decidirAtalhoBiblioteca({
            key: event.key,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            altKey: event.altKey,
            repeat: event.repeat,
            target: event.target,
            activeElement: document.activeElement,
        }, { canal: 'hotkey-atribuicao' });
        if (!decisao.permitir) return;
        if (event.key === 'Escape') {
            cleanup();
            return;
        }
        if (/^[1-9]$/.test(event.key)) {
            event.preventDefault();
            assignHotkey(event.key, songItem);
            cleanup();
        }
    };

    document.addEventListener('keydown', onKeyDown);
}

// pressing 1-9 anywhere (outside of text inputs) triggers that song's hotkey.
// if the song is already playing, the same key stops it instead of
// restarting it — using fade, an instant cut, or inserting it alongside the
// currently playing songs, depending on hotkeyMode
document.addEventListener('keydown', (event) => {
    const decisao = decidirAtalhoBiblioteca({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        repeat: event.repeat,
        target: event.target,
        activeElement: document.activeElement,
    }, { canal: 'hotkey-faixa' });
    if (!decisao.permitir) return;

    const songId = getSongIdForHotkey(event.key);
    if (!songId) return;
    event.preventDefault();

    const isPlaying = getSongState(songId)?.status === 'playing';

    if (isPlaying) {
        if (hotkeyMode === 'fade') {
            fadeOut(songId);
        } else {
            stopSong(songId);
        }
    } else {
        prepareHotkeyPlayback(songId, getSongState(songId)?.hotkey.effects || []);
        if (hotkeyMode === 'fade') {
            fadeTo(songId);
        } else if (hotkeyMode === 'cut') {
            cutTo(songId);
        } else {
            playSong(songId);
        }
    }
});

function formatDuration(seconds) {
    if (!isFinite(seconds) || seconds < 0) seconds = 0;
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
}

function createRecordingIndicator() {
    const div = document.createElement('div');
    div.id = 'recording-indicator';
    div.style.cssText = `
        position: fixed;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        background: rgba(0, 0, 0, 0.9);
        color: white;
        padding: 20px 40px;
        border-radius: 10px;
        z-index: 10000;
        font-size: 18px;
        text-align: center;
    `;
    div.innerHTML = `
        <div>Recording your download...</div>
        <div style="margin-top: 10px; font-size: 14px;" id="recording-status">0:00 / 0:00</div>
        <div style="margin-top: 6px; font-size: 12px; color: rgba(255,255,255,0.6);">This plays in real time, so it takes as long as the song does.</div>
    `;
    document.body.appendChild(div);
    return div;
}

function updateRecordingStatus(current, duration, phase) {
    const statusEl = document.getElementById('recording-status');
    const titleEl = document.querySelector('#recording-indicator > div:first-child');
    if (phase === 'encoding') {
        if (titleEl) titleEl.textContent = 'Convertendo para mp3…';
        if (statusEl) statusEl.textContent = 'Quase pronto';
        return;
    }
    if (statusEl) {
        statusEl.textContent = `${formatDuration(current)} / ${formatDuration(duration)}`;
    }
}

function createLoadingIndicator() {
    const loadingDiv = document.createElement('div');
    loadingDiv.id = 'loading-indicator';
    loadingDiv.style.cssText = `
        position: fixed;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        background: rgba(0, 0, 0, 0.9);
        color: white;
        padding: 20px 40px;
        border-radius: 10px;
        z-index: 10000;
        font-size: 18px;
        text-align: center;
    `;
    loadingDiv.innerHTML = `
        <div>Downloading from YouTube...</div>
        <div style="margin-top: 10px; font-size: 14px;" id="loading-status">Please wait...</div>
    `;
    document.body.appendChild(loadingDiv);
    return loadingDiv;
}

function updateLoadingStatus(message) {
    const statusEl = document.getElementById('loading-status');
    if (statusEl) {
        statusEl.textContent = message;
    }
}

function removeLoadingIndicator() {
    const loadingDiv = document.getElementById('loading-indicator');
    if (loadingDiv) {
        loadingDiv.remove();
    }
}

let isDownloading = false;

window.addEventListener('beforeunload', (event) => {
    if (isDownloading) {
        event.preventDefault();
        event.returnValue = '';
        return '';
    }
});

async function downloadVideo(youtubeLink) {
    isDownloading = true;
    window.__isDownloading = true;
    const loadingIndicator = createLoadingIndicator();
    
    try {
        updateLoadingStatus('Buscando o áudio…');
        
        const audioPromise = fetch(`${API_URL}/download/youtube/audio`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: youtubeLink })
        });

        updateLoadingStatus('Buscando a miniatura…');
        const thumbnailPromise = fetch(`${API_URL}/download/youtube/thumbnail`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: youtubeLink })
        });

        const [audioResponse, thumbnailResponse] = await Promise.all([audioPromise, thumbnailPromise]);
        
        console.log('Audio response status:', audioResponse.status);
        console.log('Thumbnail response status:', thumbnailResponse.status);
        
        // handle audio response
        if (!audioResponse.ok) {
            const errorText = await audioResponse.text();
            console.error('Audio response error:', errorText);
            throw new Error(`audio download failed: ${audioResponse.statusText} - ${errorText}`);
        }
        
        updateLoadingStatus('Processando o áudio…');
        const contentDisposition = audioResponse.headers.get('Content-Disposition');
        if (!contentDisposition) {
            throw new Error('missing Content-Disposition header in audio response');
        }
        
        let videoTitle;
        const filenameStarMatch = contentDisposition.match(/filename\*=UTF-8''([^;]+)/);
        if (filenameStarMatch) {
            videoTitle = decodeURIComponent(filenameStarMatch[1]).replace(/\.(mp3|m4a)$/, '');
        } else {
            const filenameMatch = contentDisposition.match(/filename="?([^";\n]+)"?/);
            if (filenameMatch) {
                videoTitle = filenameMatch[1].replace(/\.(mp3|m4a)$/, '').replace(/"/g, '');
            } else {
                videoTitle = 'audio';
            }
        }
        videoTitle = videoTitle.replace(/\.(mp3|m4a)$/i, '').trim();
        
        console.log('Video title:', videoTitle);
        
        const audioBlob = await audioResponse.blob();
        console.log('Audio blob size:', audioBlob.size, 'bytes');
        console.log('Audio blob type:', audioBlob.type);
        
        if (audioBlob.size === 0) {
            throw new Error('Audio file is empty');
        }
        
        const audioFile = new File([audioBlob], `${videoTitle}.mp3`, { type: 'audio/mpeg' });

        // handle thumbnail response
        updateLoadingStatus('Processando a miniatura…');
        if (!thumbnailResponse.ok) {
            const errorText = await thumbnailResponse.text();
            console.error('Thumbnail response error:', errorText);
            throw new Error(`thumbnail download failed: ${thumbnailResponse.statusText} - ${errorText}`);
        }
        const thumbnailBlob = await thumbnailResponse.blob();
        const thumbnailFile = new File([thumbnailBlob], `${videoTitle}.jpg`, {
            type: thumbnailResponse.headers.get('Content-Type')
        });

        // populate input forms
        const audioDataTransfer = new DataTransfer();
        audioDataTransfer.items.add(audioFile);
        songFileInput.files = audioDataTransfer.files;

        const thumbnailDataTransfer = new DataTransfer();
        thumbnailDataTransfer.items.add(thumbnailFile);
        thumbnailFileInput.files = thumbnailDataTransfer.files;

        updateLoadingStatus('Download concluído! ✓');
        setTimeout(() => {
            removeLoadingIndicator();
            isDownloading = false;
            window.__isDownloading = false;
        }, 1000);

        console.log('Download successful:', videoTitle);

    } catch (error) {
        console.error('download failed:', error);
        console.error('Error stack:', error.stack);
        updateLoadingStatus(`Erro: ${error.message}`);
        setTimeout(() => {
            removeLoadingIndicator();
            isDownloading = false;
            window.__isDownloading = false;
        }, 5000);
    }
}

async function writeAudioResponseToFile(audioResponse, audioFileHandle) {
    if (!audioResponse.ok) {
        throw new Error(`Não foi possível ler o áudio editado (${audioResponse.status})`);
    }

    const writable = await audioFileHandle.createWritable();
    if (audioResponse.body && typeof audioResponse.body.pipeTo === 'function') {
        // Streams server-backed multi-hour edits directly to disk instead of
        // creating another enormous Blob in browser memory.
        await audioResponse.body.pipeTo(writable);
        return;
    }

    await writable.write(await audioResponse.blob());
    await writable.close();
}

async function writeBlobToFile(blob, fileHandle) {
    const writable = await fileHandle.createWritable();
    await writable.write(blob);
    await writable.close();
}

async function getSongAudioBlob(songItem) {
    const state = getSongState(songItem.dataset.songId);
    const source = state?.audioSource;
    if (source instanceof Blob) {
        return source;
    }
    const url = state?.audioStaticUrl || songItem.dataset.audioUrl;
    if (!url) throw new Error('Esta música não tem fonte de áudio');
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Não foi possível ler o áudio editado (${response.status})`);
    }
    return await response.blob();
}

async function getSongImageBlob(songItem) {
    const state = getSongState(songItem.dataset.songId);
    const source = state?.imageSource;
    if (source instanceof Blob) {
        return source;
    }
    const url = state?.thumbnailStaticUrl || songItem.querySelector('img')?.src;
    if (!url) throw new Error('Esta música não tem fonte de imagem');
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Não foi possível ler a imagem da música (${response.status})`);
    return await response.blob();
}

async function writeSongAudioToFile(songItem, fileHandle) {
    const state = getSongState(songItem.dataset.songId);
    const source = state?.audioSource;
    if (source instanceof Blob) {
        await writeBlobToFile(source, fileHandle);
        return;
    }
    const url = state?.audioStaticUrl || songItem.dataset.audioUrl;
    if (!url) throw new Error('Esta música não tem fonte de áudio');
    const response = await fetch(url);
    await writeAudioResponseToFile(response, fileHandle);
}

async function writeSongImageToFile(songItem, fileHandle) {
    const state = getSongState(songItem.dataset.songId);
    const source = state?.imageSource;
    if (source instanceof Blob) {
        await writeBlobToFile(source, fileHandle);
        return;
    }
    const url = state?.thumbnailStaticUrl || songItem.querySelector('img')?.src;
    if (!url) throw new Error('Esta música não tem fonte de imagem');
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Não foi possível ler a imagem da música (${response.status})`);
    await writeBlobToFile(await response.blob(), fileHandle);
}

async function presetFileExists(directoryHandle, filename) {
    try {
        await directoryHandle.getFileHandle(filename);
        return true;
    } catch (error) {
        if (error.name === 'NotFoundError') return false;
        throw error;
    }
}

async function copyPresetFile(directoryHandle, sourceName, targetName) {
    if (typeof directoryHandle.copyEntry === 'function') {
        await directoryHandle.copyEntry(sourceName, targetName);
        return;
    }
    const sourceHandle = await directoryHandle.getFileHandle(sourceName);
    const sourceFile = await sourceHandle.getFile();
    const targetHandle = await directoryHandle.getFileHandle(targetName, { create: true });
    await writeBlobToFile(sourceFile, targetHandle);
}

let loadedPresetFileNames = new Set();
let loadedPresetFolderName = 'preset';
let tituloNaAbertura = new Set();

function createNotFoundError(message = 'Arquivo não encontrado') {
    const err = new Error(message);
    err.name = 'NotFoundError';
    return err;
}

function createServerDirectoryHandle({ token, directoryName, files }) {
    const knownFiles = new Set(Array.isArray(files) ? files : []);

    function createServerFileHandle(filename) {
        return {
            kind: 'file',
            name: filename,
            async getFile() {
                const response = await fetch(`${API_URL}/preset/file`, {
                    method: 'GET',
                    headers: {
                        'X-Preset-Token': token,
                        'X-Preset-Filename': filename
                    }
                });
                if (response.status === 404) throw createNotFoundError(`Arquivo não encontrado: ${filename}`);
                if (!response.ok) throw new Error(`Não foi possível ler "${filename}" (${response.status})`);
                const blob = await response.blob();
                return new File([blob], filename, { type: blob.type });
            },
            async createWritable() {
                const chunks = [];
                return {
                    async write(data) {
                        chunks.push(data instanceof Blob ? data : new Blob([data]));
                    },
                    async close() {
                        const body = chunks.length === 1 ? chunks[0] : new Blob(chunks);
                        const response = await fetch(`${API_URL}/preset/file`, {
                            method: 'PUT',
                            headers: {
                                'Content-Type': 'application/octet-stream',
                                'X-Preset-Token': token,
                                'X-Preset-Filename': filename
                            },
                            body
                        });
                        if (!response.ok) {
                            throw new Error(`Não foi possível gravar "${filename}" (${response.status})`);
                        }
                        knownFiles.add(filename);
                    }
                };
            }
        };
    }

    return {
        kind: 'directory',
        name: directoryName || 'preset',
        async getFileHandle(filename, options = {}) {
            if (!options.create && !knownFiles.has(filename)) {
                throw createNotFoundError(`Arquivo não encontrado: ${filename}`);
            }
            return createServerFileHandle(filename);
        },
        async removeEntry(filename) {
            const response = await fetch(`${API_URL}/preset/file`, {
                method: 'DELETE',
                headers: {
                    'X-Preset-Token': token,
                    'X-Preset-Filename': filename
                }
            });
            knownFiles.delete(filename);
            if (response.status === 404) throw createNotFoundError(`Arquivo não encontrado: ${filename}`);
            if (!response.ok) throw new Error(`Não foi possível excluir "${filename}" (${response.status})`);
        },
        async copyEntry(sourceName, targetName) {
            const response = await fetch(`${API_URL}/preset/copy`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token, sourceName, targetName })
            });
            if (response.status === 404) throw createNotFoundError(`Arquivo não encontrado: ${sourceName}`);
            if (!response.ok) throw new Error(`Não foi possível copiar "${sourceName}" para "${targetName}" (${response.status})`);
            knownFiles.add(targetName);
        },
        async *entries() {
            for (const name of knownFiles) {
                yield [name, createServerFileHandle(name)];
            }
        }
    };
}

async function tryPickServerDirectoryHandle() {
    try {
        const response = await fetch(`${API_URL}/preset/pick-directory`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });
        if (!response.ok) return null;
        const result = await response.json();
        if (!result || !result.available) return null;
        if (result.cancelled) {
            const abortError = new Error('The user aborted a request.');
            abortError.name = 'AbortError';
            throw abortError;
        }
        return createServerDirectoryHandle(result);
    } catch (error) {
        if (error.name === 'AbortError') throw error;
        return null;
    }
}

const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

async function computeBlobCrc32(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
        crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

async function createStoredZipBlob(entries) {
    const encoder = new TextEncoder();
    const parts = [];
    const centralRecords = [];
    let offset = 0;

    for (const { name, blob } of entries) {
        const nameBytes = encoder.encode(name);
        const crc = await computeBlobCrc32(blob);
        const size = blob.size >>> 0;

        const localHeader = new Uint8Array(30 + nameBytes.length);
        const localView = new DataView(localHeader.buffer);
        localView.setUint32(0, 0x04034b50, true);
        localView.setUint16(4, 20, true);
        localView.setUint16(6, 0x0800, true); // UTF-8 filename flag
        localView.setUint16(8, 0, true); // STORE (no re-compression needed for mp3/jpg)
        localView.setUint16(10, 0, true);
        localView.setUint16(12, 0, true);
        localView.setUint32(14, crc, true);
        localView.setUint32(18, size, true);
        localView.setUint32(22, size, true);
        localView.setUint16(26, nameBytes.length, true);
        localView.setUint16(28, 0, true);
        localHeader.set(nameBytes, 30);

        const centralHeader = new Uint8Array(46 + nameBytes.length);
        const centralView = new DataView(centralHeader.buffer);
        centralView.setUint32(0, 0x02014b50, true);
        centralView.setUint16(4, 20, true);
        centralView.setUint16(6, 20, true);
        centralView.setUint16(8, 0x0800, true);
        centralView.setUint16(10, 0, true);
        centralView.setUint16(12, 0, true);
        centralView.setUint16(14, 0, true);
        centralView.setUint32(16, crc, true);
        centralView.setUint32(20, size, true);
        centralView.setUint32(24, size, true);
        centralView.setUint16(28, nameBytes.length, true);
        centralView.setUint16(30, 0, true);
        centralView.setUint16(32, 0, true);
        centralView.setUint16(34, 0, true);
        centralView.setUint16(36, 0, true);
        centralView.setUint32(38, 0, true);
        centralView.setUint32(42, offset >>> 0, true);
        centralHeader.set(nameBytes, 46);

        parts.push(localHeader, blob);
        centralRecords.push(centralHeader);
        offset += localHeader.byteLength + size;
    }

    const centralDirOffset = offset >>> 0;
    let centralDirSize = 0;
    for (const record of centralRecords) {
        parts.push(record);
        centralDirSize += record.byteLength;
    }

    const eocd = new Uint8Array(22);
    const eocdView = new DataView(eocd.buffer);
    eocdView.setUint32(0, 0x06054b50, true);
    eocdView.setUint16(4, 0, true);
    eocdView.setUint16(6, 0, true);
    eocdView.setUint16(8, entries.length, true);
    eocdView.setUint16(10, entries.length, true);
    eocdView.setUint32(12, centralDirSize >>> 0, true);
    eocdView.setUint32(16, centralDirOffset, true);
    eocdView.setUint16(20, 0, true);
    parts.push(eocd);

    return new Blob(parts, { type: 'application/zip' });
}

function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Mídia apagada nesta sessão (por título decodificado do arquivo): nomes reais dos arquivos, p.ex. `.wav`. */
const deletedMedia = new Map();

/** Dados do cartão que o planejador de escrita (studio/preset-formato.mjs) precisa; ainda sem o formato novo do áudio. */
function coletarItemEscrita(songItem) {
    const titleInput = songItem.querySelector('.title-input');
    const songId = songItem.dataset.songId;
    const state = getSongState(songId);
    const hotkey = state?.hotkey.key || null;
    const audioFormat = songItem.dataset.audioFormat;
    const publicacao = state?.publicacao;
    return {
        chave: songId,
        tituloAtual: encodeURIComponent(titleInput.value.trim()),
        tituloPersistido: songItem.dataset.presetTitle || null,
        fileTitlePersistido: songItem.dataset.fileTitle || songItem.dataset.presetTitle || null,
        audioPersistido: audioFormat && songItem.dataset.audioFileName
            ? { arquivo: songItem.dataset.audioFileName, formato: audioFormat }
            : null,
        imagemPersistida: songItem.dataset.imageFileName || null,
        audioEditado: songItem.dataset.audioEdited === 'true',
        formatoNovo: null,
        publicacao: publicacao?.publicacaoId
            ? { publicacaoId: publicacao.publicacaoId, versao: publicacao.versao, hash: publicacao.hash ?? null }
            : null,
        campos: {
            genres: songItem.getAttribute('data-genres').split(',').filter(g => g.trim()),
            tags: songItem.getAttribute('data-tags').split(',').filter(t => t.trim()),
            folder: songItem.dataset.folder || null,
            markers: getMarkers(songId),
            hotkey,
            hotkeyEffects: hotkey ? [...(state?.hotkey.effects || [])] : []
        }
    };
}

/**
 * Prepara todos os itens: música nova ou com áudio editado tem os bytes lidos AGORA para descobrir o formato real
 * (WAV ou MP3) antes de nomear o arquivo; os demais não leem nada.
 * @returns {Promise<{ itens: object[], blobs: Map<string, Blob>, porChave: Map<string, HTMLElement> }>}
 */
async function prepararItensDeEscrita(songItems) {
    const itens = [];
    const blobs = new Map();
    const porChave = new Map();
    for (const songItem of songItems) {
        const item = coletarItemEscrita(songItem);
        porChave.set(item.chave, songItem);
        if (!item.tituloPersistido || item.audioEditado) {
            const blob = await runPresetSaveStep(item.tituloAtual, 'preparar o arquivo de áudio', () => getSongAudioBlob(songItem));
            blobs.set(item.chave, blob);
            item.formatoNovo = await detectarFormatoDoBlob(blob);
        }
        itens.push(item);
    }
    // Composição adaptativa: o item da reserva leva o pacote, e os canais entram como arquivos do preset.
    if (itens.some(item => item.publicacao)) {
        const { anexarPacotes } = await import('./adaptativa/preset.js');
        await runPresetSaveStep('preset', 'ler as composições adaptativas', () => anexarPacotes(itens, item => getSongState(item.chave)?.publicacao?.pacoteDoPreset ?? null));
    }
    return { itens, blobs, porChave };
}

/** O WAV de um canal adaptativo para gravar no preset. */
async function blobDoCanalAdaptativo(hash) {
    const { blobDoCanal } = await import('./adaptativa/preset.js');
    return blobDoCanal(hash);
}

/** Depois de salvar: o cartão passa a apontar para os arquivos realmente gravados. */
function registrarIdentidadeSalva(songItem, itemPlano) {
    const titleInput = songItem.querySelector('.title-input');
    songItem.dataset.presetTitle = itemPlano.tituloAtual;
    songItem.dataset.fileTitle = itemPlano.fileTitleFinal;
    const explicito = Boolean(itemPlano.entrada.midia);
    if (explicito) {
        songItem.dataset.audioFormat = itemPlano.audio.formato;
        songItem.dataset.audioFileName = itemPlano.audio.nome;
        songItem.dataset.imageFileName = itemPlano.imagem.nome;
    } else {
        delete songItem.dataset.audioFormat;
        delete songItem.dataset.audioFileName;
        delete songItem.dataset.imageFileName;
    }
    titleInput.defaultValue = titleInput.value.trim();
    delete songItem.dataset.audioEdited;
}

async function savePresetBrowserFallback(songItems) {
    // Limitação do fallback no navegador: o download em .zip não tem acesso ao sistema de arquivos
    // nem à pasta de origem, empacotando apenas as músicas atualmente carregadas na interface.
    const desiredTitles = new Set();
    for (const songItem of songItems) {
        const readableTitle = songItem.querySelector('.title-input')?.value.trim();
        if (!readableTitle) throw new Error('Toda música precisa de um título antes de salvar.');
        const encodedTitle = encodeURIComponent(readableTitle);
        if (desiredTitles.has(encodedTitle)) {
            throw new Error(`Duas músicas têm o mesmo título: ${readableTitle}`);
        }
        desiredTitles.add(encodedTitle);
    }

    const indicator = createPresetLoadIndicator(songItems.length, 'Salvando preset…');
    try {
        const { itens, blobs, porChave } = await prepararItensDeEscrita(songItems);
        const plano = planejarEscritaPreset({ modo: 'zip', itens, existe: nome => loadedPresetFileNames.has(nome) });
        if (!plano.ok) throw new Error(plano.mensagem);

        const filesToExport = [];
        const bgSave = await getPresetBackgroundForSave();
        const resultado = await executarPlanoDePreset({
            plano,
            io: {
                gravarAudio: async item => {
                    filesToExport.push({ name: item.audio.nome, blob: blobs.get(item.chave) ?? await getSongAudioBlob(porChave.get(item.chave)) });
                },
                gravarImagem: async item => {
                    filesToExport.push({ name: item.imagem.nome, blob: await getSongImageBlob(porChave.get(item.chave)) });
                },
                gravarCanal: async (_item, canal) => {
                    filesToExport.push({ name: canal.nome, blob: await blobDoCanalAdaptativo(canal.hash) });
                },
                gravarManifesto: async entradas => {
                    if (bgSave.action === 'write' && bgSave.blob) {
                        if (bgSave.dirty || !loadedPresetFileNames.has(bgSave.fileName)) {
                            filesToExport.push({ name: bgSave.fileName, blob: bgSave.blob });
                        }
                    }
                    const metadataBlob = new Blob([JSON.stringify(entradas, null, 2)], { type: 'application/json' });
                    if (filesToExport.length === 0) {
                        triggerBlobDownload(metadataBlob, 'preset_metadata.json');
                    } else {
                        const label = indicator.querySelector('.preset-load-label');
                        if (label) label.textContent = 'Empacotando os arquivos do preset (.zip)…';
                        const zipBlob = await createStoredZipBlob([
                            { name: 'preset_metadata.json', blob: metadataBlob },
                            ...filesToExport
                        ]);
                        triggerBlobDownload(zipBlob, `${loadedPresetFolderName || 'preset'}.zip`);
                    }
                }
            }
        });
        if (!resultado.ok) throw new Error(resultado.mensagem);

        deletedSongs.length = 0;
        deletedMedia.clear();
        plano.itens.forEach(itemPlano => {
            registrarIdentidadeSalva(porChave.get(itemPlano.chave), itemPlano);
            loadedPresetFileNames.add(itemPlano.audio.nome);
            loadedPresetFileNames.add(itemPlano.imagem.nome);
            itemPlano.canais.forEach(canal => loadedPresetFileNames.add(canal.nome));
        });
        loadedPresetFileNames.add('preset_metadata.json');
        if (bgSave.action === 'write' && bgSave.blob) {
            for (const name of [...loadedPresetFileNames]) {
                if (isPresetBackgroundFilename(name)) loadedPresetFileNames.delete(name);
            }
            loadedPresetFileNames.add(bgSave.fileName);
            markPresetBackgroundSaved({ fileName: bgSave.fileName, blob: bgSave.blob });
        } else if (bgSave.action === 'remove') {
            for (const name of [...loadedPresetFileNames]) {
                if (isPresetBackgroundFilename(name)) loadedPresetFileNames.delete(name);
            }
            markPresetBackgroundSaved({ removed: true });
        }
        console.log('saved preset via browser fallback');
    } finally {
        indicator.remove();
    }
}

async function runPresetSaveStep(title, step, callback) {
    try {
        return await callback();
    } catch (error) {
        const readableTitle = (() => {
            try { return decodeURIComponent(title); } catch { return title; }
        })();
        const wrappedError = new Error(`Não foi possível ${step} de "${readableTitle}": ${error.message}`);
        wrappedError.cause = error;
        throw wrappedError;
    }
}

async function savePreset() {
    window.__isSavingPreset = true;
    try {
        const songItems = getOrderedSongStates().map(state => state.element).filter(Boolean);
        let directoryHandle = null;

        if (supportsFileSystemAccess) {
            directoryHandle = await window.showDirectoryPicker();
        } else {
            directoryHandle = await tryPickServerDirectoryHandle();
            if (!directoryHandle) {
                await savePresetBrowserFallback(songItems);
                return;
            }
        }

        let presetData = [];

        // load preset_metadata.json if it exists, create one if it doesnt
        try {
            const presetMetadataHandle = await directoryHandle.getFileHandle('preset_metadata.json');
            const metadataFile = await presetMetadataHandle.getFile();
            const metadataText = await metadataFile.text();
            presetData = metadataText.trim() ? JSON.parse(metadataText) : [];
        } catch (err) {
            if (err.name === 'NotFoundError') {
                console.log('no existing preset_metadata.json, starting fresh');
            } else {
                throw err;
            }
        }

        // songs deleted in this session leave the metadata now; their FILES are removed only after the new
        // metadata is committed (and never if another song still points to the same file)
        const apagados = deletedSongs.map(title => ({
            fileTitle: encodeURIComponent(title),
            audio: deletedMedia.get(title)?.audio ?? null,
            imagem: deletedMedia.get(title)?.imagem ?? null
        }));
        presetData = presetData.filter(
            song => !deletedSongs.includes(decodeURIComponent(song.currentTitle))
        );

        const desiredTitles = new Set();
        for (const songItem of songItems) {
            const readableTitle = songItem.querySelector('.title-input')?.value.trim();
            if (!readableTitle) throw new Error('Toda música precisa de um título antes de salvar.');
            const encodedTitle = encodeURIComponent(readableTitle);
            if (desiredTitles.has(encodedTitle)) {
                throw new Error(`Duas músicas têm o mesmo título: ${readableTitle}`);
            }
            desiredTitles.add(encodedTitle);
        }

        // 1) preparar e PLANEJAR tudo antes de escrever qualquer arquivo
        const { itens, blobs, porChave } = await prepararItensDeEscrita(songItems);
        const existentes = new Set();
        for (const nome of nomesParaVerificar(itens)) {
            if (await runPresetSaveStep(nome, 'verificar o arquivo', () => presetFileExists(directoryHandle, nome))) existentes.add(nome);
        }
        const plano = planejarEscritaPreset({ modo: 'pasta', itens, existe: nome => existentes.has(nome), apagados });
        if (!plano.ok) throw new Error(plano.mensagem);

        // 2) o manifesto novo (só vale depois de todos os arquivos gravados)
        const updatedData = [];
        plano.itens.forEach((itemPlano, indice) => {
            const persistedPresetTitle = itens[indice].tituloPersistido;
            const existingIndex = persistedPresetTitle
                ? presetData.findIndex(item => item.currentTitle === persistedPresetTitle)
                : -1;
            if (existingIndex !== -1) {
                console.log(`updating existing song: ${decodeURIComponent(persistedPresetTitle)} to ${decodeURIComponent(itemPlano.tituloAtual)}`);
                presetData[existingIndex] = itemPlano.entrada;
            } else {
                console.log(`adding new song: ${decodeURIComponent(itemPlano.tituloAtual)}`);
                presetData.push(itemPlano.entrada);
            }
            updatedData.push(itemPlano.entrada);
        });

        const dadosMesclados = deveMesclarComDisco(directoryHandle.name, loadedPresetFolderName)
            ? mesclarMetadados({
                noDisco: presetData,
                daTela: updatedData,
                apagadas: deletedSongs,
                tituloNaAbertura,
            })
            : updatedData;

        const dadosFinais = [];
        for (const item of dadosMesclados) {
            const isDaTela = updatedData.some(d => d.currentTitle === item.currentTitle);
            if (isDaTela) {
                dadosFinais.push(item);
                continue;
            }
            // Item que entrou por fora (ex.: conector MCP): confere se os arquivos existem na pasta
            const nomes = nomesEstaticosDoItem(item);
            const audioExiste = nomes.ok && await presetFileExists(directoryHandle, nomes.audio);
            const imagemExiste = nomes.ok && await presetFileExists(directoryHandle, nomes.imagem);
            if (audioExiste && imagemExiste) {
                dadosFinais.push(item);
            } else {
                console.warn(`Jukebox: descartando item externo incompleto "${item.currentTitle}" (áudio: ${audioExiste}, imagem: ${imagemExiste})`);
            }
        }
        const planoFinal = { ...plano, removerDepois: removerReferenciados(plano.removerDepois, dadosFinais) };

        // 3) arquivos -> manifesto -> remoção dos arquivos antigos (só se tudo antes deu certo)
        const resultado = await executarPlanoDePreset({
            plano: planoFinal,
            entradasManifesto: dadosFinais,
            io: {
                gravarAudio: async item => {
                    const songItem = porChave.get(item.chave);
                    const audioFileHandle = await directoryHandle.getFileHandle(item.audio.nome, { create: true });
                    try {
                        if (blobs.has(item.chave)) await writeBlobToFile(blobs.get(item.chave), audioFileHandle);
                        else await writeSongAudioToFile(songItem, audioFileHandle);
                    } catch (sourceError) {
                        if (!item.audio.copiarDe) throw sourceError;
                        await copyPresetFile(directoryHandle, item.audio.copiarDe, item.audio.nome);
                    }
                },
                gravarImagem: async item => {
                    const songItem = porChave.get(item.chave);
                    const imageFileHandle = await directoryHandle.getFileHandle(item.imagem.nome, { create: true });
                    try {
                        await writeSongImageToFile(songItem, imageFileHandle);
                    } catch (sourceError) {
                        if (!item.imagem.copiarDe) throw sourceError;
                        await copyPresetFile(directoryHandle, item.imagem.copiarDe, item.imagem.nome);
                    }
                },
                gravarCanal: async (_item, canal) => {
                    const canalHandle = await directoryHandle.getFileHandle(canal.nome, { create: true });
                    await writeBlobToFile(await blobDoCanalAdaptativo(canal.hash), canalHandle);
                },
                gravarManifesto: async entradas => {
                    const presetMetadataHandle = await directoryHandle.getFileHandle('preset_metadata.json', { create: true });
                    const presetMetadataWritable = await presetMetadataHandle.createWritable();
                    await presetMetadataWritable.write(JSON.stringify(entradas, null, 2));
                    await presetMetadataWritable.close();
                },
                remover: async nome => {
                    try {
                        await directoryHandle.removeEntry(nome);
                    } catch (error) {
                        if (error.name === 'NotFoundError') return;
                        console.warn(`could not remove old file ${nome}:`, error);
                        throw error;
                    }
                }
            }
        });
        if (!resultado.ok) throw new Error(resultado.mensagem);
        deletedSongs.length = 0;
        deletedMedia.clear();

        const bgSave = await getPresetBackgroundForSave();
        if (bgSave.action === 'write' && bgSave.blob) {
            const bgExists = await presetFileExists(directoryHandle, bgSave.fileName);
            if (bgSave.dirty || !bgExists) {
                await runPresetSaveStep(bgSave.fileName, 'salvar o fundo do preset', async () => {
                    const bgHandle = await directoryHandle.getFileHandle(bgSave.fileName, { create: true });
                    const bgWritable = await bgHandle.createWritable();
                    await bgWritable.write(bgSave.blob);
                    await bgWritable.close();
                });
            }
            for (const candidate of getAllPresetBackgroundFilenames()) {
                if (candidate.toLowerCase() === bgSave.fileName.toLowerCase()) continue;
                try {
                    await directoryHandle.removeEntry(candidate);
                } catch (error) {
                    if (error.name !== 'NotFoundError') {
                        console.warn(`could not remove old preset background ${candidate}:`, error);
                    }
                }
            }
            markPresetBackgroundSaved({ fileName: bgSave.fileName, blob: bgSave.blob });
        } else if (bgSave.action === 'remove') {
            for (const candidate of getAllPresetBackgroundFilenames()) {
                try {
                    await directoryHandle.removeEntry(candidate);
                } catch (error) {
                    if (error.name !== 'NotFoundError') {
                        console.warn(`could not remove preset background ${candidate}:`, error);
                    }
                }
            }
            markPresetBackgroundSaved({ removed: true });
        }

        tituloNaAbertura = new Set(dadosFinais.map(m => m.currentTitle).filter(Boolean));

        // Only advance the in-memory persisted identity after both media and
        // metadata have been committed successfully.
        plano.itens.forEach(itemPlano => registrarIdentidadeSalva(porChave.get(itemPlano.chave), itemPlano));

        console.log('saved preset');
    } catch (error) {
        if (error?.name !== 'AbortError') {
            console.error('error saving preset:', error);
            alert(error.message || 'Não foi possível salvar o preset.');
        }
    } finally {
        window.__isSavingPreset = false;
    }
}

function createPresetLoadIndicator(totalSongs = null, initialLabel = 'Carregando preset…') {
    document.querySelector('.preset-load-indicator')?.remove();
    const hasKnownTotal = Number.isFinite(totalSongs);

    const indicator = document.createElement('div');
    indicator.className = 'preset-load-indicator';
    indicator.setAttribute('role', 'status');
    indicator.setAttribute('aria-live', 'polite');
    indicator.setAttribute('aria-busy', 'true');

    const label = document.createElement('div');
    label.className = 'preset-load-label';
    label.textContent = hasKnownTotal
        ? `Carregando músicas… 0 / ${totalSongs}`
        : initialLabel;

    const progress = document.createElement('div');
    progress.className = 'preset-load-progress';
    progress.classList.toggle('indeterminate', !hasKnownTotal);
    const progressFill = document.createElement('div');
    progressFill.className = 'preset-load-progress-fill';
    progress.appendChild(progressFill);

    indicator.append(label, progress);
    document.body.appendChild(indicator);
    return indicator;
}

function updatePresetLoadIndicator(indicator, loaded, total) {
    const label = indicator.querySelector('.preset-load-label');
    const progressFill = indicator.querySelector('.preset-load-progress-fill');
    if (label) label.textContent = `Carregando músicas… ${loaded} / ${total}`;
    progressFill?.parentElement?.classList.remove('indeterminate');
    if (progressFill) progressFill.style.width = `${total > 0 ? (loaded / total) * 100 : 100}%`;
}

async function indexPresetFiles(directoryHandle, indicator) {
    const fileHandles = new Map();
    const label = indicator.querySelector('.preset-load-label');
    if (label) label.textContent = 'Indexando os arquivos da playlist…';

    for await (const [name, handle] of directoryHandle.entries()) {
        if (handle.kind === 'file') fileHandles.set(name, handle);
    }
    return fileHandles;
}

async function loadPresetSongFiles(fileHandles, songMetadata) {
    const currentTitle = songMetadata.currentTitle;
    const genres = (songMetadata.genres || [])
        .map(genre => genre === 'modern' ? 'mystery' : genre)
        .filter(Boolean);
    const tags = songMetadata.tags || [];

    // `resolucao` vem de resolverArquivosDoItem: item antigo = <título>.mp3 + <título>.jpg; item com `midia` = nomes declarados
    const loadPair = async resolucao => {
        const audioEntry = fileHandles.get(resolucao.nomeAudio);
        const thumbnailEntry = fileHandles.get(resolucao.nomeImagem);
        if (!audioEntry || !thumbnailEntry) throw new Error('Falta o áudio ou a miniatura');
        let [audioFile, thumbnailFile] = await Promise.all([
            audioEntry.getFile(),
            thumbnailEntry.getFile()
        ]);
        if (resolucao.explicita) {
            // só itens com formato declarado são conferidos; o arquivo nunca é convertido nem renomeado
            const cabecalho = new Uint8Array(await audioFile.slice(0, 16).arrayBuffer());
            const conferido = conferirCabecalhoDoItem({ item: songMetadata, nomeArquivo: resolucao.nomeAudio, formato: resolucao.formato, bytes: cabecalho });
            if (!conferido.ok) throw new Error(conferido.mensagem);
            if (audioFile.type !== resolucao.mime) audioFile = new File([audioFile], audioFile.name, { type: resolucao.mime });
            // hash declarado: só conferido em item de publicação do Studio e dentro do limite de tamanho (ler o arquivo inteiro custa)
            if (resolucao.hash && resolucao.publicacaoId && audioFile.size <= LIMITE_BYTES_VERIFICAR_HASH) {
                const { calcularSha256Bytes } = await import('./studio/midias.js');
                const hashCalculado = await calcularSha256Bytes(new Uint8Array(await audioFile.arrayBuffer()));
                const hashOk = conferirHashDoItem({ item: songMetadata, nomeArquivo: resolucao.nomeAudio, hashDeclarado: resolucao.hash, hashCalculado });
                if (!hashOk.ok) throw new Error(hashOk.mensagem);
            }
        }
        return { audioFile, thumbnailFile };
    };

    try {
        let decodedTitle = currentTitle;
        try {
            decodedTitle = decodeURIComponent(currentTitle);
        } catch {}

        // Resolve the filename from the index instead of causing failed file
        // operations for every song while guessing Google Drive's encoding.
        const resolucao = resolverArquivosDoItem({
            item: songMetadata,
            titulosCandidatos: [
                currentTitle.replace(/%/g, '_'),
                revertUnderscoreEncoding(currentTitle),
                currentTitle,
                decodedTitle
            ],
            temArquivo: nome => fileHandles.has(nome)
        });
        if (!resolucao.ok) throw new Error(resolucao.mensagem);
        const fileTitle = resolucao.fileTitle;
        const files = await loadPair(resolucao);

        return {
            ...songMetadata,
            ...files,
            fileTitle,
            // só presets com `midia` carregam o formato; nos antigos continua tudo como era (mp3)
            ...(resolucao.explicita ? { audioFormato: resolucao.formato, audioNome: resolucao.nomeAudio, imagemNome: resolucao.nomeImagem, publicacao: resolucao.publicacaoId ? { publicacaoId: resolucao.publicacaoId, versao: resolucao.publicacaoVersao, hash: resolucao.hash } : null } : {}),
            // Composição adaptativa completa no preset: entra no banco depois da carga (ver importarComposicoesDoPreset).
            ...(resolucao.adaptativa && resolucao.faltamCanais.length === 0 ? { adaptativa: resolucao.adaptativa } : {}),
            ...(resolucao.faltamCanais.length ? { faltamCanais: resolucao.faltamCanais } : {}),
            genres,
            tags,
            decodedTitle
        };
    } catch (error) {
        let readableTitle = currentTitle;
        try {
            readableTitle = decodeURIComponent(currentTitle);
        } catch {}
        console.error(`could not load files for ${readableTitle}`, error);
        return null;
    }
}

function createPresetSongItem(song) {
    const songItem = document.createElement('div');
    songItem.className = 'song-item';
    songItem.draggable = true;
    songItem.dataset.genres = song.genres.join(',');
    songItem.dataset.tags = song.tags.join(',');
    songItem.dataset.presetTitle = song.currentTitle;
    songItem.dataset.fileTitle = song.fileTitle;
    if (song.audioFormato) {
        songItem.dataset.audioFormat = song.audioFormato;
        songItem.dataset.audioFileName = song.audioNome;
        if (song.imagemNome) songItem.dataset.imageFileName = song.imagemNome;
        if (song.publicacao) songItem.dataset.publicacaoId = song.publicacao.publicacaoId;
    }
    songItem.dataset.searchTitle = song.decodedTitle.toLowerCase();
    if (song.folder) songItem.dataset.folder = song.folder;

    const titleInput = document.createElement('input');
    titleInput.spellcheck = false;
    titleInput.className = 'title-input';
    titleInput.value = song.decodedTitle;
    titleInput.defaultValue = song.decodedTitle;
    titleInput.addEventListener('dragover', event => event.preventDefault());
    titleInput.addEventListener('drop', event => {
        event.preventDefault();
        event.stopPropagation();
    });

    const metadata = document.createElement('p');
    metadata.textContent =
        `${song.tags.map(rotuloDoGenero).join(' + ')}${song.genres.length > 0 ? ' | ' + song.genres.map(rotuloDoGenero).join(' + ') : ''}`;

    const thumbnail = document.createElement('img');
    thumbnail.loading = 'lazy';
    thumbnail.decoding = 'async';
    thumbnail.fetchPriority = 'low';
    thumbnail.alt = song.decodedTitle;

    songItem.append(titleInput, metadata, thumbnail);
    return songItem;
}

export function receberMusicaNoPlayer(dados) {
    const { pasta, item, audio, capa } = dados || {};
    if (!pasta || !item || !item.currentTitle || !audio || !capa) {
        return { recebido: false, motivo: 'Parâmetros inválidos para receber música.' };
    }

    const pastaAlvo = String(pasta).trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop();
    const pastaAberta = (loadedPresetFolderName || '').trim();

    if (!pastaAberta || (pasta !== pastaAberta && pastaAlvo !== pastaAberta)) {
        return {
            recebido: false,
            motivo: `Preset "${pastaAlvo}" não está aberto na Jukebox (aberto: "${pastaAberta || 'nenhum'}").`,
        };
    }

    const r = criarCartaoDaMusicaRecebida(item, audio, capa, dados);
    if (r.recebido) document.dispatchEvent(new Event('songsUpdated'));
    return r;
}

/** Decodifica o base64 e cria o cartão da música como já salvo no preset aberto; não avisa `songsUpdated`. */
function criarCartaoDaMusicaRecebida(item, audio, capa, dados = {}) {
    let audioFile, thumbnailFile, negociado;
    try {
        const binAudio = atob(audio);
        const bytesAudio = new Uint8Array(binAudio.length);
        for (let i = 0; i < binAudio.length; i++) bytesAudio[i] = binAudio.charCodeAt(i);
        // sem declaração do chamador a recepção continua MP3; formato/MIME/arquivo declarados são conferidos com os bytes
        negociado = negociarMusicaRecebida({ dados: { ...dados, item }, bytes: bytesAudio });
        if (!negociado.ok) return { recebido: false, motivo: negociado.motivo };
        audioFile = new File([bytesAudio], negociado.nomeAudio, { type: negociado.mime });

        const binCapa = atob(capa);
        const bytesCapa = new Uint8Array(binCapa.length);
        for (let i = 0; i < binCapa.length; i++) bytesCapa[i] = binCapa.charCodeAt(i);
        thumbnailFile = new File([bytesCapa], `${item.currentTitle}.jpg`, { type: 'image/jpeg' });
    } catch (err) {
        return { recebido: false, motivo: `Erro ao decodificar base64: ${err.message}` };
    }

    const estados = getAllSongStates();
    const existente = estados.find(s =>
        s.element?.dataset.presetTitle === item.currentTitle ||
        s.element?.dataset.fileTitle === item.currentTitle
    );
    if (existente) {
        clearHotkey(existente.id);
        removeSongAudio(existente.id);
        existente.element?.remove();
    }

    const song = {
        currentTitle: item.currentTitle,
        fileTitle: item.currentTitle,
        decodedTitle: decodeURIComponent(item.currentTitle),
        genres: Array.isArray(item.genres) ? item.genres : [],
        tags: Array.isArray(item.tags) ? item.tags : [],
        folder: item.folder || null,
        markers: Array.isArray(item.markers) ? item.markers : [],
        hotkey: item.hotkey || null,
        hotkeyEffects: Array.isArray(item.hotkeyEffects) ? item.hotkeyEffects : [],
        audioFile,
        thumbnailFile,
        ...(negociado.declarada ? { audioFormato: negociado.formato, audioNome: negociado.nomeAudio } : {}),
    };

    const songItem = createPresetSongItem(song);
    songItem.dataset.presetTitle = item.currentTitle;
    songItem.dataset.fileTitle = item.currentTitle;
    addSongToPlayer(songItem, audioFile, thumbnailFile);

    if (song.markers?.length) {
        setMarkers(songItem.dataset.songId, song.markers);
    }
    if (song.hotkey) {
        assignHotkey(song.hotkey, songItem, song.hotkeyEffects);
    }

    loadedPresetFileNames.add(negociado.nomeAudio);
    loadedPresetFileNames.add(`${item.currentTitle}.jpg`);
    tituloNaAbertura.add(item.currentTitle);

    return { recebido: true, titulo: song.decodedTitle };
}


/** Há algo na tela que o mestre perderia ao trocar de preset (músicas novas, apagadas, com áudio ou título editado)? */
function temMusicasNaoSalvas() {
    if (deletedSongs.length > 0) return true;
    return getAllSongStates().some(s => {
        const el = s.element;
        if (!el) return false;
        if (!el.dataset.presetTitle || el.dataset.audioEdited === 'true') return true;
        const titulo = el.querySelector('.title-input');
        return Boolean(titulo && titulo.value !== titulo.defaultValue);
    });
}

let aberturaEmCurso = null;

/**
 * Abre na Jukebox um preset enviado pelo conector, em etapas (`inicio`, `musica`, `fim`): zera o player como o
 * carregar preset e vai criando os cartões já salvos. Sem `forcar`, recusa se houver músicas não salvas na tela.
 */
export function receberAberturaDePreset(dados) {
    const { pasta, etapa } = dados || {};
    const nomeDaPasta = String(pasta ?? '').trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop();
    if (!nomeDaPasta) return { recebido: false, motivo: 'Parâmetro "pasta" é obrigatório.' };

    if (etapa === 'inicio') {
        if (!Array.isArray(dados.metadados)) return { recebido: false, motivo: 'Parâmetro "metadados" (lista) é obrigatório no início.' };
        if (dados.forcar !== true && temMusicasNaoSalvas()) {
            return {
                recebido: false,
                motivo: `A Jukebox tem músicas não salvas (preset aberto: "${loadedPresetFolderName}"). Salve o preset na Jukebox ou peça de novo com forcar: true para descartá-las.`,
            };
        }
        clearAllSongs();
        resetFolders();
        expandedHotkeyEffectsSongId = null;
        renderHotkeyPanel();
        deletedSongs.length = 0;
        deletedMedia.clear();
        loadedPresetFileNames = new Set(['preset_metadata.json']);
        loadedPresetFolderName = nomeDaPasta;
        setActivePresetBackground({
            presetKey: `folder:${nomeDaPasta}`,
            presetName: nomeDaPasta,
            defaultUrl: null,
            defaultFileName: null,
            defaultBlob: null,
            isDefaultPreset: false
        });
        // Só entram as músicas que de fato chegarem: as puladas não podem ser lidas como "apagadas" ao salvar.
        tituloNaAbertura = new Set();
        aberturaEmCurso = { pasta: nomeDaPasta, recebidas: 0 };
        globalThis.__isLoadingPreset = true;
        document.dispatchEvent(new Event('songsUpdated'));
        return { recebido: true, etapa };
    }

    if (!aberturaEmCurso || aberturaEmCurso.pasta !== nomeDaPasta) {
        return { recebido: false, motivo: `Nenhuma abertura do preset "${nomeDaPasta}" em andamento: comece pela etapa "inicio".` };
    }

    if (etapa === 'musica') {
        const { item, audio, capa } = dados;
        if (!item || !item.currentTitle || !audio || !capa) return { recebido: false, motivo: 'Parâmetros inválidos para receber música.' };
        const r = criarCartaoDaMusicaRecebida(item, audio, capa, dados);
        if (r.recebido) aberturaEmCurso.recebidas++;
        return r;
    }

    if (etapa === 'fim') {
        const { recebidas } = aberturaEmCurso;
        aberturaEmCurso = null;
        globalThis.__isLoadingPreset = false;
        document.dispatchEvent(new Event('songsUpdated'));
        return { recebido: true, etapa, musicas: recebidas, ...(dados.abortado === true ? { abortado: true } : {}) };
    }

    return { recebido: false, motivo: `Etapa "${etapa}" desconhecida (use inicio, musica ou fim).` };
}

async function populatePresetFromFileHandles(fileHandles, presetMetadata, loadIndicator = null, folderName = 'preset') {
    clearAllSongs();
    resetFolders();
    expandedHotkeyEffectsSongId = null;
    renderHotkeyPanel();
    loadedPresetFileNames = new Set(fileHandles.keys());
    loadedPresetFolderName = folderName || 'preset';
    tituloNaAbertura = new Set(presetMetadata.map(m => m.currentTitle).filter(Boolean));

    const bgFileName = findPresetBackgroundFilename(fileHandles.keys());
    let bgFile = null;
    let bgUrl = null;
    if (bgFileName) {
        try {
            bgFile = await fileHandles.get(bgFileName).getFile();
            bgUrl = URL.createObjectURL(bgFile);
        } catch (error) {
            console.warn(`Could not load preset background (${bgFileName}):`, error);
        }
    }
    setActivePresetBackground({
        presetKey: `folder:${loadedPresetFolderName}`,
        presetName: loadedPresetFolderName,
        defaultUrl: bgUrl,
        defaultFileName: bgUrl ? bgFileName : null,
        defaultBlob: bgUrl ? bgFile : null,
        isDefaultPreset: false
    });

    document.dispatchEvent(new Event('songsUpdated'));

    const indicator = loadIndicator || createPresetLoadIndicator(presetMetadata.length);
    const FILE_BATCH_SIZE = 24;
    let loadedCount = 0;
    const composicoes = [];

    try {
        updatePresetLoadIndicator(indicator, 0, presetMetadata.length);

        for (let index = 0; index < presetMetadata.length; index += FILE_BATCH_SIZE) {
            const metadataBatch = presetMetadata.slice(index, index + FILE_BATCH_SIZE);

            // File System Access calls used to run four-at-a-time for one
            // song and then wait before starting the next song. A bounded
            // parallel batch keeps disk access busy without launching all
            // 1,200 files at once.
            const loadedBatch = await Promise.all(
                metadataBatch.map(songMetadata => loadPresetSongFiles(fileHandles, songMetadata))
            );
            const pendingHotkeys = [];

            loadedBatch.forEach(song => {
                if (!song) return;

                const songItem = createPresetSongItem(song);
                // Publicação do Studio: a faixa guarda a identidade (cenas e o próximo salvamento a reconhecem).
                addSongToPlayer(songItem, song.audioFile, song.thumbnailFile, song.publicacao ? {
                    publicacao: { ...song.publicacao, pronta: true, efeitosImpressos: true, ...(song.adaptativa ? { pacoteDoPreset: song.adaptativa.publicacao } : {}) },
                } : {});
                if (song.adaptativa) composicoes.push({ titulo: song.decodedTitle, adaptativa: song.adaptativa, audio: song.audioFile, abrir: async nome => (await fileHandles.get(nome)?.getFile()) ?? null });
                if (song.faltamCanais) console.warn(`Jukebox: "${song.decodedTitle}" toca só a reserva; faltam no preset os canais ${song.faltamCanais.join(', ')}.`);

                if (song.markers?.length) {
                    setMarkers(songItem.dataset.songId, song.markers);
                }
                if (song.hotkey) pendingHotkeys.push([song.hotkey, songItem, song.hotkeyEffects]);
            });

            // Cards stay detached until the virtual grid requests their
            // visible rows. This avoids laying out the whole preset here.
            pendingHotkeys.forEach(([hotkey, songItem, hotkeyEffects]) => assignHotkey(hotkey, songItem, hotkeyEffects));

            loadedCount += metadataBatch.length;
            updatePresetLoadIndicator(indicator, loadedCount, presetMetadata.length);
            await new Promise(resolve => requestAnimationFrame(resolve));
        }
    } finally {
        indicator.remove();
    }
    if (composicoes.length) void importarComposicoesDoPreset(composicoes);
}

/** Grava no banco do Studio as composições adaptativas do preset aberto e refaz as cenas delas (em segundo plano). */
async function importarComposicoesDoPreset(composicoes) {
    try {
        const { importarPacotesDoPreset } = await import('./adaptativa/preset.js');
        const { falhas } = await importarPacotesDoPreset(composicoes);
        for (const f of falhas) console.warn(`Jukebox: a composição "${f.titulo}" toca só a reserva: ${f.motivo}`);
    } catch (erro) {
        console.warn('Jukebox: não consegui trazer as composições adaptativas do preset', erro);
    }
}

async function loadPreset() {
    window.__isLoadingPreset = true;
    if (!window.showDirectoryPicker) {
        // Browsers without File System Access API (e.g. Firefox, Safari, mobile):
        // explicitly request a folder via webkitdirectory on desktop.
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.multiple = true;
        const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
        if ('webkitdirectory' in fileInput && !isMobile) {
            fileInput.webkitdirectory = true;
            fileInput.setAttribute('webkitdirectory', '');
            fileInput.setAttribute('directory', '');
        } else {
            fileInput.accept = '.zip,application/json,audio/mpeg,image/jpeg,image/png,image/webp,image/gif,image/avif';
        }
        fileInput.style.display = 'none';
        document.body.appendChild(fileInput);

        const cleanup = () => {
            fileInput.remove();
        };

        fileInput.addEventListener('change', async (event) => {
            try {
                const files = event.target.files;
                if (files && files.length > 0) {
                    await handleFilesFallback(files);
                }
            } catch (error) {
                console.error('error loading preset via directory input:', error);
            } finally {
                cleanup();
                window.__isLoadingPreset = false;
            }
        });
        fileInput.addEventListener('cancel', () => {
            cleanup();
            window.__isLoadingPreset = false;
        });
        fileInput.click();
        return;
    }

    try {
        const directoryHandle = await window.showDirectoryPicker();

        const presetMetadataHandle = await directoryHandle.getFileHandle('preset_metadata.json');
        const presetMetadataFile = await presetMetadataHandle.getFile();
        const presetMetadata = JSON.parse(await presetMetadataFile.text());

        const loadIndicator = createPresetLoadIndicator(presetMetadata.length);
        try {
            const fileHandles = await indexPresetFiles(directoryHandle, loadIndicator);
            await populatePresetFromFileHandles(fileHandles, presetMetadata, loadIndicator, directoryHandle.name || 'preset');
        } finally {
            loadIndicator.remove();
        }

        console.log('loaded preset');
        document.dispatchEvent(new Event('songsUpdated'));
    } catch (error) {
        console.error('error loading preset: ', error);
    } finally {
        window.__isLoadingPreset = false;
    }
}

function renderDefaultPresetsList() {
    if (!defaultPresetsList) return;
    defaultPresetsList.innerHTML = '';

    const hasLoadedSongs = document.querySelectorAll('.song-item').length > 0;

    DEFAULT_PRESETS.forEach((preset, index) => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'default-preset-card';
        card.dataset.presetId = preset.id;
        if (index === 0) card.autofocus = true;

        const isCurrent = hasLoadedSongs && loadedPresetFolderName === (preset.folderName || preset.id);
        if (isCurrent) card.classList.add('is-loaded');

        const coverUrl = getPresetCoverUrl(preset);
        const trackLabel = preset.trackCount === 1 ? '1 faixa' : `${preset.trackCount} faixas`;

        const coverWrapper = document.createElement('div');
        coverWrapper.className = 'default-preset-cover';
        if (coverUrl) {
            const img = document.createElement('img');
            img.src = coverUrl;
            img.alt = preset.name;
            img.loading = 'lazy';
            img.decoding = 'async';
            coverWrapper.appendChild(img);
        }

        const badge = document.createElement('span');
        badge.className = 'default-preset-count';
        badge.textContent = isCurrent ? `${trackLabel} • Carregado` : trackLabel;
        coverWrapper.appendChild(badge);

        const body = document.createElement('div');
        body.className = 'default-preset-body';

        const title = document.createElement('h2');
        title.className = 'default-preset-name';
        title.textContent = preset.name;
        body.appendChild(title);

        if (preset.description) {
            const desc = document.createElement('p');
            desc.className = 'default-preset-description';
            desc.textContent = preset.description;
            body.appendChild(desc);
        }

        if (Array.isArray(preset.tags) && preset.tags.length > 0) {
            const tagsRow = document.createElement('div');
            tagsRow.className = 'default-preset-tags';
            preset.tags.forEach((tag) => {
                const tagEl = document.createElement('span');
                tagEl.className = 'default-preset-tag';
                tagEl.textContent = rotuloDoGenero(tag);
                tagsRow.appendChild(tagEl);
            });
            body.appendChild(tagsRow);
        }

        card.appendChild(coverWrapper);
        card.appendChild(body);
        card.addEventListener('click', () => {
            if (defaultPresetsDialog?.open) {
                closeDefaultPresetsDialog(preset.id);
            } else {
                loadDefaultPreset(preset);
            }
        });

        defaultPresetsList.appendChild(card);
    });
}

let supportsDisplayTransition;
function canTransitionDisplay() {
    if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
    if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
        return false;
    }
    const probe = document.createElement('div');
    probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = 'none';
    supportsDisplayTransition = getComputedStyle(probe).display === 'block';
    probe.remove();
    return supportsDisplayTransition;
}

function supportsTopLayerExit() {
    return Boolean(window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay());
}

async function closeDefaultPresetsDialog(returnValue = 'cancel') {
    if (!defaultPresetsDialog?.open) return;
    if (!supportsTopLayerExit()) {
        if (defaultPresetsDialog.hasAttribute('data-closing')) return;
        defaultPresetsDialog.setAttribute('data-closing', '');
        const animations = defaultPresetsDialog.getAnimations({ subtree: true });
        if (animations.length > 0) {
            await Promise.race([
                Promise.allSettled(animations.map((a) => a.finished)),
                new Promise((resolve) => setTimeout(resolve, 600))
            ]);
        }
        if (!defaultPresetsDialog.hasAttribute('data-closing')) return;
        defaultPresetsDialog.removeAttribute('data-closing');
    }
    defaultPresetsDialog.close(returnValue);
}

function openDefaultPresetsDialog() {
    if (loadSampleBtn.classList.contains('is-loading')) return;
    if (!defaultPresetsDialog || typeof defaultPresetsDialog.showModal !== 'function') {
        loadDefaultPreset(DEFAULT_PRESETS[0]);
        return;
    }
    defaultPresetsDialog.removeAttribute('data-closing');
    renderDefaultPresetsList();
    if (!defaultPresetsDialog.open) {
        defaultPresetsDialog.showModal();
    }
}

if (defaultPresetsDialog) {
    defaultPresetsDialog.addEventListener('cancel', (event) => {
        if (!supportsTopLayerExit()) {
            event.preventDefault();
            closeDefaultPresetsDialog('cancel');
        }
    });

    defaultPresetsDialog.querySelector('form[method="dialog"]')?.addEventListener('submit', (event) => {
        if (!supportsTopLayerExit()) {
            event.preventDefault();
            closeDefaultPresetsDialog('cancel');
        }
    });

    defaultPresetsDialog.addEventListener('close', () => {
        defaultPresetsDialog.removeAttribute('data-closing');
        const chosenId = defaultPresetsDialog.returnValue;
        defaultPresetsDialog.returnValue = '';
        if (!chosenId || chosenId === 'cancel') return;
        const preset = getDefaultPresetById(chosenId);
        if (preset) {
            loadDefaultPreset(preset);
        }
    });

    if (!('closedBy' in HTMLDialogElement.prototype)) {
        const isOutsideDialog = (event, dialog) => {
            const rect = dialog.getBoundingClientRect();
            return (
                event.clientX < rect.left ||
                event.clientX > rect.right ||
                event.clientY < rect.top ||
                event.clientY > rect.bottom
            );
        };
        let pressedOutside = false;
        defaultPresetsDialog.addEventListener('pointerdown', (event) => {
            pressedOutside = isOutsideDialog(event, defaultPresetsDialog);
        });
        defaultPresetsDialog.addEventListener('pointerup', (event) => {
            if (pressedOutside && isOutsideDialog(event, defaultPresetsDialog)) {
                closeDefaultPresetsDialog('cancel');
            }
            pressedOutside = false;
        });
    }
}

async function loadDefaultPreset(preset = DEFAULT_PRESETS[0]) {
    if (!preset || loadSampleBtn.classList.contains('is-loading')) return;

    window.__isLoadingPreset = true;
    const buttonLabel = loadSampleBtn.querySelector('label');
    const originalButtonLabel = buttonLabel?.textContent || 'Presets padrão';
    const loadIndicator = createPresetLoadIndicator(null, `Carregando ${preset.name}…`);
    let keepErrorVisible = false;

    loadSampleBtn.classList.add('is-loading');
    loadSampleBtn.setAttribute('aria-disabled', 'true');
    loadSampleBtn.setAttribute('aria-busy', 'true');
    if (buttonLabel) buttonLabel.textContent = 'Carregando…';

    try {
        console.log(`Loading default preset: ${preset.id}...`);

        const presetFolderPath = getPresetFolderPath(preset);
        const metadataResponse = await fetch(getPresetMetadataUrl(preset));
        if (!metadataResponse.ok) {
            throw new Error(`Falha ao buscar os metadados do preset (${preset.id}): ${metadataResponse.status}`);
        }
        
        const presetMetadata = await metadataResponse.json();
        console.log('Loaded preset metadata:', presetMetadata);
        updatePresetLoadIndicator(loadIndicator, 0, presetMetadata.length);

        clearAllSongs();
        resetFolders();
        expandedHotkeyEffectsSongId = null;
        renderHotkeyPanel();
        loadedPresetFileNames = new Set(['preset_metadata.json']);
        loadedPresetFolderName = preset.folderName || preset.id;
        tituloNaAbertura = new Set(presetMetadata.map(m => m.currentTitle).filter(Boolean));
        const presetBackgroundUrl = getPresetBackgroundUrl(preset);
        if (preset.backgroundFile) {
            loadedPresetFileNames.add(preset.backgroundFile);
        }
        setActivePresetBackground({
            presetKey: `default:${preset.id}`,
            presetName: preset.name,
            defaultUrl: presetBackgroundUrl,
            defaultFileName: preset.backgroundFile || null,
            defaultBlob: null,
            isDefaultPreset: true
        });
        document.dispatchEvent(new Event('songsUpdated'));
        
        const totalSongs = presetMetadata.length;
        presetMetadata.forEach((songMetadata) => {
            const { currentTitle, genres = [], tags = [], folder, markers, hotkey, hotkeyEffects } = songMetadata;
            const { decodedTitle, audioStaticUrl: urlLegadaDoAudio, thumbnailStaticUrl: urlLegadaDaMiniatura } = buildSampleAssetUrls(currentTitle, presetFolderPath);
            // item com `midia` declara os próprios nomes; sem ela, os URLs de sempre (.mp3/.jpg)
            const nomes = nomesEstaticosDoItem(songMetadata);
            const explicito = nomes.ok && nomes.explicita;
            const urlDoArquivo = nome => `${presetFolderPath}${nome.replace(/%/g, '%25')}`;
            const audioStaticUrl = explicito ? urlDoArquivo(nomes.audio) : urlLegadaDoAudio;
            const thumbnailStaticUrl = explicito ? urlDoArquivo(nomes.imagem) : urlLegadaDaMiniatura;
            const updatedGenres = genres.map(genre => genre === 'modern' ? 'mystery' : genre).filter(g => g);

            const songItem = document.createElement('div');
            songItem.classList.add('song-item');
            songItem.setAttribute('draggable', 'true');
            songItem.setAttribute('data-genres', updatedGenres.join(','));
            songItem.setAttribute('data-tags', tags.join(','));
            songItem.innerHTML = `
                <input spellcheck='false' class='title-input' value="${decodedTitle}"></input>
                <p>${tags.map(rotuloDoGenero).join(' + ')}${updatedGenres.length > 0 ? ' | ' + updatedGenres.map(rotuloDoGenero).join(' + ') : ''}</p>
                <img alt="${decodedTitle}" loading="lazy" decoding="async" fetchpriority="low">
            `;

            const titleInput = songItem.querySelector('.title-input');
            titleInput.addEventListener('dragover', (event) => {
                event.preventDefault();
            });
            titleInput.addEventListener('drop', (event) => {
                event.preventDefault();
                event.stopPropagation();
            });

            songItem.dataset.presetTitle = currentTitle;
            songItem.dataset.fileTitle = currentTitle;
            loadedPresetFileNames.add(`${currentTitle}.mp3`);
            loadedPresetFileNames.add(`${currentTitle}.jpg`);
            // arquivo servido pelo próprio site: o mix publicado (mesa.js) cita o caminho em vez de subir os bytes
            if (!explicito) songItem.dataset.publicAudioUrl = buildPresetPublicAudioUrl(preset, currentTitle);
            if (explicito) {
                songItem.dataset.audioFormat = nomes.formato;
                songItem.dataset.audioFileName = nomes.audio;
            }
            if (folder) songItem.dataset.folder = folder;
            addSongToPlayer(songItem, null, null, {
                audioStaticUrl,
                thumbnailStaticUrl
            });

            if (markers && markers.length > 0) {
                setMarkers(songItem.dataset.songId, markers);
            }
            if (hotkey) assignHotkey(hotkey, songItem, hotkeyEffects);
        });

        updatePresetLoadIndicator(loadIndicator, totalSongs, totalSongs);
        
        console.log(`Loaded default preset: ${preset.id}`);
        document.dispatchEvent(new Event('songsUpdated'));
    } catch (error) {
        keepErrorVisible = true;
        console.error(`Error loading default preset (${preset.id}):`, error);
        loadIndicator.classList.add('error');
        loadIndicator.setAttribute('aria-busy', 'false');
        const label = loadIndicator.querySelector('.preset-load-label');
        const progress = loadIndicator.querySelector('.preset-load-progress');
        const progressFill = loadIndicator.querySelector('.preset-load-progress-fill');
        if (label) label.textContent = `Não foi possível carregar ${preset.name}.`;
        progress?.classList.remove('indeterminate');
        if (progressFill) progressFill.style.width = '100%';
        setTimeout(() => loadIndicator.remove(), 4000);
    } finally {
        window.__isLoadingPreset = false;
        loadSampleBtn.classList.remove('is-loading');
        loadSampleBtn.removeAttribute('aria-disabled');
        loadSampleBtn.removeAttribute('aria-busy');
        if (buttonLabel) buttonLabel.textContent = originalButtonLabel;
        if (!keepErrorVisible) {
            loadIndicator.setAttribute('aria-busy', 'false');
            loadIndicator.remove();
        }
    }
}

async function handleFilesFallback(files) {
    const fileHandles = new Map();
    let detectedFolderName = 'preset';
    for (const file of files) {
        const relativePath = file.webkitRelativePath || file.name || '';
        if (relativePath.includes('__MACOSX/') || file.name.startsWith('._')) continue;
        if (detectedFolderName === 'preset' && file.webkitRelativePath && file.webkitRelativePath.includes('/')) {
            detectedFolderName = file.webkitRelativePath.split('/')[0] || 'preset';
        }
        fileHandles.set(file.name, {
            kind: 'file',
            getFile: async () => file
        });
    }

    const metadataHandle = fileHandles.get('preset_metadata.json');
    if (!metadataHandle) {
        alert('Falta o preset_metadata.json');
        return;
    }

    const presetMetadataFile = await metadataHandle.getFile();
    const presetMetadata = JSON.parse(await presetMetadataFile.text());

    await populatePresetFromFileHandles(fileHandles, presetMetadata, null, detectedFolderName);
    console.log('loaded files via fallback');
    document.dispatchEvent(new Event('songsUpdated'));
}

function getSelectedTags() {
    const tags = document.querySelectorAll('input[name="tag"]');
    const selectedTags = [];
    
    tags.forEach(tag => {
        if (tag.checked) {
            selectedTags.push(tag.value);
        }
    })
    return selectedTags;
}

function getSelectedGenres() {
    const genres = document.querySelectorAll('input[name="genre"]');
    const selectedGenres = [];
    
    genres.forEach(genre => {
        if (genre.checked) {
            selectedGenres.push(genre.value);
        }
    })
    return selectedGenres;
}

function revertUnderscoreEncoding(title) { // because google drive turns presets into .zips and extracting them changes the name, so we have to revert to the normal name to make the preset work again
    return title.replace(/_([0-9A-F]{2})/g, '%$1');
}

savePresetBtn.addEventListener('click', savePreset);
loadPresetBtn.addEventListener('click', loadPreset);
loadSampleBtn.addEventListener('click', openDefaultPresetsDialog);

youtubeLinkInput.addEventListener('paste', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    
    let youtubeLink = event.clipboardData.getData("text");
    
    // manually insert the text since we prevented default
    youtubeLinkInput.value = youtubeLink;
    
    if (youtubeLink.includes('youtube.com/watch?v=')) {
        await downloadVideo(youtubeLink);
    } else {
        console.log('invalid url');
    }
    
    return false;
});

// Also prevent form submission if Enter is pressed
youtubeLinkInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        return false;
    }
});

// Prevent any default action on the input itself
youtubeLinkInput.addEventListener('submit', (event) => {
    event.preventDefault();
    return false;
});

// Stop navigation when clicking anywhere on the popup
uploadPopup.addEventListener('click', (event) => {
    // Don't prevent clicks on buttons
    if (!event.target.matches('button')) {
        event.stopPropagation();
    }
});

uploadSubmit.addEventListener('click', () => {
    // remember to loop through added genres later
    const thumbnail = thumbnailFileInput.files[0];
    const audio = songFileInput.files[0];
    
    if (!thumbnail || !audio) {
        alert('Escolha um arquivo de áudio e uma miniatura!');
        return;
    }
    
    let title;
    try {
        title = decodeURIComponent(audio.name.replace(/\.[^.]+$/, ''));
    } catch {
        title = audio.name.replace(/\.[^.]+$/, '');
    }
    
    const genres = getSelectedGenres();
    const tags = getSelectedTags();

    const songItem = document.createElement('div');
    songItem.classList.add('song-item');
    songItem.setAttribute('draggable', 'true');
    songItem.setAttribute('data-genres', genres.join(','));
    songItem.setAttribute('data-tags', tags.join(','));
    const folder = getActiveFolder();
    if (folder) songItem.dataset.folder = folder;
    const titleInput = document.createElement('input');
    titleInput.className = 'title-input';
    titleInput.spellcheck = false;
    titleInput.value = title;
    titleInput.defaultValue = title;
    titleInput.addEventListener('dragover', event => event.preventDefault());
    titleInput.addEventListener('drop', event => {
        event.preventDefault();
        event.stopPropagation();
    });

    const metadata = document.createElement('p');
    metadata.textContent = `${tags.map(rotuloDoGenero).join(' + ')}${genres.length > 0 ? ' | ' + genres.map(rotuloDoGenero).join(' + ') : ''}`;

    const image = document.createElement('img');
    image.alt = title;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.fetchPriority = 'low';
    songItem.append(titleInput, metadata, image);
    addSongToPlayer(songItem, audio, thumbnail);
    document.dispatchEvent(new Event('songsUpdated'));

    // fade out the ui
    thumbnailFileInput.value = null;
    songFileInput.value = null;
    youtubeLinkInput.value = null;
    
    uploadPopup.style.opacity = '0';
    dimmer.style.opacity = '0';
    setTimeout(() => {
        uploadPopup.style.visibility = 'hidden';
        dimmer.style.visibility = 'hidden'; 
    }, 10);
});

// right click functions
const deletedSongs = [];
document.addEventListener('DOMContentLoaded', () => {
    const songGrid = document.getElementById('song-grid');
    const contextMenu = document.createElement('div');
    
    // tracks the song item currently targeted by right-click
    let currentSongItem = null;

    contextMenu.id = 'custom-context-menu';
    contextMenu.className = 'mc-menu mc-rolagem';
    contextMenu.setAttribute('role', 'menu');
    contextMenu.style.display = 'none';

    let menuAnchor = null;
    const positionSongContextMenu = (setViewportAdjustment = false) => {
        if (contextMenu.style.display === 'none') return;
        if (!menuAnchor?.songItem?.isConnected) {
            contextMenu.style.display = 'none';
            menuAnchor = null;
            return;
        }

        const anchorRect = menuAnchor.songItem.getBoundingClientRect();
        const desiredLeft = anchorRect.left + menuAnchor.offsetX;
        const desiredTop = anchorRect.top + menuAnchor.offsetY;

        if (setViewportAdjustment) {
            const menuRect = contextMenu.getBoundingClientRect();
            const margin = 8;
            const clampedLeft = Math.max(margin, Math.min(desiredLeft, window.innerWidth - menuRect.width - margin));
            const clampedTop = Math.max(margin, Math.min(desiredTop, window.innerHeight - menuRect.height - margin));
            menuAnchor.adjustX = clampedLeft - desiredLeft;
            menuAnchor.adjustY = clampedTop - desiredTop;
        }

        contextMenu.style.left = `${desiredLeft + menuAnchor.adjustX}px`;
        contextMenu.style.top = `${desiredTop + menuAnchor.adjustY}px`;
    };

    // Capture scroll events from the grid's own scrolling container too,
    // not just document/window scrolling.
    window.addEventListener('scroll', () => positionSongContextMenu(), {
        capture: true,
        passive: true
    });
    window.addEventListener('resize', () => positionSongContextMenu(true));

    songGrid.addEventListener('contextmenu', (event) => {
        const songItem = event.target.closest('.song-item');
        if (!songItem) return;

        event.preventDefault();
        event.stopPropagation(); // prevent other context menus
        currentSongItem = songItem;
        const songRect = songItem.getBoundingClientRect();
        menuAnchor = {
            songItem,
            offsetX: event.clientX - songRect.left,
            offsetY: event.clientY - songRect.top,
            adjustX: 0,
            adjustY: 0
        };

        contextMenu.style.display = 'block';
        positionSongContextMenu(true);
    });

    const createOption = (text, callback, { danger = false } = {}) => {
        const opt = document.createElement('button');
        opt.type = 'button';
        opt.className = danger ? 'mc-menu__item mc-menu__item--perigo' : 'mc-menu__item';
        opt.setAttribute('role', 'menuitem');
        opt.textContent = text;

        // use mousedown to execute BEFORE the global click listener closes the menu
        opt.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation(); // CRITICAL: stops the click from hitting the song tile
            if (currentSongItem) {
                callback(currentSongItem);
            }
            contextMenu.style.display = 'none';
        });
        return opt;
    };

    const addSeparator = () => {
        const sep = document.createElement('hr');
        sep.className = 'mc-menu__sep';
        contextMenu.appendChild(sep);
    };

    // adding options in order
    contextMenu.appendChild(createOption('Fade in', (item) => {
        fadeIn(item.dataset.songId);
    }));

    contextMenu.appendChild(createOption('Fade to', (item) => {
        fadeTo(item.dataset.songId);
    }));

    contextMenu.appendChild(createOption('Cut to', (item) => {
        cutTo(item.dataset.songId);
    }));

    contextMenu.appendChild(createOption('Fade out', (item) => {
        fadeOut(item.dataset.songId);
    }));

    addSeparator();

    contextMenu.appendChild(createOption('Editar no Studio', (item) => {
        window.dispatchEvent(new CustomEvent('jukebox:abrir-musica-studio', {
            detail: { songId: item.dataset.songId, origem: item }
        }));
    }));

    contextMenu.appendChild(createOption('Baixar', async (item) => {
        const songId = item.dataset.songId;
        if (hasActiveLoopRegion(songId)) {
            try {
                await exportSongLoopRegion(songId);
            } catch (error) {
                console.error('Error exporting looped region:', error);
                alert(error.message || 'Não foi possível exportar o loop estendido.');
            }
            return;
        }
        const indicator = createRecordingIndicator();
        try {
            await downloadSong(songId, (current, duration, phase) => {
                updateRecordingStatus(current, duration, phase);
            });
        } catch (error) {
            console.error('Error downloading song:', error);
            alert(error.message || 'Algo deu errado ao gravar o download.');
        } finally {
            indicator.remove();
        }
    }));

    contextMenu.appendChild(createOption('Reset', (item) => {
        resetSong(item.dataset.songId);
    }));

    contextMenu.appendChild(createOption('Editar gêneros', (item) => {
        showEditGenresPopup(item);
    }));

    contextMenu.appendChild(createOption('Mover para pasta', (item) => {
        showFolderPicker(item);
    }));

    addSeparator();

    contextMenu.appendChild(createOption('Definir atalho (1–9)', (item) => {
        startHotkeyAssignment(item);
    }));

    contextMenu.appendChild(createOption('Limpar atalho', (item) => {
        clearHotkey(item.dataset.songId);
    }));

    addSeparator();

    contextMenu.appendChild(createOption('Excluir', (item) => {
        const songId = item.dataset.songId;
        // A song that has never been saved has no files to delete. Using its
        // suggested/default title here could remove another song that merely
        // started with the same title.
        if (item.dataset.fileTitle) {
            let tituloApagado = item.dataset.fileTitle;
            try {
                tituloApagado = decodeURIComponent(item.dataset.fileTitle);
            } catch {}
            deletedSongs.push(tituloApagado);
            // nomes reais dos arquivos (ex.: .wav) para a remoção no próximo salvamento
            if (item.dataset.audioFileName) {
                deletedMedia.set(tituloApagado, { audio: item.dataset.audioFileName, imagem: item.dataset.imageFileName || null });
            }
        }

        clearHotkey(songId);
        removeSongAudio(songId); // Releases all state, audio nodes and blob URLs.
        item.remove();
        document.dispatchEvent(new Event('songsUpdated'));
    }, { danger: true }));

    document.body.appendChild(contextMenu);

    // close menu on click outside
    document.addEventListener('mousedown', (e) => {
        if (!contextMenu.contains(e.target)) {
            contextMenu.style.display = 'none';
        }
    });
});

function showEditGenresPopup(songItem) {
    const existingPopup = document.getElementById('edit-genres-popup');
    if (existingPopup) {
        existingPopup.remove();
    }

    const popup = document.createElement('div');
    popup.id = 'edit-genres-popup';
    popup.className = 'popup mc-dialogo';
    popup.setAttribute('role', 'dialog');
    popup.setAttribute('aria-modal', 'true');
    popup.setAttribute('aria-labelledby', 'edit-genres-title');

    // Rely on .popup CSS for positioning and z-index (above #dimmer at 55).
    popup.style.pointerEvents = 'auto';

    const header = document.createElement('header');
    header.className = 'popup-header settings-popup-header mc-dialogo__cab';

    const title = document.createElement('h1');
    title.id = 'edit-genres-title';
    title.className = 'settings-popup-title mc-dialogo__titulo';
    title.textContent = 'Editar gêneros';

    const buttonsContainer = document.createElement('div');
    buttonsContainer.className = 'upload-end-btns';

    const cancelButton = document.createElement('button');
    cancelButton.id = 'edit-cancel';
    cancelButton.type = 'button';
    cancelButton.className = 'mc-dialogo__fechar';
    cancelButton.textContent = '×';
    cancelButton.setAttribute('aria-label', 'Fechar edição de gêneros');

    buttonsContainer.appendChild(cancelButton);
    header.append(title, buttonsContainer);
    popup.appendChild(header);

    const content = document.createElement('div');
    content.className = 'popup-content edit-genres-content mc-dialogo__corpo mc-rolagem';

    const songTitleText = songItem.querySelector('.title-input')?.value?.trim();
    if (songTitleText) {
        const songSubtitle = document.createElement('div');
        songSubtitle.className = 'edit-genres-song-name';
        songSubtitle.textContent = songTitleText;
        content.appendChild(songSubtitle);
    }

    const genresAttr = songItem.getAttribute('data-genres');
    const tagsAttr = songItem.getAttribute('data-tags');

    const currentGenres = genresAttr ? genresAttr.split(',').filter(g => g.trim()) : [];
    const currentTags = tagsAttr ? tagsAttr.split(',').filter(t => t.trim()) : [];

    const allGenres = ['fun', 'hopeful', 'mystery', 'suspense', 'horror', 'sfx'];
    const allTags = ['ambient', 'investigation', 'event', 'battle', 'emotional'];

    const tagsSection = document.createElement('section');
    tagsSection.className = 'settings-group';
    const tagsHeading = document.createElement('div');
    tagsHeading.className = 'settings-section-label mc-rotulo';
    tagsHeading.textContent = 'Contexto';
    tagsSection.appendChild(tagsHeading);

    const tagCheckboxes = document.createElement('div');
    tagCheckboxes.className = 'genre-checkboxes';
    tagCheckboxes.id = 'edit-tag-checkboxes';

    allTags.forEach(tag => {
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.id = `edit-tag-${tag}`;
        checkbox.name = 'edit-tag';
        checkbox.value = tag;
        checkbox.checked = currentTags.includes(tag);

        const checkboxLabel = document.createElement('label');
        checkboxLabel.htmlFor = `edit-tag-${tag}`;
        checkboxLabel.className = 'genre-btn';
        checkboxLabel.textContent = rotuloDoGenero(tag);

        tagCheckboxes.appendChild(checkbox);
        tagCheckboxes.appendChild(checkboxLabel);
    });
    tagsSection.appendChild(tagCheckboxes);

    const genresSection = document.createElement('section');
    genresSection.className = 'settings-group';
    const genresHeading = document.createElement('div');
    genresHeading.className = 'settings-section-label mc-rotulo';
    genresHeading.textContent = 'Clima e tipo';
    genresSection.appendChild(genresHeading);

    const genreCheckboxes = document.createElement('div');
    genreCheckboxes.className = 'genre-checkboxes';
    genreCheckboxes.id = 'edit-genre-checkboxes';

    allGenres.forEach(genre => {
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.id = `edit-genre-${genre}`;
        checkbox.name = 'edit-genre';
        checkbox.value = genre;
        checkbox.checked = currentGenres.includes(genre);

        const checkboxLabel = document.createElement('label');
        checkboxLabel.htmlFor = `edit-genre-${genre}`;
        checkboxLabel.className = 'genre-btn';
        checkboxLabel.textContent = rotuloDoGenero(genre);

        genreCheckboxes.appendChild(checkbox);
        genreCheckboxes.appendChild(checkboxLabel);
    });
    genresSection.appendChild(genreCheckboxes);

    content.append(tagsSection, genresSection);
    popup.appendChild(content);

    const footer = document.createElement('div');
    footer.className = 'edit-genres-footer mc-dialogo__acoes';

    const saveButton = document.createElement('button');
    saveButton.id = 'edit-submit';
    saveButton.type = 'button';
    saveButton.className = 'mc-botao mc-botao--cheio';
    saveButton.textContent = 'Salvar';

    footer.appendChild(saveButton);
    popup.appendChild(footer);

    saveButton.addEventListener('click', () => {
        const selectedTags = [];
        const selectedGenres = [];

        allTags.forEach(tag => {
            const checkbox = document.getElementById(`edit-tag-${tag}`);
            if (checkbox && checkbox.checked) {
                selectedTags.push(tag);
            }
        });

        allGenres.forEach(genre => {
            const checkbox = document.getElementById(`edit-genre-${genre}`);
            if (checkbox && checkbox.checked) {
                selectedGenres.push(genre);
            }
        });

        songItem.setAttribute('data-genres', selectedGenres.join(','));
        songItem.setAttribute('data-tags', selectedTags.join(','));
        
        const pTag = songItem.querySelector('p');
        if (pTag) {
            pTag.textContent = selectedTags.join(' + ') + (selectedGenres.length > 0 ? ' | ' + selectedGenres.join(' + ') : '');
        }

        // Notify filtering/player code immediately. Filters keep a small
        // per-card index for large playlists, so changing data attributes
        // alone is not enough to refresh that cached metadata.
        document.dispatchEvent(new CustomEvent('genresUpdated', {
            detail: { songItem }
        }));

        popup.style.opacity = '0';
        dimmer.style.opacity = '0';
        setTimeout(() => {
            popup.style.visibility = 'hidden';
            dimmer.style.visibility = 'hidden';
        }, 300);
    });

    cancelButton.addEventListener('click', () => {
        popup.style.opacity = '0';
        dimmer.style.opacity = '0';
        setTimeout(() => {
            popup.style.visibility = 'hidden';
            dimmer.style.visibility = 'hidden';
        }, 300);
    });

    const dimmer = document.getElementById('dimmer');
    document.body.appendChild(popup);
    
    popup.style.visibility = 'visible';
    dimmer.style.visibility = 'visible';
    setTimeout(() => {
        popup.style.opacity = '1';
        dimmer.style.opacity = '0.6';
    }, 10);
}

// ------------------- styling ------------------------------
uploadSongBtn.addEventListener('click', () => {
    uploadPopup.style.visibility = 'visible';
    dimmer.style.visibility = 'visible';
    setTimeout(() => {
        uploadPopup.style.opacity = '1';
        dimmer.style.opacity = '0.6';
    }, 10);
});

uploadCancel.addEventListener('click', () => {
    uploadPopup.style.opacity = '0';
    dimmer.style.opacity = '0';
    setTimeout(() => {
    uploadPopup.style.visibility = 'hidden';
    dimmer.style.visibility = 'hidden'; 
    }, 10);
});

function closeVisiblePopups() {
    const visiblePopups = [...document.querySelectorAll('.popup')].filter(
        el => el.style.visibility === 'visible'
    );
    if (visiblePopups.length === 0 && dimmer.style.visibility !== 'visible') return;
    visiblePopups.forEach(el => {
        el.style.opacity = '0';
    });
    dimmer.style.opacity = '0';
    setTimeout(() => {
        visiblePopups.forEach(el => {
            el.style.visibility = 'hidden';
        });
        dimmer.style.visibility = 'hidden';
    }, 200);
}

if (dimmer) {
    dimmer.addEventListener('click', closeVisiblePopups);
}

document.addEventListener('keydown', (event) => {
    const decisao = decidirAtalhoBiblioteca({
        key: event.key,
        target: event.target,
        activeElement: document.activeElement,
    }, { canal: 'escape-popup' });
    if (!decisao.permitir) return;
    if (dimmer?.style.visibility === 'visible') {
        closeVisiblePopups();
    }
});

// catálogo de publicações do Studio: módulo carregado sob demanda, quando o navegador estiver ocioso (sem decodificar áudio)
if (typeof indexedDB !== 'undefined') {
    const iniciarCatalogoPublicado = () => import('./studio/catalogo-boot.js')
        .then(m => m.iniciarCatalogoPublicado())
        .catch(error => console.warn('Jukebox: sem o catálogo de publicações do Studio', error));
    if (typeof requestIdleCallback === 'function') requestIdleCallback(iniciarCatalogoPublicado, { timeout: 4000 });
    else setTimeout(iniciarCatalogoPublicado, 1500);
}
