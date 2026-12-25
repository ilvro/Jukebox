// @ts-check
// Contrato de mídia dos itens de `preset_metadata.json`: leitura explícita do formato de áudio, com fallback legado e
// escrita planejada. Item sem `midia` = `<título>.mp3` + `<título>.jpg`, como sempre. Item novo pode trazer
// `midia: { versao: 1, audio: { arquivo, formato, mime, hash, publicacaoId, publicacaoVersao }, imagem: { arquivo } }`;
// `formato`, `mime` e extensão devem concordar e o cabeçalho (RIFF/WAVE ou ID3/quadro MPEG) é conferido na leitura.
// Composição adaptativa: o áudio do item é a reserva estéreo e `midia.adaptativa = { versao: 1, publicacao }` traz o
// manifesto da publicação com o pacote; os canais são arquivos à parte, nomeados pelo hash (`ref`). Quem não conhece a
// extensão toca só a reserva.
// Puro, sem DOM nem rede; nada aqui converte, renomeia nem decodifica áudio.

export const VERSAO_MIDIA_PRESET = 1;

export const FORMATOS_AUDIO_PRESET = Object.freeze({
    mp3: Object.freeze({ extensao: 'mp3', mime: 'audio/mpeg', mimesAceitos: Object.freeze(['audio/mpeg', 'audio/mp3']) }),
    wav: Object.freeze({ extensao: 'wav', mime: 'audio/wav', mimesAceitos: Object.freeze(['audio/wav', 'audio/x-wav', 'audio/wave']) }),
});

export const CODIGOS_PRESET_FORMATO = Object.freeze({
    MIDIA_INVALIDA: 'MIDIA_INVALIDA',
    FORMATO_DESCONHECIDO: 'FORMATO_DESCONHECIDO',
    EXTENSAO_INCOMPATIVEL: 'EXTENSAO_INCOMPATIVEL',
    MIME_INCOMPATIVEL: 'MIME_INCOMPATIVEL',
    NOME_INVALIDO: 'NOME_INVALIDO',
    ARQUIVO_AUSENTE: 'ARQUIVO_AUSENTE',
    CABECALHO_INCOMPATIVEL: 'CABECALHO_INCOMPATIVEL',
    HASH_DIVERGENTE: 'HASH_DIVERGENTE',
});

/**
 * @typedef {Object} MidiaExplicita
 * @property {'wav' | 'mp3'} formato
 * @property {string} mime Canônico (o declarado é só validado).
 * @property {string} arquivoAudio
 * @property {string} arquivoImagem
 * @property {string | null} hash
 * @property {string | null} publicacaoId
 * @property {number | null} publicacaoVersao
 * @property {AdaptativaDoItem | null} adaptativa
 */

/**
 * @typedef {Object} AdaptativaDoItem
 * @property {Record<string, any>} publicacao Manifesto da publicação (com o pacote em `adaptativa`), conferido ao importar.
 * @property {Array<{ arquivo: string, hash: string }>} arquivos Canais, sem repetir.
 */

/** @typedef {{ ok: false, codigo: string, mensagem: string, item: string }} FalhaFormato */

/** @param {any} item */
const rotuloDoItem = (item) => String(item?.currentTitle ?? item?.title ?? '(sem título)');

/** @param {any} item @param {string} codigo @param {string} detalhe @returns {FalhaFormato} */
const falha = (item, codigo, detalhe) => ({ ok: false, codigo, item: rotuloDoItem(item), mensagem: `Item "${rotuloDoItem(item)}": ${detalhe}` });

/** @param {string} nome */
export function extensaoDoNome(nome) {
    const m = /\.([^./\\]+)$/.exec(nome);
    return m ? m[1].toLowerCase() : '';
}

/** @param {string} nome */
export function semExtensao(nome) {
    return nome.replace(/\.[^./\\]+$/, '');
}

/** Nome de arquivo simples: sem pasta, sem `..`, sem controle. @param {unknown} nome */
function nomeSimples(nome) {
    return typeof nome === 'string' && nome.length > 0 && nome.length <= 255 && !/[\\/\u0000-\u001f]/.test(nome) && nome !== '.' && nome !== '..' && !nome.startsWith('.');
}

