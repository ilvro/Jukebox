// @ts-check
// Contrato de mídia dos itens de `preset_metadata.json` (ST13a): leitura explícita de formato de áudio com fallback legado.
//
// Item antigo (sem `midia`): o áudio é `<título>.mp3` e a miniatura `<título>.jpg`, exatamente como sempre foi. Nada é
// exigido de presets antigos. Item novo pode trazer:
//
//   "midia": { "versao": 1,
//              "audio":  { "arquivo": "Taverna.wav", "formato": "wav", "mime": "audio/wav",
//                          "hash": "<sha-256 hex>", "publicacaoId": "...", "publicacaoVersao": 2 },
//              "imagem": { "arquivo": "Taverna.jpg" } }
//
// `formato` e `mime` devem concordar entre si e com a extensão de `arquivo`; o cabeçalho do arquivo (RIFF/WAVE ou
// ID3/quadro MPEG) é conferido na leitura. Nada aqui converte, renomeia nem decodifica áudio; é puro, sem DOM nem rede.
// A ESCRITA do metadado novo é da ST13b: aqui só se lê.

export const VERSAO_MIDIA_PRESET = 1;

/** Formatos de áudio de preset reconhecidos. */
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
 * @property {string} mime Mime canônico do formato (o declarado é validado, mas o canônico é o usado).
 * @property {string} arquivoAudio
 * @property {string} arquivoImagem
 * @property {string | null} hash
 * @property {string | null} publicacaoId
 * @property {number | null} publicacaoVersao
 */

/** @typedef {{ ok: false, codigo: string, mensagem: string, item: string }} FalhaFormato */

/** @param {any} item */
const rotuloDoItem = (item) => String(item?.currentTitle ?? item?.title ?? '(sem título)');

/** @param {any} item @param {string} codigo @param {string} detalhe @returns {FalhaFormato} */
const falha = (item, codigo, detalhe) => ({ ok: false, codigo, item: rotuloDoItem(item), mensagem: `Item "${rotuloDoItem(item)}": ${detalhe}` });

/** Extensão em minúsculas sem ponto ('' se não houver). @param {string} nome */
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
 * Lê o metadado `midia` de um item. Sem `midia`: `{ ok: true, explicita: false }` (resolução legada). Com `midia`
 * malformada ou incoerente: falha com o item indicado, sem cair no legado (não adivinhar arquivo).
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
    return {
        ok: true, explicita: true, formato, mime: def.mime,
        arquivoAudio: a.arquivo,
        arquivoImagem: imagem ?? `${semExtensao(a.arquivo)}.jpg`,
        hash,
        publicacaoId: typeof a.publicacaoId === 'string' ? a.publicacaoId : null,
        publicacaoVersao: Number.isSafeInteger(a.publicacaoVersao) ? a.publicacaoVersao : null,
    };
}

/**
 * Descobre quais arquivos do preset pertencem ao item. Legado: o primeiro candidato de título que tenha `.mp3` E `.jpg`
 * (mesma regra de sempre). Explícito: os nomes declarados, que precisam existir.
 * @param {{ item: any, titulosCandidatos: string[], temArquivo: (nome: string) => boolean }} p
 * @returns {{ ok: true, explicita: boolean, formato: 'wav' | 'mp3', mime: string, fileTitle: string, nomeAudio: string, nomeImagem: string, hash: string | null, publicacaoId: string | null, publicacaoVersao: number | null } | FalhaFormato}
 */
export function resolverArquivosDoItem({ item, titulosCandidatos, temArquivo }) {
    const midia = lerMidiaDoItem(item);
    if (!midia.ok) return midia;
    if (!midia.explicita) {
        const fileTitle = titulosCandidatos.find((c) => temArquivo(`${c}.mp3`) && temArquivo(`${c}.jpg`));
        if (fileTitle === undefined) return falha(item, CODIGOS_PRESET_FORMATO.ARQUIVO_AUSENTE, 'falta o áudio ou a miniatura.');
        return { ok: true, explicita: false, formato: 'mp3', mime: FORMATOS_AUDIO_PRESET.mp3.mime, fileTitle, nomeAudio: `${fileTitle}.mp3`, nomeImagem: `${fileTitle}.jpg`, hash: null, publicacaoId: null, publicacaoVersao: null };
    }
    if (!temArquivo(midia.arquivoAudio)) return falha(item, CODIGOS_PRESET_FORMATO.ARQUIVO_AUSENTE, `falta o áudio "${midia.arquivoAudio}".`);
    if (!temArquivo(midia.arquivoImagem)) return falha(item, CODIGOS_PRESET_FORMATO.ARQUIVO_AUSENTE, `falta a miniatura "${midia.arquivoImagem}".`);
    return {
        ok: true, explicita: true, formato: midia.formato, mime: midia.mime, fileTitle: semExtensao(midia.arquivoAudio),
        nomeAudio: midia.arquivoAudio, nomeImagem: midia.arquivoImagem, hash: midia.hash,
        publicacaoId: midia.publicacaoId, publicacaoVersao: midia.publicacaoVersao,
    };
}

