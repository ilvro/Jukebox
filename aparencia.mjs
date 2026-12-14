// A aparência da Jukebox: "novo" (identidade de recorte, o padrão) ou "classico" (o visual de antes dela, vidro escuro e turquesa). A escolha vive em localStorage e vale avulsa e dentro da Mesa;
// trocar recarrega a página. O <head> do index.html lê a mesma chave antes da primeira pintura.
export const CHAVE_APARENCIA = 'jukebox:aparencia';
export const APARENCIAS = ['novo', 'classico'];
export const aparenciaValida = v => (v === 'classico' ? 'classico' : 'novo');

/** Os tokens da plataforma como o visual clássico os aplicava. */
export const TOKENS_CLASSICOS = {
    "--fonte-titulo": "\"Cinzel\",Georgia,serif",
    "--fonte-corpo": "\"PT Serif\",Georgia,\"Times New Roman\",serif",
    "--fonte-dados": "\"Hanken Grotesk\",\"Segoe UI\",system-ui,sans-serif",
    "--acento": "#14b3ae",
    "--acento-claro": "#5ccfc9",
    "--acento-texto": "#031413",
    "--acento-suave": "rgba(20,179,174,.12)",
    "--acento-brilho": "rgba(20,179,174,.45)",
    "--texto": "rgba(255,255,255,.92)",
    "--apagado": "rgba(255,255,255,.58)",
    "--sutil": "rgba(255,255,255,.38)",
    "--linha": "rgba(255,255,255,.09)",
    "--linha-forte": "rgba(255,255,255,.2)",
    "--perigo": "#ff7b72",
    "--vidro": "rgba(7,9,9,.72)",
    "--vidro-forte": "rgba(8,9,10,.95)",
    "--fundo": "#080b0b",
    "--esp-1": "4px",
    "--esp-2": "8px",
    "--esp-3": "12px",
    "--esp-4": "16px",
    "--esp-5": "24px",
    "--esp-6": "32px",
    "--tipo-11": "11px",
    "--tipo-12": "12px",
    "--tipo-13": "13px",
    "--tipo-14": "14px",
    "--tipo-16": "16px",
    "--tipo-20": "20px",
    "--tipo-26": "26px",
    "--tipo-34": "34px",
    "--raio-p": "2px",
    "--raio-m": "3px",
    "--raio-g": "6px",
    "--tempo-rapido": "120ms",
    "--tempo-medio": "220ms",
    "--tempo-lento": "380ms",
    "--curva": "cubic-bezier(.16,1,.3,1)",
    "--sombra": "0 18px 48px rgba(0,0,0,.6)"
};
