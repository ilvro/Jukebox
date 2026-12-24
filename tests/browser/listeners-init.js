// Instrumentação de listeners (FG13), injetada antes da página. Usada pelo E2E (Chromium) e pelo WebKitGTK nativo.
(() => {
  if (window.__listeners) return;
  const ids = new WeakMap(); let n = 0;
  const id = (o) => { if (!ids.has(o)) ids.set(o, ++n); return ids.get(o); };
  const vivos = new Map();
  const add = EventTarget.prototype.addEventListener, rem = EventTarget.prototype.removeEventListener;
  const chave = (t, tipo, fn, cap) => id(t) + '|' + tipo + '|' + id(fn) + '|' + cap;
  const capturar = (op) => (typeof op === 'boolean' ? op : !!(op && op.capture));
  EventTarget.prototype.addEventListener = function (tipo, fn, op) {
    if (fn && (typeof fn === 'function' || typeof fn === 'object') && !(op && typeof op === 'object' && op.once)) {
      const k = chave(this, tipo, fn, capturar(op));
      if (!vivos.has(k)) {
        const sig = op && typeof op === 'object' ? op.signal : null;
        if (!(sig && sig.aborted)) {
          vivos.set(k, this);
          if (sig) add.call(sig, 'abort', () => vivos.delete(k), { once: true });
        }
      }
    }
    return add.call(this, tipo, fn, op);
  };
  EventTarget.prototype.removeEventListener = function (tipo, fn, op) {
    if (fn) vivos.delete(chave(this, tipo, fn, capturar(op)));
    return rem.call(this, tipo, fn, op);
  };
  const vivo = (t) => t === window || t === document || (t instanceof Node && t.isConnected);
  window.__listeners = {
    total: () => { let c = 0; for (const t of vivos.values()) if (vivo(t)) c++; return c; },
    globais: () => { let c = 0; for (const t of vivos.values()) if (t === window || t === document) c++; return c; },
  };
})();
