import { CHAVE_APARENCIA, aparenciaValida } from './aparencia.mjs';
import { setEffectRemovalDuration } from './mixing/removal-duration.js';
import {
    buildPresetBackgroundFilename,
    resolveActiveBackground
} from './preset-background.mjs';
import { ehEmbutidoNaCasca } from './vendor/mesa-core/index.js';

const STORAGE_KEY = 'jukeboxSettings';

const DEFAULTS = {
    fadeDuration: 3.5, // seconds, used by both Fade To and Fade Out
    effectRemovalDuration: 0.5, // seconds; 0 keeps effect removal instantaneous
    sfxMicroVariation: true, // subtle pitch/volume variation on repeated SFX playback
    backgroundImage: null, // data URL, or null = use the default CSS background
    usePresetBackground: true, // when true, a loaded preset's background takes precedence
    presetBackgroundOverrides: {} // { [presetKey]: { mode: 'custom', dataUrl, fileName } | { mode: 'none' } }
};

function loadSettings() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return { ...DEFAULTS, presetBackgroundOverrides: {} };
        const parsed = JSON.parse(raw);
        return {
            ...DEFAULTS,
            ...parsed,
            presetBackgroundOverrides: parsed?.presetBackgroundOverrides && typeof parsed.presetBackgroundOverrides === 'object'
                ? { ...parsed.presetBackgroundOverrides }
                : {}
        };
    } catch (error) {
        console.error('Error loading settings, using defaults:', error);
        return { ...DEFAULTS, presetBackgroundOverrides: {} };
    }
}

const settings = loadSettings();
setEffectRemovalDuration(settings.effectRemovalDuration);

// Active preset background state (lives for the currently loaded preset)
let activePresetBg = null;

function revokeIfBlobUrl(url) {
    if (typeof url === 'string' && url.startsWith('blob:')) {
        try {
            URL.revokeObjectURL(url);
        } catch {
            // ignore
        }
    }
}

function saveSettings() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch (error) {
        // most likely a quota error from a large background image — the
        // setting still works for this session, it just won't survive a reload
        console.error('Error saving settings (they may not persist across reloads):', error);
    }
}

export function getFadeDuration() {
    return settings.fadeDuration;
}

export function getEffectRemovalDuration() {
    const duration = Number(settings.effectRemovalDuration);
    return Number.isFinite(duration) ? Math.max(0, duration) : DEFAULTS.effectRemovalDuration;
}

export function isSfxMicroVariationEnabled() {
    return settings.sfxMicroVariation !== false;
}

function getEffectivePresetBackgroundUrl() {
    if (!activePresetBg) return null;
    if (activePresetBg.mode === 'custom') {
        return activePresetBg.customUrl || null;
    }
    if (activePresetBg.mode === 'none') {
        return null;
    }
    return activePresetBg.defaultUrl || null;
}

function formatCssUrl(url) {
    return `url(${JSON.stringify(url)})`;
}

function syncMesaBackdropPreference() {
    const root = document.documentElement;
    if (!root?.dataset) return;
    try {
        const pref = localStorage.getItem('mesa:fundo');
        root.dataset.fundo = pref === 'liso' ? 'liso' : 'arte';
    } catch {
        root.dataset.fundo = 'arte';
    }
}

window?.addEventListener?.('storage', event => {
    if (event.key === null || event.key === 'mesa:fundo') {
        syncMesaBackdropPreference();
    }
});

function applyBackgroundImage() {
    syncMesaBackdropPreference();
    const activeUrl = resolveActiveBackground({
        usePresetBackground: settings.usePresetBackground !== false,
        presetBackgroundUrl: getEffectivePresetBackgroundUrl(),
        globalBackgroundUrl: settings.backgroundImage
    });
    const cssUrl = activeUrl ? formatCssUrl(activeUrl) : 'url("images/background.jpg")';
    document.documentElement?.style?.setProperty('--som-arte', cssUrl);
    if (document.body?.style) {
        document.body.style.backgroundImage = activeUrl && !ehEmbutidoNaCasca() ? formatCssUrl(activeUrl) : '';
    }
}