/**
 * Lê `midia` de um item. Ausente: `explicita: false` (legado). Malformada: falha, sem cair no legado.
 * @param {any} item
 * @returns {{ ok: true, explicita: false } | ({ ok: true, explicita: true } & MidiaExplicita) | FalhaFormato}
 */
export function lerMidiaDoItem(item) {
    const m = item?.midia;
    if (m === undefined || m === null) return { ok: true, explicita: false };
    if (typeof m !== 'object' || Array.isArray(m)) return falha(item, CODIGOS_PRESET_FORMATO.MIDIA_INVALIDA, 'o campo "midia" não é um objeto.');
    if (m.versao !== VERSAO_MIDIA_PRESET) return falha(item, CODIGOS_PRESET_FORMATO.MIDIA_INVALIDA, `versão de "midia" não suportada (${String(m.versao)}).`);
    const a = m.audio;
    if (!a || typeof a !== 'object') return falha(item, CODIGOS_PRESET_FORMATO.MIDIA_INVALIDA, '"midia.audio" ausente.');
    const formato = /** @type {'wav' | 'mp3'} */ (String(a.formato ?? '').toLowerCase());
    const def = /** @type {any} */ (FORMATOS_AUDIO_PRESET)[formato];
    if (!def) return falha(item, CODIGOS_PRESET_FORMATO.FORMATO_DESCONHECIDO, `formato de áudio desconhecido "${String(a.formato)}".`);
    if (!nomeSimples(a.arquivo)) return falha(item, CODIGOS_PRESET_FORMATO.NOME_INVALIDO, 'nome do arquivo de áudio inválido.');
    if (extensaoDoNome(a.arquivo) !== def.extensao) {
        return falha(item, CODIGOS_PRESET_FORMATO.EXTENSAO_INCOMPATIVEL, `o arquivo "${a.arquivo}" não tem a extensão .${def.extensao} do formato ${formato}.`);
    }
    if (a.mime !== undefined && !def.mimesAceitos.includes(String(a.mime).toLowerCase())) {
        return falha(item, CODIGOS_PRESET_FORMATO.MIME_INCOMPATIVEL, `o MIME "${String(a.mime)}" não corresponde ao formato ${formato}.`);
    }
    const imagem = m.imagem?.arquivo;
    if (imagem !== undefined && !nomeSimples(imagem)) return falha(item, CODIGOS_PRESET_FORMATO.NOME_INVALIDO, 'nome do arquivo de imagem inválido.');
    const hash = typeof a.hash === 'string' && /^[0-9a-f]{64}$/i.test(a.hash) ? a.hash.toLowerCase() : null;
    if (a.hash !== undefined && a.hash !== null && hash === null) return falha(item, CODIGOS_PRESET_FORMATO.MIDIA_INVALIDA, 'hash não é um SHA-256 hexadecimal.');
    const adaptativa = lerAdaptativa(m.adaptativa, hash, typeof a.publicacaoId === 'string' ? a.publicacaoId : null);
    if (adaptativa === false) return falha(item, CODIGOS_PRESET_FORMATO.MIDIA_INVALIDA, '"midia.adaptativa" não descreve a composição desta reserva.');
    return {
        ok: true, explicita: true, formato, mime: def.mime,
        arquivoAudio: a.arquivo,
        arquivoImagem: imagem ?? `${semExtensao(a.arquivo)}.jpg`,
        hash,
        publicacaoId: typeof a.publicacaoId === 'string' ? a.publicacaoId : null,
        publicacaoVersao: Number.isSafeInteger(a.publicacaoVersao) ? a.publicacaoVersao : null,
        adaptativa,
    };
}

/**
 * `null` sem extensão; `false` se ela não bate com a reserva (outro hash, outra publicação, nomes inválidos).
 * @param {any} x @param {string | null} hash @param {string | null} publicacaoId
 * @returns {AdaptativaDoItem | null | false}
 */
