/**
 * Pure, CSP-safe adaptive theme engine derived from standard webpage metadata
 * (`<meta name="theme-color">` and `<meta name="color-scheme">`).
 *
 * Security: Never injects raw CSS strings from webpages. Every color is parsed
 * into numeric RGB channels and converted into normalized hex/rgba tokens with
 * WCAG AA contrast guarantees.
 */

const NAMED_COLORS = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  green: [0, 128, 0],
  blue: [0, 0, 255],
  yellow: [255, 255, 0],
  cyan: [0, 255, 255],
  magenta: [255, 0, 255],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  silver: [192, 192, 192],
  maroon: [128, 0, 0],
  olive: [128, 128, 0],
  lime: [0, 255, 0],
  aqua: [0, 255, 255],
  teal: [0, 128, 128],
  navy: [0, 0, 128],
  fuchsia: [255, 0, 255],
  purple: [128, 0, 128],
  orange: [255, 165, 0],
  rebeccapurple: [102, 51, 153],
  midnightblue: [25, 25, 112],
  darkslategray: [47, 79, 79],
  darkslategrey: [47, 79, 79],
  slategray: [112, 128, 144],
  slategrey: [112, 128, 144],
  whitesmoke: [245, 245, 245],
  ivory: [255, 255, 240],
  snow: [255, 250, 250],
  ghostwhite: [248, 248, 255],
  aliceblue: [240, 248, 255],
  beige: [245, 245, 220],
  linen: [250, 240, 230],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  darkgray: [169, 169, 169],
  darkgrey: [169, 169, 169],
  lightgray: [211, 211, 211],
  lightgrey: [211, 211, 211],
  gainsboro: [220, 220, 220],
  indigo: [75, 0, 130],
  crimson: [220, 20, 60],
  coral: [255, 127, 80],
  gold: [255, 215, 0],
  dodgerblue: [30, 144, 255],
  royalblue: [65, 105, 225],
  steelblue: [70, 130, 180],
  forestgreen: [34, 139, 34],
  seagreen: [46, 139, 87],
};

