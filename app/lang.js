// Sprache der Oberfläche. Deutsch steht im Code, app/en.json enthält die Übersetzungen dazu.
// Fehlt eine, bleibt der deutsche Text stehen. Sprache und Wörter liefert der Server über /api/lang.js.
export const lang = window.LANG || "de";
const words = window.WORDS || {};

const fill = (text, values) => text.replace(/\{(\d)\}/g, (all, n) => (n in values ? values[n] : all));

// t("Text") oder t`Text mit ${Wert}`
export function t(first, ...values) {
  if (!Array.isArray(first)) return words[first] ?? first;
  const key = first.reduce((text, part, i) => text + `{${i - 1}}` + part);
  return fill(words[key] ?? key, values);
}
export const decimal = (n) => (lang === "de" ? String(n).replace(".", ",") : String(n));

// ---------- HTML übersetzen ----------

const clean = (s) => s.replace(/\s+/g, " ").trim();
const LETTERS = /[A-Za-zÄÖÜäöü]{2}/;
const state = (s) => s.replace(/^Zustand (\d+)$/, (_, n) => fill(words["Zustand {0}"] ?? "Zustand {0}", [n]));
const word = (s) => words[s] ?? state(s);

function translate(root) {
  for (const el of root.querySelectorAll("*")) {
    for (const a of ["aria-label", "placeholder", "title", "alt", "data-win", "data-mac"]) {
      const value = el.getAttribute(a);
      if (value) el.setAttribute(a, word(value));
    }
  }
  const walk = (el) => {
    if (/^(STYLE|SCRIPT)$/.test(el.tagName)) return;
    if (el.tagName === "TEMPLATE") return translate(el.content);
    // Absätze mit Hervorhebungen und Links am Stück, damit der Satzbau stimmen kann
    const text = [...el.childNodes].some((c) => c.nodeType === 3 && LETTERS.test(c.data));
    if (text && el.children.length && !el.querySelector("[id],[data-key],input,select,button,output,ul,ol,details,div,p")) {
      const found = words[clean(el.innerHTML)];
      if (found) return (el.innerHTML = found);
    }
    for (const c of el.childNodes) {
      if (c.nodeType === 1) walk(c);
      else if (c.nodeType === 3 && LETTERS.test(c.data)) {
        const inner = clean(c.data);
        const found = word(inner);
        if (found !== inner) c.data = c.data.match(/^\s*/)[0] + found + c.data.match(/\s*$/)[0];
      }
    }
  };
  for (const c of root.children) walk(c);
}
if (lang !== "de") translate(document.documentElement);
document.documentElement.style.visibility = ""; // /api/lang.js versteckt die Seite, damit kein deutscher Text aufblitzt