function lerAdaptativa(x, hash, publicacaoId) {
    if (x === undefined || x === null) return null;
    const pub = x?.publicacao;
    const canais = pub?.adaptativa?.channels;
    if (x.versao !== 1 || !pub || typeof pub !== 'object' || !Array.isArray(canais) || !hash || pub.hash !== hash || pub.publicacaoId !== publicacaoId) return false;
    /** @type {Map<string, string>} */
    const arquivos = new Map();
    for (const c of canais) {
        if (!nomeSimples(c?.ref) || typeof c.hash !== 'string' || !/^[0-9a-f]{64}$/.test(c.hash) || extensaoDoNome(c.ref) !== 'wav') return false;
        if (arquivos.has(c.ref) && arquivos.get(c.ref) !== c.hash) return false;
        arquivos.set(c.ref, c.hash);
    }
    return { publicacao: pub, arquivos: [...arquivos].map(([arquivo, h]) => ({ arquivo, hash: h })) };
}

/**
 * Arquivos do item. Legado: o primeiro título candidato com `.mp3` E `.jpg`. Explícito: os nomes declarados, que devem existir.
 * @param {{ item: any, titulosCandidatos: string[], temArquivo: (nome: string) => boolean }} p
 * @returns {{ ok: true, explicita: boolean, formato: 'wav' | 'mp3', mime: string, fileTitle: string, nomeAudio: string, nomeImagem: string, hash: string | null, publicacaoId: string | null, publicacaoVersao: number | null, adaptativa: AdaptativaDoItem | null, faltamCanais: string[] } | FalhaFormato}
 */
export function resolverArquivosDoItem({ item, titulosCandidatos, temArquivo }) {
    const midia = lerMidiaDoItem(item);
    if (!midia.ok) return midia;
    if (!midia.explicita) {
        const fileTitle = titulosCandidatos.find((c) => temArquivo(`${c}.mp3`) && temArquivo(`${c}.jpg`));
        if (fileTitle === undefined) return falha(item, CODIGOS_PRESET_FORMATO.ARQUIVO_AUSENTE, 'falta o áudio ou a miniatura.');
        return { ok: true, explicita: false, formato: 'mp3', mime: FORMATOS_AUDIO_PRESET.mp3.mime, fileTitle, nomeAudio: `${fileTitle}.mp3`, nomeImagem: `${fileTitle}.jpg`, hash: null, publicacaoId: null, publicacaoVersao: null, adaptativa: null, faltamCanais: [] };
    }
    if (!temArquivo(midia.arquivoAudio)) return falha(item, CODIGOS_PRESET_FORMATO.ARQUIVO_AUSENTE, `falta o áudio "${midia.arquivoAudio}".`);
    if (!temArquivo(midia.arquivoImagem)) return falha(item, CODIGOS_PRESET_FORMATO.ARQUIVO_AUSENTE, `falta a miniatura "${midia.arquivoImagem}".`);
    return {
        ok: true, explicita: true, formato: midia.formato, mime: midia.mime, fileTitle: semExtensao(midia.arquivoAudio),
        nomeAudio: midia.arquivoAudio, nomeImagem: midia.arquivoImagem, hash: midia.hash,
        publicacaoId: midia.publicacaoId, publicacaoVersao: midia.publicacaoVersao,
        // Sem um canal o pacote não entra, mas a reserva (o próprio item) continua tocando.
        adaptativa: midia.adaptativa, faltamCanais: (midia.adaptativa?.arquivos ?? []).filter((a) => !temArquivo(a.arquivo)).map((a) => a.arquivo),
    };
}

/**
 * Formato pelos primeiros bytes: WAV (`RIFF....WAVE`) ou MP3 (`ID3` ou sincronismo MPEG, 11 bits em 1).
 * @param {Uint8Array} bytes
 * @returns {'wav' | 'mp3' | null}
 */
export function detectarFormatoPorBytes(bytes) {
    if (!(bytes instanceof Uint8Array)) return null;
    const txt = (/** @type {number} */ o, /** @type {string} */ s) => bytes.length >= o + s.length && [...s].every((c, i) => bytes[o + i] === c.charCodeAt(0));
    if (txt(0, 'RIFF') && txt(8, 'WAVE')) return 'wav';
    if (txt(0, 'ID3')) return 'mp3';
    if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'mp3';
    return null;
}

/**
 * Confere o cabeçalho de um item explícito contra o formato declarado.
 * @param {{ item: any, nomeArquivo: string, formato: 'wav' | 'mp3', bytes: Uint8Array }} p
 * @returns {{ ok: true } | FalhaFormato}
 */
