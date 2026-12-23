/**
 * Núcleo puro do Editor de Fluxos — Sorteio ponderado e variáveis locais (FG08).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 */
/**
 * Gerador pseudoaleatório determinístico (Mulberry32) para sorteios reproduzíveis.
 * Retorna números em `[0, 1)`.
 */
export function criarPrngMulberry32(semente) {
    let estado = Math.trunc(semente) >>> 0;
    return () => {
        estado = (estado + 0x6d2b79f5) >>> 0;
        let t = Math.imul(estado ^ (estado >>> 15), 1 | estado);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
/**
 * Valida uma lista de opções ponderadas.
 * Recusa lista vazia, saídas vazias e pesos `<= 0`, `NaN` ou infinitos.
 */
export function validarPesosPonderados(opcoes) {
    if (opcoes.length === 0) {
        return 'Sorteio ponderado precisa de pelo menos uma opção.';
    }
    const saidasVistas = new Set();
    for (let i = 0; i < opcoes.length; i++) {
        const op = opcoes[i];
        if (typeof op.saida !== 'string' || op.saida.trim().length === 0) {
            return `Opção na posição ${i} precisa de "saida" não vazia.`;
        }
        if (saidasVistas.has(op.saida)) {
            return `Saída "${op.saida}" está duplicada nas opções de sorteio.`;
        }
        saidasVistas.add(op.saida);
        if (typeof op.peso !== 'number' || !Number.isFinite(op.peso) || op.peso <= 0) {
            return `Peso inválido (${String(op.peso)}) para a saída "${op.saida}": deve ser número finito maior que zero.`;
        }
    }
    return null;
}
/**
 * Escolhe uma saída com probabilidade proporcional ao peso.
 * Com a mesma `semente`, escolhe sempre exatamente o mesmo ramo.
 */
export function escolherPonderado(opcoes, semente) {
    const erro = validarPesosPonderados(opcoes);
    if (erro !== null) {
        return { ok: false, motivo: erro };
    }
    const sementeUsada = semente !== undefined && Number.isFinite(semente)
        ? Math.trunc(semente) >>> 0
        : (Math.floor(Math.random() * 0xffffffff) >>> 0);
    const prng = criarPrngMulberry32(sementeUsada);
    const valorSorteado = prng();
    let totalPesos = 0;
    for (const op of opcoes) {
        totalPesos += op.peso;
    }
    const alvo = valorSorteado * totalPesos;
    let acumulado = 0;
    for (let i = 0; i < opcoes.length; i++) {
        const op = opcoes[i];
        acumulado += op.peso;
        if (alvo < acumulado || i === opcoes.length - 1) {
            return {
                ok: true,
                saida: op.saida,
                indice: i,
                sementeUsada,
                valorSorteado,
            };
        }
    }
    const ultima = opcoes[opcoes.length - 1];
    return {
        ok: true,
        saida: ultima.saida,
        indice: opcoes.length - 1,
        sementeUsada,
        valorSorteado,
    };
}
function valorCompativelComTipo(tipo, valor) {
    switch (tipo) {
        case 'booleano':
            return typeof valor === 'boolean';
        case 'numero':
            return typeof valor === 'number' && Number.isFinite(valor);
        case 'texto':
            return typeof valor === 'string';
    }
}
/**
 * Cria um escopo isolado de variáveis locais tipadas e contadores com limite.
 * Deve ser instanciado por ocorrência para que execuções distintas nunca herdem valores locais.
 */
export function criarEscopoVariaveisLocais() {
    const variaveis = new Map();
    return {
        definir(nome, tipo, valor) {
            if (typeof nome !== 'string' || nome.trim().length === 0) {
                return { ok: false, motivo: 'Nome de variável local não pode ser vazio.' };
            }
            if (!valorCompativelComTipo(tipo, valor)) {
                return {
                    ok: false,
                    motivo: `Valor incompatível para variável "${nome}" do tipo "${tipo}".`,
                };
            }
            const existente = variaveis.get(nome);
            if (existente && existente.tipo !== tipo) {
                return {
                    ok: false,
                    motivo: `Variável "${nome}" já foi declarada como "${existente.tipo}" e não pode mudar para "${tipo}".`,
                };
            }
            variaveis.set(nome, { tipo, valor });
            return { ok: true };
        },
        ler(nome) {
            const entrada = variaveis.get(nome);
            return entrada ? { ...entrada } : undefined;
        },
        incrementarContador(nome, incremento = 1, limiteMaximo) {
            if (typeof nome !== 'string' || nome.trim().length === 0) {
                return { ok: false, motivo: 'Nome do contador não pode ser vazio.', valor: 0 };
            }
            if (!Number.isFinite(incremento)) {
                return { ok: false, motivo: 'Incremento do contador precisa ser número finito.', valor: 0 };
            }
            if (limiteMaximo !== undefined && (!Number.isFinite(limiteMaximo) || limiteMaximo < 0)) {
                return {
                    ok: false,
                    motivo: `Limite máximo inválido (${String(limiteMaximo)}) para o contador "${nome}".`,
                    valor: 0,
                };
            }
            const existente = variaveis.get(nome);
            if (existente && existente.tipo !== 'numero') {
                return {
                    ok: false,
                    motivo: `Variável "${nome}" é do tipo "${existente.tipo}" e não pode ser usada como contador numérico.`,
                    valor: 0,
                };
            }
            const atual = existente ? existente.valor : 0;
            const proximo = atual + incremento;
            if (limiteMaximo !== undefined && proximo > limiteMaximo) {
                return {
                    ok: false,
                    motivo: `Contador "${nome}" excederia o limite máximo (${limiteMaximo}).`,
                    valor: atual,
                };
            }
            variaveis.set(nome, { tipo: 'numero', valor: proximo });
            return {
                ok: true,
                valor: proximo,
                atingiuLimite: limiteMaximo !== undefined && proximo >= limiteMaximo,
            };
        },
        listar() {
            const copia = {};
            for (const [k, v] of variaveis.entries()) {
                copia[k] = { ...v };
            }
            return copia;
        },
    };
}
