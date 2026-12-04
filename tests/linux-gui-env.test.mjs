import test from 'node:test';
import assert from 'node:assert/strict';
import {
    parseSystemdEnvironment,
    resolveLinuxGuiEnv,
    isDisplayInitError
} from '../linux-gui-env.js';

test('parseSystemdEnvironment extracts only GUI session variables', () => {
    const parsed = parseSystemdEnvironment([
        'PATH=/usr/bin',
        'WAYLAND_DISPLAY=wayland-1',
        'DISPLAY=:0',
        'XAUTHORITY=/run/user/1000/xauth_abc',
        'UNRELATED_SECRET=ignored'
    ].join('\n'));

    assert.deepEqual(parsed, {
        WAYLAND_DISPLAY: 'wayland-1',
        DISPLAY: ':0',
        XAUTHORITY: '/run/user/1000/xauth_abc'
    });
});

test('resolveLinuxGuiEnv overrides stale daemon WAYLAND_DISPLAY with active systemd session env', () => {
    const existingPaths = new Set([
        '/run/user/1000/wayland-1',
        '/run/user/1000/xauth_PVvmnI'
    ]);
    const env = resolveLinuxGuiEnv(
        {
            XDG_RUNTIME_DIR: '/run/user/1000',
            DISPLAY: ':0',
            WAYLAND_DISPLAY: 'wayland-0'
        },
        {
            systemdEnvText: [
                'WAYLAND_DISPLAY=wayland-1',
                'XAUTHORITY=/run/user/1000/xauth_PVvmnI',
                'XDG_CURRENT_DESKTOP=KDE'
            ].join('\n'),
            pathExists: (p) => existingPaths.has(p),
            runtimeDirEntries: ['wayland-1', 'wayland-1.lock', 'xauth_PVvmnI']
        }
    );

    assert.equal(env.WAYLAND_DISPLAY, 'wayland-1');
    assert.equal(env.XAUTHORITY, '/run/user/1000/xauth_PVvmnI');
    assert.equal(env.XDG_CURRENT_DESKTOP, 'KDE');
});

test('resolveLinuxGuiEnv falls back to scanning runtime dir when WAYLAND_DISPLAY socket is missing', () => {
    const existingPaths = new Set([
        '/run/user/1000/wayland-2',
        '/run/user/1000/xauth_xyz'
    ]);
    const env = resolveLinuxGuiEnv(
        {
            XDG_RUNTIME_DIR: '/run/user/1000',
            WAYLAND_DISPLAY: 'wayland-0'
        },
        {
            pathExists: (p) => existingPaths.has(p),
            runtimeDirEntries: ['wayland-2.lock', 'wayland-2', 'xauth_xyz']
        }
    );

    assert.equal(env.WAYLAND_DISPLAY, 'wayland-2');
    assert.equal(env.XAUTHORITY, '/run/user/1000/xauth_xyz');
});

test('resolveLinuxGuiEnv deletes stale WAYLAND_DISPLAY when no wayland socket exists', () => {
    const env = resolveLinuxGuiEnv(
        {
            XDG_RUNTIME_DIR: '/run/user/1000',
            WAYLAND_DISPLAY: 'wayland-0',
            DISPLAY: ':0'
        },
        {
            pathExists: () => false,
            runtimeDirEntries: []
        }
    );

    assert.equal('WAYLAND_DISPLAY' in env, false);
    assert.equal(env.DISPLAY, ':0');
});

test('isDisplayInitError distinguishes display failures from benign dialog stderr warnings', () => {
    assert.equal(isDisplayInitError('Failed to create wl_display (No such file or directory)'), true);
    assert.equal(isDisplayInitError('could not connect to display :0'), true);
    assert.equal(isDisplayInitError('Gtk-WARNING **: cannot open display: :0'), true);
    assert.equal(isDisplayInitError('QApplication: theme icon fallback warning'), false);
    assert.equal(isDisplayInitError(''), false);
});