export function conferirCabecalhoDoItem({ item, nomeArquivo, formato, bytes }) {
    const real = detectarFormatoPorBytes(bytes);
    if (real === formato) return { ok: true };
    const detalhe = real
        ? `o arquivo "${nomeArquivo}" declara ${formato}, mas o conteúdo é ${real}. Ele não foi convertido nem renomeado.`
        : `o arquivo "${nomeArquivo}" declara ${formato}, mas o cabeçalho não é de ${formato === 'wav' ? 'RIFF/WAVE' : 'MP3 (ID3 ou quadro MPEG)'}.`;
    return falha(item, CODIGOS_PRESET_FORMATO.CABECALHO_INCOMPATIVEL, detalhe);
}

/**
 * Confere o SHA-256 calculado pelo chamador contra o declarado, se houver.
 * @param {{ item: any, nomeArquivo: string, hashDeclarado: string | null, hashCalculado: string }} p
 * @returns {{ ok: true } | FalhaFormato}
 */
export function conferirHashDoItem({ item, nomeArquivo, hashDeclarado, hashCalculado }) {
    if (!hashDeclarado || hashDeclarado === hashCalculado.toLowerCase()) return { ok: true };
    return falha(item, CODIGOS_PRESET_FORMATO.HASH_DIVERGENTE, `o hash de "${nomeArquivo}" não confere com o declarado no preset.`);
}

/**
 * Nomes de arquivo do item para URL estática (presets em `sample/`).
 * @param {any} item
 * @returns {{ ok: true, audio: string, imagem: string, formato: 'wav' | 'mp3', explicita: boolean, canais: string[] } | FalhaFormato}
 */
export function nomesEstaticosDoItem(item) {
    const midia = lerMidiaDoItem(item);
    if (!midia.ok) return midia;
    const titulo = String(item?.currentTitle ?? '');
    if (!midia.explicita) return { ok: true, audio: `${titulo}.mp3`, imagem: `${titulo}.jpg`, formato: 'mp3', explicita: false, canais: [] };
    return { ok: true, audio: midia.arquivoAudio, imagem: midia.arquivoImagem, formato: midia.formato, explicita: true, canais: (midia.adaptativa?.arquivos ?? []).map((a) => a.arquivo) };
}

// --- Escrita ---
// Planejar (puro) e depois executar com E/S injetada. Item MP3 comum continua sem `midia` (reescrever um preset antigo
// gera o mesmo manifesto); `midia` só vai para áudio não MP3, publicações do Studio e itens já explícitos. Áudio editado
// no Jukebox perde `hash`/`publicacaoId`. Ordem: arquivos novos, manifesto, remoção dos antigos não referenciados.

/** Acima disto o hash declarado não é conferido na carga (custo de memória e tempo). */
export const LIMITE_BYTES_VERIFICAR_HASH = 64 * 1024 * 1024;

/** @param {'wav' | 'mp3'} formato */
export const extensaoDoFormato = (formato) => FORMATOS_AUDIO_PRESET[formato].extensao;

/**
 * Formato de um Blob/File lendo só o começo.
 * @param {Blob} blob
 * @returns {Promise<'wav' | 'mp3' | null>}
 */