export function setActivePresetBackground({
    presetKey = null,
    presetName = '',
    defaultUrl = null,
    defaultFileName = null,
    defaultBlob = null,
    isDefaultPreset = false
} = {}) {
    if (activePresetBg) {
        revokeIfBlobUrl(activePresetBg.defaultUrl);
        revokeIfBlobUrl(activePresetBg.customUrl);
    }

    const override = presetKey ? settings.presetBackgroundOverrides?.[presetKey] : null;
    let mode = 'default';
    let customUrl = null;
    let customFileName = null;

    if (override?.mode === 'custom' && typeof override.dataUrl === 'string' && override.dataUrl) {
        mode = 'custom';
        customUrl = override.dataUrl;
        customFileName = override.fileName || buildPresetBackgroundFilename(override.dataUrl);
    } else if (override?.mode === 'none') {
        mode = 'none';
    }

    activePresetBg = {
        presetKey,
        presetName: presetName || 'Preset atual',
        defaultUrl: defaultUrl || null,
        defaultFileName: defaultFileName || null,
        defaultBlob: defaultBlob || null,
        isDefaultPreset: Boolean(isDefaultPreset),
        mode,
        customUrl,
        customFileName,
        customBlob: null,
        dirty: false
    };

    applyBackgroundImage();
    updatePresetBackgroundUI();
}

export function clearActivePresetBackground() {
    if (activePresetBg) {
        revokeIfBlobUrl(activePresetBg.defaultUrl);
        revokeIfBlobUrl(activePresetBg.customUrl);
    }
    activePresetBg = null;
    applyBackgroundImage();
    updatePresetBackgroundUI();
}

