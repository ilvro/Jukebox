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
