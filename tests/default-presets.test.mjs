import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    DEFAULT_PRESETS,
    buildPresetPublicAudioUrl,
    getDefaultPresetById,
    getPresetBackgroundUrl,
    getPresetCoverUrl,
    getPresetFolderPath,
    getPresetMetadataUrl
} from '../default-presets.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('DEFAULT_PRESETS exposes unique entries including sample and vigilia', () => {
    const ids = DEFAULT_PRESETS.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.includes('sample'));
    assert.ok(ids.includes('vigilia'));

    assert.equal(getDefaultPresetById('sample')?.name, 'Preset de exemplo');
    assert.equal(getDefaultPresetById('vigilia')?.name, 'A Vigília (OST)');
    assert.equal(getDefaultPresetById('missing'), null);
});

test('preset URL helpers preserve percent-encoded asset filenames across folders', () => {
    const sample = getDefaultPresetById('sample');
    const vigilia = getDefaultPresetById('vigilia');

    assert.equal(getPresetFolderPath(sample), './sample/');
    assert.equal(getPresetMetadataUrl(sample), './sample/preset_metadata.json');
    assert.equal(
        buildPresetPublicAudioUrl(sample, 'Den%20of%20Iniquity%3F!'),
        'sample/Den%2520of%2520Iniquity%253F!.mp3'
    );

    assert.equal(getPresetFolderPath(vigilia), './presets/vigilia/');
    assert.equal(getPresetMetadataUrl(vigilia), './presets/vigilia/preset_metadata.json');
    assert.equal(getPresetBackgroundUrl(sample), null);
    assert.equal(getPresetBackgroundUrl(vigilia), './presets/vigilia/preset_background.png');
    assert.equal(
        getPresetCoverUrl(vigilia),
        './presets/vigilia/A%2520Torre%2520da%2520Vig%25C3%25ADlia.jpg'
    );
    assert.equal(
        buildPresetPublicAudioUrl(vigilia, 'A%20Torre%20da%20Vig%C3%ADlia'),
        'presets/vigilia/A%2520Torre%2520da%2520Vig%25C3%25ADlia.mp3'
    );
});

test('every built-in default preset has valid metadata and all audio/thumbnail assets on disk', () => {
    for (const preset of DEFAULT_PRESETS) {
        const folderDir = path.join(ROOT_DIR, preset.folder);
        const metadataPath = path.join(folderDir, 'preset_metadata.json');
        assert.ok(fs.existsSync(metadataPath), `Missing metadata for ${preset.id}`);

        const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
        assert.ok(Array.isArray(metadata) && metadata.length > 0, `Empty metadata for ${preset.id}`);
        assert.equal(metadata.length, preset.trackCount, `trackCount mismatch for ${preset.id}`);

        if (preset.coverTitle) {
            const coverFile = path.join(folderDir, `${preset.coverTitle}.jpg`);
            assert.ok(fs.existsSync(coverFile), `Missing cover ${coverFile} for ${preset.id}`);
        }

        if (preset.backgroundFile) {
            const bgFile = path.join(folderDir, preset.backgroundFile);
            assert.ok(fs.existsSync(bgFile), `Missing background ${bgFile} for ${preset.id}`);
        }

        for (const entry of metadata) {
            const audioPath = path.join(folderDir, `${entry.currentTitle}.mp3`);
            const thumbPath = path.join(folderDir, `${entry.currentTitle}.jpg`);
            assert.ok(fs.existsSync(audioPath), `Missing audio ${audioPath}`);
            assert.ok(fs.existsSync(thumbPath), `Missing thumbnail ${thumbPath}`);
        }
    }
});
