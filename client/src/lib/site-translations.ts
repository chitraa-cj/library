import { useEffect, useSyncExternalStore } from "react";

/**
 * Machine translations of the site's own content: grantha names, authors,
 * categories, introductions, hierarchy titles, acharya names and bios, mutt
 * content and UI strings missing from translations.ts.
 *
 * Written by the CMS (`npm run hermex:site-content` / the portal queue) into the
 * CMS `site_translations` table; served per language at /i18n/<locale>.json and fetched only when a
 * reader picks that language, so the home page bundle does not grow with it.
 * Hand-written entries in translations.ts / content-translations.ts always win.
 */
type SiteDict = { ui?: Record<string, string>; text?: Record<string, string> };

const dicts = new Map<string, SiteDict>();
const requested = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

function load(locale: string): void {
  if (locale === "en" || requested.has(locale)) return;
  requested.add(locale);
  fetch(`/i18n/${locale}.json`, { cache: "no-cache" })
    .then((r) => (r.ok ? r.json() : null))
    .then((d: SiteDict | null) => {
      if (!d) return;
      dicts.set(locale, d);
      version++;
      listeners.forEach((l) => l());
    })
    // A language with no generated file (or the SPA fallback page) just stays English.
    .catch(() => {});
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const getVersion = () => version;

export function siteText(locale: string, text: string): string | undefined {
  return dicts.get(locale)?.text?.[text.trim()];
}

export function siteUi(locale: string, key: string): string | undefined {
  return dicts.get(locale)?.ui?.[key];
}

// ─────────────────────────────────────────────────────────── on-screen text swap
// Hard-coded English in the components (home page, book landing pages, breadcrumbs,
// sidebar, labels) is translated where it is shown: any text node — or placeholder /
// title / aria-label — whose whole text is a key of the language's "text" dictionary is
// swapped for its translation, and swapped back for English. Only exact matches change,
// so verse text and anything already translated is never touched. Opt an element out
// with translate="no" or data-no-translate.
const SKIP = "script,style,textarea,code,pre,[translate=no],[data-no-translate]";
const ATTRS = ["placeholder", "title", "aria-label"];
const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const shownText = new WeakMap<Text, { orig: string; shown: string }>();
const shownAttr = new WeakMap<Element, Map<string, { orig: string; shown: string }>>();
let domLocale = "en";
let observer: MutationObserver | null = null;

function translated(orig: string): string {
  const key = norm(orig);
  if (domLocale === "en" || !/[A-Za-z]/.test(key)) return orig;
  const tr = dicts.get(domLocale)?.text?.[key];
  if (!tr) return orig;
  return (orig.match(/^\s*/)?.[0] ?? "") + tr + (orig.match(/\s*$/)?.[0] ?? "");
}

function swapText(node: Text): void {
  if (!node.parentElement || node.parentElement.closest(SKIP)) return;
  const value = node.nodeValue ?? "";
  const rec = shownText.get(node);
  // Our own earlier swap → keep its English original; anything else is new English from React.
  const orig = rec && value === rec.shown ? rec.orig : value;
  const next = translated(orig);
  shownText.set(node, { orig, shown: next });
  if (value !== next) node.nodeValue = next;
}

function swapAttrs(el: Element): void {
  if (el.closest(SKIP)) return;
  for (const name of ATTRS) {
    const value = el.getAttribute(name);
    if (value == null) continue;
    let recs = shownAttr.get(el);
    const rec = recs?.get(name);
    const orig = rec && value === rec.shown ? rec.orig : value;
    const next = translated(orig);
    if (!recs) shownAttr.set(el, (recs = new Map()));
    recs.set(name, { orig, shown: next });
    if (value !== next) el.setAttribute(name, next);
  }
}

function swapTree(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) return swapText(root as Text);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  swapAttrs(root as Element);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) swapText(n as Text);
    else swapAttrs(n as Element);
  }
}

function applyDom(): void {
  if (typeof document === "undefined") return;
  if (!observer) {
    // Nothing to swap while English and nothing was swapped yet.
    if (domLocale === "en") return;
    observer = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === "characterData") swapText(r.target as Text);
        else if (r.type === "attributes") swapAttrs(r.target as Element);
        else r.addedNodes.forEach(swapTree);
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  swapTree(document.body);
}

/** Translate the page's hard-coded English for `locale` (call once, at the app root). */
export function useDomTranslation(locale: string): void {
  const v = useSyncExternalStore(subscribe, getVersion, getVersion);
  useEffect(() => {
    domLocale = locale;
    applyDom();
  }, [locale, v]);
}

/** Loads the locale's file and re-renders the caller once it arrives. */
export function useSiteTranslations(locale: string): void {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  useEffect(() => load(locale), [locale]);
}
