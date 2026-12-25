"use strict";
/*
 * page-harness.cjs - zero-dependency test harness for single-file HTML calculators (Review 14).
 *
 * Node >= 18, built-in modules only (node:fs, node:vm). No network, no install step.
 *
 * What it does
 *   1. Reads an HTML file, collects every element that has an id (inputs keep their
 *      value/min/max, selects keep their selected option) and builds a minimal DOM stub.
 *   2. Runs the page's inline <script> blocks, unmodified, in an isolated vm context.
 *   3. Lets a test type into inputs, fire events and read back what the page displays.
 *
 * The calculator under test is never edited on disk. For pages whose code lives inside an
 * IIFE, `expose` injects one assignment in memory, immediately before the page's own
 * `init();` call, so tests can also call pure functions directly.
 *
 * Limits: the stub implements only what these calculators use (getElementById, value,
 * textContent, innerHTML, classList, style.display, attributes, listeners, createElement,
 * body.appendChild/removeChild). It is not a browser.
 */
const fs = require("node:fs");
const vm = require("node:vm");

function parseAttrs(src) {
  const out = {};
  const re = /([^\s"'=<>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(src))) out[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : "";
  return out;
}

function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&sup2;/g, "\u00b2").replace(/&middot;/g, "\u00b7").replace(/&times;/g, "\u00d7").replace(/&le;/g, "\u2264")
    .replace(/&ge;/g, "\u2265").replace(/&mdash;/g, "\u2014").replace(/&ndash;/g, "\u2013").replace(/&amp;/g, "&");
}

function stripTags(html) {
  return decodeEntities(String(html).replace(/<[^>]*>/g, " ")).replace(/\u200B/g, "").replace(/\s+/g, " ").trim();
}

function escapeText(t) {
  return String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

class StubElement {
  constructor(tag, attrs) {
    this.tagName = String(tag).toUpperCase();
    this._attrs = Object.assign({}, attrs || {});
    this.id = this._attrs.id || "";
    this.value = this._attrs.value !== undefined ? this._attrs.value : "";
    this.className = this._attrs.class || "";
    this.style = {};
    const disp = /(?:^|;)\s*display\s*:\s*([^;]+)/i.exec(this._attrs.style || "");
    if (disp) this.style.display = disp[1].trim();
    this._html = "";
    this._text = "";
    this._listeners = {};
    this.children = [];
    const self = this;
    this.classList = {
      _set() { return new Set(self.className.split(/\s+/).filter(Boolean)); },
      contains(c) { return this._set().has(c); },
      add(c) { const s = this._set(); s.add(c); self.className = Array.from(s).join(" "); },
      remove(c) { const s = this._set(); s.delete(c); self.className = Array.from(s).join(" "); },
      toggle(c, force) {
        const s = this._set();
        const on = force === undefined ? !s.has(c) : !!force;
        if (on) s.add(c); else s.delete(c);
        self.className = Array.from(s).join(" ");
        return on;
      },
    };
  }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = String(v); this._text = stripTags(v); }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); this._html = escapeText(v); }
  get min() { return this._attrs.min !== undefined ? this._attrs.min : ""; }
  get max() { return this._attrs.max !== undefined ? this._attrs.max : ""; }
  getAttribute(n) { n = n.toLowerCase(); return this._attrs[n] !== undefined ? this._attrs[n] : null; }
  setAttribute(n, v) { this._attrs[n.toLowerCase()] = String(v); }
  removeAttribute(n) { delete this._attrs[n.toLowerCase()]; }
  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
  dispatch(type) {
    const evt = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    (this._listeners[type] || []).slice().forEach((fn) => fn.call(this, evt));
    return evt;
  }
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; }
  focus() {}
  select() {}
  click() { this.dispatch("click"); }
}

function buildElements(fullHtml) {
  // scan markup only: script and style bodies can contain "<" that is not a tag
  const html = fullHtml.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<style\b[\s\S]*?<\/style>/gi, "");
  const byId = new Map();
  const tagRe = /<([a-zA-Z][\w-]*)((?:\s+[^<>]*?)?)\s*\/?>/g;
  let m;
  while ((m = tagRe.exec(html))) {
    const attrs = parseAttrs(m[2] || "");
    if (!attrs.id) continue;
    const el = new StubElement(m[1], attrs);
    if (m[1].toLowerCase() === "select") {
      const end = html.indexOf("</select>", tagRe.lastIndex);
      const body = html.slice(tagRe.lastIndex, end < 0 ? undefined : end);
      const optRe = /<option((?:\s+[^<>]*?)?)\s*>([^<]*)/g;
      let o, first = null, chosen = null;
      while ((o = optRe.exec(body))) {
        const oa = parseAttrs(o[1] || "");
        const val = oa.value !== undefined ? oa.value : decodeEntities(o[2]).trim();
        if (first === null) first = val;
        if ("selected" in oa && chosen === null) chosen = val;
      }
      el.value = chosen !== null ? chosen : first !== null ? first : "";
    }
    byId.set(attrs.id, el);
  }
  return byId;
}

