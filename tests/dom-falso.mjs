// @ts-nocheck
/**
 * DOM mínimo para testar a montagem do Editor de Fluxos em Node, sem dependências.
 * Conta listeners vivos (em elementos, `window` e `document`) respeitando `AbortSignal`.
 * Cópias idênticas vivem nos testes do Dossiê e do Jukebox.
 */

export function instalarDomFalso() {
  const contador = { vivos: 0, registrados: 0 };

  class Alvo {
    constructor() {
      this._ouvintes = [];
    }
    addEventListener(tipo, fn, opcoes) {
      const signal = opcoes && typeof opcoes === 'object' ? opcoes.signal : undefined;
      if (signal?.aborted) return;
      const reg = { tipo, fn, vivo: true };
      this._ouvintes.push(reg);
      contador.vivos += 1;
      contador.registrados += 1;
      const remover = () => {
        if (!reg.vivo) return;
        reg.vivo = false;
        contador.vivos -= 1;
      };
      reg.remover = remover;
      signal?.addEventListener('abort', remover, { once: true });
    }
    removeEventListener(tipo, fn) {
      for (const r of this._ouvintes) if (r.vivo && r.tipo === tipo && r.fn === fn) r.remover();
    }
    dispatchEvent(ev) {
      for (const r of [...this._ouvintes]) if (r.vivo && r.tipo === ev.type) r.fn(ev);
      return true;
    }
  }

  class FakeElemento extends Alvo {
    constructor(tag) {
      super();
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.classes = new Set();
      this.dataset = {};
      this.estiloProps = new Map();
      this.style = {
        setProperty: (k, v) => this.estiloProps.set(k, v),
        getPropertyValue: (k) => this.estiloProps.get(k) ?? '',
        removeProperty: (k) => this.estiloProps.delete(k),
      };
      this.classList = {
        add: (...c) => c.forEach((x) => this.classes.add(x)),
        remove: (...c) => c.forEach((x) => this.classes.delete(x)),
        toggle: (c, f) => {
          const on = f ?? !this.classes.has(c);
          if (on) this.classes.add(c);
          else this.classes.delete(c);
          return on;
        },
        contains: (c) => this.classes.has(c),
      };
      this._texto = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.tabIndex = 0;
      this.isContentEditable = false;
    }
    get className() {
      return [...this.classes].join(' ');
    }
    set className(v) {
      this.classes = new Set(String(v).split(/\s+/).filter(Boolean));
    }
    get textContent() {
      return this._texto + this.children.map((c) => c.textContent ?? '').join('');
    }
    set textContent(v) {
      this.children.forEach((c) => (c.parentNode = null));
      this.children = [];
      this._texto = String(v);
    }
    get firstChild() {
      return this.children[0] ?? null;
    }
    get isConnected() {
      let n = this;
      while (n.parentNode) n = n.parentNode;
      return n === documento.body;
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
    }
    getAttribute(k) {
      return this.attrs.get(k) ?? null;
    }
    removeAttribute(k) {
      this.attrs.delete(k);
    }
    appendChild(n) {
      if (n.parentNode) n.remove();
      n.parentNode = this;
      this.children.push(n);
      return n;
    }
    append(...ns) {
      for (const n of ns) this.appendChild(typeof n === 'string' ? Object.assign(new FakeElemento('#texto'), { _texto: n }) : n);
    }
    prepend(n) {
      if (n.parentNode) n.remove();
      n.parentNode = this;
      this.children.unshift(n);
    }
    insertBefore(n, ref) {
      if (n.parentNode) n.remove();
      n.parentNode = this;
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i < 0) this.children.push(n);
      else this.children.splice(i, 0, n);
      return n;
    }
    removeChild(n) {
      const i = this.children.indexOf(n);
      if (i >= 0) this.children.splice(i, 1);
      n.parentNode = null;
      return n;
    }
    replaceChildren(...ns) {
      this.children.forEach((c) => (c.parentNode = null));
      this.children = [];
      this._texto = '';
      this.append(...ns);
    }
    remove() {
      this.parentNode?.removeChild(this);
    }
    contains(n) {
      for (let x = n; x; x = x.parentNode) if (x === this) return true;
      return false;
    }
    closest() {
      return null;
    }
    focus() {}
    blur() {}
    scrollIntoView() {}
    setPointerCapture() {}
    releasePointerCapture() {}
    getBoundingClientRect() {
      return { x: 0, y: 0, left: 0, top: 0, right: 900, bottom: 560, width: 900, height: 560 };
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] ?? null;
    }
    querySelectorAll(sel) {
      const s = String(sel);
      const out = [];
      const visita = (n) => {
        for (const c of n.children) {
          if (s.startsWith('.') ? c.classes?.has(s.slice(1)) : c.tagName === s.toUpperCase()) out.push(c);
          visita(c);
        }
      };
      visita(this);
      return out;
    }
    get options() {
      return this.children.filter((c) => c.tagName === 'OPTION');
    }
  }

  const documento = new (class extends Alvo {
    constructor() {
      super();
      this.body = new FakeElemento('body');
      this.head = new FakeElemento('head');
      this.documentElement = new FakeElemento('html');
    }
    createElement(tag) {
      return new FakeElemento(tag);
    }
    createElementNS(_ns, tag) {
      return new FakeElemento(tag);
    }
    createTextNode(t) {
      return Object.assign(new FakeElemento('#texto'), { _texto: String(t) });
    }
    getElementById() {
      return null;
    }
    elementFromPoint() {
      return null;
    }
  })();

  const janela = new (class extends Alvo {
    constructor() {
      super();
      this.document = documento;
      this.innerWidth = 1280;
      this.innerHeight = 800;
    }
    requestAnimationFrame(fn) {
      return setTimeout(fn, 0);
    }
    cancelAnimationFrame(id) {
      clearTimeout(id);
    }
  })();

  const salvos = {};
  const globais = {
    document: documento,
    window: janela,
    HTMLElement: FakeElemento,
    Element: FakeElemento,
    Node: FakeElemento,
  };
  for (const [k, v] of Object.entries(globais)) {
    salvos[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }

  return {
    contador,
    documento,
    janela,
    novoContainer() {
      const c = new FakeElemento('div');
      documento.body.appendChild(c);
      return c;
    },
    restaurar() {
      for (const [k, d] of Object.entries(salvos)) {
        if (d) Object.defineProperty(globalThis, k, d);
        else delete globalThis[k];
      }
    },
  };
}