/**
 * Formato pelos primeiros bytes: WAV (`RIFF....WAVE`) ou MP3 (`ID3` ou sincronismo de quadro MPEG, 11 bits em 1).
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
 * Confere o cabeçalho de um arquivo de item explícito contra o formato declarado. Item legado não passa por aqui.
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
 * Hash SHA-256 (hex) conferido contra o declarado, quando houver. Quem chama calcula o hash (ex.: `calcularSha256Bytes`).
 * @param {{ item: any, nomeArquivo: string, hashDeclarado: string | null, hashCalculado: string }} p
 * @returns {{ ok: true } | FalhaFormato}
 */
export function conferirHashDoItem({ item, nomeArquivo, hashDeclarado, hashCalculado }) {
    if (!hashDeclarado || hashDeclarado === hashCalculado.toLowerCase()) return { ok: true };
    return falha(item, CODIGOS_PRESET_FORMATO.HASH_DIVERGENTE, `o hash de "${nomeArquivo}" não confere com o declarado no preset.`);
}

/**
 * Nomes de arquivo do item para URL estática (presets padrão em `sample/`): explícito usa o declarado, legado `.mp3`/`.jpg`.
 * @param {any} item
 * @returns {{ ok: true, audio: string, imagem: string, formato: 'wav' | 'mp3', explicita: boolean } | FalhaFormato}
 */
export function nomesEstaticosDoItem(item) {
    const midia = lerMidiaDoItem(item);
    if (!midia.ok) return midia;
    const titulo = String(item?.currentTitle ?? '');
    if (!midia.explicita) return { ok: true, audio: `${titulo}.mp3`, imagem: `${titulo}.jpg`, formato: 'mp3', explicita: false };
    return { ok: true, audio: midia.arquivoAudio, imagem: midia.arquivoImagem, formato: midia.formato, explicita: true };
}

// --- Escrita (ST13b) ---------------------------------------------------------------------------------------------------
// Planejar ANTES de escrever (puro) e executar com E/S injetada. Regras:
// - Item MP3 comum (legado) continua sem `midia`: reescrever um preset antigo sem mudanças gera o mesmo manifesto, e o
//   único arquivo novo possível é o que faltava. `midia` só é gravada para áudio que não é MP3, para publicações do Studio
//   (publicacaoId/versão/hash) e para item que já veio com `midia` explícita.
// - Áudio editado no Jukebox perde `hash`/`publicacaoId` (deixa de ser o arquivo publicado); o formato vem dos bytes.
// - Arquivos novos são gravados primeiro; o manifesto só é gravado depois de todos confirmados; arquivos antigos só são
//   removidos depois do manifesto, e nunca os que outro item ainda referencia.

/** Acima disto o hash declarado não é conferido na carga (ler o arquivo inteiro custaria memória e tempo). */
export const LIMITE_BYTES_VERIFICAR_HASH = 64 * 1024 * 1024;

/** @param {'wav' | 'mp3'} formato */
export const extensaoDoFormato = (formato) => FORMATOS_AUDIO_PRESET[formato].extensao;

/**
 * Formato dos bytes de um Blob/File (lê só o começo); `null` se não for WAV nem MP3 reconhecível.
 * @param {Blob} blob
 * @returns {Promise<'wav' | 'mp3' | null>}
 */
