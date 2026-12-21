// @ts-check
// Chaves determinísticas, grafo de dependências e invalidação de derivados de instrumentos (domínio puro).
// Sem áudio, I/O, armazenamento nem `node:crypto`: o hash é um SHA-256 síncrono em JS puro (Node e navegador).

/** @typedef {import('./documento.mjs').DadosInstrumentos} DadosInstrumentos */
/** @typedef {import('./documento.mjs').Tomada} Tomada */
/** @typedef {import('./documento.mjs').Partitura} Partitura */
/** @typedef {import('./documento.mjs').Receita} Receita */

/** Versão do formato das chaves; mudar invalida todas as chaves existentes. */
export const VERSAO_CHAVE_DERIVADO = 1;

/**
 * Grafo de dependências: nó -> nós de que ele depende.
 * @typedef {Map<string, string[]>} GrafoDerivados
 */

// ---------------------------------------------------------------------------
// SHA-256 síncrono
// ---------------------------------------------------------------------------

const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * SHA-256 (hexadecimal minúsculo) de texto UTF-8 ou bytes.
 * @param {string | Uint8Array} entrada
 * @returns {string}
 */
export function sha256Hex(entrada) {
    const bytes = typeof entrada === 'string' ? new TextEncoder().encode(entrada) : entrada;
    const comprimento = bytes.length;
    const total = (((comprimento + 9 + 63) >> 6) << 6);
    const bloco = new Uint8Array(total);
    bloco.set(bytes);
    bloco[comprimento] = 0x80;
    const vista = new DataView(bloco.buffer);
    vista.setUint32(total - 8, Math.floor(comprimento / 0x20000000), false);
    vista.setUint32(total - 4, (comprimento << 3) >>> 0, false);

    const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const w = new Uint32Array(64);
    const rotd = (/** @type {number} */ x, /** @type {number} */ n) => (x >>> n) | (x << (32 - n));
    for (let inicio = 0; inicio < total; inicio += 64) {
        for (let i = 0; i < 16; i++) w[i] = vista.getUint32(inicio + i * 4, false);
        for (let i = 16; i < 64; i++) {
            const s0 = rotd(w[i - 15], 7) ^ rotd(w[i - 15], 18) ^ (w[i - 15] >>> 3);
            const s1 = rotd(w[i - 2], 17) ^ rotd(w[i - 2], 19) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let [a, b, c, d, e, f, g, hh] = h;
        for (let i = 0; i < 64; i++) {
            const S1 = rotd(e, 6) ^ rotd(e, 11) ^ rotd(e, 25);
            const ch = (e & f) ^ (~e & g);
            const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
            const S0 = rotd(a, 2) ^ rotd(a, 13) ^ rotd(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const t2 = (S0 + maj) >>> 0;
            hh = g; g = f; f = e; e = (d + t1) >>> 0;
            d = c; c = b; b = a; a = (t1 + t2) >>> 0;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
    }
    return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
}

// ---------------------------------------------------------------------------
// Serialização canônica e chaves
// ---------------------------------------------------------------------------

/**
 * Serialização JSON canônica: chaves de objetos em ordem, `undefined` omitido, sem espaços.
 * Lança `TypeError` para números não finitos, funções, símbolos e bigint (não são dados de documento).
 * @param {unknown} valor
 * @returns {string}
 */
export function serializarCanonico(valor) {
    if (valor === null) return 'null';
    switch (typeof valor) {
        case 'string':
        case 'boolean':
            return JSON.stringify(valor);
        case 'number':
            if (!Number.isFinite(valor)) throw new TypeError('Número não finito não pode entrar em uma chave de derivado.');
            return JSON.stringify(valor);
        case 'object': {
            if (Array.isArray(valor)) {
                return `[${valor.map((v) => (v === undefined ? 'null' : serializarCanonico(v))).join(',')}]`;
            }
            const registro = /** @type {Record<string, unknown>} */ (valor);
            const partes = Object.keys(registro)
                .filter((k) => registro[k] !== undefined)
                .sort()
                .map((k) => `${JSON.stringify(k)}:${serializarCanonico(registro[k])}`);
            return `{${partes.join(',')}}`;
        }
        default:
            throw new TypeError(`Valor do tipo ${typeof valor} não pode entrar em uma chave de derivado.`);
    }
}

/**
 * Chave determinística `tipo:sha256` a partir de todos os insumos.
 * @param {string} tipo
 * @param {unknown} insumos
 * @returns {string}
 */
export function calcularChaveDerivado(tipo, insumos) {
    return `${tipo}:${sha256Hex(serializarCanonico({ v: VERSAO_CHAVE_DERIVADO, tipo, insumos }))}`;
}

/**
 * Chave da tomada: tudo que determina a saída da análise. Id, avaliação (aceita/rejeitada) e hashes das
 * saídas ficam fora (julgar ou registrar saída não muda os insumos).
 * @param {Tomada} t
 */
export function chaveDeTomada(t) {
    return calcularChaveDerivado('tomada', {
        sourceHash: t.sourceHash,
        startFrame: t.startFrame,
        endFrame: t.endFrame,
        sampleRate: t.sampleRate,
        contextBeforeFrames: t.contextBeforeFrames ?? 0,
        contextAfterFrames: t.contextAfterFrames ?? 0,
        protocolVersion: t.protocolVersion,
        tool: t.tool,
        model: t.model ?? null,
        weightsHash: t.weightsHash ?? null,
        parameters: t.parameters,
        seed: t.seed ?? null,
        measuredCompensationFrames: t.measuredCompensationFrames ?? 0,
        origin: t.origin,
    });
}

/**
 * Chave da partitura: conteúdo musical + chave da tomada de origem. Id e revisão ficam fora (a chave
 * identifica o conteúdo); nada da receita ou do timbre entra.
 * @param {Partitura} p
 * @param {string | null} chaveTomada
 */
export function chaveDePartitura(p, chaveTomada) {
    return calcularChaveDerivado('partitura', {
        sampleRate: p.sampleRate,
        notes: p.notes,
        controls: p.controls,
        midiOrigin: p.midiOrigin ?? null,
        sourceTake: chaveTomada,
    });
}

/**
 * Chave da receita: chave da partitura (conteúdo) + instrumento, parâmetros, taxa, latência e cauda.
 * @param {Receita} r
 * @param {string | null} chavePartitura
 */
export function chaveDeReceita(r, chavePartitura) {
    return calcularChaveDerivado('receita', {
        score: chavePartitura,
        instrument: r.instrument,
        parameters: r.parameters,
        sampleRate: r.sampleRate,
        latencyFrames: r.latencyFrames,
        tailFrames: r.tailFrames,
    });
}

/**
 * Chaves de todos os derivados, em ordem topológica (tomada -> partitura -> receita).
 * @param {DadosInstrumentos} dados
 * @returns {{ tomadas: Map<string, string>, partituras: Map<string, string>, receitas: Map<string, string> }}
 */
export function calcularChaves(dados) {
    const tomadas = new Map(dados.takes.map((t) => [t.id, chaveDeTomada(t)]));
    const partituras = new Map(dados.scores.map((p) => [p.id, chaveDePartitura(p, p.sourceTakeId === undefined ? null : (tomadas.get(p.sourceTakeId) ?? null))]));
    const receitas = new Map(dados.recipes.map((r) => [r.id, chaveDeReceita(r, partituras.get(r.scoreId) ?? null)]));
    return { tomadas, partituras, receitas };
}

// ---------------------------------------------------------------------------
// Grafo de dependências
// ---------------------------------------------------------------------------

export const prefixoNo = Object.freeze({
    FONTE: 'fonte:',
    TOMADA: 'tomada:',
    PARTITURA: 'partitura:',
    RECEITA: 'receita:',
    AUDIO: 'audio:',
});

/**
 * Grafo nó -> dependências: tomada -> fonte; partitura -> tomada e partitura de que deriva; receita -> partitura;
 * saída de áudio -> receita. Com `incluirSubstituicao`, receita -> receita que ela substitui (usado só para
 * detectar ciclos; substituir não é dependência de invalidação).
 * @param {DadosInstrumentos} dados
 * @param {{ incluirSubstituicao?: boolean }} [opcoes]
 * @returns {GrafoDerivados}
 */
export function construirGrafoDerivados(dados, opcoes = {}) {
    /** @type {GrafoDerivados} */
    const grafo = new Map();
    const adicionar = (/** @type {string} */ no, /** @type {string[]} */ deps) => {
        const atuais = grafo.get(no) ?? [];
        for (const d of deps) if (!atuais.includes(d)) atuais.push(d);
        grafo.set(no, atuais);
    };
    for (const t of dados.takes) adicionar(prefixoNo.TOMADA + t.id, [prefixoNo.FONTE + t.sourceId]);
    for (const p of dados.scores) {
        adicionar(prefixoNo.PARTITURA + p.id, [
            ...(p.sourceTakeId !== undefined ? [prefixoNo.TOMADA + p.sourceTakeId] : []),
            ...(p.derivedFromScoreId !== undefined ? [prefixoNo.PARTITURA + p.derivedFromScoreId] : []),
        ]);
    }
    for (const r of dados.recipes) {
        adicionar(prefixoNo.RECEITA + r.id, [
            prefixoNo.PARTITURA + r.scoreId,
            ...(opcoes.incluirSubstituicao && r.supersedes !== undefined ? [prefixoNo.RECEITA + r.supersedes] : []),
        ]);
        for (const hash of r.outputHashes) adicionar(prefixoNo.AUDIO + hash, [prefixoNo.RECEITA + r.id]);
    }
    return grafo;
}

/**
 * Detecta um ciclo (DFS iterativa). Retorna o caminho do ciclo com o primeiro nó repetido ao final
 * (`['a', 'b', 'a']`) ou `null`.
 * @param {GrafoDerivados} grafo
 * @returns {string[] | null}
 */
export function detectarCiclo(grafo) {
    /** @type {Map<string, 1 | 2>} 1 = na pilha, 2 = concluído */
    const estado = new Map();
    for (const raiz of grafo.keys()) {
        if (estado.has(raiz)) continue;
        /** @type {Array<{ no: string, indice: number }>} */
        const pilha = [{ no: raiz, indice: 0 }];
        estado.set(raiz, 1);
        while (pilha.length > 0) {
            const topo = pilha[pilha.length - 1];
            const deps = grafo.get(topo.no) ?? [];
            if (topo.indice >= deps.length) {
                estado.set(topo.no, 2);
                pilha.pop();
                continue;
            }
            const proximo = deps[topo.indice++];
            const s = estado.get(proximo);
            if (s === 1) {
                const caminho = pilha.map((e) => e.no);
                return [...caminho.slice(caminho.indexOf(proximo)), proximo];
            }
            if (s === undefined) {
                estado.set(proximo, 1);
                pilha.push({ no: proximo, indice: 0 });
            }
        }
    }
    return null;
}

/**
 * Nós que dependem (direta ou indiretamente) de `no`, sem incluí-lo.
 * @param {GrafoDerivados} grafo
 * @param {string} no
 * @returns {Set<string>}
 */
export function dependentesDe(grafo, no) {
    /** @type {Map<string, string[]>} */
    const reverso = new Map();
    for (const [origem, deps] of grafo) for (const d of deps) reverso.set(d, [...(reverso.get(d) ?? []), origem]);
    const visitados = new Set();
    const fila = [no];
    while (fila.length > 0) {
        for (const dependente of reverso.get(/** @type {string} */ (fila.pop())) ?? []) {
            if (!visitados.has(dependente) && dependente !== no) {
                visitados.add(dependente);
                fila.push(dependente);
            }
        }
    }
    return visitados;
}

// ---------------------------------------------------------------------------
// Invalidação e revisões
// ---------------------------------------------------------------------------

/**
 * Derivados de `depois` cuja chave mudou (ou que são novos) em relação a `antes`.
 * Editar nota muda a partitura e as receitas dela; trocar o banco muda só a receita.
 * @param {DadosInstrumentos} antes
 * @param {DadosInstrumentos} depois
 * @returns {{ tomadas: string[], partituras: string[], receitas: string[] }}
 */
export function calcularInvalidacao(antes, depois) {
    const a = calcularChaves(antes);
    const d = calcularChaves(depois);
    const mudadas = (/** @type {Map<string, string>} */ novo, /** @type {Map<string, string>} */ velho) =>
        [...novo].filter(([id, chave]) => velho.get(id) !== chave).map(([id]) => id);
    return {
        tomadas: mudadas(d.tomadas, a.tomadas),
        partituras: mudadas(d.partituras, a.partituras),
        receitas: mudadas(d.receitas, a.receitas),
    };
}

/**
 * Receitas cuja `scoreRevision` ficou para trás da revisão atual da partitura (ou sem partitura).
 * @param {DadosInstrumentos} dados
 * @returns {string[]} ids de receita
 */
export function receitasDesatualizadas(dados) {
    const revisoes = new Map(dados.scores.map((p) => [p.id, p.revision]));
    return dados.recipes.filter((r) => revisoes.get(r.scoreId) !== r.scoreRevision).map((r) => r.id);
}

/**
 * Corrige revisões de `depois` contra `antes`: partitura com conteúdo igual mantém a revisão; com conteúdo
 * diferente passa a ter pelo menos a revisão anterior + 1; partitura nova mantém a que trouxe. Não muta.
 * @param {DadosInstrumentos} antes
 * @param {DadosInstrumentos} depois
 * @returns {DadosInstrumentos}
 */
export function reconciliarRevisoes(antes, depois) {
    const resultado = structuredClone(depois);
    const chavesAntes = calcularChaves(antes).partituras;
    const chavesDepois = calcularChaves(resultado).partituras;
    const anteriores = new Map(antes.scores.map((p) => [p.id, p]));
    for (const p of resultado.scores) {
        const anterior = anteriores.get(p.id);
        if (!anterior) continue;
        if (chavesAntes.get(p.id) === chavesDepois.get(p.id)) p.revision = anterior.revision;
        else if (p.revision <= anterior.revision) p.revision = anterior.revision + 1;
    }
    return resultado;
}
