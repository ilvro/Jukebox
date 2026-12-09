// @ts-check
export const PRESET_BACKGROUND_BASE = 'preset_background';

export const PRESET_BACKGROUND_EXTENSIONS = Object.freeze([
    'png',
    'jpg',
    'jpeg',
    'webp',
    'gif',
    'avif'
]);

const PRESET_BACKGROUND_REGEX = new RegExp(
    `^${PRESET_BACKGROUND_BASE}\\.(${PRESET_BACKGROUND_EXTENSIONS.join('|')})$`,
    'i'
);

/** @type {Readonly<Record<string, string>>} */
const MIME_TO_EXT = Object.freeze({
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif'
});

/** @param {unknown} filename */
export function isPresetBackgroundFilename(filename) {
    return typeof filename === 'string' && PRESET_BACKGROUND_REGEX.test(filename.trim());
}

/** @param {Iterable<string> | ArrayLike<string> | null | undefined} filenames */
export function findPresetBackgroundFilename(filenames) {
    if (!filenames) return null;
    const list = Array.from(filenames).filter(isPresetBackgroundFilename);
    if (list.length === 0) return null;

    for (const ext of PRESET_BACKGROUND_EXTENSIONS) {
        const match = list.find((name) => name.toLowerCase().endsWith(`.${ext}`));
        if (match) return match;
    }
    return list[0];
}

/** @param {unknown} mimeOrFilename */
export function getPresetBackgroundExtension(mimeOrFilename) {
    const raw = String(mimeOrFilename || '').trim().toLowerCase();
    if (!raw) return 'png';

    if (MIME_TO_EXT[raw]) {
        return MIME_TO_EXT[raw];
    }

    const dotIndex = raw.lastIndexOf('.');
    if (dotIndex !== -1) {
        const ext = raw.slice(dotIndex + 1);
        if (/** @type {readonly string[]} */ (PRESET_BACKGROUND_EXTENSIONS).includes(ext)) {
            return ext === 'jpeg' ? 'jpg' : ext;
        }
    }

    return 'png';
}

/** @param {unknown} mimeOrFilename */
export function buildPresetBackgroundFilename(mimeOrFilename) {
    return `${PRESET_BACKGROUND_BASE}.${getPresetBackgroundExtension(mimeOrFilename)}`;
}

export function getAllPresetBackgroundFilenames() {
    return PRESET_BACKGROUND_EXTENSIONS.map((ext) => `${PRESET_BACKGROUND_BASE}.${ext}`);
}

/** @param {{ usePresetBackground?: boolean, presetBackgroundUrl?: string | null, globalBackgroundUrl?: string | null }} [opcoes] */
export function resolveActiveBackground({
    usePresetBackground = true,
    presetBackgroundUrl = null,
    globalBackgroundUrl = null
} = {}) {
    if (usePresetBackground !== false && typeof presetBackgroundUrl === 'string' && presetBackgroundUrl.trim()) {
        return presetBackgroundUrl;
    }
    if (typeof globalBackgroundUrl === 'string' && globalBackgroundUrl.trim()) {
        return globalBackgroundUrl;
    }
    return null;
}
