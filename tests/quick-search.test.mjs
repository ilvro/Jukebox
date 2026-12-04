import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSearchText, rankQuickSearchItems } from '../quick-search-logic.mjs';

test('normalizeSearchText strips diacritics and normalizes case and whitespace', () => {
    assert.equal(normalizeSearchText('  A Torre da Vigília  '), 'a torre da vigilia');
    assert.equal(normalizeSearchText('Coração & Névoa'), 'coracao & nevoa');
});

test('rankQuickSearchItems prioritizes scenes and playing tracks on empty query', () => {
    const items = [
        { type: 'song', id: 's1', title: 'Calm Forest', playing: false },
        { type: 'scene', id: 'sc1', title: 'Tavern Night', active: false },
        { type: 'song', id: 's2', title: 'Rain Ambience', playing: true },
        { type: 'scene', id: 'sc2', title: 'Boss Battle', active: true }
    ];
    const ranked = rankQuickSearchItems(items, '');
    assert.deepEqual(ranked.map(item => item.id), ['sc2', 's2', 'sc1', 's1']);
});

test('rankQuickSearchItems matches titles, tags, folders, accents, and multi-word queries', () => {
    const items = [
        { type: 'song', id: '1', title: 'Memórias', folder: 'Vigília', tags: ['emotional', 'piano'] },
        { type: 'song', id: '2', title: 'Dark Forest Ambience', folder: 'Ambience', tags: ['creepy', 'night'] },
        { type: 'song', id: '3', title: 'Forest Rain', folder: 'Ambience', tags: ['calm'] },
        { type: 'scene', id: 'sc1', title: 'Floresta Sombria', subtitle: '2 tracks', tags: ['Dark Forest Ambience'] }
    ];

    // Accent-insensitive title match
    assert.deepEqual(rankQuickSearchItems(items, 'memorias').map(i => i.id), ['1']);

    // Multi-word across title + tag
    assert.deepEqual(rankQuickSearchItems(items, 'forest creepy').map(i => i.id), ['2']);

    // Prefix beats substring
    const forestMatches = rankQuickSearchItems(items, 'forest');
    assert.equal(forestMatches[0].id, '3');

    // Matches scene by track name inside tags
    assert.ok(rankQuickSearchItems(items, 'dark forest').some(i => i.id === 'sc1'));
});
