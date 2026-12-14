// v2.0 魔导书金丝琉璃 · 五主角魔晶主色 (docs/136 §5 grimoire material).
//
// Direction A (Grimoire Filigree) keeps one antique-bronze frame for every
// hero; direction C's Psypher crystal tints ride on top so the same pad
// reads as Gwen's polar ice, Cornelius' crimson, Mercedes' jade, Oswald's
// shadow violet or Velvet's ember gold without swapping any art.
//
// The palette is exposed as CSS variables on `document.body`, so both the
// touch layer (inside #touch) and the contextual capsules appended to body
// inherit it. Callers only call `applyBookTheme(charId)`; an unknown or empty
// id resolves to gwen and the hero name is echoed back.
//
// Wooden rule: no per-frame calls. The write is idempotent and skipped when
// the same hero is already applied, so game.js can safely call it on every
// hero switch or room enter.

const BOOK = Object.freeze({
  gwen: {
    accent: "#8fd8ff", glow: "rgba(127,212,255,.52)", deep: "#0d2436",
    gem2: "#9f86ff", gold: "#ecd08a",
  },
  cornelius: {
    accent: "#ff8496", glow: "rgba(255,132,150,.5)", deep: "#30131b",
    gem2: "#f3be72", gold: "#ecc98c",
  },
  mercedes: {
    accent: "#8ce89a", glow: "rgba(140,232,154,.5)", deep: "#112d1d",
    gem2: "#f3d87a", gold: "#e9d495",
  },
  oswald: {
    accent: "#c496ff", glow: "rgba(196,150,255,.54)", deep: "#241634",
    gem2: "#7a9dff", gold: "#e2c47e",
  },
  velvet: {
    accent: "#ffb570", glow: "rgba(255,181,112,.56)", deep: "#311509",
    gem2: "#ff7474", gold: "#f0c884",
  },
});
const DEFAULT_HERO = "gwen";

let appliedHero = null;
let appliedRoot = null;

function normalize(heroId) {
  const key = String(heroId ?? "").trim().toLowerCase();
  return BOOK[key] ? key : DEFAULT_HERO;
}

// Public palette table (read-only) for any UI that needs the raw values.
export const BOOK_THEMES = BOOK;

export function resolveBookTheme(heroId) {
  return normalize(heroId);
}

// Apply one hero's crystal palette to body CSS variables. Safe in tests and
// worker-like environments without a DOM: it resolves the hero and returns
// the key without touching anything.
export function applyBookTheme(heroId) {
  const hero = normalize(heroId);
  if (typeof document === "undefined" || !document.body) return hero;
  const root = document.body;
  if (hero === appliedHero && root === appliedRoot) return hero;
  const t = BOOK[hero];
  root.style.setProperty("--book-accent", t.accent);
  root.style.setProperty("--book-glow", t.glow);
  root.style.setProperty("--book-deep", t.deep);
  root.style.setProperty("--book-gem2", t.gem2);
  root.style.setProperty("--book-gold", t.gold);
  root.dataset.bookTheme = hero;
  appliedHero = hero;
  appliedRoot = root;
  return hero;
}
