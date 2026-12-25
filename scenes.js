import {
    configureSongForScene,
    fadeIn,
    fadeOut,
    getSongSceneSnapshot,
    stopSong
} from './player.js';
import { getAllSongStates } from './song-state.mjs';
import { DEFAULT_SCENES } from './default-scenes.js';
import { montarCena } from './scene-build.js';
import { decidirAtalhoBiblioteca } from './superficie.mjs';
import { identidadeDePublicacao, resolverFaixaDeCena } from './studio/resolucao-cena.mjs';
import { capturarFontesDeSessao, pararFontesDeSessao } from './mixing/fonte-sessao.mjs';
import { decidirAtivacaoAdaptativa, ehCenaAdaptativa, escolhaDaCena, ehFaixaDaReserva, prontidaoAdaptativa, TEXTOS_CENA_ADAPTATIVA } from './adaptativa/cena.mjs';
import { getFadeDuration } from './settings.js';

const SCENE_STORAGE_KEY = 'jukebox-scenes-v1';

const showScenesButton = document.getElementById('show-scenes-button');
const closeScenesButton = document.getElementById('close-scenes-button');
const createSceneButton = document.getElementById('create-scene-button');
const scenePanel = document.getElementById('scene-panel');
const sceneList = document.getElementById('scene-list');
const dialogOverlay = document.getElementById('scene-dialog-overlay');
const dialog = document.getElementById('scene-dialog');
const dialogTitle = document.getElementById('scene-dialog-title');
const dialogDescription = document.getElementById('scene-dialog-description');
const sceneNameInput = document.getElementById('scene-name-input');
const dialogCancel = document.getElementById('scene-dialog-cancel');
const dialogConfirm = document.getElementById('scene-dialog-confirm');

let scenes = loadScenes();
let activeSceneId = null;
let pendingDialogAction = null;
let toastTimer = null;

function loadScenes() {
    try {
        const parsed = JSON.parse(localStorage.getItem(SCENE_STORAGE_KEY) || '[]');
        const valid = Array.isArray(parsed)
            ? parsed.filter(scene =>
                scene && typeof scene.id === 'string' && typeof scene.name === 'string' && Array.isArray(scene.tracks)
            )
            : [];

        let modified = false;
        const existingNames = new Set(valid.map(s => s.name.trim().toLowerCase()));
        const existingIds = new Set(valid.map(s => s.id));

        DEFAULT_SCENES.forEach(defaultScene => {
            const key = defaultScene.name.trim().toLowerCase();
            if (!existingNames.has(key) && !existingIds.has(defaultScene.id)) {
                valid.push(structuredClone(defaultScene));
                existingNames.add(key);
                existingIds.add(defaultScene.id);
                modified = true;
            }
        });

        valid.forEach(scene => {
            if (scene.name.includes('Reed') && scene.tracks.length === 0) {
                const reedTemplate = DEFAULT_SCENES.find(s => s.name.includes('Reed'));
                if (reedTemplate) {
                    scene.tracks = structuredClone(reedTemplate.tracks);
                    modified = true;
                }
            }
        });

        if (modified || valid.length !== (Array.isArray(parsed) ? parsed.length : 0)) {
            try {
                localStorage.setItem(SCENE_STORAGE_KEY, JSON.stringify(valid));
            } catch {}
        }
        return valid;
    } catch (error) {
        console.error('Could not load scenes:', error);
        return structuredClone(DEFAULT_SCENES);
    }
}

function persistScenes(list = scenes) {
    try {
        localStorage.setItem(SCENE_STORAGE_KEY, JSON.stringify(list));
        return true;
    } catch (error) {
        console.error('Could not save scenes:', error);
        return false;
    }
}

function saveScenes() {
    document.dispatchEvent(new Event('scenesUpdated'));
    if (!persistScenes()) {
        showSceneToast('As cenas funcionam nesta sessão, mas não puderam ser salvas.', true);
    }
}

/**
 * Grava (ou troca, pelo mesmo id) uma cena vinda da integração do Studio. Só devolve `ok` se a cena chegou ao
 * `localStorage`; se não, desfaz a mudança em memória (preserva a cena anterior) e devolve o motivo.
 */
export function registrarCenaIntegrada(scene) {
    const index = scenes.findIndex(candidate => candidate.id === scene.id);
    const anterior = index !== -1 ? scenes[index] : null;
    const proximas = anterior ? scenes.map(candidate => (candidate.id === scene.id ? scene : candidate)) : [...scenes, scene];
    if (!persistScenes(proximas)) {
        return { ok: false, motivo: 'Não foi possível salvar a cena neste navegador (armazenamento cheio ou bloqueado).' };
    }
    scenes = proximas;
    document.dispatchEvent(new Event('scenesUpdated'));
    renderScenes();
    return { ok: true, criada: !anterior };
}

