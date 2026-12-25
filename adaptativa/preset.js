// @ts-check
// Composições adaptativas nos presets (`upload-song.js`): ao salvar, anexa o pacote ao item da reserva e entrega os WAV
// dos canais; ao abrir, grava canais e versão no banco do Studio deste navegador e refaz a cena. Carregado sob demanda,
// só quando o preset tem publicações do Studio.

import { obterCatalogoPublicado } from '../studio/catalogo-boot.js';

/**
 * Preenche `adaptativa` dos itens de publicações adaptativas. O pacote vem do banco ou, se ele não tiver a versão, do
 * que veio no próprio preset ao abrir (`pacoteDoPreset`).
 * @param {Array<{ publicacao?: { publicacaoId: string, versao?: number | null } | null, adaptativa?: any }>} itens
 * @param {(item: any) => Record<string, any> | null} pacoteDoPreset
 */
export async function anexarPacotes(itens, pacoteDoPreset) {
    const comPublicacao = itens.filter((i) => i.publicacao?.publicacaoId);
    if (comPublicacao.length === 0) return;
    const { servico } = await obterCatalogoPublicado();
    const versoes = await servico.listarVersoes();
    for (const item of comPublicacao) {
        const p = /** @type {{ publicacaoId: string, versao?: number | null }} */ (item.publicacao);
        const manifesto = versoes.find((/** @type {any} */ m) => m.publicacaoId === p.publicacaoId && m.versao === p.versao) ?? pacoteDoPreset(item);
        if (!manifesto?.adaptativa) continue;
        /** @type {Map<string, string>} */
        const arquivos = new Map(manifesto.adaptativa.channels.map((/** @type {any} */ c) => [c.ref, c.hash]));
        item.adaptativa = { publicacao: manifesto, arquivos: [...arquivos].map(([arquivo, hash]) => ({ arquivo, hash })) };
    }
}

/** O WAV de um canal, para gravar no preset. @param {string} hash */
export async function blobDoCanal(hash) {
    const { servico } = await obterCatalogoPublicado();
    const blob = await servico.obterArquivoAdaptativo(hash);
    if (!blob) throw new Error('o áudio do canal não está neste navegador.');
    return blob;
}

/**
 * Traz para este navegador as composições do preset aberto. Cada uma é independente: falha numa deixa só a reserva dela
 * tocando como faixa comum.
 * @param {Array<{ titulo: string, adaptativa: import('../studio/preset-formato.mjs').AdaptativaDoItem, audio: Blob, abrir: (nome: string) => Promise<Blob | null> }>} itens
 * @returns {Promise<{ importadas: number, falhas: Array<{ titulo: string, motivo: string }> }>}
 */
export async function importarPacotesDoPreset(itens) {
    /** @type {Array<{ titulo: string, motivo: string }>} */
    const falhas = [];
    let importadas = 0;
    if (itens.length === 0) return { importadas, falhas };
    const { servico, integracao } = await obterCatalogoPublicado();
    for (const item of itens) {
        const motivo = await importarUm(servico, integracao, item);
        if (motivo) falhas.push({ titulo: item.titulo, motivo });
        else importadas += 1;
    }
    return { importadas, falhas };
}

/**
 * @param {any} servico @param {any} integracao
 * @param {Parameters<typeof importarPacotesDoPreset>[0][number]} item
 * @returns {Promise<string | null>} Motivo da falha.
 */
async function importarUm(servico, integracao, item) {
    try {
        for (const a of item.adaptativa.arquivos) {
            const blob = await item.abrir(a.arquivo);
            if (!blob) return `falta o canal "${a.arquivo}".`;
            const r = await servico.gravarArquivoAdaptativo({ hash: a.hash, bytes: new Uint8Array(await blob.arrayBuffer()) });
            if (!r.ok) return `canal "${a.arquivo}": ${r.mensagem}`;
        }
        const pub = item.adaptativa.publicacao;
        const v = await servico.importarVersao({ manifesto: pub, bytes: new Uint8Array(await item.audio.arrayBuffer()) });
        if (!v.ok) return v.mensagem;
        const reg = await servico.registrarIntegracao({ publicacaoId: pub.publicacaoId, versao: pub.versao, destino: 'cena' });
        if (!reg.ok) return reg.mensagem;
        const r = await integracao.integrar(reg.integracao.integracaoId);
        if (!r.ok) return r.mensagem;
        return r.integrada ? null : (r.pendencia ?? 'a cena ficou pendente.');
    } catch (e) {
        return e instanceof Error ? e.message : String(e);
    }
}
