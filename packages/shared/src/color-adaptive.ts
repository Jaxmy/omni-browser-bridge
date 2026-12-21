import type { AdaptiveThemeTokens } from './protocol.js';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

export interface ColorSample {
  color: RgbColor;
  weight: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function srgbChannelToLinear(channel255: number): number {
  const c = clamp(channel255 / 255, 0, 1);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearChannelToSrgb(linear: number): number {
  const c = clamp(linear, 0, 1);
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(clamp(s * 255, 0, 255));
}

export function rgbToHex({ r, g, b }: RgbColor): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function parseCssColor(input: string | undefined | null): RgbColor | null {
  if (!input) return null;
  const trimmed = input.trim().toLowerCase();
  if (trimmed === 'transparent' || trimmed === 'none') {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  const hexMatch = trimmed.match(/^#([0-9a-f]{3,8})$/i);
  if (hexMatch) {
    const h = hexMatch[1];
    if (h.length === 3) {
      return {
        r: parseInt(h[0] + h[0], 16),
        g: parseInt(h[1] + h[1], 16),
        b: parseInt(h[2] + h[2], 16),
        a: 1,
      };
    }
    if (h.length === 6 || h.length === 8) {
      return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
        a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
      };
    }
  }

  const rgbaMatch = trimmed.match(
    /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.%]+))?\s*\)$/
  );
  if (rgbaMatch) {
    let a = 1;
    if (rgbaMatch[4] !== undefined) {
      a = rgbaMatch[4].endsWith('%')
        ? parseFloat(rgbaMatch[4]) / 100
        : parseFloat(rgbaMatch[4]);
    }
    return {
      r: clamp(Math.round(parseFloat(rgbaMatch[1])), 0, 255),
      g: clamp(Math.round(parseFloat(rgbaMatch[2])), 0, 255),
      b: clamp(Math.round(parseFloat(rgbaMatch[3])), 0, 255),
      a: clamp(a, 0, 1),
    };
  }
  return null;
}

export function rgbToOklch(rgb: RgbColor): { l: number; c: number; h: number } {
  const r = srgbChannelToLinear(rgb.r);
  const g = srgbChannelToLinear(rgb.g);
  const b = srgbChannelToLinear(rgb.b);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  const C = Math.hypot(A, B);
  const H = C < 1e-5 ? 250 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
  return { l: clamp(L, 0, 1), c: Math.max(0, C), h: H };
}

export function oklchToRgb(L: number, C: number, H: number): RgbColor {
  const rad = (H * Math.PI) / 180;
  // Iteratively reduce chroma if out of sRGB gamut so lightness & hue stay true
  let cTry = Math.max(0, C);
  for (let i = 0; i < 8; i++) {
    const a = cTry * Math.cos(rad);
    const b = cTry * Math.sin(rad);

    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.291485548 * b;

    const l = l_ * l_ * l_;
    const m = m_ * m_ * m_;
    const s = s_ * s_ * s_;

    const rLin = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

    if (
      rLin >= -0.002 &&
      rLin <= 1.002 &&
      gLin >= -0.002 &&
      gLin <= 1.002 &&
      bLin >= -0.002 &&
      bLin <= 1.002
    ) {
      return {
        r: linearChannelToSrgb(rLin),
        g: linearChannelToSrgb(gLin),
        b: linearChannelToSrgb(bLin),
        a: 1,
      };
    }
    cTry *= 0.75;
  }

  const gray = linearChannelToSrgb(Math.pow(clamp(L, 0, 1), 3));
  return { r: gray, g: gray, b: gray, a: 1 };
}