/** Cena salva pelo id (cópia) ou `null`. */
export function obterCena(id) {
    const scene = scenes.find(candidate => candidate.id === id);
    return scene ? structuredClone(scene) : null;
}

export function getScenesSnapshot() {
    return structuredClone(scenes);
}

export function importPresetScenes(incomingScenes) {
    if (!Array.isArray(incomingScenes) || incomingScenes.length === 0) return 0;

    const valid = incomingScenes.filter(scene =>
        scene && typeof scene.id === 'string' && typeof scene.name === 'string' && Array.isArray(scene.tracks)
    );
    if (valid.length === 0) return 0;

    let importedCount = 0;
    valid.forEach(newScene => {
        const existingIndex = scenes.findIndex(s =>
            s.id === newScene.id || s.name.trim().toLowerCase() === newScene.name.trim().toLowerCase()
        );
        if (existingIndex !== -1) {
            scenes[existingIndex] = structuredClone(newScene);
        } else {
            scenes.push(structuredClone(newScene));
        }
        importedCount++;
    });

    saveScenes();
    renderScenes();
    showSceneToast(`${importedCount} ${importedCount === 1 ? 'cena carregada' : 'cenas carregadas'} do preset.`);
    return importedCount;
}

function createSceneId() {
    if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
    return `scene-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function getSongIdentity(state) {
    const titleInput = state.element?.querySelector('.title-input');
    return {
        songId: state.id,
        title: titleInput?.value?.trim() || 'Desconhecida',
        originalTitle: titleInput?.defaultValue?.trim() || '',
        sourceName: state.audioSource?.name || '',
        presetTitle: state.element?.dataset?.presetTitle || '',
        fileTitle: state.element?.dataset?.fileTitle || '',
        ...identidadeDePublicacao(state)
    };
}

/**
 * O que "Salvar mix atual" guarda: as faixas que tocam e, se a composição adaptativa toca, a referência ao pacote com a
 * faixa da reserva (uma vez só, mesmo que ela também esteja no player), para quem não conhece a extensão.
 * @returns {{ tracks: any[], adaptativa: Record<string, any> | null }}
 */
export function captureCurrentMix() {
    const tracks = captureCurrentTracks();
    const [sessao] = capturarFontesDeSessao();
    if (!sessao) return { tracks, adaptativa: null };
    const pub = sessao.adaptativa.publicacaoId;
    const semReserva = tracks.filter(t => t.publicacaoId !== pub);
    return { tracks: sessao.faixa ? [structuredClone(sessao.faixa), ...semReserva] : semReserva, adaptativa: structuredClone(sessao.adaptativa) };
}

function captureCurrentTracks() {
    const active = getAllSongStates()
        .filter(state => {
            if (!state.audio) return false;
            // Capture actively playing tracks or tracks staged in the player
            return (state.status === 'playing' && !state.audio.paused) ||
                   (state.status === 'player-paused');
        });
    // Exclude pinned persistent ambience layers when other scene tracks exist
    const unpinned = active.filter(state => !state.pinnedAcrossScenes);
    const chosen = unpinned.length > 0 ? unpinned : active;
    return chosen.map(state => ({
        ...getSongIdentity(state),
        ...getSongSceneSnapshot(state.id)
    }));
}

/** As músicas carregadas no Jukebox, na ordem da tela: [{ titulo, volume }]. */
export function listSongsForScene() {
    return getAllSongStates()
        .filter(state => state.element)
        .sort((a, b) => a.order - b.order)
        .map(state => ({ titulo: getSongIdentity(state).title, volume: state.volume ?? 1 }));
}

/** Cria uma cena sonora com as músicas pelo título (o mesmo caminho de "Save Current Mix"). Com `replace`, troca a cena de mesmo nome mantendo o id. */
export function createSoundScene({ name, tracks, replace = false }) {
    const faixas = [];
    for (const { title, volume } of tracks) {
        const state = getAllSongStates().find(s => s.element && normalizeTitle(getSongIdentity(s).title) === normalizeTitle(title));
        if (!state) return { ok: false, motivo: `Música "${title}" não está carregada.` };
        faixas.push({ identidade: getSongIdentity(state), snapshot: getSongSceneSnapshot(state.id), volume: volume ?? state.volume });
    }
    const key = name.trim().toLowerCase();
    const index = scenes.findIndex(s => s.name.trim().toLowerCase() === key);
    if (index !== -1 && !replace) return { ok: false, motivo: `Já existe a cena "${scenes[index].name}".` };
    const scene = montarCena({ id: index !== -1 ? scenes[index].id : createSceneId(), nome: name.trim(), faixas, masterVolume: captureMasterVolume() });
    if (index !== -1) scenes[index] = { ...scene, createdAt: scenes[index].createdAt ?? scene.createdAt, updatedAt: Date.now() };
    else scenes.push(scene);
    saveScenes();
    renderScenes();
    showSceneToast(`Cena “${scene.name}” salva.`);
    return { ok: true, id: scene.id, nome: scene.name, faixas: scene.tracks.map(t => ({ titulo: t.title, volume: t.volume })), substituida: index !== -1 };
}

function captureMasterVolume() {
    const value = Number(document.getElementById('master-volume-slider')?.value);
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
}

function applyMasterVolume(value) {
    const slider = document.getElementById('master-volume-slider');
    if (!slider || !Number.isFinite(Number(value))) return;
    slider.value = String(Math.max(0, Math.min(1, Number(value))));
    slider.dispatchEvent(new Event('input', { bubbles: true }));
}

function normalizeTitle(str) {
    if (!str) return '';
    try {
        return decodeURIComponent(str).trim().toLowerCase();
    } catch {
        return String(str).trim().toLowerCase();
    }
}

function matchesSceneTrack(state, track) {
    if (track.songId && track.songId === state.id) return true;

    const identity = getSongIdentity(state);
    const trackKeys = [
        normalizeTitle(track.title),
        normalizeTitle(track.originalTitle),
        normalizeTitle(track.sourceName?.replace(/\.[^.]+$/, '')),
        normalizeTitle(track.presetTitle),
        normalizeTitle(track.fileTitle)
    ].filter(Boolean);

    const stateKeys = [
        normalizeTitle(identity.title),
        normalizeTitle(identity.originalTitle),
        normalizeTitle(identity.sourceName?.replace(/\.[^.]+$/, '')),
        normalizeTitle(identity.presetTitle),
        normalizeTitle(identity.fileTitle)
    ].filter(Boolean);

    return trackKeys.some(tk => stateKeys.includes(tk));
}

function resolveSceneTrack(track) {
    return resolverFaixaDeCena(getAllSongStates(), track, matchesSceneTrack);
}

function countMissingTracks(scene) {
    return scene.tracks.reduce((count, track) => count + (resolveSceneTrack(track) ? 0 : 1), 0);
}

// --- Cenas com composição adaptativa (adaptativa/cena.mjs) ---------------------------------------------------------------

/**
 * Quem prepara e toca o pacote (`adaptativa/runtime-navegador.js`), registrado pelo boot do catálogo. Sem ele, a cena
 * adaptativa no modo completo conta como não preparada; no modo reserva é uma cena comum.
 * @typedef {{
 *   classificar: (cena: any) => { pacote: import('./adaptativa/cena.mjs').EstadoDoPacote, motivo: string | null },
 *   preparar: (cena: any) => Promise<void>,
 *   remotoAtivo: () => boolean,
 *   aoMudarPreparo?: (fn: () => void) => () => void,
 *   iniciar?: (cena: any, faixaReserva: any) => Promise<{ ok: boolean, codigo?: string, mensagem?: string }>,
 *   parar?: (p: { ms: number }) => Promise<void>,
 *   tocandoPublicacao?: (publicacaoId: string) => boolean,
 *   definirReserva?: (cena: any | null) => void,
 * }} AdaptadorCenasAdaptativas
 */
/** @type {AdaptadorCenasAdaptativas | null} */
let adaptativas = null;
/** Cada ativação ou parada invalida a ativação adaptativa que ainda espera preparo ou áudio. */
let tokenAtivacao = 0;
/** Cena adaptativa tocando pela reserva (faixa comum), para o cartão mostrar a limitação. */
/** @type {string | null} */
let cenaNaReserva = null;
/** @type {(() => void) | null} */
let soltarPreparo = null;

/** @param {AdaptadorCenasAdaptativas} adaptador @returns {() => void} */
export function registrarCenasAdaptativas(adaptador) {
    soltarPreparo?.();
    adaptativas = adaptador;
    soltarPreparo = adaptador.aoMudarPreparo?.(() => {
        if (!scenePanel.classList.contains('is-collapsed')) renderScenes();
    }) ?? null;
    return () => {
        if (adaptativas !== adaptador) return;
        soltarPreparo?.();
        soltarPreparo = null;
        adaptativas = null;
    };
}

/** Prontidão da cena adaptativa; com o pacote não preparado no modo completo, começa o preparo (sem tocar). */
function prontidaoDaCena(scene) {
    const reserva = scene.tracks.find(ehFaixaDaReserva(scene));
    const { pacote, motivo } = adaptativas?.classificar(scene) ?? { pacote: 'nao-carregado', motivo: null };
    const escolha = escolhaDaCena(scene);
    const remoto = adaptativas?.remotoAtivo() ?? false;
    if (adaptativas && escolha === 'completo' && !remoto && pacote === 'nao-carregado') void adaptativas.preparar(scene);
    return prontidaoAdaptativa({
        total: scene.tracks.length, faltandoConvencional: countMissingTracks(scene),
        reservaPronta: Boolean(reserva && resolveSceneTrack(reserva)), escolha, remoto, pacote, motivoFalha: motivo,
    });
}

/**
 * Ativa a cena adaptativa no modo decidido (`decidirAtivacaoAdaptativa`). Responde na hora; o pacote começa a tocar
 * quando o navegador libera o áudio, e só então as faixas da cena anterior saem. Falha deixa a cena anterior tocando.
 * @param {any} scene @param {{ chamador: string | null, forcarModo?: 'completo' | 'reserva' }} opcoes
 * @returns {{ ok: boolean, motivo?: string, aviso?: string, faltando: number }}
 */
function ativarAdaptativa(scene, { chamador, forcarModo }) {
    const reserva = scene.tracks.find(ehFaixaDaReserva(scene));
    const { pacote, motivo } = adaptativas?.classificar(scene) ?? { pacote: 'nao-carregado', motivo: null };
    const d = decidirAtivacaoAdaptativa({
        escolha: forcarModo ?? escolhaDaCena(scene), remoto: adaptativas?.remotoAtivo() ?? false, pacote, motivoFalha: motivo,
        reservaPronta: Boolean(reserva && resolveSceneTrack(reserva)), chamador,
    });
    if (d.acao === 'recusar') {
        if (d.preparar) void adaptativas?.preparar(scene);
        return { ok: false, motivo: d.motivo, faltando: prontidaoDaCena(scene).faltando };
    }
    if (d.acao === 'reserva') {
        const token = ++tokenAtivacao;
        const entrar = () => {
            if (token !== tokenAtivacao) return;
            ativarConvencional(scene);
            cenaNaReserva = scene.id;
            adaptativas?.definirReserva?.(scene);
            if (d.aviso) showSceneToast(d.aviso);
        };
        // O pacote da mesma composição sai inteiro antes da reserva entrar: nunca os dois juntos.
        if (adaptativas?.tocandoPublicacao?.(scene.adaptativa.publicacaoId)) void adaptativas.parar?.({ ms: getFadeDuration() * 1000 }).then(entrar);
        else entrar();
        return { ok: true, ...(d.aviso ? { aviso: d.aviso } : {}), faltando: countMissingTracks(scene) };
    }
    if (!adaptativas?.iniciar) return { ok: false, motivo: TEXTOS_CENA_ADAPTATIVA.NAO_CARREGADO, faltando: prontidaoDaCena(scene).faltando };
    const token = ++tokenAtivacao;
    if (d.acao === 'preparar-e-iniciar') {
        showSceneToast(TEXTOS_CENA_ADAPTATIVA.PREPARANDO_LOCAL);
        void adaptativas.preparar(scene).then(() => {
            if (token !== tokenAtivacao || !adaptativas) return;
            const c = adaptativas.classificar(scene);
            if (c.pacote === 'pronto') iniciarCompleto(scene, token);
            else showSceneToast(c.motivo ?? TEXTOS_CENA_ADAPTATIVA.NAO_CARREGADO, true);
        });
        return { ok: true, faltando: 0 };
    }
    iniciarCompleto(scene, token);
    return { ok: true, faltando: 0 };
}

/** @param {any} scene @param {number} token */
function iniciarCompleto(scene, token) {
    const adaptador = /** @type {AdaptadorCenasAdaptativas} */ (adaptativas);
    const ehReserva = ehFaixaDaReserva(scene);
    const companheiras = scene.tracks
        .filter(track => !ehReserva(track))
        .map(track => ({ track, state: resolveSceneTrack(track) }))
        .filter(entry => entry.state);
    const anterior = activeSceneId;
    activeSceneId = scene.id;
    renderScenes();
    announceActiveScene();
    void /** @type {NonNullable<AdaptadorCenasAdaptativas['iniciar']>} */ (adaptador.iniciar)(scene, scene.tracks.find(ehReserva) ?? null).then(r => {
        if (token !== tokenAtivacao) return;
        if (!r.ok) {
            // A cena anterior nunca parou: volta a ser a ativa.
            if (activeSceneId === scene.id) {
                activeSceneId = anterior;
                renderScenes();
                announceActiveScene();
            }
            if (r.codigo !== 'CANCELADO') showSceneToast(r.mensagem ?? 'A composição não começou.', true);
            return;
        }
        const alvo = new Set(companheiras.map(entry => entry.state.id));
        getAllSongStates().forEach(state => {
            if (alvo.has(state.id) || state.pinnedAcrossScenes) return;
            if (state.status === 'playing' && !state.audio?.paused) fadeOut(state.id);
            else if (state.status === 'player-paused') stopSong(state.id);
        });
        companheiras.forEach(({ track, state }) => {
            configureSongForScene(state.id, track);
            fadeIn(state.id);
        });
        showSceneToast(`Cena “${scene.name}” ativada.`);
    });
}

/** Mostra um aviso no painel de cenas (o cartão da composição usa). @param {string} texto @param {boolean} [erro] */
export function mostrarAvisoDeCena(texto, erro = false) {
    showSceneToast(texto, erro);
}

/** Para a cena ativa como o botão "Ativa" faz (em fade, conforme o modo dos atalhos). */
export function desativarCenaAtiva() {
    if (activeSceneId !== null) deactivateCurrentScene();
}

/** Troca a cena adaptativa ativa para a reserva, para todos ouvirem o mesmo (migração pedida pela mesa online). */
export function migrarCenaParaReserva() {
    const scene = scenes.find(candidate => candidate.id === activeSceneId);
    if (!scene || !ehCenaAdaptativa(scene)) return { ok: false, motivo: 'Nenhuma cena adaptativa está ativa.' };
    return ativarAdaptativa(scene, { chamador: 'local', forcarModo: 'reserva' });
}

/** @param {any} scene @param {'completo' | 'reserva'} modo */
function escolherModoAdaptativo(scene, modo) {
    if (!ehCenaAdaptativa(scene) || escolhaDaCena(scene) === modo) return;
    scene.adaptativa = { ...scene.adaptativa, modo };
    scene.updatedAt = Date.now();
    saveScenes();
    renderScenes();
}

function showSceneToast(message, isError = false) {
    let toast = scenePanel.querySelector('.scene-toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.className = 'scene-toast';
        toast.setAttribute('role', 'status');
        scenePanel.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.toggle('error', isError);
    toast.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('visible'), 3200);
}

function openScenePanel() {
    scenePanel.classList.remove('is-collapsed');
    scenePanel.classList.add('active');
    scenePanel.setAttribute('aria-hidden', 'false');
    showScenesButton.textContent = 'Ocultar cenas';
    showScenesButton.setAttribute('aria-expanded', 'true');

    const hotkeyPanel = document.getElementById('hotkey-panel');
    const hotkeyButton = document.getElementById('show-hotkeys-button');
    hotkeyPanel?.classList.remove('active');
    if (hotkeyButton) hotkeyButton.textContent = 'Atalhos';

    document.dispatchEvent(new CustomEvent('jukeboxPanelOpened', { detail: 'scenes' }));
    renderScenes();
}

function closeScenePanel() {
    scenePanel.classList.remove('active');
    scenePanel.classList.add('is-collapsed');
    scenePanel.setAttribute('aria-hidden', 'true');
    showScenesButton.textContent = 'Cenas';
    showScenesButton.setAttribute('aria-expanded', 'false');
}

function toggleScenePanel() {
    if (!scenePanel.classList.contains('is-collapsed') || scenePanel.classList.contains('active')) closeScenePanel();
    else openScenePanel();
}

function closeDialog() {
    dialogOverlay.hidden = true;
    pendingDialogAction = null;
}

export function openDialog({ title, description, confirmText, name = '', placeholder = 'Nome da cena', destructive = false, showInput = true, onConfirm }) {
    dialogTitle.textContent = title;
    dialogDescription.textContent = description;
    dialogConfirm.textContent = confirmText;
    dialogConfirm.classList.toggle('destructive', destructive);
    sceneNameInput.hidden = !showInput;
    sceneNameInput.value = name;
    sceneNameInput.placeholder = placeholder;
    dialogOverlay.hidden = false;
    pendingDialogAction = onConfirm;

    requestAnimationFrame(() => {
        if (showInput) {
            sceneNameInput.focus();
            sceneNameInput.select();
        } else {
            dialogConfirm.focus();
        }
    });
}

function createScene() {
    const { tracks, adaptativa } = captureCurrentMix();
    if (tracks.length === 0) {
        showSceneToast('Não dá para salvar a cena: nenhuma música está tocando nem em Tocando agora.', true);
        return;
    }
    openDialog({
        title: 'Salvar mix atual',
        description: `Esta cena vai lembrar ${tracks.length} ${tracks.length === 1 ? 'música' : 'músicas'}, com volumes, posições e efeitos.`,
        confirmText: 'Salvar cena',
        name: `Cena ${scenes.length + 1}`,
        onConfirm: name => {
            scenes.push({
                id: createSceneId(),
                name,
                createdAt: Date.now(),
                masterVolume: captureMasterVolume(),
                tracks,
                ...(adaptativa ? { adaptativa } : {})
            });
            saveScenes();
            renderScenes();
            showSceneToast(`Cena “${name}” salva.`);
        }
    });
}

function updateScene(scene) {
    const { tracks, adaptativa } = captureCurrentMix();
    if (tracks.length === 0) {
        showSceneToast(`Não dá para atualizar “${scene.name}”: nenhuma música está tocando nem em Tocando agora.`, true);
        return;
    }
    openDialog({
        title: `Atualizar “${scene.name}”?`,
        description: `Trocar pela mistura atual de ${tracks.length} ${tracks.length === 1 ? 'música' : 'músicas'}?`,
        confirmText: 'Atualizar cena',
        showInput: false,
        onConfirm: () => {
            scene.tracks = tracks;
            if (adaptativa) scene.adaptativa = adaptativa;
            else delete scene.adaptativa;
            scene.masterVolume = captureMasterVolume();
            scene.updatedAt = Date.now();
            saveScenes();
            renderScenes();
            showSceneToast(`Cena “${scene.name}” atualizada.`);
        }
    });
}

function deleteScene(scene) {
    openDialog({
        title: `Excluir “${scene.name}”?`,
        description: 'As músicas em si não serão excluídas.',
        confirmText: 'Excluir cena',
        destructive: true,
        showInput: false,
        onConfirm: () => {
            scenes = scenes.filter(candidate => candidate.id !== scene.id);
            if (activeSceneId === scene.id) {
                // A publicação continua guardada; só a composição desta cena para.
                if (ehCenaAdaptativa(scene)) {
                    tokenAtivacao += 1;
                    void pararFontesDeSessao({ ms: getFadeDuration() * 1000 });
                }
                activeSceneId = null;
                announceActiveScene();
            }
            saveScenes();
            renderScenes();
        }
    });
}

function getCurrentHotkeyMode() {
    const mode = document.getElementById('hotkey-mode-button')?.dataset?.mode;
    return mode === 'cut' || mode === 'insert' ? mode : 'fade';
}

/** Quem está tocando: a cena ativa (ou `null`). */
export function getActiveSceneId() {
    return activeSceneId;
}

export function clearActiveScene() {
    tokenAtivacao += 1;
    if (activeSceneId !== null) {
        activeSceneId = null;
        announceActiveScene();
        if (typeof scenePanel !== 'undefined' && scenePanel?.classList.contains('active')) renderScenes();
    }
}

function announceActiveScene() {
    if (cenaNaReserva !== null && cenaNaReserva !== activeSceneId) {
        cenaNaReserva = null;
        adaptativas?.definirReserva?.(null);
    }
    document.dispatchEvent(new CustomEvent('sceneActivated', { detail: { id: activeSceneId } }));
}

/**
 * Devolve a prontidão de uma cena sonora pelo id: `{ existe, nome, total, faltando }`.
 */
export function estadoDaCena(id) {
    const scene = scenes.find(candidate => candidate.id === id);
    if (!scene) return { existe: false, nome: '', total: 0, faltando: 0 };
    const total = scene.tracks ? scene.tracks.length : 0;
    const faltando = !scene.tracks ? 0 : ehCenaAdaptativa(scene) ? prontidaoDaCena(scene).faltando : countMissingTracks(scene);
    return {
        existe: true,
        nome: scene.name || '',
        total,
        faltando,
    };
}

/**
 * Ativa uma cena pelo id, a pedido de outro aplicativo da mesa (sem alternar: pedir a cena que já toca não a desliga).
 * Devolve `{ ok, motivo?, faltando }`: `ok` é falso se faltam faixas (as que existem tocam mesmo assim).
 * @param {string} id
 * @param {{ chamador?: string | null }} [opcoes] Quem pediu (`local` ou o app do barramento), para a cena adaptativa.
 */
export function activateSceneById(id, opcoes = {}) {
    const scene = scenes.find(candidate => candidate.id === id);
    if (!scene) return { ok: false, motivo: 'Cena não encontrada neste Jukebox.', faltando: 0 };
    if (activeSceneId === scene.id) return { ok: true, faltando: 0 };
    if (!scene.tracks || scene.tracks.length === 0) return { ok: false, motivo: 'A cena não tem faixas salvas.', faltando: 0 };
    if (ehCenaAdaptativa(scene)) return ativarAdaptativa(scene, { chamador: opcoes.chamador ?? null });
    const faltando = countMissingTracks(scene);
    if (faltando === scene.tracks.length) return { ok: false, motivo: 'Nenhuma faixa desta cena está carregada no Jukebox.', faltando };
    activateScene(scene);
    return faltando
        ? { ok: false, motivo: `${faltando} ${faltando === 1 ? 'faixa da cena não está carregada' : 'faixas da cena não estão carregadas'}.`, faltando }
        : { ok: true, faltando: 0 };
}

function deactivateCurrentScene() {
    tokenAtivacao += 1;
    const mode = getCurrentHotkeyMode();
    void pararFontesDeSessao({ ms: mode === 'fade' ? getFadeDuration() * 1000 : 0 });
    getAllSongStates().forEach(state => {
        if (state.pinnedAcrossScenes) return;
        if (state.status === 'playing' && !state.audio?.paused) {
            if (mode === 'fade') {
                fadeOut(state.id);
            } else {
                stopSong(state.id);
            }
        } else if (state.status === 'player-paused') {
            stopSong(state.id);
        }
    });

    const previousScene = scenes.find(s => s.id === activeSceneId);
    activeSceneId = null;
    renderScenes();
    announceActiveScene();
    if (previousScene) {
        showSceneToast(`Cena “${previousScene.name}” parada.`);
    }
}

function activateScene(scene) {
    if (activeSceneId === scene.id) {
        deactivateCurrentScene();
        return;
    }

    if (!scene.tracks || scene.tracks.length === 0) {
        showSceneToast(`A cena “${scene.name}” não tem músicas salvas.`, true);
        return;
    }

    if (ehCenaAdaptativa(scene)) {
        const r = ativarAdaptativa(scene, { chamador: 'local' });
        if (!r.ok && r.motivo) showSceneToast(r.motivo, true);
        return;
    }
    tokenAtivacao += 1;
    ativarConvencional(scene);
}

/** Ativa a cena pelas faixas do player (inclusive a reserva de uma cena adaptativa). */
function ativarConvencional(scene) {
    const resolvedTracks = scene.tracks
        .map(track => ({ track, state: resolveSceneTrack(track) }))
        .filter(entry => entry.state);
    const targetSongIds = new Set(resolvedTracks.map(entry => entry.state.id));

    // A composição adaptativa da cena anterior sai como as faixas dela, em fade.
    void pararFontesDeSessao({ ms: getFadeDuration() * 1000 });
    getAllSongStates().forEach(state => {
        if (targetSongIds.has(state.id)) return;
        if (state.pinnedAcrossScenes) return;
        if (state.status === 'playing' && !state.audio?.paused) fadeOut(state.id);
        else if (state.status === 'player-paused') stopSong(state.id);
    });

    resolvedTracks.forEach(({ track, state }) => {
        configureSongForScene(state.id, track);
        fadeIn(state.id);
    });

    activeSceneId = scene.id;
    renderScenes();
    announceActiveScene();
    const missing = scene.tracks.length - resolvedTracks.length;
    showSceneToast(
        missing > 0
            ? `Cena ativada. ${missing} ${missing === 1 ? 'música não foi encontrada' : 'músicas não foram encontradas'}.`
            : `Cena “${scene.name}” ativada.`,
        missing > 0
    );
}

/** Situação do pacote e escolha do modo (completa ou reserva), escritas além de cor. */
function controlesDeModo(scene) {
    const p = prontidaoDaCena(scene);
    const escolha = escolhaDaCena(scene);
    const situacao = document.createElement('span');
    situacao.className = 'scene-summary scene-adaptativa-situacao';
    situacao.textContent = p.classificacao === 'completo' ? 'Adaptativa · pronta'
        : p.classificacao === 'reserva' ? (escolha === 'reserva' ? 'Adaptativa · modo reserva' : 'Adaptativa · reserva (mesa online)')
            : `Adaptativa · ${p.motivo ?? 'indisponível'}`;
    situacao.title = situacao.textContent;
    situacao.classList.toggle('has-missing', p.classificacao === 'indisponivel');
    const modos = document.createElement('div');
    modos.className = 'scene-modo';
    modos.setAttribute('role', 'group');
    modos.setAttribute('aria-label', `Modo de ${scene.name}`);
    for (const [modo, rotulo] of /** @type {const} */ ([['completo', 'Completa'], ['reserva', 'Reserva']])) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'scene-modo__opcao';
        // A marca escrita, além da cor, diz qual está escolhido.
        b.textContent = escolha === modo ? `✓ ${rotulo}` : rotulo;
        b.setAttribute('aria-pressed', String(escolha === modo));
        b.title = modo === 'completo' ? 'Toca as camadas e permite mudar a intensidade' : 'Toca a mistura estéreo pronta, igual para todos';
        b.addEventListener('click', () => escolherModoAdaptativo(scene, modo));
        modos.appendChild(b);
    }
    return [situacao, modos];
}

function renderScenes() {
    sceneList.replaceChildren();

    if (scenes.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'scene-empty';
        empty.textContent = 'Nenhuma cena salva ainda. Monte uma mistura, ajuste e salve aqui.';
        sceneList.appendChild(empty);
        return;
    }

    scenes.forEach(scene => {
        const item = document.createElement('article');
        item.className = 'scene-item';
        item.classList.toggle('active', scene.id === activeSceneId);

        const details = document.createElement('div');
        details.className = 'scene-details';

        const nameInput = document.createElement('input');
        nameInput.className = 'scene-name';
        nameInput.value = scene.name;
        nameInput.maxLength = 60;
        nameInput.setAttribute('aria-label', 'Nome da cena');
        nameInput.addEventListener('keydown', event => {
            if (event.key === 'Enter') nameInput.blur();
            if (event.key === 'Escape') {
                nameInput.value = scene.name;
                nameInput.blur();
            }
        });
        nameInput.addEventListener('change', () => {
            const nextName = nameInput.value.trim();
            if (!nextName) {
                nameInput.value = scene.name;
                return;
            }
            scene.name = nextName;
            saveScenes();
        });

        const missing = countMissingTracks(scene);
        const summary = document.createElement('span');
        summary.className = 'scene-summary';
        summary.textContent = scene.tracks.length === 0
            ? 'Silêncio · fade out em todas as músicas'
            : `${scene.tracks.length} ${scene.tracks.length === 1 ? 'música' : 'músicas'}${missing ? ` · ${missing} ausente${missing === 1 ? '' : 's'}` : ''}`;
        summary.classList.toggle('has-missing', missing > 0);
        details.append(nameInput, summary);
        if (ehCenaAdaptativa(scene)) details.append(...controlesDeModo(scene));

        const actions = document.createElement('div');
        actions.className = 'scene-actions';

        const activateButton = document.createElement('button');
        activateButton.type = 'button';
        activateButton.className = 'scene-activate';
        activateButton.textContent = scene.id === activeSceneId ? 'Ativa' : 'Ativar';
        activateButton.addEventListener('click', () => activateScene(scene));

        const updateButton = document.createElement('button');
        updateButton.type = 'button';
        updateButton.textContent = 'Atualizar';
        updateButton.title = 'Troca esta cena pela mistura atual';
        updateButton.addEventListener('click', () => updateScene(scene));

        const deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.className = 'scene-delete';
        deleteButton.textContent = '×';
        deleteButton.title = 'Excluir cena';
        deleteButton.setAttribute('aria-label', `Excluir ${scene.name}`);
        deleteButton.addEventListener('click', () => deleteScene(scene));

        actions.append(activateButton, updateButton, deleteButton);
        item.append(details, actions);
        sceneList.appendChild(item);
    });
}

showScenesButton.addEventListener('click', toggleScenePanel);
closeScenesButton.addEventListener('click', closeScenePanel);
createSceneButton.addEventListener('click', createScene);

dialog.addEventListener('submit', event => {
    event.preventDefault();
    if (!pendingDialogAction) return;
    const value = sceneNameInput.hidden ? '' : sceneNameInput.value.trim();
    if (!sceneNameInput.hidden && !value) {
        sceneNameInput.focus();
        return;
    }
    const action = pendingDialogAction;
    closeDialog();
    action(value);
});

dialogCancel.addEventListener('click', closeDialog);
dialogOverlay.addEventListener('mousedown', event => {
    if (event.target === dialogOverlay) closeDialog();
});
document.addEventListener('keydown', event => {
    const decisao = decidirAtalhoBiblioteca({
        key: event.key,
        target: event.target,
        activeElement: document.activeElement,
    }, { canal: 'escape-cena' });
    if (!decisao.permitir) return;
    if (!dialogOverlay.hidden) closeDialog();
});
document.addEventListener('songsUpdated', () => {
    if (!scenePanel.classList.contains('is-collapsed')) renderScenes();
});
document.addEventListener('jukeboxPanelOpened', event => {
    if (event.detail !== 'scenes') closeScenePanel();
});
const clearActiveSceneOnStop = () => {
    tokenAtivacao += 1;
    if (activeSceneId !== null) {
        activeSceneId = null;
        announceActiveScene();
        if (!scenePanel.classList.contains('is-collapsed')) renderScenes();
    }
};
document.getElementById('stop-all-button')?.addEventListener('click', clearActiveSceneOnStop);
document.getElementById('fade-all-button')?.addEventListener('click', clearActiveSceneOnStop);

renderScenes();
