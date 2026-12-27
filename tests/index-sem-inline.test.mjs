import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('index.html só carrega scripts de arquivo da própria origem (pronto para CSP)', () => {
    const tags = [...html.matchAll(/<script\b([^>]*)>/gi)].map(m => m[1]);
    assert.ok(tags.length > 0);
    for (const attrs of tags) {
        assert.match(attrs, /\bsrc="/, `script sem src: <script${attrs}>`);
        assert.doesNotMatch(attrs, /\bsrc="(?:https?:)?\/\//, `script externo: <script${attrs}>`);
    }
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'handler inline');
    assert.doesNotMatch(html, /\bsrc="https?:/i);
});

test('scripts movidos do HTML são clássicos e síncronos, e o lamejs vem de vendor/', () => {
    for (const arq of ['aparencia-inicial.js', 'protecao-recarga.js', 'vendor/lamejs/lame.min.js']) {
        assert.match(html, new RegExp(`<script src="${arq.replace(/[./]/g, '\\$&')}"></script>`), arq);
        assert.ok(existsSync(new URL(`../${arq}`, import.meta.url)), arq);
    }
    assert.ok(existsSync(new URL('../vendor/lamejs/LICENSE', import.meta.url)));
});