export async function detectarFormatoDoBlob(blob) {
    return detectarFormatoPorBytes(new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
}

/**
 * Objeto `midia` a gravar para um item, ou `undefined` quando o item é MP3 legado (nada de novo no manifesto).
 * @param {{ formato: 'wav' | 'mp3', nomeAudio: string, nomeImagem: string, explicitoPersistido?: boolean, publicacao?: { publicacaoId: string, versao?: number | null, hash?: string | null } | null }} p
 */
export function midiaParaGravar({ formato, nomeAudio, nomeImagem, explicitoPersistido = false, publicacao = null }) {
    if (formato === 'mp3' && !publicacao && !explicitoPersistido) return undefined;
    const audio = /** @type {Record<string, unknown>} */ ({ arquivo: nomeAudio, formato, mime: FORMATOS_AUDIO_PRESET[formato].mime });
    if (publicacao?.hash) audio.hash = publicacao.hash;
    if (publicacao?.publicacaoId) audio.publicacaoId = publicacao.publicacaoId;
    if (publicacao && Number.isSafeInteger(publicacao.versao)) audio.publicacaoVersao = publicacao.versao;
    return { versao: VERSAO_MIDIA_PRESET, audio, imagem: { arquivo: nomeImagem } };
}

/**
 * @typedef {Object} ItemEscrita
 * @property {string} chave Identifica o item (id da música na tela).
 * @property {string} tituloAtual Título atual, já em `encodeURIComponent` (vira `currentTitle`).
 * @property {string | null} tituloPersistido `currentTitle` salvo antes (`dataset.presetTitle`); `null` = música nova.
 * @property {string | null} fileTitlePersistido Título do arquivo salvo antes (`dataset.fileTitle`).
 * @property {{ arquivo: string, formato: 'wav' | 'mp3' } | null} [audioPersistido] Áudio de um item com `midia` explícita (`dataset.audioFileName`/`audioFormat`).
 * @property {string | null} [imagemPersistida] Nome da miniatura salva antes, se não for `<fileTitle>.jpg`.
 * @property {boolean} audioEditado O áudio foi editado no Jukebox (`dataset.audioEdited`).
 * @property {'wav' | 'mp3' | null} [formatoNovo] Formato dos bytes que serão gravados (só necessário se o áudio vai ser gravado de novo).
 * @property {{ publicacaoId: string, versao?: number | null, hash?: string | null } | null} [publicacao]
 * @property {Record<string, unknown>} campos Demais campos do manifesto (genres, tags, folder, markers, hotkey...).
 */

/**
 * Nomes de arquivo cuja existência o plano consulta (para quem precisa buscá-los no disco antes de planejar).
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
    }
    return [...nomes];
}

/**
 * Tira da lista de remoção os arquivos que algum item do manifesto final (inclusive os que entraram por fora) ainda usa.
 * @param {string[]} removerDepois
 * @param {any[]} entradasManifesto
 */
export function removerReferenciados(removerDepois, entradasManifesto) {
    const usados = new Set();
    for (const e of entradasManifesto) {
        const n = nomesEstaticosDoItem(e);
        if (n.ok) { usados.add(n.audio); usados.add(n.imagem); }
    }
    return removerDepois.filter((n) => !usados.has(n));
}

/**
 * Plano de escrita de um preset. `modo: 'pasta'` (handle: verifica o disco, copia a partir do arquivo antigo se a fonte
 * falhar) ou `'zip'` (fallback do navegador: só o que a tela tem). Não toca em nada.
 * @param {{
 *   modo: 'pasta' | 'zip', itens: ItemEscrita[], existe: (nome: string) => boolean,
 *   apagados?: Array<{ fileTitle: string, audio?: string | null, imagem?: string | null }>,
 *   externos?: any[],
 * }} p
 * @returns {{ ok: true, itens: Array<{
 *     chave: string, tituloAtual: string, fileTitleFinal: string,
 *     audio: { nome: string, formato: 'wav' | 'mp3', mime: string, gravar: boolean, copiarDe: string | null },
 *     imagem: { nome: string, gravar: boolean, copiarDe: string | null },
 *     entrada: Record<string, unknown>,
 *   }>, gravar: Array<{ chave: string, tipo: 'audio' | 'imagem', nome: string }>, removerDepois: string[], referenciados: string[] } | FalhaFormato}
 */
export function planejarEscritaPreset({ modo, itens, existe, apagados = [], externos = [] }) {
    const alvos = new Map();
    /** @type {any[]} */
    const planos = [];
    /** @type {Array<{ chave: string, tipo: 'audio' | 'imagem', nome: string }>} */
    const gravar = [];
    const antigos = new Set();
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

        // áudio: gravar de novo ou manter o arquivo que já existe
        let audioNome = alvoAudio;
        let gravaAudio;
        if (regravaAudio || tituloMudou) {
            gravaAudio = true;
        } else if (explicito && audioP && existe(audioP)) {
            audioNome = audioP; gravaAudio = false;
        } else if (modo === 'pasta') {
            gravaAudio = !existe(alvoAudio);
        } else {
            const tem = existe(alvoAudio) || Boolean(audioP && existe(audioP));
            gravaAudio = !tem;
            if (tem && audioP && existe(audioP)) audioNome = audioP;
        }
        // imagem
        let imagemNome = alvoImagem;
        let gravaImagem;
        if (novo || tituloMudou) {
            gravaImagem = true;
        } else if (explicito && imagemP && existe(imagemP)) {
            imagemNome = imagemP; gravaImagem = false;
        } else if (modo === 'pasta') {
            gravaImagem = !existe(alvoImagem);
        } else {
            const tem = existe(alvoImagem) || Boolean(imagemP && existe(imagemP));
            gravaImagem = !tem;
            if (tem && imagemP && existe(imagemP)) imagemNome = imagemP;
        }
        for (const [tipo, nome] of /** @type {const} */ ([['audio', audioNome], ['imagem', imagemNome]])) {
            const dono = alvos.get(nome);
            if (dono !== undefined && dono !== i.chave) return falha({ currentTitle: i.tituloAtual }, CODIGOS_PRESET_FORMATO.NOME_INVALIDO, `dois itens apontariam para o arquivo "${nome}".`);
            alvos.set(nome, i.chave);
            void tipo;
        }
        const copiarAudio = gravaAudio && !novo && audioP && formatoP === formato ? audioP : null;
        const copiarImagem = gravaImagem && !novo && imagemP ? imagemP : null;
        if (gravaAudio) gravar.push({ chave: i.chave, tipo: 'audio', nome: audioNome });
        if (gravaImagem) gravar.push({ chave: i.chave, tipo: 'imagem', nome: imagemNome });
        if (audioP && audioP !== audioNome) antigos.add(audioP);
        if (imagemP && imagemP !== imagemNome) antigos.add(imagemP);
        const publicacao = i.audioEditado ? null : (i.publicacao ?? null);
        const midia = midiaParaGravar({ formato, nomeAudio: audioNome, nomeImagem: imagemNome, explicitoPersistido: explicito && !i.audioEditado ? true : false, publicacao });
        planos.push({
            chave: i.chave, tituloAtual: i.tituloAtual, fileTitleFinal: semExtensao(audioNome),
            audio: { nome: audioNome, formato, mime: FORMATOS_AUDIO_PRESET[formato].mime, gravar: gravaAudio, copiarDe: copiarAudio },
            imagem: { nome: imagemNome, gravar: gravaImagem, copiarDe: copiarImagem },
            entrada: { currentTitle: i.tituloAtual, ...i.campos, ...(midia ? { midia } : {}) },
        });
    }
    const referenciados = new Set(alvos.keys());
    for (const e of externos) {
        const n = nomesEstaticosDoItem(e);
        if (n.ok) { referenciados.add(n.audio); referenciados.add(n.imagem); }
    }
    for (const a of apagados) {
        antigos.add(a.audio ?? `${a.fileTitle}.mp3`);
        antigos.add(a.imagem ?? `${a.fileTitle}.jpg`);
    }
    return { ok: true, itens: planos, gravar, removerDepois: [...antigos].filter((n) => !referenciados.has(n)), referenciados: [...referenciados] };
}

/**
 * Executa um plano com E/S injetada: grava arquivos (um erro interrompe TUDO antes do manifesto, com o item indicado),
 * grava o manifesto e só então remove os arquivos antigos (falha ao remover não desfaz nada). Nunca grava manifesto
 * apontando para arquivo que não foi confirmado.
 * @param {{
 *   plano: Extract<ReturnType<typeof planejarEscritaPreset>, { ok: true }>,
 *   entradasManifesto?: Record<string, unknown>[],
 *   io: {
 *     gravarAudio: (item: any) => Promise<void>, gravarImagem: (item: any) => Promise<void>,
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

// --- Recepção (receberMusicaNoPlayer) ------------------------------------------------------------------------------------

/**
 * Negocia o formato de uma música recebida de fora (base64 já decodificado em `bytes`). Sem declaração do chamador a
 * recepção continua MP3 (como sempre); declaração (`dados.formato`/`dados.mime`/`dados.arquivo` ou `dados.item.midia`) é
 * validada contra os bytes. WAV sem declaração é recusado, nunca rotulado como .mp3.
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