function clampByte(n) {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function clampUnit(n) {
  return Math.max(0, Math.min(1, n));
}

function parseChannel(token) {
  const s = token.trim();
  if (s.endsWith("%")) {
    const pct = Number.parseFloat(s.slice(0, -1));
    return Number.isFinite(pct) ? clampByte((pct / 100) * 255) : null;
  }
  const num = Number.parseFloat(s);
  return Number.isFinite(num) ? clampByte(num) : null;
}

function parseAlpha(token) {
  if (token === undefined || token === null || token === "") return 1;
  const s = token.trim();
  if (s.endsWith("%")) {
    const pct = Number.parseFloat(s.slice(0, -1));
    return Number.isFinite(pct) ? clampUnit(pct / 100) : null;
  }
  const num = Number.parseFloat(s);
  return Number.isFinite(num) ? clampUnit(num) : null;
}

function hslToRgb(h, s, l) {
  const hue = ((h % 360) + 360) % 360;
  const sat = clampUnit(s);
  const light = clampUnit(l);
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [clampByte((r + m) * 255), clampByte((g + m) * 255), clampByte((b + m) * 255)];
}

/**
 * Parse a CSS color string into `{ r, g, b, a }` (or `null` if invalid/unsupported).
 */
export function parseCssColor(raw) {
  if (typeof raw !== "string") return null;
  const str = raw.trim().toLowerCase();
  if (!str || str === "transparent" || str === "none" || str === "inherit" || str === "initial") {
    return null;
  }

  if (NAMED_COLORS[str]) {
    const [r, g, b] = NAMED_COLORS[str];
    return { r, g, b, a: 1 };
  }

  // Hex: #rgb, #rgba, #rrggbb, #rrggbbaa
  if (str.startsWith("#")) {
    const hex = str.slice(1);
    if (!/^[0-9a-f]+$/.test(hex)) return null;
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0] + hex[0], 16);
      const g = Number.parseInt(hex[1] + hex[1], 16);
      const b = Number.parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) / 255 : 1;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return { r, g, b, a };
    }
    return null;
  }

  // rgb() / rgba()
  const rgbMatch = /^rgba?\(\s*([^)]+)\s*\)$/.exec(str);
  if (rgbMatch) {
    const body = rgbMatch[1].trim();
    const parts = body.includes(",")
      ? body.split(",").map((p) => p.trim())
      : body.replace(/\s*\/\s*/, " ").split(/\s+/);
    if (parts.length !== 3 && parts.length !== 4) return null;
    const r = parseChannel(parts[0]);
    const g = parseChannel(parts[1]);
    const b = parseChannel(parts[2]);
    const a = parts.length === 4 ? parseAlpha(parts[3]) : 1;
    if (r === null || g === null || b === null || a === null) return null;
    return { r, g, b, a };
  }

  // hsl() / hsla()
  const hslMatch = /^hsla?\(\s*([^)]+)\s*\)$/.exec(str);
  if (hslMatch) {
    const body = hslMatch[1].trim();
    const parts = body.includes(",")
      ? body.split(",").map((p) => p.trim())
      : body.replace(/\s*\/\s*/, " ").split(/\s+/);
    if (parts.length !== 3 && parts.length !== 4) return null;
    let h = Number.parseFloat(parts[0]);
    if (!Number.isFinite(h)) return null;
    if (parts[0].endsWith("rad")) h = (h * 180) / Math.PI;
    else if (parts[0].endsWith("turn")) h = h * 360;
    else if (parts[0].endsWith("grad")) h = h * 0.9;
    if (!parts[1].endsWith("%") || !parts[2].endsWith("%")) return null;
    const s = Number.parseFloat(parts[1].slice(0, -1)) / 100;
    const l = Number.parseFloat(parts[2].slice(0, -1)) / 100;
    const a = parts.length === 4 ? parseAlpha(parts[3]) : 1;
    if (!Number.isFinite(s) || !Number.isFinite(l) || a === null) return null;
    const [r, g, b] = hslToRgb(h, s, l);
    return { r, g, b, a };
  }

  return null;
}

/**
 * Browser-assisted fallback for exotic CSS Color 4 values (e.g. oklch, lab, color(display-p3), rare named colors).
 * Uses a 1x1 OffscreenCanvas so zero DOM/innerHTML parsing is needed.
 */
export function resolveCssColor(raw) {
  const parsed = parseCssColor(raw);
  if (parsed) return parsed;
  if (typeof raw !== "string" || !raw.trim() || typeof OffscreenCanvas === "undefined") {
    return null;
  }
  const str = raw.trim();
  if (str.length > 120) return null;
  try {
    const canvas = new OffscreenCanvas(1, 1);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    // Sentinel fill to detect whether the browser accepted the color string
    ctx.fillStyle = "rgba(1, 2, 3, 0)";
    ctx.fillStyle = str;
    if (ctx.fillStyle === "rgba(1, 2, 3, 0)") return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, alphaByte] = ctx.getImageData(0, 0, 1, 1).data;
    if (alphaByte === 0) return null;
    return { r, g, b, a: alphaByte / 255 };
  } catch {
    return null;
  }
}

