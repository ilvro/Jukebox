/**
 * Tema compartilhado: a escolha vive em `localStorage['mesa:tema']`, na origem comum de todos os aplicativos,
 * e o evento `storage` avisa as outras abas. Os mesmos tokens CSS valem em todo aplicativo.
 */
export const CHAVE_TEMA = 'mesa:tema';
export const TEMAS_BASE = ['atlas', 'mesa', 'ordem', 'vigilia', 'neutro'];
const AZUL_NOITE = { fundo: '#0a0a10', superficie: '#12121b', superficie2: '#1b1c29', linha: '#2c2d3b' };
export const TEMAS = {
    // Atlas: o padrão. Preto-azulado liso e um turquesa só, sem brilho nem degradê.
    atlas: { nome: 'Atlas', acento: '#14b3ae', painel: 'rgba(12, 18, 18, 0.94)', titulo: "'Cinzel', Georgia, serif", transicao: 'fade', fundo: '#080d0d', superficies: { fundo: '#0a1010', superficie: '#101817', superficie2: '#172221', linha: '#25332f' } },
    // Mesa: o padrão da Mesa. Preto arroxeado liso e um violeta de ametista só.
    mesa: { nome: 'Mesa', acento: '#a58de0', painel: 'rgba(15, 13, 21, 0.94)', titulo: "'Cinzel', Georgia, serif", transicao: 'fade', fundo: '#0a0810', superficies: { fundo: '#0c0a12', superficie: '#131019', superficie2: '#1b1724', linha: '#2e2940' } },
    ordem: { nome: 'Ordem', acento: '#e91d25', painel: 'rgba(13, 13, 20, 0.86)', titulo: "'Cinzel', Georgia, serif", transicao: 'glitch', fundo: '#07080b', superficies: AZUL_NOITE },
    // Vigília: o tema da ficha de Vigília. Verde-musgo quase preto, prata de névoa, molduras ornamentadas.
    vigilia: { nome: 'Vigília', acento: '#cfd8d3', painel: 'rgba(8, 12, 11, 0.94)', titulo: "'Cinzel', Georgia, serif", transicao: 'tinta', fundo: '#060a09', superficies: { fundo: '#070b0a', superficie: '#0d1312', superficie2: '#141c1a', linha: '#2a3733' } },
    neutro: { nome: 'Neutro', acento: '#d9a23b', painel: 'rgba(16, 14, 12, 0.88)', titulo: "Georgia, 'Times New Roman', serif", transicao: 'fade', fundo: '#0b0a09', superficies: { fundo: '#0b0a09', superficie: '#151311', superficie2: '#201d19', linha: '#33302a' } },
};
/** Ids que já existiram: o tema Prata virou Vigília. Campanhas antigas continuam abrindo. */
const ID_LEGADO = { prata: 'vigilia' };
export const idDoTema = (id) => (TEMAS_BASE.includes(id) ? id : ID_LEGADO[id] ?? TEMA_PADRAO.id);
export const TEMA_PADRAO = { id: 'atlas' };
export const ehHex = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
const canais = (hex) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const paraHex = (c) => '#' + c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
/** Luminância relativa (WCAG), de 0 a 1. */
export function luminancia(hex) {
    const [r, g, b] = canais(hex).map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** Texto legível sobre o destaque: quase preto sobre destaques médios e claros, branco sobre os escuros. */
export const textoSobre = (hex) => (luminancia(hex) > 0.25 ? '#0b0c10' : '#ffffff');
export const escurecer = (hex, t) => paraHex(canais(hex).map(v => v * (1 - t)));
/** Os tokens CSS de um tema. Puro: serve ao runtime, aos testes e a quem não tem DOM. */
export function tokensDoTema(tema) {
    const base = TEMAS[idDoTema(tema.id)], acento = tema.acento && ehHex(tema.acento) ? tema.acento.toLowerCase() : base.acento;
    return {
        '--acento': acento, '--acento-escuro': escurecer(acento, 0.3), '--acento-texto': textoSobre(acento),
        '--painel': base.painel, '--titulo': base.titulo, '--fundo-mapa': base.fundo,
        '--fundo': base.superficies.fundo, '--superficie': base.superficies.superficie, '--superficie-2': base.superficies.superficie2, '--linha': base.superficies.linha,
    };
}
/**
 * Escala da casca unificada (fontes, espaços, tipos, raios, tempos): não muda com o tema.
 * Os tokens de cor da plataforma vêm de `tokensDaPlataforma(tema)`. Ficam fora de `tokensDoTema`, que é dos temas de mapa do Atlas.
 */
const ESCALA_DA_PLATAFORMA = {
    '--fonte-titulo': '"Cinzel",Georgia,serif',
    '--fonte-corpo': '"PT Serif",Georgia,"Times New Roman",serif',
    '--fonte-dados': '"Hanken Grotesk","Segoe UI",system-ui,sans-serif',
    '--esp-1': '4px', '--esp-2': '8px', '--esp-3': '12px', '--esp-4': '16px', '--esp-5': '24px', '--esp-6': '32px',
    '--tipo-11': '11px', '--tipo-12': '12px', '--tipo-13': '13px', '--tipo-14': '14px', '--tipo-16': '16px', '--tipo-20': '20px', '--tipo-26': '26px', '--tipo-34': '34px',
    '--raio-p': '2px', '--raio-m': '3px', '--raio-g': '6px',
    '--tempo-rapido': '120ms', '--tempo-medio': '220ms', '--tempo-lento': '380ms', '--curva': 'cubic-bezier(.16,1,.3,1)',
};
// ===== Temas da plataforma (identidade v10, prancha-mesa-10) =====
export const TEMAS_DA_PLATAFORMA = ['ardosia', 'floresta', 'abissal', 'ceu', 'vinho', 'papel', 'linho', 'pergaminho'];
export const TEMA_DA_PLATAFORMA_PADRAO = 'ardosia';
/** Preferência do usuário (não da campanha), na origem comum: o evento `storage` leva a troca aos espaços embutidos. */
export const CHAVE_TEMA_PLATAFORMA = 'mesa:tema-plataforma';
export const DADOS_DOS_TEMAS = {
    // Ardósia (padrão): pedra escura neutra, osso, um vermelho de sinal
    ardosia: {
        nome: 'Ardósia', descricao: 'pedra escura, osso', claro: false, amostra: ['#0f1112', '#1a1d1e', '#e9e4d8'],
        tokens: { '--fundo': '#0f1112', '--trilho': '#0b0c0d', '--massa': '#1a1d1e', '--massa-2': '#222627', '--texto': '#ece9e2', '--osso': '#e9e4d8', '--osso-texto': '#141516', '--sinal': '#c63f2c', '--sinal-texto': '#fff', '--sombra-cor': 'rgba(0,0,0,.55)' },
    },
    // Floresta: verde quase preto, osso, cobre
    floresta: {
        nome: 'Floresta', descricao: 'verde quase preto, cobre', claro: false, amostra: ['#0d110e', '#171d18', '#c97a4a'],
        tokens: { '--fundo': '#0d110e', '--trilho': '#0a0d0b', '--massa': '#171d18', '--massa-2': '#1f2620', '--texto': '#e9e9e0', '--osso': '#e6e3d6', '--osso-texto': '#121511', '--sinal': '#c26a36', '--sinal-texto': '#fff', '--sombra-cor': 'rgba(0,0,0,.55)' },
    },
    // Abissal: verde-azulado de fundo de mar, coral
    abissal: {
        nome: 'Abissal', descricao: 'mar fundo, coral', claro: false, amostra: ['#0b1213', '#131d1e', '#e0735a'],
        tokens: { '--fundo': '#0b1213', '--trilho': '#080e0f', '--massa': '#131d1e', '--massa-2': '#1a2627', '--texto': '#e4ece9', '--osso': '#e2e6de', '--osso-texto': '#0f1615', '--sinal': '#e0735a', '--sinal-texto': '#180c09', '--sombra-cor': 'rgba(0,6,8,.6)' },
    },
    // Céu noturno: azul de tinta, sem neon, e ouro de estrela
    ceu: {
        nome: 'Céu noturno', descricao: 'azul de tinta, ouro', claro: false, amostra: ['#0d1119', '#161b26', '#d2a656'],
        tokens: { '--fundo': '#0d1119', '--trilho': '#0a0d14', '--massa': '#161b26', '--massa-2': '#1d2330', '--texto': '#e6e8ee', '--osso': '#e8e4d8', '--osso-texto': '#121621', '--sinal': '#d2a656', '--sinal-texto': '#15130d', '--sombra-cor': 'rgba(0,0,8,.6)' },
    },
    // Vinho: preto de vinho, osso quente, ouro velho
    vinho: {
        nome: 'Vinho', descricao: 'preto de vinho, ouro velho', claro: false, amostra: ['#140d0f', '#1f1517', '#c9a25a'],
        tokens: { '--fundo': '#140d0f', '--trilho': '#0f0a0b', '--massa': '#1f1517', '--massa-2': '#281b1e', '--texto': '#efe6e2', '--osso': '#ece2d4', '--osso-texto': '#1a1112', '--sinal': '#c9a25a', '--sinal-texto': '#1a1208', '--sombra-cor': 'rgba(8,0,2,.6)' },
    },
    // Papel (claro): branco quente e limpo, tinta quase preta, vermelho de lacre
    papel: {
        nome: 'Papel', descricao: 'claro, tinta preta', claro: true, amostra: ['#e9e7e2', '#fbfaf7', '#1c1d1f'],
        tokens: { '--fundo': '#e9e7e2', '--trilho': '#e1dfd9', '--massa': '#fbfaf7', '--massa-2': '#f3f1ec', '--texto': '#1c1d1f', '--osso': '#1c1d1f', '--osso-texto': '#f7f5f0', '--sinal': '#b2322a', '--sinal-texto': '#fff', '--sombra-cor': 'rgba(40,35,30,.18)' },
    },
    // Linho (claro): branco frio, tinta grafite, índigo
    linho: {
        nome: 'Linho', descricao: 'claro frio, índigo', claro: true, amostra: ['#e4e6ea', '#f8f9fb', '#3b4fa8'],
        tokens: { '--fundo': '#e4e6ea', '--trilho': '#dcdfe4', '--massa': '#f8f9fb', '--massa-2': '#eef0f4', '--texto': '#1b1e26', '--osso': '#1b1e26', '--osso-texto': '#f4f5f8', '--sinal': '#3b4fa8', '--sinal-texto': '#fff', '--sombra-cor': 'rgba(25,30,45,.18)' },
    },
    // Pergaminho (claro): papel envelhecido, tinta sépia, verde de musgo
    pergaminho: {
        nome: 'Pergaminho', descricao: 'claro quente, sépia', claro: true, amostra: ['#e6dcc6', '#f4ecd9', '#3c6b4f'],
        tokens: { '--fundo': '#e6dcc6', '--trilho': '#ddd2ba', '--massa': '#f4ecd9', '--massa-2': '#ece2cc', '--texto': '#2a2117', '--osso': '#2a2117', '--osso-texto': '#f4ecd9', '--sinal': '#3c6b4f', '--sinal-texto': '#fff', '--sombra-cor': 'rgba(60,40,20,.22)' },
    },
};
/** Id desconhecido (ou vazio) vira `ardosia`. */
export const idDoTemaDaPlataforma = (id) => (TEMAS_DA_PLATAFORMA.includes(id) ? id : TEMA_DA_PLATAFORMA_PADRAO);
const ELEMENTOS_ESCUROS = { '--el-sangue': '#dd7a68', '--el-morte': '#b5b1a8', '--el-conhecimento': '#dcb66c', '--el-energia': '#ae95db', '--el-medo': '#8dbdd3' };
const ELEMENTOS_CLAROS = { '--el-sangue': '#a63b2c', '--el-morte': '#5b5a57', '--el-conhecimento': '#8a6415', '--el-energia': '#5f4393', '--el-medo': '#2b6076' };
/**
 * Tokens da plataforma para um tema: as cores base, os derivados (`color-mix` sobre os próprios tokens, válidos no `:root`),
 * os elementos, a arte, as fontes, a escala e os apelidos dos nomes antigos (`--acento`, `--vidro`, `--superficie`...).
 * Sem argumento, vale `ardosia`. `--sombra` segue como sombra de caixa pronta (compatível com o CSS antigo);
 * a cor da sombra do tema fica em `--sombra-cor`.
 */
export function tokensDaPlataforma(tema = TEMA_DA_PLATAFORMA_PADRAO) {
    const d = DADOS_DOS_TEMAS[idDoTemaDaPlataforma(tema)];
    return {
        ...d.tokens,
        // derivados da v10
        '--tinta': 'color-mix(in srgb,var(--texto) 66%,transparent)',
        '--apagado': 'color-mix(in srgb,var(--texto) 64%,transparent)',
        '--sutil': 'color-mix(in srgb,var(--texto) 42%,transparent)',
        '--linha': 'color-mix(in srgb,var(--texto) 11%,transparent)',
        '--veu': 'linear-gradient(90deg,var(--fundo) 0%,color-mix(in srgb,var(--fundo) 92%,transparent) 36%,color-mix(in srgb,var(--fundo) 40%,transparent) 66%,color-mix(in srgb,var(--fundo) 10%,transparent) 100%)',
        ...(d.claro ? ELEMENTOS_CLAROS : ELEMENTOS_ESCUROS),
        '--arte': d.claro ? 'grayscale(1) brightness(1.35) contrast(.8)' : 'saturate(.7) brightness(.72)',
        '--tinte': d.claro ? '0' : '.45',
        '--recorte': 'var(--osso)', '--recorte-texto': 'var(--osso-texto)',
        '--f-titulo': '"Cinzel",Georgia,serif', '--f-corpo': '"PT Serif",Georgia,serif',
        ...ESCALA_DA_PLATAFORMA,
        // apelidos dos nomes antigos
        '--acento': 'var(--sinal)', '--perigo': 'var(--sinal)',
        '--acento-claro': 'color-mix(in srgb,var(--sinal) 60%,var(--texto))', '--acento-texto': 'var(--sinal-texto)',
        '--acento-suave': 'color-mix(in srgb,var(--sinal) 12%,transparent)', '--acento-brilho': 'color-mix(in srgb,var(--sinal) 45%,transparent)',
        '--vidro': 'color-mix(in srgb,var(--massa) 72%,transparent)', '--vidro-forte': 'color-mix(in srgb,var(--massa) 95%,transparent)',
        '--superficie': 'var(--massa)', '--superficie-2': 'var(--massa-2)',
        '--linha-forte': 'color-mix(in srgb,var(--texto) 22%,transparent)',
        '--sombra': '0 18px 48px var(--sombra-cor)',
    };
}
/** Os tokens da plataforma no tema padrão (`ardosia`). */
export const TOKENS_DA_PLATAFORMA = tokensDaPlataforma();
const lerIdDaPlataforma = (armazenamento) => {
    try {
        return idDoTemaDaPlataforma(armazenamento.getItem(CHAVE_TEMA_PLATAFORMA));
    }
    catch {
        return TEMA_DA_PLATAFORMA_PADRAO;
    }
};
export const lerTemaDaPlataforma = lerIdDaPlataforma;
export function gravarTemaDaPlataforma(armazenamento, tema) {
    try {
        armazenamento.setItem(CHAVE_TEMA_PLATAFORMA, idDoTemaDaPlataforma(tema));
    }
    catch { /* sem armazenamento: o tema vale só nesta aba */ }
}
/** Chama `aoMudar` quando outra aba (ou um espaço embutido) troca o tema da plataforma. Devolve a função que cancela. */
export function observarTemaDaPlataforma(janela, armazenamento, aoMudar) {
    const ouvinte = (e) => { const chave = e.key; if (chave === null || chave === CHAVE_TEMA_PLATAFORMA)
        aoMudar(lerIdDaPlataforma(armazenamento)); };
    janela.addEventListener('storage', ouvinte);
    return () => janela.removeEventListener('storage', ouvinte);
}
/** Põe os tokens, `dataset.tema` e `dataset.claro` (presente só nos temas claros) e o `color-scheme`. */
export function aplicarTemaDaPlataforma(alvo, tema = TEMA_DA_PLATAFORMA_PADRAO) {
    const id = idDoTemaDaPlataforma(tema), claro = DADOS_DOS_TEMAS[id].claro;
    for (const [nome, valor] of Object.entries(tokensDaPlataforma(id)))
        alvo.style.setProperty(nome, valor);
    alvo.style.setProperty('color-scheme', claro ? 'light' : 'dark');
    alvo.dataset.tema = id;
    if (claro)
        alvo.dataset.claro = '';
    else
        delete alvo.dataset.claro;
}
/** `--fundo-arte`: `url(...)` na arte; `none` no liso ou quando não há URL. */
export function tokensDoFundo(fundo, urlDaArte) {
    return { '--fundo-arte': fundo === 'arte' && urlDaArte ? `url(${JSON.stringify(urlDaArte)})` : 'none' };
}
/** `padrao` vale quando nada foi escolhido ainda: cada aplicativo pode ter a sua cor de partida (o Atlas, turquesa; a Mesa, violeta). */
export function lerTema(armazenamento, padrao = TEMA_PADRAO) {
    try {
        const bruto = armazenamento.getItem(CHAVE_TEMA);
        if (!bruto)
            return { ...padrao };
        const v = JSON.parse(bruto);
        if (!v || typeof v !== 'object' || !TEMAS_BASE.includes(String(v.id)))
            return { ...padrao };
        return ehHex(v.acento) ? { id: v.id, acento: v.acento } : { id: v.id };
    }
    catch {
        return { ...padrao };
    }
}
export function gravarTema(armazenamento, tema) {
    try {
        armazenamento.setItem(CHAVE_TEMA, JSON.stringify({ v: 1, id: tema.id, ...(tema.acento ? { acento: tema.acento } : {}) }));
    }
    catch { /* sem armazenamento: o tema vale só nesta aba */ }
}
export function aplicarTema(alvo, tema) {
    for (const [nome, valor] of Object.entries(tokensDoTema(tema)))
        alvo.style.setProperty(nome, valor);
    const id = idDoTema(tema.id);
    alvo.dataset.tema = id;
    alvo.dataset.transicao = TEMAS[id].transicao;
}
/** Chama `aoMudar` quando outra aba troca o tema. Devolve a função que cancela. */
export function observarTema(janela, armazenamento, aoMudar) {
    const ouvinte = (e) => { const chave = e.key; if (chave === null || chave === CHAVE_TEMA)
        aoMudar(lerTema(armazenamento)); };
    janela.addEventListener('storage', ouvinte);
    return () => janela.removeEventListener('storage', ouvinte);
}