function inlineScripts(html) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    if (/\bsrc\s*=/.test(m[1])) continue; // external (CDN) scripts are never fetched
    const startIndex = m.index + m[0].indexOf(">") + 1;
    out.push({ code: m[2], line: html.slice(0, startIndex).split("\n").length });
  }
  return out;
}

/**
 * Load a calculator page.
 * @param {string} htmlPath absolute path to the HTML file
 * @param {object} [opts]
 * @param {string[]} [opts.expose] names of functions inside the page's IIFE to expose as page.api
 */
function loadPage(htmlPath, opts) {
  opts = opts || {};
  const html = fs.readFileSync(htmlPath, "utf8");
  const byId = buildElements(html);
  const record = { alerts: [], pdf: [], blobs: [], clipboard: [] };

  const documentStub = {
    getElementById: (id) => (byId.has(id) ? byId.get(id) : null),
    createElement: (tag) => new StubElement(tag, {}),
    body: new StubElement("body", {}),
    execCommand: () => false,
  };

  // Recorder standing in for jsPDF + AutoTable; the CDN copies are never loaded.
  function PdfDoc() {
    const self = this;
    this.internal = { pageSize: { getWidth: () => 612, getHeight: () => 792 } };
    this.lastAutoTable = { finalY: 200 };
    let size = 10, page = 1;
    ["setFillColor", "rect", "setTextColor", "setFont"].forEach((k) => { self[k] = () => self; });
    this.setFontSize = (n) => { size = n; return self; };
    this.addPage = () => { page += 1; return self; };
    this.text = (t, x, y) => {
      const n = Array.isArray(t) ? t.length : 1;
      record.pdf.push({ text: Array.isArray(t) ? t.join(" ") : String(t), page, y, bottom: y + (n - 1) * size * 1.15 });
      return self;
    };
    // Word wrap at an average Helvetica character width of half the font size: close enough to place blocks.
    this.splitTextToSize = (t, width) => {
      const max = Math.floor(width / (size * 0.5)), lines = [];
      let line = "";
      String(t).split(" ").forEach((w) => {
        if (line && (line + " " + w).length > max) { lines.push(line); line = w; } else line = line ? line + " " + w : w;
      });
      return lines.concat(line);
    };
    this.autoTable = (o) => {
      const flat = (row) => row.map((c) => (c && typeof c === "object" ? String(c.content) : String(c)));
      record.pdf.push({ table: { head: (o.head || []).map(flat), body: (o.body || []).map(flat) }, page, startY: o.startY });
      self.lastAutoTable = { finalY: o.startY + ((o.head || []).length + (o.body || []).length) * 19 };
    };
    this.save = (name) => { record.pdf.push({ save: String(name) }); };
  }

  const sandbox = {
    document: documentStub,
    navigator: {},
    console,
    alert: (msg) => { record.alerts.push(String(msg)); },
    print: () => {},
    jspdf: { jsPDF: PdfDoc },
    Blob: function (parts, o) { this.parts = parts; this.type = o && o.type; },
    URL: {
      createObjectURL: (b) => { record.blobs.push(b.parts.join("")); return "blob:test"; },
      revokeObjectURL: () => {},
    },
    setTimeout,
    clearTimeout,
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);

  for (const s of inlineScripts(html)) {
    let code = s.code;
    if (opts.expose && opts.expose.length) {
      const anchor = /\n([ \t]*)init\(\);[ \t]*\r?\n([ \t]*)\}\)\(\);/;
      if (!anchor.test(code)) throw new Error("page-harness: `init(); })();` anchor not found; cannot expose " + opts.expose.join(", "));
      const api = opts.expose.map((n) => n + ": (typeof " + n + ' === "function" ? ' + n + " : undefined)").join(", ");
      // inserted on the line that already holds `init();`, so reported line numbers still match the HTML
      code = code.replace(anchor, (all, a, b) => "\n" + a + "window.__TEST_API__ = { " + api + " }; init();\n" + b + "})();");
    }
    new vm.Script(code, { filename: htmlPath, lineOffset: s.line - 1 }).runInContext(ctx);
  }

  const need = (id) => {
    if (!byId.has(id)) throw new Error("page has no element with id \"" + id + "\"");
    return byId.get(id);
  };
  return {
    html,
    record,
    api: sandbox.__TEST_API__ || {},
    has: (id) => byId.has(id),
    el: need,
    /** type a value into a control and fire the event a browser would fire (default: input) */
    set(id, value, eventType) {
      const e = need(id);
      e.value = value === null || value === undefined ? "" : String(value);
      e.dispatch(eventType || "input");
    },
    fire: (id, type) => need(id).dispatch(type),
    text: (id) => need(id).textContent,
    rawHtml: (id) => need(id).innerHTML,
    visible(id) {
      const e = need(id);
      return e.style.display !== "none" && !e.classList.contains("hidden");
    },
    /** evaluate an expression in the page's global scope (reaches top-level const/let) */
    evalIn: (expr) => vm.runInContext(expr, ctx),
    stripTags,
  };
}

module.exports = { loadPage, stripTags };
