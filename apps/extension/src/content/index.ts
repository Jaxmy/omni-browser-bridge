import {
  MAX_ELEMENT_MANIFEST_COUNT,
  aggregateDominantColor,
  buildSemanticFingerprint,
  computeLassoBoundingBox,
  computeRegionOverlapScore,
  parseCssColor,
  scoreFingerprintSimilarity,
  synthesizeAdaptiveTheme,
  themeTokensToCssVars,
  type AdaptiveThemeTokens,
  type BoundingBox,
  type ColorSample,
  type ElementManifestItem,
  type MutationUndoEntry,
  type Point2D,
} from '@omnibridge/shared';

declare global {
  interface Window {
    __OMNIBRIDGE_CS_LOADED__?: boolean;
  }
}

if (!window.__OMNIBRIDGE_CS_LOADED__) {
  window.__OMNIBRIDGE_CS_LOADED__ = true;
  initOmniBridgeContentEngine();
}

function initOmniBridgeContentEngine(): void {
  const HOST_ID = 'omnibridge-shadow-host';
  const hostEl = document.createElement('div');
  hostEl.id = HOST_ID;
  hostEl.setAttribute('data-omnibridge-ignore', 'true');
  hostEl.style.cssText =
    'all: initial !important; position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; pointer-events: none !important; z-index: 2147483646 !important;';
  (document.documentElement || document.body).appendChild(hostEl);

  const shadow = hostEl.attachShadow({ mode: 'closed' });

  const rootContainer = document.createElement('div');
  rootContainer.className = 'ob-root';
  shadow.appendChild(rootContainer);

  const styleEl = document.createElement('style');
  styleEl.textContent = `
    .ob-root {
      --ob-bg-panel: #1a1c20;
      --ob-bg-surface: #22252a;
      --ob-bg-code: #141619;
      --ob-bg-elevated: #2a2e35;
      --ob-border-subtle: rgba(255, 255, 255, 0.1);
      --ob-border-strong: rgba(255, 255, 255, 0.18);
      --ob-fg-primary: #eceef2;
      --ob-fg-secondary: #b8bec8;
      --ob-fg-muted: #88909d;
      --ob-accent-cli: #4d9eff;
      --ob-accent-soft: rgba(77, 158, 255, 0.16);
      --ob-status-ok: #57ab5a;
      --ob-status-warn: #d4a72c;
      --ob-status-danger: #e5534b;
      font-family: "Google Sans Flex", "Google Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      color: var(--ob-fg-primary);
      -webkit-font-smoothing: antialiased;
    }

    /* Zero-Filter Lasso Layer: NO full-page gray backdrop, NO top banner! */
    .ob-lasso-layer {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      pointer-events: none;
      display: none;
      background: transparent !important;
    }
    .ob-lasso-layer.active {
      display: block;
      pointer-events: auto;
      cursor: crosshair;
      background: transparent !important;
    }

    /* Minimal Antigravity-styled Floating Selection Input Pill */
    .ob-prompt-bar {
      position: fixed;
      width: 340px;
      padding: 6px 6px 6px 12px;
      border-radius: 22px;
      background: var(--ob-bg-panel);
      border: 1px solid var(--ob-border-strong);
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.26);
      pointer-events: auto;
      display: none;
      align-items: center;
      gap: 6px;
      transition: background-color 220ms ease, border-color 220ms ease;
    }
    .ob-prompt-bar.visible {
      display: flex;
    }
    .ob-prompt-input {
      flex: 1;
      border: none;
      background: transparent;
      color: var(--ob-fg-primary);
      font-family: inherit;
      font-size: 13px;
      outline: none;
    }
    .ob-prompt-input::placeholder {
      color: var(--ob-fg-muted);
    }
    .ob-send-circle {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      border: none;
      background: var(--ob-fg-primary);
      color: var(--ob-bg-panel);
      display: grid;
      place-items: center;
      cursor: pointer;
      flex-shrink: 0;
      padding: 0;
      transition: opacity 150ms ease, transform 120ms ease;
    }
    .ob-send-circle:hover {
      opacity: 0.9;
      transform: scale(1.04);
    }

    .ob-annotations-layer {
      position: fixed;
      inset: 0;
      pointer-events: none;
    }
    .ob-highlight-box {
      position: fixed;
      border: 1.8px solid var(--ob-accent-cli);
      background: rgba(77, 158, 255, 0.1);
      border-radius: 6px;
      pointer-events: none;
      transition: all 140ms ease;
    }
    .ob-highlight-badge {
      position: absolute;
      top: -20px;
      left: -1px;
      padding: 1px 6px;
      border-radius: 4px;
      background: var(--ob-bg-panel);
      border: 1px solid var(--ob-accent-cli);
      color: var(--ob-accent-cli);
      font-size: 10.5px;
      font-weight: 600;
      white-space: nowrap;
    }
    .ob-highlight-note {
      position: absolute;
      top: calc(100% + 6px);
      left: 0;
      max-width: 290px;
      padding: 7px 10px;
      border-radius: 8px;
      background: var(--ob-bg-panel);
      border: 1px solid var(--ob-border-strong);
      color: var(--ob-fg-primary);
      font-size: 12px;
      line-height: 1.48;
      box-shadow: 0 8px 22px rgba(0, 0, 0, 0.24);
      pointer-events: auto;
    }

    @keyframes ob-pulse {
      0% { box-shadow: 0 0 0 0 rgba(77, 158, 255, 0.65); }
      100% { box-shadow: 0 0 0 16px rgba(77, 158, 255, 0); }
    }
    .ob-jump-pulse {
      animation: ob-pulse 900ms ease-out 2;
    }

    /* One-Action Floating Orb with Inner Circular Progress Ring (hidden unless SidePanel is open) */
    .ob-orb-wrap {
      position: fixed;
      right: 18px;
      bottom: 84px;
      pointer-events: auto;
      z-index: 10;
      display: none;
    }
    .ob-orb-wrap.visible {
      display: block;
    }
    .ob-orb-main {
      position: relative;
      width: 44px;
      height: 44px;
      border-radius: 50%;
      background: var(--ob-bg-panel);
      border: 1px solid var(--ob-border-strong);
      color: var(--ob-fg-primary);
      display: grid;
      place-items: center;
      cursor: pointer;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.24);
      transition: background-color 220ms ease, transform 120ms ease, border-color 180ms ease;
      user-select: none;
    }
    .ob-orb-main:hover {
      transform: scale(1.05);
    }
    .ob-orb-main.listening {
      border-color: var(--ob-status-ok);
      box-shadow: 0 0 0 4px rgba(87, 171, 90, 0.18), 0 6px 20px rgba(0, 0, 0, 0.24);
    }
    .ob-orb-main.lasso-armed {
      border-color: var(--ob-accent-cli);
      box-shadow: 0 0 0 4px rgba(77, 158, 255, 0.22);
    }
    .ob-orb-ring-svg {
      position: absolute;
      inset: 0;
      width: 44px;
      height: 44px;
      transform: rotate(-90deg);
      pointer-events: none;
    }
    .ob-orb-ring-track {
      fill: none;
      stroke: color-mix(in srgb, var(--ob-accent-cli) 22%, transparent);
      stroke-width: 3.4;
      opacity: 0;
      transition: opacity 120ms ease;
    }
    .ob-orb-main.pressing .ob-orb-ring-track {
      opacity: 1;
    }
    .ob-orb-ring-progress {
      fill: none;
      stroke: var(--ob-accent-cli);
      stroke-width: 3.4;
      stroke-linecap: round;
      stroke-dasharray: 113.1;
      stroke-dashoffset: 113.1;
    }
  `;
  shadow.appendChild(styleEl);

  // -------------------- State --------------------
  let latestCursor: (Point2D & { timestamp: number }) | undefined;
  let hasClosedShadowRoots = false;

  const origAttachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init: ShadowRootInit): ShadowRoot {
    if (init.mode === 'closed' && this !== hostEl) {
      hasClosedShadowRoots = true;
    }
    return origAttachShadow.call(this, init);
  };

  interface RegisteredElementRecord {
    weakRef: WeakRef<Element>;
    item: ElementManifestItem;
  }
  const elementRegistry = new Map<string, RegisteredElementRecord>();
  const undoStack: MutationUndoEntry[] = [];

  interface ActiveHighlightSpec {
    el: Element;
    label: string;
    note?: string;
    color?: string;
  }
  let activeHighlights: ActiveHighlightSpec[] = [];

  // -------------------- 1. Adaptive 5x5 Viewport Theme Sampler --------------------

  let currentTheme: AdaptiveThemeTokens | null = null;
  let themeTimer: ReturnType<typeof setTimeout> | null = null;

  function applyThemeVarsToShadow(tokens: AdaptiveThemeTokens): void {
    currentTheme = tokens;
    const vars = themeTokensToCssVars(tokens);
    for (const [k, v] of Object.entries(vars)) {
      rootContainer.style.setProperty(k, v);
    }
  }

  function detectPdfOrCanvasHeavy(): boolean {
    if (document.contentType === 'application/pdf') return true;
    if (document.querySelector('embed[type="application/pdf"]')) return true;
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const viewArea = vw * vh;
    for (const media of Array.from(document.querySelectorAll('canvas, video'))) {
      const r = media.getBoundingClientRect();
      if (r.width * r.height > viewArea * 0.55) {
        return true;
      }
    }
    return false;
  }

  function samplePageTheme(): AdaptiveThemeTokens {
    const samples: ColorSample[] = [];
    let detectedAccent = null as ReturnType<typeof parseCssColor>;

    const metaTheme = document
      .querySelector('meta[name="theme-color"]')
      ?.getAttribute('content');
    const parsedMeta = parseCssColor(metaTheme);
    if (parsedMeta && (parsedMeta.a ?? 1) > 0.4) {
      samples.push({ color: parsedMeta, weight: 2.5 });
    }

    for (const rootEl of [document.documentElement, document.body]) {
      if (!rootEl) continue;
      const cs = window.getComputedStyle(rootEl);
      const bg = parseCssColor(cs.backgroundColor);
      if (bg && (bg.a ?? 1) > 0.1) {
        samples.push({ color: bg, weight: 4 });
      }
    }

    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const fractions = [0.12, 0.3, 0.5, 0.7, 0.88];

    for (const fx of fractions) {
      for (const fy of fractions) {
        const x = Math.floor(vw * fx);
        const y = Math.floor(vh * fy);
        const stack = document.elementsFromPoint(x, y);
        for (const el of stack) {
          if (el === hostEl || hostEl.contains(el)) continue;
          const cs = window.getComputedStyle(el);

          if (!detectedAccent && (el.tagName === 'A' || el.tagName === 'BUTTON')) {
            const fg = parseCssColor(cs.color);
            if (fg && (fg.r !== fg.g || fg.g !== fg.b)) {
              detectedAccent = fg;
            }
          }

          const bg = parseCssColor(cs.backgroundColor);
          if (bg && (bg.a ?? 1) >= 0.35) {
            const rect = el.getBoundingClientRect();
            const areaRatio = Math.min(
              1,
              (Math.max(1, rect.width) * Math.max(1, rect.height)) / (vw * vh)
            );
            samples.push({
              color: bg,
              weight: 1 + areaRatio * 3,
            });
            break;
          }
        }
      }
    }

    const prefersDark =
      window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    const dominant = aggregateDominantColor(samples, prefersDark);
    const tokens = synthesizeAdaptiveTheme(dominant, detectedAccent);
    applyThemeVarsToShadow(tokens);

    chrome.runtime
      .sendMessage({
        type: 'cs:theme-updated',
        payload: tokens,
      })
      .catch(() => {});

    return tokens;
  }

  function scheduleThemeSample(): void {
    if (themeTimer) clearTimeout(themeTimer);
    themeTimer = setTimeout(() => {
      samplePageTheme();
    }, 140);
  }

  samplePageTheme();

  const themeObserver = new MutationObserver(() => scheduleThemeSample());
  if (document.documentElement) {
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [
        'class',
        'style',
        'data-theme',
        'data-color-mode',
        'data-bs-theme',
      ],
    });
  }
  if (document.body) {
    themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'],
    });
  }
  window
    .matchMedia?.('(prefers-color-scheme: dark)')
    .addEventListener?.('change', () => scheduleThemeSample());

  // -------------------- 2. Zero-Filter, Zero-Banner Lasso Overlay --------------------

  window.addEventListener(
    'mousemove',
    (e) => {
      latestCursor = { x: e.clientX, y: e.clientY, timestamp: Date.now() };
    },
    { passive: true }
  );

  const annotationsLayer = document.createElement('div');
  annotationsLayer.className = 'ob-annotations-layer';
  rootContainer.appendChild(annotationsLayer);

  const lassoLayer = document.createElement('div');
  lassoLayer.className = 'ob-lasso-layer';
  lassoLayer.innerHTML = `
    <svg width="100%" height="100%" style="position:fixed;inset:0;pointer-events:none;">
      <path id="ob-lasso-path" fill="rgba(77, 158, 255, 0.11)" stroke="#4d9eff" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
    </svg>
  `;
  rootContainer.appendChild(lassoLayer);
  const lassoSvgPath = lassoLayer.querySelector('#ob-lasso-path') as SVGPathElement;

  // Keep subtle selection contour visible while user types in the inline pill
  const selectionPreviewSvg = document.createElementNS(
    'http://www.w3.org/2000/svg',
    'svg'
  );
  selectionPreviewSvg.setAttribute('width', '100%');
  selectionPreviewSvg.setAttribute('height', '100%');
  selectionPreviewSvg.style.cssText =
    'position:fixed;inset:0;pointer-events:none;display:none;';
  const previewPath = document.createElementNS(
    'http://www.w3.org/2000/svg',
    'path'
  );
  previewPath.setAttribute('fill', 'rgba(77, 158, 255, 0.08)');
  previewPath.setAttribute('stroke', '#4d9eff');
  previewPath.setAttribute('stroke-width', '1.75');
  previewPath.setAttribute('stroke-dasharray', '5,4');
  selectionPreviewSvg.appendChild(previewPath);
  rootContainer.appendChild(selectionPreviewSvg);

  const promptBar = document.createElement('div');
  promptBar.className = 'ob-prompt-bar';
  promptBar.innerHTML = `
    <input class="ob-prompt-input" type="text" placeholder="向 AI 提问圈选内容（回车发送）..." />
    <button class="ob-send-circle" data-act="submit" title="发送">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
        <path d="M12 19V5" />
        <path d="m5 12 7-7 7 7" />
      </svg>
    </button>
  `;
  rootContainer.appendChild(promptBar);

  const promptInput = promptBar.querySelector('.ob-prompt-input') as HTMLInputElement;

  let isDrawingLasso = false;
  let lassoPoints: Point2D[] = [];
  let pendingLassoBox: BoundingBox | null = null;
  let pendingMode: 'lasso' | 'box' = 'lasso';

  function buildSvgPathD(): string {
    if (lassoPoints.length === 0) return '';
    if (pendingMode === 'box' && lassoPoints.length >= 2) {
      const p0 = lassoPoints[0];
      const p1 = lassoPoints[lassoPoints.length - 1];
      const x = Math.min(p0.x, p1.x);
      const y = Math.min(p0.y, p1.y);
      const w = Math.abs(p1.x - p0.x);
      const h = Math.abs(p1.y - p0.y);
      return `M ${x} ${y} H ${x + w} V ${y + h} H ${x} Z`;
    }
    return (
      lassoPoints
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(' ') + ' Z'
    );
  }

  function updateLassoSvg(): void {
    lassoSvgPath.setAttribute('d', buildSvgPathD());
  }

  function activateLassoMode(): void {
    promptBar.classList.remove('visible');
    selectionPreviewSvg.style.display = 'none';
    lassoPoints = [];
    pendingLassoBox = null;
    updateLassoSvg();
    lassoLayer.classList.add('active');
    orbMain.classList.add('lasso-armed');
  }

  function closeLassoOverlay(): void {
    isDrawingLasso = false;
    lassoLayer.classList.remove('active');
    orbMain.classList.remove('lasso-armed');
    promptBar.classList.remove('visible');
    selectionPreviewSvg.style.display = 'none';
    lassoPoints = [];
    updateLassoSvg();
  }

  lassoLayer.addEventListener('mousedown', (e) => {
    if (e.button === 2) {
      e.preventDefault();
      closeLassoOverlay();
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();
    isDrawingLasso = true;
    pendingMode = e.shiftKey ? 'box' : 'lasso';
    lassoPoints = [{ x: e.clientX, y: e.clientY }];
    updateLassoSvg();
  });

  lassoLayer.addEventListener('mousemove', (e) => {
    if (!isDrawingLasso) return;
    const prev = lassoPoints[lassoPoints.length - 1];
    if (!prev || Math.hypot(e.clientX - prev.x, e.clientY - prev.y) >= 3.5) {
      if (pendingMode === 'box') {
        lassoPoints = [lassoPoints[0], { x: e.clientX, y: e.clientY }];
      } else {
        lassoPoints.push({ x: e.clientX, y: e.clientY });
      }
      updateLassoSvg();
    }
  });

  lassoLayer.addEventListener('mouseup', (e) => {
    if (!isDrawingLasso) return;
    isDrawingLasso = false;
    if (lassoPoints.length < 2) {
      closeLassoOverlay();
      return;
    }
    pendingLassoBox = computeLassoBoundingBox(lassoPoints, 4);
    const finalPath = buildSvgPathD();
    lassoLayer.classList.remove('active');
    orbMain.classList.remove('lasso-armed');

    if (!pendingLassoBox || pendingLassoBox.width < 8 || pendingLassoBox.height < 8) {
      closeLassoOverlay();
      return;
    }

    // Show ONLY the subtle lassoed region outline (rest of page stays 100% untouched)
    previewPath.setAttribute('d', finalPath);
    selectionPreviewSvg.style.display = 'block';

    const left = Math.min(
      window.innerWidth - 356,
      Math.max(12, pendingLassoBox.x)
    );
    const top = Math.min(
      window.innerHeight - 58,
      Math.max(12, pendingLassoBox.y + pendingLassoBox.height + 10)
    );
    promptBar.style.left = `${left}px`;
    promptBar.style.top = `${top}px`;
    promptBar.classList.add('visible');
    setTimeout(() => promptInput.focus(), 20);
  });

  window.addEventListener('keydown', (e) => {
    if (
      e.key === 'Escape' &&
      (lassoLayer.classList.contains('active') ||
        promptBar.classList.contains('visible'))
    ) {
      closeLassoOverlay();
    }
  });

  // Dismiss inline prompt bar cleanly if user clicks elsewhere on webpage
  window.addEventListener(
    'mousedown',
    (e) => {
      if (
        promptBar.classList.contains('visible') &&
        e.target !== hostEl &&
        !hostEl.contains(e.target as Node)
      ) {
        closeLassoOverlay();
      }
    },
    { capture: true }
  );

  function dispatchLassoSelection(promptText?: string): void {
    if (!pendingLassoBox) return;
    const pts = pendingMode === 'lasso' ? [...lassoPoints] : undefined;
    const box = { ...pendingLassoBox };
    const mode = pendingMode;
    closeLassoOverlay();

    chrome.runtime
      .sendMessage({
        type: 'cs:lasso-completed',
        payload: {
          mode,
          lassoPoints: pts,
          boundingBox: box,
          cursor: latestCursor,
          promptText,
        },
      })
      .catch(() => {});
  }

  promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const val =
        promptInput.value.trim() || '请结合页面元素与画面解读我圈出的这部分内容。';
      promptInput.value = '';
      dispatchLassoSelection(val);
    } else if (e.key === 'Escape') {
      closeLassoOverlay();
    }
  });

  promptBar.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('[data-act="submit"]');
    if (btn) {
      const val =
        promptInput.value.trim() || '请结合页面元素与画面解读我圈出的这部分内容。';
      promptInput.value = '';
      dispatchLassoSelection(val);
    }
  });

  // -------------------- 3. One-Action Floating Orb (Short Click = Voice, Long-Press Progress Ring or Right-Click = Lasso) --------------------

  const RING_CIRCUMFERENCE = 2 * Math.PI * 18; // r=18 => ~113.10
  const LONG_PRESS_MS = 300;

  const orbWrap = document.createElement('div');
  orbWrap.className = 'ob-orb-wrap';
  orbWrap.innerHTML = `
    <div class="ob-orb-main" title="单击：语音对话 · 长按 0.3s 或右键：一键开启圈选">
      <svg class="ob-orb-ring-svg" viewBox="0 0 44 44">
        <circle class="ob-orb-ring-track" cx="22" cy="22" r="18" />
        <circle class="ob-orb-ring-progress" cx="22" cy="22" r="18" />
      </svg>
      <svg width="22" height="22" viewBox="0 0 32 32" fill="none">
        <defs>
          <linearGradient id="obOrbTechGrad" x1="2" y1="2" x2="30" y2="30" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#22D3EE" />
            <stop offset="55%" stop-color="#3B82F6" />
            <stop offset="100%" stop-color="#8B5CF6" />
          </linearGradient>
        </defs>
        <path d="M16 4.5L26 10.25V21.75L16 27.5L6 21.75V10.25L16 4.5Z" stroke="url(#obOrbTechGrad)" stroke-width="2.1" stroke-linejoin="round" />
        <path d="M16 10.6L17.7 14.3L21.4 16L17.7 17.7L16 21.4L14.3 17.7L10.6 16L14.3 14.3L16 10.6Z" fill="url(#obOrbTechGrad)" />
        <circle cx="16" cy="4.5" r="1.7" fill="#38BDF8" />
        <circle cx="26" cy="21.75" r="1.7" fill="#38BDF8" />
        <circle cx="6" cy="21.75" r="1.7" fill="#38BDF8" />
      </svg>
    </div>
  `;
  rootContainer.appendChild(orbWrap);

  const orbMain = orbWrap.querySelector('.ob-orb-main') as HTMLDivElement;
  const orbRing = orbWrap.querySelector(
    '.ob-orb-ring-progress'
  ) as SVGCircleElement;

  let pressStartTs = 0;
  let pressRafId: number | null = null;
  let longPressTriggered = false;

  function resetOrbRing(): void {
    if (pressRafId !== null) {
      cancelAnimationFrame(pressRafId);
      pressRafId = null;
    }
    orbMain.classList.remove('pressing');
    orbRing.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
  }

  // Right-click on Orb -> 1-click instant Lasso Mode!
  orbMain.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    resetOrbRing();
    if (lassoLayer.classList.contains('active')) {
      closeLassoOverlay();
    } else {
      activateLassoMode();
    }
  });

  // Left mousedown -> visibly fill circular progress ring over 300ms to trigger Lasso in 1 press!
  orbMain.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    longPressTriggered = false;
    pressStartTs = performance.now();
    orbMain.classList.add('pressing');

    const tick = (now: number) => {
      const elapsed = now - pressStartTs;
      const ratio = Math.min(1, elapsed / LONG_PRESS_MS);
      orbRing.style.strokeDashoffset = (
        RING_CIRCUMFERENCE *
        (1 - ratio)
      ).toFixed(2);

      if (ratio >= 1) {
        longPressTriggered = true;
        resetOrbRing();
        activateLassoMode();
        return;
      }
      pressRafId = requestAnimationFrame(tick);
    };

    pressRafId = requestAnimationFrame(tick);
  });

  // Live webpage text selection sync -> immediately surfaces chip in SidePanel
  // Keep lastCapturedSelection resilient across webpage blur (when user clicks into SidePanel input!)
  let lastCapturedSelection = '';
  let selTimer: ReturnType<typeof setTimeout> | null = null;
  const syncLiveSelection = (fromUserPointerInPage = false) => {
    const liveNow = window.getSelection()?.toString().trim() || '';
    if (liveNow) {
      lastCapturedSelection = liveNow.slice(0, 2000);
    } else if (fromUserPointerInPage || document.hasFocus()) {
      // Only clear selection when the user actively cleared it inside the focused webpage
      lastCapturedSelection = '';
    }
    chrome.runtime
      .sendMessage({
        type: 'cs:selection-changed',
        payload: { selectedText: lastCapturedSelection },
      })
      .catch(() => {});
  };

  document.addEventListener('selectionchange', () => {
    if (selTimer) clearTimeout(selTimer);
    selTimer = setTimeout(() => syncLiveSelection(false), 55);
  });
  document.addEventListener('mouseup', () => {
    setTimeout(() => syncLiveSelection(true), 20);
  });
  document.addEventListener('keyup', (e) => {
    if (e.shiftKey || e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Escape') {
      setTimeout(() => syncLiveSelection(true), 20);
    }
  });

  // Track SPA client-side route transitions (GitBook / Next.js / React Router) in real time
  let lastObservedHref = location.href;
  const notifyIfUrlChanged = () => {
    if (location.href !== lastObservedHref) {
      lastObservedHref = location.href;
      lastCapturedSelection = '';
      chrome.runtime
        .sendMessage({
          type: 'cs:url-changed',
          payload: { url: location.href, title: document.title },
        })
        .catch(() => {});
    }
  };
  const origPushState = history.pushState.bind(history);
  history.pushState = (...args) => {
    origPushState(...args);
    setTimeout(notifyIfUrlChanged, 30);
  };
  const origReplaceState = history.replaceState.bind(history);
  history.replaceState = (...args) => {
    origReplaceState(...args);
    setTimeout(notifyIfUrlChanged, 30);
  };
  window.addEventListener('popstate', () => setTimeout(notifyIfUrlChanged, 30));
  window.addEventListener('hashchange', () => setTimeout(notifyIfUrlChanged, 30));

  window.addEventListener('mouseup', (e) => {
    if (pressRafId !== null) {
      const wasShortClick =
        !longPressTriggered &&
        e.button === 0 &&
        (e.target === hostEl || orbMain.matches(':hover'));
      resetOrbRing();
      if (wasShortClick) {
        if (lassoLayer.classList.contains('active')) {
          closeLassoOverlay();
        } else {
          chrome.runtime.sendMessage({ type: 'cs:orb-toggle-mic' }).catch(() => {});
        }
      }
    }
  });

  orbMain.addEventListener('mouseleave', () => {
    if (pressRafId !== null && !longPressTriggered) {
      resetOrbRing();
    }
  });

  // -------------------- 4. 4-Tuple Resilient DOM Collector & Tool Executor --------------------

  function buildUniqueCssSelector(el: Element): string {
    if (el.id && /^[a-zA-Z][\w-]*$/.test(el.id)) {
      return `#${CSS.escape(el.id)}`;
    }
    const parts: string[] = [];
    let cur: Element | null = el;
    let depth = 0;
    while (
      cur &&
      cur.nodeType === 1 &&
      cur !== document.documentElement &&
      depth < 5
    ) {
      let part = cur.tagName.toLowerCase();
      if (cur.id && /^[a-zA-Z][\w-]*$/.test(cur.id)) {
        parts.unshift(`#${CSS.escape(cur.id)}`);
        break;
      }
      const parent: Element | null = cur.parentElement;
      if (parent) {
        const sameTagSiblings = Array.from(parent.children).filter(
          (c) => c.tagName === cur!.tagName
        );
        if (sameTagSiblings.length > 1) {
          const idx = sameTagSiblings.indexOf(cur) + 1;
          part += `:nth-of-type(${idx})`;
        }
      }
      parts.unshift(part);
      cur = parent;
      depth++;
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  }

  function isSensitiveInputElement(el: Element): boolean {
    if (el instanceof HTMLInputElement) {
      const t = (el.type || '').toLowerCase();
      const ac = (el.autocomplete || '').toLowerCase();
      const name = `${el.name} ${el.id}`.toLowerCase();
      if (
        t === 'password' ||
        ac.includes('cc-') ||
        ac.includes('password') ||
        name.includes('password') ||
        name.includes('cvv') ||
        name.includes('cardnumber')
      ) {
        return true;
      }
    }
    return false;
  }

  function collectCandidateElements(
    root: Document | ShadowRoot,
    shadowPrefix: string[] = [],
    acc: Array<{ el: Element; shadowPath: string[] }> = []
  ): Array<{ el: Element; shadowPath: string[] }> {
    const relevantTags =
      'h1,h2,h3,h4,p,li,pre,code,blockquote,table,tr,td,th,a,button,input,textarea,select,label,img,svg,canvas,figure,figcaption,section,article,span,div';
    const nodes = root.querySelectorAll(relevantTags);

    for (const el of Array.from(nodes)) {
      if (el === hostEl || hostEl.contains(el)) continue;
      if (el.shadowRoot) {
        const hostSel = buildUniqueCssSelector(el);
        collectCandidateElements(el.shadowRoot, [...shadowPrefix, hostSel], acc);
      }

      const rect = el.getBoundingClientRect();
      if (rect.width < 6 || rect.height < 6) continue;
      if (
        rect.bottom < 0 ||
        rect.top > window.innerHeight ||
        rect.right < 0 ||
        rect.left > window.innerWidth
      ) {
        continue;
      }

      const cs = window.getComputedStyle(el);
      if (
        cs.display === 'none' ||
        cs.visibility === 'hidden' ||
        cs.opacity === '0'
      ) {
        continue;
      }

      const tag = el.tagName.toLowerCase();
      const directText = Array.from(el.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent?.trim() ?? '')
        .join(' ')
        .trim();
      const role = el.getAttribute('role') || undefined;
      if (
        (tag === 'div' || tag === 'span' || tag === 'section') &&
        !directText &&
        !role
      ) {
        continue;
      }

      const sel = buildUniqueCssSelector(el);
      acc.push({ el, shadowPath: [...shadowPrefix, sel] });
    }
    return acc;
  }

  function buildElementManifest(regionBox?: BoundingBox): {
    elements: ElementManifestItem[];
    hasCrossOriginFrames: boolean;
  } {
    let hasCrossOriginFrames = false;
    for (const frame of Array.from(document.querySelectorAll('iframe'))) {
      try {
        void frame.contentDocument?.title;
      } catch {
        const r = frame.getBoundingClientRect();
        if (!regionBox || computeRegionOverlapScore(r, regionBox) > 0) {
          hasCrossOriginFrames = true;
        }
      }
    }

    const candidates = collectCandidateElements(document);
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);

    const scored = candidates
      .map(({ el, shadowPath }) => {
        const rect = el.getBoundingClientRect();
        const bbox: BoundingBox = {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
        const overlapRatio = regionBox
          ? computeRegionOverlapScore(bbox, regionBox)
          : Number(
              Math.min(
                1,
                1 -
                  Math.hypot(bbox.x - vw * 0.4, bbox.y - vh * 0.35) /
                    Math.hypot(vw, vh)
              ).toFixed(4)
            );
        return { el, shadowPath, bbox, overlapRatio };
      })
      .filter((item) => (regionBox ? item.overlapRatio > 0.02 : true))
      .sort((a, b) => b.overlapRatio - a.overlapRatio)
      .slice(0, MAX_ELEMENT_MANIFEST_COUNT);

    elementRegistry.clear();
    const manifest: ElementManifestItem[] = [];

    scored.forEach((entry, idx) => {
      const refId = `E${idx + 1}`;
      const { el, shadowPath, bbox, overlapRatio } = entry;
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role') || undefined;
      const name =
        el.getAttribute('aria-label') ||
        el.getAttribute('alt') ||
        el.getAttribute('title') ||
        undefined;
      const rawText = (
        (el as HTMLElement).innerText ||
        el.textContent ||
        (el as HTMLInputElement).value ||
        name ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();

      const cs = window.getComputedStyle(el);
      const attrs: Record<string, string> = {};
      for (const attrName of [
        'id',
        'class',
        'href',
        'src',
        'type',
        'name',
        'data-testid',
      ]) {
        const val = el.getAttribute(attrName);
        if (val) attrs[attrName] = val.slice(0, 120);
      }

      const item: ElementManifestItem = {
        refId,
        shadowPath,
        selector: shadowPath[shadowPath.length - 1] || tag,
        tag,
        role,
        name,
        textSnippet: rawText.slice(0, 220),
        attributes: attrs,
        bbox,
        overlapRatio,
        isInteractive:
          ['a', 'button', 'input', 'textarea', 'select'].includes(tag) ||
          Boolean(role),
        isSensitiveInput: isSensitiveInputElement(el),
        computedStyleSummary: {
          color: cs.color,
          backgroundColor: cs.backgroundColor,
          fontSize: cs.fontSize,
          display: cs.display,
          zIndex: cs.zIndex,
        },
        semanticFingerprint: buildSemanticFingerprint({
          tag,
          role,
          accessibleName: name,
          text: rawText,
          bbox,
          viewportWidth: vw,
          viewportHeight: vh,
        }),
      };

      elementRegistry.set(refId, {
        weakRef: new WeakRef(el),
        item,
      });
      manifest.push(item);
    });

    return { elements: manifest, hasCrossOriginFrames };
  }

  function queryByShadowPath(shadowPath: string[]): Element | null {
    let currentRoot: Document | ShadowRoot = document;
    let found: Element | null = null;
    for (let i = 0; i < shadowPath.length; i++) {
      found = currentRoot.querySelector(shadowPath[i]);
      if (!found) return null;
      if (i < shadowPath.length - 1) {
        if (!found.shadowRoot) return null;
        currentRoot = found.shadowRoot;
      }
    }
    return found;
  }

  function resolveResilientElement(params: {
    refId?: string;
    selector?: string;
    textQuote?: string;
  }): Element | null {
    if (params.refId && elementRegistry.has(params.refId)) {
      const rec = elementRegistry.get(params.refId)!;
      const deref = rec.weakRef.deref();
      if (deref && deref.isConnected) {
        return deref;
      }

      const viaShadow = queryByShadowPath(rec.item.shadowPath);
      if (viaShadow) {
        rec.weakRef = new WeakRef(viaShadow);
        return viaShadow;
      }

      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      let bestEl: Element | null = null;
      let bestScore = 0;
      for (const cand of collectCandidateElements(document)) {
        const rect = cand.el.getBoundingClientRect();
        const fp = buildSemanticFingerprint({
          tag: cand.el.tagName.toLowerCase(),
          role: cand.el.getAttribute('role') || undefined,
          accessibleName: cand.el.getAttribute('aria-label') || undefined,
          text: (cand.el.textContent || '').trim(),
          bbox: {
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
          },
          viewportWidth: vw,
          viewportHeight: vh,
        });
        const sim = scoreFingerprintSimilarity(rec.item.semanticFingerprint, fp);
        if (sim > bestScore) {
          bestScore = sim;
          bestEl = cand.el;
        }
      }
      if (bestEl && bestScore >= 0.65) {
        rec.weakRef = new WeakRef(bestEl);
        return bestEl;
      }
    }

    if (params.selector) {
      try {
        const direct = document.querySelector(params.selector);
        if (direct) return direct;
      } catch {
        // Ignore invalid selector
      }
    }

    if (params.textQuote) {
      const needle = params.textQuote.trim().toLowerCase();
      if (needle) {
        for (const cand of collectCandidateElements(document)) {
          if ((cand.el.textContent || '').toLowerCase().includes(needle)) {
            return cand.el;
          }
        }
      }
    }

    return null;
  }

  function renderActiveHighlights(): void {
    annotationsLayer.innerHTML = '';
    for (const h of activeHighlights) {
      if (!h.el.isConnected) continue;
      const r = h.el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) continue;

      const box = document.createElement('div');
      box.className = 'ob-highlight-box';
      box.style.left = `${Math.round(r.left - 3)}px`;
      box.style.top = `${Math.round(r.top - 3)}px`;
      box.style.width = `${Math.round(r.width + 6)}px`;
      box.style.height = `${Math.round(r.height + 6)}px`;
      if (h.color) {
        box.style.borderColor = h.color;
      }

      const badge = document.createElement('div');
      badge.className = 'ob-highlight-badge';
      badge.textContent = h.label;
      if (h.color) {
        badge.style.borderColor = h.color;
        badge.style.color = h.color;
      }
      box.appendChild(badge);

      if (h.note) {
        const note = document.createElement('div');
        note.className = 'ob-highlight-note';
        note.textContent = h.note;
        box.appendChild(note);
      }

      annotationsLayer.appendChild(box);
    }
  }

  window.addEventListener(
    'scroll',
    () => {
      if (activeHighlights.length > 0) renderActiveHighlights();
    },
    { passive: true }
  );
  window.addEventListener('resize', () => {
    if (activeHighlights.length > 0) renderActiveHighlights();
  });

  function sanitizeHtmlFragment(html: string): string {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    for (const bad of Array.from(
      tpl.content.querySelectorAll('script, iframe, object, embed')
    )) {
      bad.remove();
    }
    for (const el of Array.from(tpl.content.querySelectorAll('*'))) {
      for (const attr of Array.from(el.attributes)) {
        if (attr.name.toLowerCase().startsWith('on')) {
          el.removeAttribute(attr.name);
        }
      }
    }
    return tpl.innerHTML;
  }

  // -------------------- 5. Message Router --------------------

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;

    switch (message.type) {
      case 'cs:request-theme': {
        sendResponse(samplePageTheme());
        return false;
      }

      case 'cs:get-live-selection': {
        const liveNow = window.getSelection()?.toString().trim() || '';
        const effective = liveNow || lastCapturedSelection || '';
        sendResponse({
          selectedText: effective.slice(0, 2000),
          url: location.href,
          title: document.title,
          scrollY: window.scrollY,
          cursor: latestCursor,
        });
        return false;
      }

      case 'cs:apply-theme': {
        if (message.payload) {
          applyThemeVarsToShadow(message.payload as AdaptiveThemeTokens);
        }
        sendResponse({ ok: true });
        return false;
      }

      case 'cs:set-orb-visible': {
        const visible = Boolean(message.payload?.visible);
        orbWrap.classList.toggle('visible', visible);
        sendResponse({ ok: true });
        return false;
      }

      case 'cs:activate-lasso': {
        activateLassoMode();
        sendResponse({ ok: true });
        return false;
      }

      case 'cs:voice-rms': {
        const { rms, active } = message.payload as {
          rms: number;
          active: boolean;
        };
        orbMain.classList.toggle('listening', active);
        const scale = active ? 1 + Math.min(0.24, rms * 2.2) : 1;
        orbMain.style.transform = `scale(${scale.toFixed(3)})`;
        return false;
      }

      case 'cs:collect-context': {
        const bbox = message.payload?.boundingBox as BoundingBox | undefined;
        const { elements, hasCrossOriginFrames } = buildElementManifest(bbox);
        const selectedText = window.getSelection()?.toString().trim() || undefined;
        const readable = (document.body?.innerText || '')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
          .slice(0, 14000);

        sendResponse({
          viewport: {
            url: location.href,
            title: document.title,
            tabId: 0,
            dpr: window.devicePixelRatio || 1,
            scrollX: window.scrollX,
            scrollY: window.scrollY,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            capturedAt: Date.now(),
          },
          selectedText,
          pageReadableExcerpt: readable,
          elements,
          cursor: latestCursor,
          hasCrossOriginFrames,
          hasClosedShadowRoots,
          isPdfOrCanvasHeavy: detectPdfOrCanvasHeavy(),
        });
        return false;
      }

      case 'cs:get-page-context': {
        const maxChars = Number(message.payload?.maxTextChars ?? 12000);
        if (elementRegistry.size === 0) {
          buildElementManifest();
        }
        sendResponse({
          url: location.href,
          title: document.title,
          selectedText: window.getSelection()?.toString().trim() || '',
          cursor: latestCursor,
          readableText: (document.body?.innerText || '').trim().slice(0, maxChars),
          undoableMutations: undoStack.map((u) => ({
            mutationId: u.mutationId,
            refId: u.refId,
            actionSummary: u.actionSummary,
            timestamp: u.timestamp,
          })),
          themePolarity: currentTheme?.polarity ?? 'dark',
        });
        return false;
      }

      case 'cs:resolve-element-center': {
        const el = resolveResilientElement(message.payload ?? {});
        if (!el) {
          sendResponse(null);
          return false;
        }
        el.scrollIntoView({ behavior: 'instant', block: 'center' });
        const r = el.getBoundingClientRect();
        if (message.payload?.focus && el instanceof HTMLElement) {
          el.focus();
        }
        sendResponse({
          x: Math.round(r.left + r.width / 2),
          y: Math.round(r.top + r.height / 2),
          sensitive: isSensitiveInputElement(el),
        });
        return false;
      }

      case 'cs:tool:browser_query_elements': {
        if (elementRegistry.size === 0) {
          buildElementManifest();
        }
        const {
          selector,
          textQuery,
          role,
          limit = 20,
        } = (message.payload ?? {}) as {
          selector?: string;
          textQuery?: string;
          role?: string;
          limit?: number;
        };

        let items = Array.from(elementRegistry.values()).map((r) => r.item);
        if (selector) {
          const matchedSet = new Set(
            Array.from(document.querySelectorAll(selector))
          );
          items = items.filter((it) => {
            const deref = elementRegistry.get(it.refId)?.weakRef.deref();
            return deref ? matchedSet.has(deref) : false;
          });
        }
        if (textQuery) {
          const q = textQuery.toLowerCase();
          items = items.filter(
            (it) =>
              it.textSnippet.toLowerCase().includes(q) ||
              (it.name?.toLowerCase().includes(q) ?? false)
          );
        }
        if (role) {
          items = items.filter((it) => it.role === role);
        }
        sendResponse({
          result: { count: items.length, elements: items.slice(0, limit) },
        });
        return false;
      }

      case 'cs:tool:browser_highlight_elements': {
        const reqItems = (message.payload?.items ?? []) as Array<{
          refId?: string;
          selector?: string;
          label?: string;
          note?: string;
          color?: string;
        }>;
        const resolvedSpecs: ActiveHighlightSpec[] = [];
        for (const req of reqItems) {
          const el = resolveResilientElement(req);
          if (el) {
            resolvedSpecs.push({
              el,
              label: req.label || req.refId || req.selector || 'AI',
              note: req.note,
              color: req.color,
            });
          }
        }
        activeHighlights = resolvedSpecs;
        renderActiveHighlights();
        sendResponse({
          result: { highlightedCount: resolvedSpecs.length },
        });
        return false;
      }

      case 'cs:tool:browser_jump_to_element': {
        const el = resolveResilientElement(message.payload ?? {});
        if (!el) {
          sendResponse({
            result: { jumped: false, reason: 'Target element not found' },
          });
          return false;
        }
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        activeHighlights = [
          {
            el,
            label: String(message.payload?.refId || '定位'),
          },
        ];
        renderActiveHighlights();
        const firstBox = annotationsLayer.querySelector('.ob-highlight-box');
        firstBox?.classList.add('ob-jump-pulse');
        sendResponse({ result: { jumped: true } });
        return false;
      }

      case 'cs:tool:browser_clear_annotations': {
        activeHighlights = [];
        annotationsLayer.innerHTML = '';
        sendResponse({ result: { cleared: true } });
        return false;
      }

      case 'cs:tool:browser_modify_element': {
        const payload = (message.payload ?? {}) as {
          refId?: string;
          selector?: string;
          newText?: string;
          newHtml?: string;
          setStyles?: Record<string, string>;
          setAttributes?: Record<string, string>;
          reason?: string;
        };
        const el = resolveResilientElement(payload) as HTMLElement | null;
        if (!el) {
          sendResponse({
            result: { modified: false, error: 'Target element not found' },
            undoCount: undoStack.length,
          });
          return false;
        }
        if (isSensitiveInputElement(el)) {
          sendResponse({
            result: { modified: false, error: 'Sensitive input element blocked' },
            undoCount: undoStack.length,
          });
          return false;
        }

        const beforeAttrs: Record<string, string> = {};
        for (const attr of Array.from(el.attributes)) {
          beforeAttrs[attr.name] = attr.value;
        }

        const mutationId = `mut-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        undoStack.push({
          mutationId,
          tabId: 0,
          urlOrigin: location.origin,
          refId: payload.refId || '',
          selector: payload.selector || buildUniqueCssSelector(el),
          shadowPath: [],
          actionSummary:
            payload.reason ||
            `Modified ${el.tagName.toLowerCase()} ${payload.refId || ''}`.trim(),
          beforeOuterHTML: el.outerHTML,
          beforeTextContent: el.textContent ?? undefined,
          beforeAttributes: beforeAttrs,
          beforeInlineStyle: el.getAttribute('style') ?? '',
          timestamp: Date.now(),
        });

        elementRegistry.set(mutationId, {
          weakRef: new WeakRef(el),
          item:
            elementRegistry.get(payload.refId || '')?.item ??
            ({
              refId: mutationId,
              shadowPath: [buildUniqueCssSelector(el)],
              selector: buildUniqueCssSelector(el),
              tag: el.tagName.toLowerCase(),
              textSnippet: '',
              attributes: {},
              bbox: { x: 0, y: 0, width: 0, height: 0 },
              overlapRatio: 1,
              isInteractive: false,
              semanticFingerprint: {
                tag: el.tagName.toLowerCase(),
                textPrefixHash: '',
                normBBox: [0, 0, 0, 0],
              },
            } satisfies ElementManifestItem),
        });

        if (typeof payload.newHtml === 'string') {
          el.innerHTML = sanitizeHtmlFragment(payload.newHtml);
        } else if (typeof payload.newText === 'string') {
          el.textContent = payload.newText;
        }

        if (payload.setStyles) {
          for (const [k, v] of Object.entries(payload.setStyles)) {
            el.style.setProperty(k, v);
          }
        }
        if (payload.setAttributes) {
          for (const [k, v] of Object.entries(payload.setAttributes)) {
            if (!k.toLowerCase().startsWith('on')) {
              el.setAttribute(k, v);
            }
          }
        }

        sendResponse({
          result: {
            modified: true,
            mutationId,
            undoStackDepth: undoStack.length,
          },
          undoCount: undoStack.length,
        });
        return false;
      }

      case 'cs:tool:browser_undo_modification': {
        const { mutationId, undoAll } = (message.payload ?? {}) as {
          mutationId?: string;
          undoAll?: boolean;
        };

        const restoreOne = (entry: MutationUndoEntry): boolean => {
          const el =
            (elementRegistry.get(entry.mutationId)?.weakRef.deref() as
              | HTMLElement
              | undefined) ??
            (resolveResilientElement({
              refId: entry.refId,
              selector: entry.selector,
            }) as HTMLElement | null);

          if (!el || !el.parentNode) return false;

          const tpl = document.createElement('template');
          tpl.innerHTML = entry.beforeOuterHTML;
          const restoredNode = tpl.content.firstElementChild;
          if (restoredNode) {
            el.replaceWith(restoredNode);
            if (entry.refId && elementRegistry.has(entry.refId)) {
              elementRegistry.get(entry.refId)!.weakRef = new WeakRef(
                restoredNode
              );
            }
            return true;
          }
          return false;
        };

        let undone = 0;
        if (undoAll) {
          while (undoStack.length > 0) {
            const entry = undoStack.pop()!;
            if (restoreOne(entry)) undone++;
          }
        } else if (mutationId) {
          const idx = undoStack.findIndex((u) => u.mutationId === mutationId);
          if (idx >= 0) {
            const [entry] = undoStack.splice(idx, 1);
            if (restoreOne(entry)) undone++;
          }
        } else if (undoStack.length > 0) {
          const entry = undoStack.pop()!;
          if (restoreOne(entry)) undone++;
        }

        sendResponse({
          result: { undoneCount: undone, remainingUndoCount: undoStack.length },
          undoCount: undoStack.length,
        });
        return false;
      }

      default:
        return false;
    }
  });

  // Query initial SidePanel open state so Floating Orb stays hidden when SidePanel is closed
  chrome.runtime
    .sendMessage({ type: 'cs:get-sidepanel-open' })
    .then((res?: { open?: boolean }) => {
      if (res?.open) {
        orbWrap.classList.add('visible');
      }
    })
    .catch(() => {});
}