async function dataUrlOrUrlToBlob(url) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Não foi possível ler o fundo do preset (${response.status})`);
    }
    return response.blob();
}

export async function getPresetBackgroundForSave() {
    if (!activePresetBg) {
        return { action: 'keep', dirty: false };
    }

    if (activePresetBg.mode === 'none') {
        return { action: 'remove', dirty: activePresetBg.dirty };
    }

    if (activePresetBg.mode === 'custom') {
        const blob = activePresetBg.customBlob || (activePresetBg.customUrl ? await dataUrlOrUrlToBlob(activePresetBg.customUrl) : null);
        if (!blob) return { action: 'keep', dirty: false };
        const fileName = activePresetBg.customFileName || buildPresetBackgroundFilename(blob.type);
        return { action: 'write', fileName, blob, dirty: true };
    }

    // mode === 'default'
    if (activePresetBg.defaultUrl || activePresetBg.defaultBlob) {
        const blob = activePresetBg.defaultBlob || await dataUrlOrUrlToBlob(activePresetBg.defaultUrl);
        const fileName = activePresetBg.defaultFileName || buildPresetBackgroundFilename(blob.type);
        return { action: 'write', fileName, blob, dirty: activePresetBg.dirty };
    }

    return { action: 'keep', dirty: false };
}

export function markPresetBackgroundSaved({ fileName = null, blob = null, removed = false } = {}) {
    if (!activePresetBg) return;

    if (removed) {
        revokeIfBlobUrl(activePresetBg.defaultUrl);
        revokeIfBlobUrl(activePresetBg.customUrl);
        activePresetBg.defaultUrl = null;
        activePresetBg.defaultFileName = null;
        activePresetBg.defaultBlob = null;
        activePresetBg.customUrl = null;
        activePresetBg.customFileName = null;
        activePresetBg.customBlob = null;
        activePresetBg.mode = 'default';
        activePresetBg.dirty = false;
        if (!activePresetBg.isDefaultPreset && activePresetBg.presetKey) {
            delete settings.presetBackgroundOverrides[activePresetBg.presetKey];
            saveSettings();
        }
        updatePresetBackgroundUI();
        return;
    }

    if (fileName && blob) {
        revokeIfBlobUrl(activePresetBg.defaultUrl);
        revokeIfBlobUrl(activePresetBg.customUrl);
        activePresetBg.defaultUrl = URL.createObjectURL(blob);
        activePresetBg.defaultFileName = fileName;
        activePresetBg.defaultBlob = blob;
        activePresetBg.customUrl = null;
        activePresetBg.customFileName = null;
        activePresetBg.customBlob = null;
        activePresetBg.mode = 'default';
        activePresetBg.dirty = false;
        if (!activePresetBg.isDefaultPreset && activePresetBg.presetKey) {
            delete settings.presetBackgroundOverrides[activePresetBg.presetKey];
            saveSettings();
        }
        applyBackgroundImage();
        updatePresetBackgroundUI();
    }
}

applyBackgroundImage();

// ---------------- settings popup ----------------
const settingsBtn = document.getElementById('settings-button');
const settingsPopup = document.getElementById('settings-popup');
const settingsCancelBtn = document.getElementById('settings-cancel');
const fadeDurationInput = document.getElementById('fade-duration-input');
const effectRemovalDurationInput = document.getElementById('effect-removal-duration-input');
const sfxMicroVariationCheckbox = document.getElementById('sfx-micro-variation-checkbox');
const backgroundImageInput = document.getElementById('background-image-input');
const resetBackgroundBtn = document.getElementById('reset-background-btn');
const usePresetBackgroundCheckbox = document.getElementById('use-preset-background-checkbox');
const presetBackgroundControls = document.getElementById('preset-background-controls');
const presetBackgroundLabel = document.getElementById('preset-background-label');
const presetBackgroundStatus = document.getElementById('preset-background-status');
const presetBackgroundActions = document.getElementById('preset-background-actions');
const presetBackgroundImageInput = document.getElementById('preset-background-image-input');
const clearPresetBackgroundBtn = document.getElementById('clear-preset-background-btn');
const restorePresetBackgroundBtn = document.getElementById('restore-preset-background-btn');
const dimmer = document.getElementById('dimmer');

function updatePresetBackgroundUI() {
    const enabled = settings.usePresetBackground !== false;
    if (usePresetBackgroundCheckbox) {
        usePresetBackgroundCheckbox.checked = enabled;
    }
    if (presetBackgroundControls) {
        presetBackgroundControls.classList.toggle('is-disabled', !enabled && Boolean(activePresetBg));
    }

    if (!activePresetBg) {
        if (presetBackgroundLabel) {
            presetBackgroundLabel.textContent = 'Fundo do preset:';
        }
        if (presetBackgroundStatus) {
            presetBackgroundStatus.textContent = 'Carregue um preset para personalizar o fundo dele.';
        }
        if (presetBackgroundActions) {
            presetBackgroundActions.hidden = true;
        }
        return;
    }

    if (presetBackgroundLabel) {
        presetBackgroundLabel.textContent = `Fundo do preset (${activePresetBg.presetName}):`;
    }
    if (presetBackgroundActions) {
        presetBackgroundActions.hidden = false;
    }

    const effectiveUrl = getEffectivePresetBackgroundUrl();
    const hasDefaultBg = Boolean(activePresetBg.defaultUrl);

    if (presetBackgroundStatus) {
        if (!enabled) {
            presetBackgroundStatus.textContent = 'Desativado — usando o fundo padrão.';
        } else if (activePresetBg.mode === 'custom') {
            presetBackgroundStatus.textContent = activePresetBg.isDefaultPreset
                ? 'Usando a sua imagem neste preset.'
                : 'Usando imagem própria (será salva com Salvar preset).';
        } else if (activePresetBg.mode === 'none') {
            presetBackgroundStatus.textContent = 'Removido — usando o fundo padrão.';
        } else if (hasDefaultBg) {
            presetBackgroundStatus.textContent = 'Usando o fundo do preset.';
        } else {
            presetBackgroundStatus.textContent = 'Este preset não tem fundo — usando o fundo padrão.';
        }
    }

    if (clearPresetBackgroundBtn) {
        clearPresetBackgroundBtn.disabled = !effectiveUrl;
    }
    if (restorePresetBackgroundBtn) {
        restorePresetBackgroundBtn.hidden = !(hasDefaultBg && activePresetBg.mode !== 'default');
    }
}

updatePresetBackgroundUI();

function openSettingsPopup() {
    if (fadeDurationInput) {
        fadeDurationInput.value = settings.fadeDuration;
    }
    if (effectRemovalDurationInput) {
        effectRemovalDurationInput.value = getEffectRemovalDuration();
    }
    if (sfxMicroVariationCheckbox) {
        sfxMicroVariationCheckbox.checked = isSfxMicroVariationEnabled();
    }
    updatePresetBackgroundUI();
    settingsPopup.style.visibility = 'visible';
    dimmer.style.visibility = 'visible';
    setTimeout(() => {
        settingsPopup.style.opacity = '1';
        dimmer.style.opacity = '0.6';
    }, 10);
}

function closeSettingsPopup() {
    settingsPopup.style.opacity = '0';
    dimmer.style.opacity = '0';
    setTimeout(() => {
        settingsPopup.style.visibility = 'hidden';
        dimmer.style.visibility = 'hidden';
    }, 300);
}

if (settingsBtn) {
    settingsBtn.addEventListener('click', openSettingsPopup);
}

if (settingsCancelBtn) {
    settingsCancelBtn.addEventListener('click', closeSettingsPopup);
}

if (fadeDurationInput) {
    fadeDurationInput.addEventListener('change', () => {
        const value = parseFloat(fadeDurationInput.value);
        if (!isNaN(value) && value > 0) {
            settings.fadeDuration = value;
            saveSettings();
        }
    });
}

if (effectRemovalDurationInput) {
    effectRemovalDurationInput.addEventListener('change', () => {
        const value = Number(effectRemovalDurationInput.value);
        if (Number.isFinite(value) && value >= 0) {
            settings.effectRemovalDuration = Math.min(10, value);
            setEffectRemovalDuration(settings.effectRemovalDuration);
            effectRemovalDurationInput.value = settings.effectRemovalDuration;
            saveSettings();
        } else {
            effectRemovalDurationInput.value = getEffectRemovalDuration();
        }
    });
}

if (sfxMicroVariationCheckbox) {
    sfxMicroVariationCheckbox.addEventListener('change', () => {
        settings.sfxMicroVariation = Boolean(sfxMicroVariationCheckbox.checked);
        saveSettings();
    });
}

if (backgroundImageInput) {
    backgroundImageInput.addEventListener('change', () => {
        const file = backgroundImageInput.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = () => {
            settings.backgroundImage = reader.result;
            applyBackgroundImage();
            saveSettings();
        };
        reader.readAsDataURL(file);
    });
}

if (resetBackgroundBtn) {
    resetBackgroundBtn.addEventListener('click', () => {
        settings.backgroundImage = null;
        applyBackgroundImage();
        saveSettings();
        if (backgroundImageInput) {
            backgroundImageInput.value = '';
        }
    });
}

if (usePresetBackgroundCheckbox) {
    usePresetBackgroundCheckbox.addEventListener('change', () => {
        settings.usePresetBackground = usePresetBackgroundCheckbox.checked;
        applyBackgroundImage();
        saveSettings();
        updatePresetBackgroundUI();
    });
}

if (presetBackgroundImageInput) {
    presetBackgroundImageInput.addEventListener('change', () => {
        const file = presetBackgroundImageInput.files[0];
        if (!file || !activePresetBg) return;

        const fileName = buildPresetBackgroundFilename(file.type || file.name);
        const reader = new FileReader();
        reader.onload = () => {
            const dataUrl = typeof reader.result === 'string' ? reader.result : null;
            if (!dataUrl || !activePresetBg) return;

            revokeIfBlobUrl(activePresetBg.customUrl);
            activePresetBg.mode = 'custom';
            activePresetBg.customUrl = dataUrl;
            activePresetBg.customFileName = fileName;
            activePresetBg.customBlob = file;
            activePresetBg.dirty = true;

            if (activePresetBg.isDefaultPreset && activePresetBg.presetKey) {
                settings.presetBackgroundOverrides[activePresetBg.presetKey] = {
                    mode: 'custom',
                    dataUrl,
                    fileName
                };
                saveSettings();
            }

            if (settings.usePresetBackground === false) {
                settings.usePresetBackground = true;
                saveSettings();
            }

            applyBackgroundImage();
            updatePresetBackgroundUI();
        };
        reader.readAsDataURL(file);
    });
}

if (clearPresetBackgroundBtn) {
    clearPresetBackgroundBtn.addEventListener('click', () => {
        if (!activePresetBg) return;

        revokeIfBlobUrl(activePresetBg.customUrl);
        activePresetBg.mode = 'none';
        activePresetBg.customUrl = null;
        activePresetBg.customFileName = null;
        activePresetBg.customBlob = null;
        activePresetBg.dirty = true;

        if (activePresetBg.isDefaultPreset && activePresetBg.presetKey) {
            settings.presetBackgroundOverrides[activePresetBg.presetKey] = { mode: 'none' };
            saveSettings();
        }

        if (presetBackgroundImageInput) {
            presetBackgroundImageInput.value = '';
        }

        applyBackgroundImage();
        updatePresetBackgroundUI();
    });
}

if (restorePresetBackgroundBtn) {
    restorePresetBackgroundBtn.addEventListener('click', () => {
        if (!activePresetBg) return;

        revokeIfBlobUrl(activePresetBg.customUrl);
        activePresetBg.mode = 'default';
        activePresetBg.customUrl = null;
        activePresetBg.customFileName = null;
        activePresetBg.customBlob = null;
        activePresetBg.dirty = false;

        if (activePresetBg.presetKey && settings.presetBackgroundOverrides[activePresetBg.presetKey]) {
            delete settings.presetBackgroundOverrides[activePresetBg.presetKey];
            saveSettings();
        }

        if (presetBackgroundImageInput) {
            presetBackgroundImageInput.value = '';
        }

        applyBackgroundImage();
        updatePresetBackgroundUI();
    });
}

// Aparência: "novo" (identidade de recorte) ou "classico"; a escolha vive em localStorage e o <head> a lê antes da pintura, então trocar recarrega a página.
{
    const select = document.getElementById('appearance-select');
    if (select) {
        select.value = aparenciaValida(localStorage.getItem(CHAVE_APARENCIA));
        select.addEventListener('change', () => {
            try { localStorage.setItem(CHAVE_APARENCIA, aparenciaValida(select.value)); } catch { /* sem armazenamento */ }
            location.reload();
        });
    }
}