export function relativeLuminance(rgb: RgbColor): number {
  const r = srgbChannelToLinear(rgb.r);
  const g = srgbChannelToLinear(rgb.g);
  const b = srgbChannelToLinear(rgb.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(fg: RgbColor, bg: RgbColor): number {
  const y1 = relativeLuminance(fg);
  const y2 = relativeLuminance(bg);
  const lighter = Math.max(y1, y2);
  const darker = Math.min(y1, y2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Aggregates weighted DOM computed-style samples or downsampled pixel clusters
 * into a single dominant background RGB color.
 */
export function aggregateDominantColor(
  samples: ColorSample[],
  fallbackDarkMode = false
): RgbColor {
  const valid = samples.filter((s) => (s.color.a ?? 1) >= 0.25 && s.weight > 0);
  if (valid.length === 0) {
    return fallbackDarkMode
      ? { r: 17, g: 20, b: 26, a: 1 }
      : { r: 245, g: 246, b: 248, a: 1 };
  }

  // Bucket into quantized bins (24-step RGB) to pick dominant background cluster rather than blurred average
  const buckets = new Map<
    string,
    { weight: number; rSum: number; gSum: number; bSum: number }
  >();
  for (const s of valid) {
    const alpha = s.color.a ?? 1;
    const w = s.weight * alpha;
    const key = `${Math.round(s.color.r / 24)}:${Math.round(s.color.g / 24)}:${Math.round(s.color.b / 24)}`;
    const prev = buckets.get(key) ?? { weight: 0, rSum: 0, gSum: 0, bSum: 0 };
    prev.weight += w;
    prev.rSum += s.color.r * w;
    prev.gSum += s.color.g * w;
    prev.bSum += s.color.b * w;
    buckets.set(key, prev);
  }

  let best = { weight: -1, rSum: 0, gSum: 0, bSum: 0 };
  for (const b of buckets.values()) {
    if (b.weight > best.weight) best = b;
  }

  return {
    r: Math.round(best.rSum / best.weight),
    g: Math.round(best.gSum / best.weight),
    b: Math.round(best.bSum / best.weight),
    a: 1,
  };
}

function solveAccessibleForeground(
  bg: RgbColor,
  polarity: 'dark' | 'light',
  hue: number,
  chroma: number,
  minRatio: number,
  initialLightness: number
): RgbColor {
  let l = initialLightness;
  const step = polarity === 'dark' ? 0.025 : -0.025;
  for (let i = 0; i < 36; i++) {
    const candidate = oklchToRgb(clamp(l, 0.04, 0.985), chroma, hue);
    if (contrastRatio(candidate, bg) >= minRatio) {
      return candidate;
    }
    l += step;
  }
  return polarity === 'dark'
    ? { r: 245, g: 247, b: 250, a: 1 }
    : { r: 16, g: 18, b: 23, a: 1 };
}

/**
 * Synthesizes CLI-Agent-aligned adaptive theme tokens from a webpage's dominant color.
 * Prevents harsh black/white mismatch and clamps neon saturation to soothing low-chroma OKLCH surfaces.
 */
export function synthesizeAdaptiveTheme(
  pageDominantRgb: RgbColor,
  pageAccentRgb?: RgbColor | null
): AdaptiveThemeTokens {
  const baseOklch = rgbToOklch(pageDominantRgb);

  // Determine visual polarity: mid-tone pages (<0.55) adopt comfortable low-glare dark slate
  const polarity: 'dark' | 'light' = baseOklch.l < 0.55 ? 'dark' : 'light';

  // Preserve page hue atmosphere while clamping chroma strictly to anti-glare range
  const hue = baseOklch.h;
  const surfaceChroma =
    baseOklch.c < 0.006 ? 0.006 : clamp(baseOklch.c * 0.35, 0.008, 0.032);

  let lPanel: number;
  let lSurface: number;
  let lCode: number;
  let lElevated: number;

  if (polarity === 'dark') {
    lPanel = clamp(baseOklch.l < 0.45 ? baseOklch.l + 0.03 : 0.22, 0.15, 0.24);
    lSurface = clamp(lPanel + 0.035, 0.185, 0.28);
    lCode = clamp(lPanel - 0.03, 0.11, 0.2);
    lElevated = clamp(lPanel + 0.065, 0.22, 0.32);
  } else {
    // Suppress pure #FFFFFF glare: cap panel lightness at 0.962
    lPanel = clamp(baseOklch.l - 0.025, 0.92, 0.962);
    lSurface = clamp(lPanel - 0.03, 0.885, 0.935);
    lCode = clamp(lPanel - 0.048, 0.865, 0.918);
    lElevated = clamp(lPanel + 0.018, 0.94, 0.98);
  }

  const bgPanelRgb = oklchToRgb(lPanel, surfaceChroma, hue);
  const bgSurfaceRgb = oklchToRgb(lSurface, surfaceChroma, hue);
  const bgCodeRgb = oklchToRgb(lCode, surfaceChroma * 0.9, hue);
  const bgElevatedRgb = oklchToRgb(lElevated, surfaceChroma, hue);

  const borderSubtleRgb = oklchToRgb(
    polarity === 'dark' ? clamp(lPanel + 0.1, 0.25, 0.36) : clamp(lPanel - 0.11, 0.78, 0.85),
    surfaceChroma * 0.8,
    hue
  );
  const borderStrongRgb = oklchToRgb(
    polarity === 'dark' ? clamp(lPanel + 0.18, 0.34, 0.46) : clamp(lPanel - 0.2, 0.68, 0.76),
    surfaceChroma,
    hue
  );

  // Enforce WCAG AA/AAA foreground contrast against bgPanel and bgSurface
  const worstBgForContrast =
    polarity === 'dark' ? bgElevatedRgb : bgCodeRgb;

  const fgPrimaryRgb = solveAccessibleForeground(
    worstBgForContrast,
    polarity,
    hue,
    surfaceChroma * 0.4,
    7.0,
    polarity === 'dark' ? 0.91 : 0.19
  );
  const fgSecondaryRgb = solveAccessibleForeground(
    worstBgForContrast,
    polarity,
    hue,
    surfaceChroma * 0.5,
    5.5,
    polarity === 'dark' ? 0.8 : 0.32
  );
  const fgMutedRgb = solveAccessibleForeground(
    bgPanelRgb,
    polarity,
    hue,
    surfaceChroma * 0.5,
    4.6,
    polarity === 'dark' ? 0.68 : 0.44
  );

  const accentHue = pageAccentRgb ? rgbToOklch(pageAccentRgb).h : (baseOklch.c > 0.03 ? hue : 245);
  const accentRgb = solveAccessibleForeground(
    bgPanelRgb,
    polarity,
    accentHue,
    0.13,
    4.5,
    polarity === 'dark' ? 0.76 : 0.46
  );
  const accentSoftRgb = oklchToRgb(
    polarity === 'dark' ? clamp(lPanel + 0.08, 0.22, 0.32) : clamp(lPanel - 0.07, 0.84, 0.9),
    0.045,
    accentHue
  );

  return {
    polarity,
    pageHex: rgbToHex(pageDominantRgb),
    oklch: {
      l: Number(baseOklch.l.toFixed(3)),
      c: Number(baseOklch.c.toFixed(3)),
      h: Number(baseOklch.h.toFixed(1)),
    },
    bgPanel: rgbToHex(bgPanelRgb),
    bgSurface: rgbToHex(bgSurfaceRgb),
    bgCode: rgbToHex(bgCodeRgb),
    bgElevated: rgbToHex(bgElevatedRgb),
    borderSubtle: rgbToHex(borderSubtleRgb),
    borderStrong: rgbToHex(borderStrongRgb),
    fgPrimary: rgbToHex(fgPrimaryRgb),
    fgSecondary: rgbToHex(fgSecondaryRgb),
    fgMuted: rgbToHex(fgMutedRgb),
    accentCli: rgbToHex(accentRgb),
    accentSoft: rgbToHex(accentSoftRgb),
    statusOk: polarity === 'dark' ? '#4ade80' : '#15803d',
    statusWarn: polarity === 'dark' ? '#fbbf24' : '#b45309',
    statusDanger: polarity === 'dark' ? '#f87171' : '#b91c1c',
    contrastRatioPrimary: Number(contrastRatio(fgPrimaryRgb, bgPanelRgb).toFixed(2)),
    contrastRatioMuted: Number(contrastRatio(fgMutedRgb, bgPanelRgb).toFixed(2)),
  };
}

export function themeTokensToCssVars(tokens: AdaptiveThemeTokens): Record<string, string> {
  return {
    '--ob-bg-panel': tokens.bgPanel,
    '--ob-bg-surface': tokens.bgSurface,
    '--ob-bg-code': tokens.bgCode,
    '--ob-bg-elevated': tokens.bgElevated,
    '--ob-border-subtle': tokens.borderSubtle,
    '--ob-border-strong': tokens.borderStrong,
    '--ob-fg-primary': tokens.fgPrimary,
    '--ob-fg-secondary': tokens.fgSecondary,
    '--ob-fg-muted': tokens.fgMuted,
    '--ob-accent-cli': tokens.accentCli,
    '--ob-accent-soft': tokens.accentSoft,
    '--ob-status-ok': tokens.statusOk,
    '--ob-status-warn': tokens.statusWarn,
    '--ob-status-danger': tokens.statusDanger,
  };
}
