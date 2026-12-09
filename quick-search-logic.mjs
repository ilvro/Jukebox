// @ts-check
/** @param {unknown} value */
export function normalizeSearchText(value) {
    return String(value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

/** @param {string} normalizedField @param {string} query @param {string[]} tokens */
function scoreField(normalizedField, query, tokens) {
    if (!normalizedField) return 0;
    if (normalizedField === query) return 120;
    if (normalizedField.startsWith(query)) return 100;
    if (normalizedField.includes(` ${query}`) || normalizedField.includes(`-${query}`) || normalizedField.includes(`(${query}`)) {
        return 85;
    }
    if (normalizedField.includes(query)) return 65;
    if (tokens.length > 1 && tokens.every(token => normalizedField.includes(token))) {
        return 55;
    }
    return 0;
}

/**
 * @param {any[]} [items]
 * @param {unknown} [rawQuery]
 * @param {{ limit?: number }} [opcoes]
 */
export function rankQuickSearchItems(items = [], rawQuery = '', { limit = 24 } = {}) {
    const query = normalizeSearchText(rawQuery);
    const tokens = query ? query.split(/\s+/).filter(Boolean) : [];

    if (!query) {
        return items
            .map((item, index) => ({
                item,
                index,
                priority: (item.playing || item.active ? 20 : 0) + (item.type === 'scene' ? 10 : 0)
            }))
            .sort((a, b) => (b.priority - a.priority) || (a.index - b.index))
            .slice(0, limit)
            .map(entry => entry.item);
    }

    /** @type {{ item: any, score: number, index: number }[]} */
    const scored = [];
    items.forEach((item, index) => {
        const title = normalizeSearchText(item.title);
        const folder = normalizeSearchText(item.folder);
        const tags = Array.isArray(item.tags) ? item.tags.map(normalizeSearchText).filter(Boolean) : [];
        const subtitle = normalizeSearchText(item.subtitle);
        const combined = [title, folder, subtitle, ...tags].filter(Boolean).join(' ');

        if (!tokens.every(token => combined.includes(token))) {
            return;
        }

        let score = scoreField(title, query, tokens);
        if (score === 0) {
            const metaScore = Math.max(
                scoreField(folder, query, tokens),
                scoreField(subtitle, query, tokens),
                ...tags.map((/** @type {string} */ tag) => scoreField(tag, query, tokens))
            );
            score = metaScore > 0 ? Math.min(50, Math.round(metaScore * 0.5)) : 25;
        }
        if (item.type === 'scene') score += 4;
        if (item.playing || item.active) score += 2;

        scored.push({ item, score, index });
    });

    scored.sort((a, b) => (b.score - a.score) || (a.index - b.index));
    return scored.slice(0, limit).map(entry => entry.item);
}
