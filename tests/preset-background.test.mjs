import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildPresetBackgroundFilename,
    findPresetBackgroundFilename,
    getAllPresetBackgroundFilenames,
    getPresetBackgroundExtension,
    isPresetBackgroundFilename,
    resolveActiveBackground
} from '../preset-background.mjs';

test('isPresetBackgroundFilename matches supported image extensions case-insensitively', () => {
    assert.equal(isPresetBackgroundFilename('preset_background.png'), true);
    assert.equal(isPresetBackgroundFilename('PRESET_BACKGROUND.JPG'), true);
    assert.equal(isPresetBackgroundFilename('preset_background.webp'), true);
    assert.equal(isPresetBackgroundFilename('preset_background.avif'), true);
    assert.equal(isPresetBackgroundFilename('preset_metadata.json'), false);
    assert.equal(isPresetBackgroundFilename('song.jpg'), false);
    assert.equal(isPresetBackgroundFilename('preset_background.mp3'), false);
    assert.equal(isPresetBackgroundFilename(null), false);
});

test('findPresetBackgroundFilename picks matching file in extension priority order', () => {
    assert.equal(
        findPresetBackgroundFilename(['preset_metadata.json', 'track.mp3', 'preset_background.jpg', 'preset_background.png']),
        'preset_background.png'
    );
    assert.equal(
        findPresetBackgroundFilename(['preset_metadata.json', 'preset_background.webp']),
        'preset_background.webp'
    );
    assert.equal(
        findPresetBackgroundFilename(['preset_metadata.json', 'track.jpg']),
        null
    );
});

test('getPresetBackgroundExtension and buildPresetBackgroundFilename normalize mime types and filenames', () => {
    assert.equal(getPresetBackgroundExtension('image/png'), 'png');
    assert.equal(getPresetBackgroundExtension('image/jpeg'), 'jpg');
    assert.equal(getPresetBackgroundExtension('image/webp'), 'webp');
    assert.equal(getPresetBackgroundExtension('A Vigília.PNG'), 'png');
    assert.equal(getPresetBackgroundExtension('wallpaper.jpeg'), 'jpg');
    assert.equal(getPresetBackgroundExtension('unknown.bmp'), 'png');

    assert.equal(buildPresetBackgroundFilename('image/jpeg'), 'preset_background.jpg');
    assert.equal(buildPresetBackgroundFilename('cover.webp'), 'preset_background.webp');
    assert.ok(getAllPresetBackgroundFilenames().includes('preset_background.png'));
});

test('resolveActiveBackground respects preset toggle and fallback chain', () => {
    assert.equal(
        resolveActiveBackground({
            usePresetBackground: true,
            presetBackgroundUrl: './presets/vigilia/preset_background.png',
            globalBackgroundUrl: 'data:image/png;base64,abc'
        }),
        './presets/vigilia/preset_background.png'
    );

    assert.equal(
        resolveActiveBackground({
            usePresetBackground: false,
            presetBackgroundUrl: './presets/vigilia/preset_background.png',
            globalBackgroundUrl: 'data:image/png;base64,abc'
        }),
        'data:image/png;base64,abc'
    );

    assert.equal(
        resolveActiveBackground({
            usePresetBackground: true,
            presetBackgroundUrl: null,
            globalBackgroundUrl: 'data:image/png;base64,abc'
        }),
        'data:image/png;base64,abc'
    );

    assert.equal(
        resolveActiveBackground({
            usePresetBackground: true,
            presetBackgroundUrl: null,
            globalBackgroundUrl: null
        }),
        null
    );
});