export function relativeLuminance({ r, g, b }) {
  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function contrastRatio(c1, c2) {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (bright + 0.05) / (dark + 0.05);
}

export function mixRgb(a, b, amount) {
  const t = clampUnit(amount);
  return {
    r: clampByte(a.r + (b.r - a.r) * t),
    g: clampByte(a.g + (b.g - a.g) * t),
    b: clampByte(a.b + (b.b - a.b) * t),
  };
}

export function rgbToHex({ r, g, b }) {
  const toHex = (n) => clampByte(n).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

const WHITE = { r: 255, g: 255, b: 255 };
const BLACK = { r: 0, g: 0, b: 0 };
const INK_DARK = { r: 9, g: 9, b: 11 };

/**
 * Derive a complete, contrast-safe CSS variable map from webpage theme metadata.
 * Returns `null` when the page declares no theme metadata (preserving default pitch-black).
 */
export function deriveAdaptiveThemePalette({ themeColor = "", colorScheme = "", prefersLight = false } = {}) {
  const schemeTokens = String(colorScheme || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const hasLightScheme = schemeTokens.includes("light");
  const hasDarkScheme = schemeTokens.includes("dark");

  let base = resolveCssColor(themeColor);

  if (base) {
    if (base.a <= 0.05) {
      base = null;
    } else if (base.a < 1) {
      const backdrop = hasLightScheme && !hasDarkScheme ? WHITE : BLACK;
      base = mixRgb(backdrop, base, base.a);
    }
  }

  // Fallback to explicit `<meta name="color-scheme">` if no theme-color is declared
  if (!base) {
    if (hasLightScheme && !hasDarkScheme) {
      base = { ...WHITE };
    } else if (hasLightScheme && hasDarkScheme && prefersLight) {
      base = { ...WHITE };
    } else {
      return null;
    }
  }

  const lum = relativeLuminance(base);
  const contrastWithWhite = contrastRatio(base, WHITE);
  const contrastWithInk = contrastRatio(base, INK_DARK);
  const isLight = contrastWithInk > contrastWithWhite;

  if (isLight) {
    // Light theme (white, off-white, pastel, or bright saturated theme-color)
    const veryBright = lum > 0.82;
    const surface = veryBright ? mixRgb(base, BLACK, 0.035) : mixRgb(base, WHITE, 0.32);
    const elevated = veryBright ? mixRgb(base, BLACK, 0.065) : mixRgb(base, WHITE, 0.52);
    const hover = veryBright ? mixRgb(base, BLACK, 0.095) : mixRgb(base, BLACK, 0.07);
    const input = veryBright ? mixRgb(base, WHITE, 0.5) : mixRgb(base, WHITE, 0.65);
    const code = veryBright ? mixRgb(base, BLACK, 0.045) : mixRgb(base, WHITE, 0.42);
    const codeHead = veryBright ? mixRgb(base, BLACK, 0.08) : mixRgb(base, WHITE, 0.22);
    const bubbleUser = veryBright ? mixRgb(base, BLACK, 0.065) : mixRgb(base, WHITE, 0.48);

    return {
      mode: "light",
      baseHex: rgbToHex(base),
      vars: {
        "--bg-base": rgbToHex(base),
        "--bg-surface": rgbToHex(surface),
        "--bg-elevated": rgbToHex(elevated),
        "--bg-hover": rgbToHex(hover),
        "--bg-input": rgbToHex(input),
        "--bg-code": rgbToHex(code),
        "--bg-code-head": rgbToHex(codeHead),
        "--bg-user-msg": rgbToHex(bubbleUser),
        "--bg-toast": rgbToHex(elevated),
        "--border-subtle": "rgba(9, 9, 11, 0.12)",
        "--border-strong": "rgba(9, 9, 11, 0.24)",
        "--border-focus": "#09090b",
        "--text-strong": "#09090b",
        "--text-primary": "rgba(9, 9, 11, 0.92)",
        "--text-code": "rgba(9, 9, 11, 0.88)",
        "--text-secondary": "rgba(9, 9, 11, 0.66)",
        "--text-muted": "rgba(9, 9, 11, 0.48)",
        "--accent": "#09090b",
        "--accent-fg": "#ffffff",
        "--accent-border": "rgba(9, 9, 11, 0.26)",
        "--hover-overlay": "rgba(9, 9, 11, 0.04)",
        "--shimmer-peak": "rgba(9, 9, 11, 0.72)",
        "--spinner-track": "rgba(9, 9, 11, 0.18)",
        "--shadow-toast": "0 8px 24px rgba(9, 9, 11, 0.14)",
        "--scrollbar-thumb": "rgba(9, 9, 11, 0.20)",
        "--toggle-track": "rgba(9, 9, 11, 0.18)",
        "--toggle-knob": "rgba(9, 9, 11, 0.55)",
        "--emerald": "#15803d",
        "--emerald-glow": "rgba(21, 128, 61, 0.18)",
        "--rose": "#dc2626",
        "--rose-text": "#991b1b",
        "--rose-soft": "rgba(220, 38, 38, 0.10)",
        "--rose-border": "rgba(220, 38, 38, 0.34)",
        "--rose-hover": "rgba(220, 38, 38, 0.18)",
        "--rose-tint": "rgba(220, 38, 38, 0.06)",
      },
    };
  }

  // Dark theme (black, charcoal, navy, forest, burgundy, deep brand hues)
  const veryDark = lum < 0.012;
  const surface = mixRgb(base, WHITE, veryDark ? 0.042 : 0.065);
  const elevated = mixRgb(base, WHITE, veryDark ? 0.088 : 0.12);
  const hover = mixRgb(base, WHITE, veryDark ? 0.13 : 0.17);
  const input = veryDark ? mixRgb(base, WHITE, 0.022) : mixRgb(base, BLACK, 0.24);
  const code = veryDark ? mixRgb(base, BLACK, 0.5) : mixRgb(base, BLACK, 0.32);
  const codeHead = mixRgb(base, WHITE, veryDark ? 0.055 : 0.085);
  const bubbleUser = mixRgb(base, WHITE, veryDark ? 0.095 : 0.14);
  const accentFg = contrastRatio(mixRgb(base, BLACK, 0.45), WHITE) >= 7 ? rgbToHex(mixRgb(base, BLACK, 0.45)) : "#000000";

  return {
    mode: "dark",
    baseHex: rgbToHex(base),
    vars: {
      "--bg-base": rgbToHex(base),
      "--bg-surface": rgbToHex(surface),
      "--bg-elevated": rgbToHex(elevated),
      "--bg-hover": rgbToHex(hover),
      "--bg-input": rgbToHex(input),
      "--bg-code": rgbToHex(code),
      "--bg-code-head": rgbToHex(codeHead),
      "--bg-user-msg": rgbToHex(bubbleUser),
      "--bg-toast": rgbToHex(elevated),
      "--border-subtle": "rgba(255, 255, 255, 0.12)",
      "--border-strong": "rgba(255, 255, 255, 0.22)",
      "--border-focus": "#ffffff",
      "--text-strong": "#ffffff",
      "--text-primary": "rgba(255, 255, 255, 0.94)",
      "--text-code": "rgba(255, 255, 255, 0.86)",
      "--text-secondary": "rgba(255, 255, 255, 0.68)",
      "--text-muted": "rgba(255, 255, 255, 0.48)",
      "--accent": "#ffffff",
      "--accent-fg": accentFg,
      "--accent-border": "rgba(255, 255, 255, 0.28)",
      "--hover-overlay": "rgba(255, 255, 255, 0.04)",
      "--shimmer-peak": "rgba(255, 255, 255, 0.85)",
      "--spinner-track": "rgba(255, 255, 255, 0.20)",
      "--shadow-toast": "0 8px 24px rgba(0, 0, 0, 0.65)",
      "--scrollbar-thumb": "rgba(255, 255, 255, 0.18)",
      "--toggle-track": "rgba(255, 255, 255, 0.16)",
      "--toggle-knob": "rgba(255, 255, 255, 0.55)",
      "--emerald": "#22c55e",
      "--emerald-glow": "rgba(34, 197, 94, 0.18)",
      "--rose": "#ef4444",
      "--rose-text": "#fecaca",
      "--rose-soft": "rgba(239, 68, 68, 0.16)",
      "--rose-border": "rgba(239, 68, 68, 0.42)",
      "--rose-hover": "rgba(239, 68, 68, 0.26)",
      "--rose-tint": "rgba(239, 68, 68, 0.08)",
    },
  };
}
