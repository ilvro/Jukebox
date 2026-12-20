// @ts-check
// Adaptadores do navegador para `integracao.js` (ST12b): cartões da biblioteca pelo player e cenas por `scenes.js`.
// Só este módulo (e `catalogo-boot.js`) importa player/scenes; carregue-o sob demanda, nunca no boot.

import { addSongToPlayer, definirFonteDaFaixa } from '../player.js';
import { registrarCenaIntegrada } from '../scenes.js';
import { getAllSongStates } from '../song-state.mjs';
import { dadosDePublicacao } from './resolucao-cena.mjs';

/** Atalhos (teclas) dos cartões publicados, por `publicacaoId`: o preset não os guarda. */
export const CHAVE_ATALHOS_PUBLICADOS = 'jukebox-publicacoes-atalhos-v1';

/** @param {any} state @returns {import('./integracao.js').FaixaBiblioteca | null} */
function comoFaixa(state) {
    const p = dadosDePublicacao(state);
    return p ? /** @type {any} */ ({ songId: state.id, publicacao: p }) : null;
}

/**
 * @param {{ doc?: Document, storage?: Pick<Storage, 'getItem' | 'setItem'> | null }} [opcoes]
 * @returns {import('./integracao.js').AdaptadorBiblioteca & { lembrarAtalho: (songId: string) => void }}
 */
export function criarBibliotecaNavegador(opcoes = {}) {
    const doc = opcoes.doc ?? document;
    const storage = opcoes.storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : opcoes.storage;

    /** @returns {Record<string, { key: string, effects: string[] }>} */
    function lerAtalhos() {
        try {
            const bruto = JSON.parse(storage?.getItem(CHAVE_ATALHOS_PUBLICADOS) ?? '{}');
            return bruto && typeof bruto === 'object' && !Array.isArray(bruto) ? bruto : {};
        } catch { return {}; }
    }

    return {
        faixaPorPublicacao(publicacaoId) {
            return comoFaixa(getAllSongStates().find((s) => dadosDePublicacao(s)?.publicacaoId === publicacaoId));
        },
        registrar(manifesto) {
            const sfx = manifesto.destino === 'sfx';
            const item = doc.createElement('div');
            item.className = 'song-item';
            item.draggable = true;
            item.dataset.genres = sfx ? 'sfx' : '';
            item.dataset.tags = '';
            item.dataset.searchTitle = manifesto.nome.toLowerCase();
            item.dataset.publicacaoId = manifesto.publicacaoId;
            const titulo = doc.createElement('input');
            titulo.spellcheck = false;
            titulo.className = 'title-input';
            titulo.value = manifesto.nome;
            titulo.defaultValue = manifesto.nome;
            titulo.addEventListener('dragover', (e) => e.preventDefault());
            titulo.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); });
            const meta = doc.createElement('p');
            meta.textContent = sfx ? 'Studio | sfx' : 'Studio';
            const capa = doc.createElement('img');
            capa.alt = manifesto.nome;
            item.append(titulo, meta, capa);
            // Sem áudio (nasce em `definirFonte`) e sem efeitos ativos: os efeitos do Studio já estão impressos no WAV.
            addSongToPlayer(item, null, null, {
                publicacao: { publicacaoId: manifesto.publicacaoId, versao: manifesto.versao, hash: manifesto.hash, pronta: false, efeitosImpressos: true },
            });
            const songId = item.dataset.songId ?? '';
            const faixa = comoFaixa(getAllSongStates().find((s) => s.id === songId));
            if (!faixa) throw new Error('Faixa publicada não foi registrada no player.');
            const guardado = lerAtalhos()[manifesto.publicacaoId];
            if (guardado?.key) {
                doc.dispatchEvent(new CustomEvent('jukeboxAplicarAtalho', { detail: { songId, key: guardado.key, effects: guardado.effects ?? [] } }));
            }
            return faixa;
        },
        definirFonte: (songId, blob) => definirFonteDaFaixa(songId, blob),
        notificar: () => { doc.dispatchEvent(new Event('songsUpdated')); },
        /** Grava (ou apaga) o atalho de um cartão publicado depois de o usuário mudá-lo. @param {string} songId */
        lembrarAtalho(songId) {
            const state = getAllSongStates().find((s) => s.id === songId);
            const p = dadosDePublicacao(state);
            if (!state || !p || !storage) return;
            const todos = lerAtalhos();
            if (state.hotkey?.key) todos[p.publicacaoId] = { key: state.hotkey.key, effects: [...(state.hotkey.effects ?? [])] };
            else delete todos[p.publicacaoId];
            try { storage.setItem(CHAVE_ATALHOS_PUBLICADOS, JSON.stringify(todos)); } catch { /* sem espaço: o atalho vale só na sessão */ }
        },
    };
}

/** @returns {import('./integracao.js').AdaptadorCenas} */
export function criarCenasNavegador() {
    return { registrar: (cena) => registrarCenaIntegrada(cena) };
}
