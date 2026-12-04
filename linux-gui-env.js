const fs = require('fs');
const path = require('path');

const GUI_ENV_KEYS = new Set([
    'WAYLAND_DISPLAY',
    'DISPLAY',
    'XAUTHORITY',
    'DBUS_SESSION_BUS_ADDRESS',
    'XDG_RUNTIME_DIR',
    'XDG_CURRENT_DESKTOP',
    'XDG_SESSION_TYPE',
    'XDG_SESSION_DESKTOP',
    'DESKTOP_SESSION',
    'QT_QPA_PLATFORM',
    'QT_WAYLAND_RECONNECT'
]);

function parseSystemdEnvironment(text) {
    const parsed = {};
    if (typeof text !== 'string' || !text) return parsed;
    for (const line of text.split(/\r?\n/)) {
        const eqIndex = line.indexOf('=');
        if (eqIndex <= 0) continue;
        const key = line.slice(0, eqIndex);
        if (!GUI_ENV_KEYS.has(key)) continue;
        parsed[key] = line.slice(eqIndex + 1);
    }
    return parsed;
}

function resolveLinuxGuiEnv(baseEnv = process.env, options = {}) {
    const env = { ...baseEnv };
    const systemdEnv = parseSystemdEnvironment(options.systemdEnvText || '');
    for (const [key, value] of Object.entries(systemdEnv)) {
        if (value) env[key] = value;
    }

    const uid = typeof options.uid === 'number'
        ? options.uid
        : (typeof process.getuid === 'function' ? process.getuid() : null);
    const runtimeDir = env.XDG_RUNTIME_DIR || (uid !== null ? `/run/user/${uid}` : '');
    const pathExists = options.pathExists || ((targetPath) => {
        try {
            fs.accessSync(targetPath);
            return true;
        } catch {
            return false;
        }
    });
    const listRuntimeEntries = () => {
        if (Array.isArray(options.runtimeDirEntries)) return options.runtimeDirEntries;
        if (!runtimeDir) return [];
        try {
            return fs.readdirSync(runtimeDir);
        } catch {
            return [];
        }
    };

    const waylandSocketExists = (displayName) => {
        if (!displayName) return false;
        const socketPath = path.isAbsolute(displayName)
            ? displayName
            : (runtimeDir ? path.join(runtimeDir, displayName) : '');
        return Boolean(socketPath && pathExists(socketPath));
    };

    if (!waylandSocketExists(env.WAYLAND_DISPLAY)) {
        const entries = listRuntimeEntries();
        const detectedWayland = entries
            .filter((name) => /^wayland-\d+$/.test(name))
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0];
        if (detectedWayland) {
            env.WAYLAND_DISPLAY = detectedWayland;
        } else {
            delete env.WAYLAND_DISPLAY;
        }
    }

    if ((!env.XAUTHORITY || !pathExists(env.XAUTHORITY)) && runtimeDir) {
        const entries = listRuntimeEntries();
        const detectedXauth = entries
            .filter((name) => name.startsWith('xauth_'))
            .sort()[0];
        if (detectedXauth) {
            env.XAUTHORITY = path.join(runtimeDir, detectedXauth);
        }
    }

    return env;
}

function isDisplayInitError(stderr = '') {
    return /cannot open display|could not connect to display|failed to create wl_display|no qt platform plugin|could not load the qt platform plugin|unable to initialize gtk/i.test(stderr);
}

module.exports = {
    GUI_ENV_KEYS,
    parseSystemdEnvironment,
    resolveLinuxGuiEnv,
    isDisplayInitError
};
