// Suíte FG13 executada dentro da página (Chromium e WebKitGTK): abre e fecha o editor avançado 10 vezes com a
// música tocando e confere listeners, DOM e transporte. Resultado em `window.__fg13Resultado` (JSON).
(async () => {
  const falhas = [];
  const erros = [];
  window.addEventListener('error', (e) => erros.push(`error: ${e.message}`));
  window.addEventListener('unhandledrejection', (e) => erros.push(`rejection: ${e.reason}`));
  const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
  const medir = () => ({ total: window.__listeners.total(), globais: window.__listeners.globais(), mf: document.querySelectorAll('[class*="mf-"]').length });
  const amostras = [];
  const etapa = (n) => { window.__fg13Etapa = n; };
  try {
    etapa('importando');
    const { abrirEditorAvancado } = await import('/studio/fluxos/editor-avancado.mjs');
    const flux = await import('/vendor/mesa-core/fluxos.js');
    const { codificarWavPcm16 } = await import('/studio/wav.mjs');

    etapa('audio');
    // Música real tocando: <audio> com WAV gerado e um oscilador no AudioContext.
    const sr = 8000;
    const tom = new Float32Array(sr * 120);
    for (let i = 0; i < tom.length; i++) tom[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / sr);
    const wav = codificarWavPcm16({ canais: [tom], sampleRate: sr });
    if (!wav.ok) throw new Error(wav.mensagem);
    const audio = new Audio(URL.createObjectURL(new Blob([wav.bytes], { type: 'audio/wav' })));
    audio.loop = true;
    audio.muted = true;
    // Alguns ambientes (WebKitGTK sem saída de áudio) não resolvem `play()`; o relógio do AudioContext cobre o transporte.
    const audioTocando = await Promise.race([audio.play().then(() => true, () => false), esperar(4000).then(() => false)]);
    etapa('contexto');
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const ganho = ctx.createGain();
    ganho.gain.value = 0.0001;
    osc.connect(ganho).connect(ctx.destination);
    osc.start();
    await Promise.race([ctx.resume().catch(() => undefined), esperar(3000)]);
    etapa('rodadas');
    await esperar(400);
    const contextoRodando = ctx.state === 'running';

    // Renderização offline em andamento durante as rodadas: prova que o motor de áudio segue produzindo mesmo sem saída de som.
    const oac = new OfflineAudioContext(1, 48000 * 40, 48000);
    const oOsc = oac.createOscillator();
    oOsc.frequency.value = 440;
    oOsc.connect(oac.destination);
    oOsc.start(0);
    const renderizacao = oac.startRendering();

    const palco = document.createElement('div');
    palco.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#10111b';
    document.body.appendChild(palco);
    const opcoes = () => ({
      documento: { versao: flux.VERSAO_FORMATO_FLUXO, catalogoApp: 'jukebox', versaoCatalogo: 1, revisao: 1, idRegra: 'fg13', nos: [{ id: 'e', tipo: 'comum.evento', parametros: { nome: 'x' } }], conexoes: [], layout: { posicoes: {} } },
      catalogo: flux.criarCatalogoBaseMinimo('jukebox', 1),
      aoSalvar() {},
    });
    const rodada = async () => {
      const a = abrirEditorAvancado(palco, opcoes());
      await a.pronto;
      const montou = document.querySelectorAll('.mf-editor').length;
      await esperar(150);
      a.fechar();
      return montou;
    };
    await rodada();
    await esperar(100);
    const base = medir();
    if (base.mf !== 0) falhas.push('sobrou DOM do editor após a primeira rodada');
    let tempoAudio = audio.currentTime;
    let tempoCtx = ctx.currentTime;
    for (let i = 0; i < 10; i++) {
      const montou = await rodada();
      const d = medir();
      if (montou !== 1) falhas.push(`rodada ${i}: o editor montou ${montou} vezes`);
      if (d.mf !== 0) falhas.push(`rodada ${i}: sobrou DOM do editor`);
      if (d.globais !== base.globais) falhas.push(`rodada ${i}: listeners globais ${d.globais} != ${base.globais}`);
      if (d.total !== base.total) falhas.push(`rodada ${i}: listeners ${d.total} != ${base.total}`);
      if (audioTocando && audio.paused) falhas.push(`rodada ${i}: a música pausou`);
      if (audioTocando && !(audio.currentTime > tempoAudio)) falhas.push(`rodada ${i}: o <audio> não avançou (${tempoAudio} -> ${audio.currentTime})`);
      if (contextoRodando && ctx.state !== 'running') falhas.push(`rodada ${i}: o AudioContext parou (${ctx.state})`);
      if (contextoRodando && !(ctx.currentTime > tempoCtx)) falhas.push(`rodada ${i}: o relógio do AudioContext não avançou`);
      tempoAudio = audio.currentTime;
      tempoCtx = ctx.currentTime;
      amostras.push({ audio: Number(audio.currentTime.toFixed(2)), ctx: Number(ctx.currentTime.toFixed(2)) });
    }
    const renderizado = await Promise.race([renderizacao, esperar(30000).then(() => null)]);
    let picoOffline = 0;
    if (renderizado) { const dados = renderizado.getChannelData(0); for (let i = 0; i < dados.length; i += 97) picoOffline = Math.max(picoOffline, Math.abs(dados[i])); }
    if (!renderizado || renderizado.length !== 48000 * 40 || !(picoOffline > 0.5)) falhas.push(`a renderização offline concorrente não terminou íntegra (pico ${picoOffline})`);
    window.__fg13Resultado = JSON.stringify({ ok: falhas.length === 0 && erros.length === 0, picoOffline: Number(picoOffline.toFixed(3)), falhas, erros, contextoRodando, audioTocando, base, amostras, userAgent: navigator.userAgent });
  } catch (e) {
    window.__fg13Resultado = JSON.stringify({ ok: false, falhas: [...falhas, String((e && e.message) || e) + ' | ' + String((e && e.stack) || '')], erros, amostras });
  }
})();