export async function detectarFormatoDoBlob(blob) {
    return detectarFormatoPorBytes(new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
}

/**
 * Objeto `midia` a gravar, ou `undefined` para MP3 legado.
 * @param {{ formato: 'wav' | 'mp3', nomeAudio: string, nomeImagem: string, explicitoPersistido?: boolean, publicacao?: { publicacaoId: string, versao?: number | null, hash?: string | null } | null, adaptativa?: AdaptativaDoItem | null }} p
 */
export function midiaParaGravar({ formato, nomeAudio, nomeImagem, explicitoPersistido = false, publicacao = null, adaptativa = null }) {
    if (formato === 'mp3' && !publicacao && !explicitoPersistido) return undefined;
    const audio = /** @type {Record<string, unknown>} */ ({ arquivo: nomeAudio, formato, mime: FORMATOS_AUDIO_PRESET[formato].mime });
    if (publicacao?.hash) audio.hash = publicacao.hash;
    if (publicacao?.publicacaoId) audio.publicacaoId = publicacao.publicacaoId;
    if (publicacao && Number.isSafeInteger(publicacao.versao)) audio.publicacaoVersao = publicacao.versao;
    return { versao: VERSAO_MIDIA_PRESET, audio, imagem: { arquivo: nomeImagem }, ...(adaptativa ? { adaptativa: { versao: 1, publicacao: adaptativa.publicacao } } : {}) };
}

/**
 * @typedef {Object} ItemEscrita
 * @property {string} chave
 * @property {string} tituloAtual Já em `encodeURIComponent` (vira `currentTitle`).
 * @property {string | null} tituloPersistido `null` = música nova.
 * @property {string | null} fileTitlePersistido
 * @property {{ arquivo: string, formato: 'wav' | 'mp3' } | null} [audioPersistido] Item com `midia` explícita.
 * @property {string | null} [imagemPersistida] Se não for `<fileTitle>.jpg`.
 * @property {boolean} audioEditado
 * @property {'wav' | 'mp3' | null} [formatoNovo] Formato dos bytes a gravar.
 * @property {{ publicacaoId: string, versao?: number | null, hash?: string | null } | null} [publicacao]
 * @property {AdaptativaDoItem | null} [adaptativa] Pacote da composição cuja reserva é este item.
 * @property {Record<string, unknown>} campos Demais campos do manifesto.
 */

/**
 * Nomes cuja existência o plano consulta (para buscá-los no disco antes de planejar).
 * @param {ItemEscrita[]} itens
 * @returns {string[]}
 */
export function nomesParaVerificar(itens) {
    const nomes = new Set();
    for (const i of itens) {
        const fp = i.fileTitlePersistido ?? i.tituloPersistido;
        const formato = (!i.tituloPersistido || i.audioEditado) ? (i.formatoNovo ?? 'mp3') : (i.audioPersistido?.formato ?? 'mp3');
        const audioP = i.audioPersistido?.arquivo ?? (fp ? `${fp}.mp3` : null);
        const imagemP = i.imagemPersistida ?? (fp ? `${fp}.jpg` : null);
        if (audioP) nomes.add(audioP);
        if (imagemP) nomes.add(imagemP);
        nomes.add(`${i.tituloAtual}.${extensaoDoFormato(formato)}`);
        nomes.add(`${i.tituloAtual}.jpg`);
        if (!i.audioEditado) for (const a of i.adaptativa?.arquivos ?? []) nomes.add(a.arquivo);
    }
    return [...nomes];
}

/**
 * Tira da remoção os arquivos que ainda são usados por algum item do manifesto final.
 * @param {string[]} removerDepois
 * @param {any[]} entradasManifesto
 */
export function removerReferenciados(removerDepois, entradasManifesto) {
    const usados = new Set();
    for (const e of entradasManifesto) {
        const n = nomesEstaticosDoItem(e);
        if (n.ok) { usados.add(n.audio); usados.add(n.imagem); for (const a of n.canais) usados.add(a); }
    }
    return removerDepois.filter((n) => !usados.has(n));
}

/**
 * Decide nome e gravação de um arquivo (áudio ou imagem) do item.
 * @param {{ modo: 'pasta' | 'zip', existe: (nome: string) => boolean, alvo: string, persistido: string | null, explicito: boolean, forcar: boolean }} p
 */
function decidirArquivo({ modo, existe, alvo, persistido, explicito, forcar }) {
    const antigoExiste = Boolean(persistido && existe(persistido));
    if (forcar) return { nome: alvo, gravar: true };
    if (explicito && antigoExiste) return { nome: /** @type {string} */ (persistido), gravar: false };
    if (modo === 'pasta') return { nome: alvo, gravar: !existe(alvo) };
    const tem = existe(alvo) || antigoExiste;
    return { nome: tem && antigoExiste ? /** @type {string} */ (persistido) : alvo, gravar: !tem };
}

/**
 * Plano de escrita de um preset. `'pasta'` verifica o disco; `'zip'` (fallback) só tem o que a tela tem. Não toca em nada.
 * @param {{
 *   modo: 'pasta' | 'zip', itens: ItemEscrita[], existe: (nome: string) => boolean,
 *   apagados?: Array<{ fileTitle: string, audio?: string | null, imagem?: string | null }>,
 *   externos?: any[],
 * }} p
 * @returns {{ ok: true, itens: Array<{
 *     chave: string, tituloAtual: string, fileTitleFinal: string,
 *     audio: { nome: string, formato: 'wav' | 'mp3', mime: string, gravar: boolean, copiarDe: string | null },
 *     imagem: { nome: string, gravar: boolean, copiarDe: string | null },
 *     canais: Array<{ nome: string, hash: string, gravar: boolean }>,
 *     entrada: Record<string, unknown>,
 *   }>, gravar: Array<{ chave: string, tipo: 'audio' | 'imagem' | 'canal', nome: string }>, removerDepois: string[], referenciados: string[] } | FalhaFormato}
 */
export function planejarEscritaPreset({ modo, itens, existe, apagados = [], externos = [] }) {
    const alvos = new Map();
    /** @type {any[]} */
    const planos = [];
    /** @type {Array<{ chave: string, tipo: 'audio' | 'imagem' | 'canal', nome: string }>} */
    const gravar = [];
    const antigos = new Set();
    /** Canal (nome pelo hash) -> hash: o mesmo arquivo serve a vários itens e é gravado uma vez só. @type {Map<string, string>} */
    const canaisPlanejados = new Map();
    for (const i of itens) {
        const fp = i.fileTitlePersistido ?? i.tituloPersistido;
        const novo = !i.tituloPersistido;
        const explicito = Boolean(i.audioPersistido);
        const audioP = i.audioPersistido?.arquivo ?? (fp ? `${fp}.mp3` : null);
        const formatoP = i.audioPersistido?.formato ?? 'mp3';
        const imagemP = i.imagemPersistida ?? (fp ? `${fp}.jpg` : null);
        const tituloMudou = modo === 'pasta' ? Boolean(fp && fp !== i.tituloAtual) : Boolean(i.tituloPersistido && i.tituloPersistido !== i.tituloAtual);
        const regravaAudio = novo || i.audioEditado;
        const formato = regravaAudio ? (i.formatoNovo ?? 'mp3') : formatoP;
        const alvoAudio = `${i.tituloAtual}.${extensaoDoFormato(formato)}`;
        const alvoImagem = `${i.tituloAtual}.jpg`;

        const { nome: audioNome, gravar: gravaAudio } = decidirArquivo({ modo, existe, alvo: alvoAudio, persistido: audioP, explicito, forcar: regravaAudio || tituloMudou });
        const { nome: imagemNome, gravar: gravaImagem } = decidirArquivo({ modo, existe, alvo: alvoImagem, persistido: imagemP, explicito, forcar: novo || tituloMudou });
        for (const nome of [audioNome, imagemNome]) {
            const dono = alvos.get(nome);
            if (dono !== undefined && dono !== i.chave) return falha({ currentTitle: i.tituloAtual }, CODIGOS_PRESET_FORMATO.NOME_INVALIDO, `dois itens apontariam para o arquivo "${nome}".`);
            alvos.set(nome, i.chave);
        }
        const copiarAudio = gravaAudio && !novo && audioP && formatoP === formato ? audioP : null;
        const copiarImagem = gravaImagem && !novo && imagemP ? imagemP : null;
        if (gravaAudio) gravar.push({ chave: i.chave, tipo: 'audio', nome: audioNome });
        if (gravaImagem) gravar.push({ chave: i.chave, tipo: 'imagem', nome: imagemNome });
        if (audioP && audioP !== audioNome) antigos.add(audioP);
        if (imagemP && imagemP !== imagemNome) antigos.add(imagemP);
        const publicacao = i.audioEditado ? null : (i.publicacao ?? null);
        const adaptativa = publicacao && i.adaptativa ? i.adaptativa : null;
        /** @type {Array<{ nome: string, hash: string, gravar: boolean }>} */
        const canais = [];
        for (const a of adaptativa?.arquivos ?? []) {
            const dono = alvos.get(a.arquivo);
            if ((dono !== undefined && !canaisPlanejados.has(a.arquivo)) || (canaisPlanejados.has(a.arquivo) && canaisPlanejados.get(a.arquivo) !== a.hash)) {
                return falha({ currentTitle: i.tituloAtual }, CODIGOS_PRESET_FORMATO.NOME_INVALIDO, `dois itens apontariam para o arquivo "${a.arquivo}".`);
            }
            const primeiro = !canaisPlanejados.has(a.arquivo);
            canaisPlanejados.set(a.arquivo, a.hash);
            alvos.set(a.arquivo, i.chave);
            const grava = primeiro && !existe(a.arquivo);
            if (grava) gravar.push({ chave: i.chave, tipo: 'canal', nome: a.arquivo });
            canais.push({ nome: a.arquivo, hash: a.hash, gravar: grava });
        }
        const midia = midiaParaGravar({ formato, nomeAudio: audioNome, nomeImagem: imagemNome, explicitoPersistido: explicito && !i.audioEditado, publicacao, adaptativa });
        planos.push({
            chave: i.chave, tituloAtual: i.tituloAtual, fileTitleFinal: semExtensao(audioNome),
            audio: { nome: audioNome, formato, mime: FORMATOS_AUDIO_PRESET[formato].mime, gravar: gravaAudio, copiarDe: copiarAudio },
            imagem: { nome: imagemNome, gravar: gravaImagem, copiarDe: copiarImagem },
            canais,
            entrada: { currentTitle: i.tituloAtual, ...i.campos, ...(midia ? { midia } : {}) },
        });
    }
    const referenciados = new Set(alvos.keys());
    for (const e of externos) {
        const n = nomesEstaticosDoItem(e);
        if (n.ok) { referenciados.add(n.audio); referenciados.add(n.imagem); for (const c of n.canais) referenciados.add(c); }
    }
    for (const a of apagados) {
        antigos.add(a.audio ?? `${a.fileTitle}.mp3`);
        antigos.add(a.imagem ?? `${a.fileTitle}.jpg`);
    }
    return { ok: true, itens: planos, gravar, removerDepois: [...antigos].filter((n) => !referenciados.has(n)), referenciados: [...referenciados] };
}

/**
 * Executa o plano: um erro de arquivo interrompe tudo antes do manifesto; falha ao remover não desfaz nada.
 * @param {{
 *   plano: Extract<ReturnType<typeof planejarEscritaPreset>, { ok: true }>,
 *   entradasManifesto?: Record<string, unknown>[],
 *   io: {
 *     gravarAudio: (item: any) => Promise<void>, gravarImagem: (item: any) => Promise<void>,
 *     gravarCanal?: (item: any, canal: { nome: string, hash: string }) => Promise<void>,
 *     gravarManifesto: (entradas: Record<string, unknown>[], arquivosGravados: string[]) => Promise<void>,
 *     remover?: (nome: string) => Promise<void>,
 *   },
 * }} p
 * @returns {Promise<{ ok: true, gravados: string[], removidos: string[], falhasAoRemover: string[] } | { ok: false, etapa: 'arquivo' | 'manifesto', item?: string, mensagem: string, gravados: string[] }>}
 */
export async function executarPlanoDePreset({ plano, entradasManifesto, io }) {
    /** @type {string[]} */
    const gravados = [];
    for (const item of plano.itens) {
        for (const [tipo, parte] of /** @type {const} */ ([['áudio', item.audio], ['imagem', item.imagem]])) {
            if (!parte.gravar) continue;
            try {
                await (tipo === 'áudio' ? io.gravarAudio(item) : io.gravarImagem(item));
                gravados.push(parte.nome);
            } catch (erro) {
                return { ok: false, etapa: 'arquivo', item: item.tituloAtual, gravados, mensagem: `Não foi possível salvar o arquivo de ${tipo} de "${item.tituloAtual}": ${/** @type {any} */ (erro)?.message ?? erro}` };
            }
        }
        for (const canal of item.canais ?? []) {
            if (!canal.gravar) continue;
            try {
                if (!io.gravarCanal) throw new Error('o preset não sabe gravar canais adaptativos aqui.');
                await io.gravarCanal(item, canal);
                gravados.push(canal.nome);
            } catch (erro) {
                return { ok: false, etapa: 'arquivo', item: item.tituloAtual, gravados, mensagem: `Não foi possível salvar o canal "${canal.nome}" da composição "${item.tituloAtual}": ${/** @type {any} */ (erro)?.message ?? erro}` };
            }
        }
    }
    try {
        await io.gravarManifesto(entradasManifesto ?? plano.itens.map((i) => i.entrada), gravados);
    } catch (erro) {
        return { ok: false, etapa: 'manifesto', gravados, mensagem: `Não foi possível salvar os metadados do preset: ${/** @type {any} */ (erro)?.message ?? erro}` };
    }
    /** @type {string[]} */
    const removidos = [];
    /** @type {string[]} */
    const falhasAoRemover = [];
    for (const nome of plano.removerDepois) {
        if (!io.remover) break;
        try { await io.remover(nome); removidos.push(nome); } catch { falhasAoRemover.push(nome); }
    }
    return { ok: true, gravados, removidos, falhasAoRemover };
}

// --- Recepção (receberMusicaNoPlayer) ---

/**
 * Negocia o formato de uma música recebida de fora. Sem declaração (`dados.formato`/`mime`/`arquivo` ou `item.midia`)
 * é MP3; WAV sem declaração é recusado; declaração é validada contra os bytes.
 * @param {{ dados: any, bytes: Uint8Array }} p
 * @returns {{ ok: true, formato: 'wav' | 'mp3', mime: string, nomeAudio: string, declarada: boolean } | { ok: false, motivo: string }}
 */
export function negociarMusicaRecebida({ dados, bytes }) {
    const item = dados?.item ?? {};
    const titulo = String(item.currentTitle ?? '');
    const real = detectarFormatoPorBytes(bytes);
    const oferta = ' Importe o arquivo localmente (carregar o preset e adicionar a música pelo Jukebox) ou envie MP3.';
    const midia = lerMidiaDoItem(item);
    if (!midia.ok) return { ok: false, motivo: midia.mensagem };
    const arquivoDeclarado = typeof dados?.arquivo === 'string' ? dados.arquivo : (midia.explicita ? midia.arquivoAudio : null);
    const formatoDeclarado = dados?.formato !== undefined ? String(dados.formato).toLowerCase() : (midia.explicita ? midia.formato : null);
    const mimeDeclarado = dados?.mime !== undefined ? String(dados.mime).toLowerCase() : null;
    const declarada = arquivoDeclarado !== null || formatoDeclarado !== null || mimeDeclarado !== null;
    if (!declarada) {
        if (real === 'wav') return { ok: false, motivo: `"${titulo}" é um WAV, mas o chamador não declarou o formato (a recepção legada só aceita MP3).${oferta}` };
        return { ok: true, formato: 'mp3', mime: FORMATOS_AUDIO_PRESET.mp3.mime, nomeAudio: `${titulo}.mp3`, declarada: false };
    }
    const formatos = [formatoDeclarado, arquivoDeclarado ? formatoDoNome(arquivoDeclarado) : null,
        mimeDeclarado ? formatoDoMime(mimeDeclarado) : null].filter((f) => f !== null);
    const formato = /** @type {'wav' | 'mp3' | undefined} */ (formatos[0]);
    if (!formato || !(formato in FORMATOS_AUDIO_PRESET)) return { ok: false, motivo: `Formato de áudio não suportado para "${titulo}".${oferta}` };
    if (formatos.some((f) => f !== formato)) return { ok: false, motivo: `Formato, MIME e extensão declarados para "${titulo}" não concordam entre si.${oferta}` };
    if (arquivoDeclarado && !nomeSimples(arquivoDeclarado)) return { ok: false, motivo: `Nome de arquivo inválido para "${titulo}".` };
    if (real !== formato) {
        return { ok: false, motivo: `"${titulo}" foi declarado como ${formato}, mas o conteúdo ${real ? `é ${real}` : 'não é um áudio reconhecido'}. Nada foi convertido.${oferta}` };
    }
    return { ok: true, formato, mime: FORMATOS_AUDIO_PRESET[formato].mime, nomeAudio: arquivoDeclarado ?? `${titulo}.${extensaoDoFormato(formato)}`, declarada: true };
}

/** @param {string} nome @returns {'wav' | 'mp3' | null} */
export function formatoDoNome(nome) {
    const e = extensaoDoNome(nome);
    return e === 'wav' ? 'wav' : e === 'mp3' ? 'mp3' : null;
}

/** @param {string} mime @returns {'wav' | 'mp3' | null} */
export function formatoDoMime(mime) {
    const m = mime.toLowerCase();
    for (const [nome, def] of Object.entries(FORMATOS_AUDIO_PRESET)) if (def.mimesAceitos.includes(m)) return /** @type {'wav' | 'mp3'} */ (nome);
    return null;
}
