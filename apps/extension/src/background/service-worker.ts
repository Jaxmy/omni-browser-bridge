import {
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  OMNIBRIDGE_NATIVE_HOST_NAME,
  isRestrictedBrowserUrl,
  type AdaptiveThemeTokens,
  type ApiProviderKind,
  type BoundingBox,
  type BridgeWsMessage,
  type BrowserBrand,
  type ContextBundle,
  type EngineLevel,
  type ExecutionMode,
  type LocalAgentBackend,
  type Point2D,
  type TabTargetRef,
} from '@omnibridge/shared';
import { OnDemandCdpManager } from './on-demand-cdp.js';

function detectBrowserBrand(): BrowserBrand {
  const ua = navigator.userAgent || '';
  if (ua.includes('Edg/')) return 'edge';
  if (ua.includes('Chrome/')) return 'chrome';
  return 'chromium';
}

const BROWSER_BRAND = detectBrowserBrand();
const INSTANCE_ID = `${BROWSER_BRAND}-${Math.random().toString(36).slice(2, 10)}`;

let bridgeWs: WebSocket | null = null;
let bridgeHttpUrl = `http://${DEFAULT_DAEMON_HOST}:${DEFAULT_DAEMON_PORT}`;
let bridgeToken = '';
let daemonConnected = false;
let latestDaemonStatus: Extract<BridgeWsMessage, { type: 'daemon:status' }>['payload'] | null =
  null;

let currentSessionId = '';
let manualSessionPinned = false;
let setupCompleted = false;
let prefsLoaded = false;
let currentMode: ExecutionMode = 'mode-b-cli';
let currentBackend: LocalAgentBackend = 'antigravity-app';
let currentApiProvider: ApiProviderKind = 'gemini';
let currentModel = 'gemini-4-carbon-medium';
let latestDesktopSync: Record<string, unknown> | null = null;
let latestSelectedText = '';
let lastAutoSyncedUrl = '';
let tabLocked = false;
let lockedTarget: TabTargetRef | null = null;
let lastActiveWebTabId: number | null = null;
let micActive = false;

interface PersistedUserPrefs {
  setupCompleted: boolean;
  sessionId?: string;
  mode: ExecutionMode;
  backend: LocalAgentBackend;
  apiProvider: ApiProviderKind;
  model: string;
  cdpIdleMs?: number;
}

let prefsLoadPromise: Promise<void> | null = null;

async function loadPersistedPrefs(): Promise<void> {
  if (prefsLoaded) return;
  if (!prefsLoadPromise) {
    prefsLoadPromise = chrome.storage.local
      .get(['omnibridgeUserPrefs'])
      .then((res) => {
        const saved = res.omnibridgeUserPrefs as Partial<PersistedUserPrefs> | undefined;
        if (saved) {
          if (typeof saved.setupCompleted === 'boolean') {
            setupCompleted = saved.setupCompleted;
          }
          if (saved.mode) currentMode = saved.mode;
          if (saved.backend) currentBackend = saved.backend;
          if (saved.apiProvider) currentApiProvider = saved.apiProvider;
          if (typeof saved.model === 'string' && saved.model.trim()) {
            currentModel = saved.model;
          }
          if (typeof saved.cdpIdleMs === 'number') {
            cdpManager.setIdleDetachMs(saved.cdpIdleMs);
          }
        }
        prefsLoaded = true;
      })
      .catch(() => {
        prefsLoaded = true;
      });
  }
  await prefsLoadPromise;
}

async function savePersistedPrefs(): Promise<void> {
  const payload: PersistedUserPrefs = {
    setupCompleted,
    sessionId: currentSessionId,
    mode: currentMode,
    backend: currentBackend,
    apiProvider: currentApiProvider,
    model: currentModel,
  };
  await chrome.storage.local.set({ omnibridgeUserPrefs: payload }).catch(() => {});
}

const tabThemes = new Map<number, AdaptiveThemeTokens>();
const tabUndoCounts = new Map<number, number>();
let latestContextBundle: ContextBundle | null = null;

const cdpManager = new OnDemandCdpManager((tabId, level) => {
  broadcastExtensionState(tabId, level).catch(() => {});
});

// -------------------- Offscreen Document Helper --------------------

let creatingOffscreen: Promise<void> | null = null;

async function ensureOffscreenDocument(): Promise<void> {
  const offscreenUrl = chrome.runtime.getURL('offscreen.html');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const existingContexts = await (chrome.runtime as any).getContexts?.({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [offscreenUrl],
  });
  if (existingContexts && existingContexts.length > 0) {
    return;
  }
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: [
        chrome.offscreen.Reason.USER_MEDIA,
        chrome.offscreen.Reason.AUDIO_PLAYBACK,
      ],
      justification:
        'Capture 16kHz microphone audio, play 24kHz voice assistant responses, and crop DPR-aligned screenshots.',
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  await creatingOffscreen;
}

// -------------------- Native Messaging + WebSocket Bridge --------------------

async function discoverBridgeEndpoint(bypassSessionCache = false): Promise<{
  wsUrl: string;
  httpUrl: string;
  token: string;
} | null> {
  // 1. Check storage override (supports automated E2E test servers or custom port)
  const stored = await chrome.storage.local.get([
    'omnibridgeDaemonEndpoint',
  ]);
  if (stored.omnibridgeDaemonEndpoint?.wsUrl && stored.omnibridgeDaemonEndpoint?.token) {
    return stored.omnibridgeDaemonEndpoint;
  }

  // 2. Fast-path: reuse session-cached endpoint if daemon is already healthy (<5ms reconnect after SW sleep!)
  if (!bypassSessionCache && chrome.storage.session) {
    try {
      const sess = await chrome.storage.session.get(['omnibridgeSessionEndpoint']);
      const cached = sess.omnibridgeSessionEndpoint as
        | { wsUrl: string; httpUrl: string; token: string }
        | undefined;
      if (cached?.httpUrl && cached?.wsUrl && cached?.token) {
        const health = await fetch(`${cached.httpUrl}/health`, {
          signal: AbortSignal.timeout(800),
        }).catch(() => null);
        if (health?.ok) {
          return cached;
        }
      }
    } catch {
      // Fall through to Native Host
    }
  }

  // 3. Wake singleton daemon via Native Messaging Host (registered for both Chrome & Edge)
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 14000);

    try {
      const port = chrome.runtime.connectNative(OMNIBRIDGE_NATIVE_HOST_NAME);
      port.onMessage.addListener((msg: Record<string, unknown>) => {
        if (
          !settled &&
          (msg.type === 'handshake:ready' || msg.type === 'handshake:ok') &&
          typeof msg.wsUrl === 'string' &&
          typeof msg.token === 'string'
        ) {
          settled = true;
          clearTimeout(timer);
          const ep = {
            wsUrl: msg.wsUrl,
            httpUrl: String(
              msg.httpUrl ?? `http://${DEFAULT_DAEMON_HOST}:${DEFAULT_DAEMON_PORT}`
            ),
            token: msg.token,
          };
          chrome.storage.session
            ?.set({ omnibridgeSessionEndpoint: ep })
            .catch(() => {});
          resolve(ep);
          setTimeout(() => port.disconnect(), 200);
        }
      });
      port.onDisconnect.addListener(() => {
        // Read runtime.lastError to silence unchecked error log when native host isn't installed yet
        void chrome.runtime.lastError;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      });
      port.postMessage({ type: 'handshake', requestId: 'init' });
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    }
  });
}

let connectingPromise: Promise<boolean> | null = null;

async function connectToDaemon(bypassSessionCache = false): Promise<boolean> {
  if (bridgeWs && bridgeWs.readyState === WebSocket.OPEN) {
    return true;
  }
  if (connectingPromise) {
    return connectingPromise;
  }

  connectingPromise = (async () => {
    const endpoint = await discoverBridgeEndpoint(bypassSessionCache);
    if (!endpoint) {
      daemonConnected = false;
      await broadcastExtensionState();
      return false;
    }

    bridgeHttpUrl = endpoint.httpUrl;
    bridgeToken = endpoint.token;

    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const ws = new WebSocket(
        `${endpoint.wsUrl}?token=${encodeURIComponent(endpoint.token)}`
      );

      ws.onopen = async () => {
        bridgeWs = ws;
        daemonConnected = true;
        const activeTarget = await getEffectiveTabTarget();
        sendWs({
          type: 'browser:register',
          payload: {
            instanceId: INSTANCE_ID,
            browser: BROWSER_BRAND,
            activeTarget: activeTarget ?? undefined,
          },
        });
        await broadcastExtensionState();
        if (!settled) {
          settled = true;
          resolve(true);
        }
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as BridgeWsMessage;
          handleDaemonWsMessage(msg);
        } catch {
          // Ignore invalid JSON
        }
      };

      ws.onclose = () => {
        if (bridgeWs === ws) {
          bridgeWs = null;
          daemonConnected = false;
          broadcastExtensionState().catch(() => {});
          setTimeout(() => {
            connectToDaemon().catch(() => {});
          }, 3500);
        }
        if (!settled) {
          settled = true;
          resolve(false);
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      };
    });
  })().finally(() => {
    connectingPromise = null;
  });

  return connectingPromise;
}

function sendWs(msg: BridgeWsMessage): void {
  if (bridgeWs && bridgeWs.readyState === WebSocket.OPEN) {
    bridgeWs.send(JSON.stringify(msg));
  }
}

// -------------------- Active / Locked Tab Resolution --------------------

async function buildTabTargetRef(tab: chrome.tabs.Tab): Promise<TabTargetRef> {
  const url = tab.url || '';
  let origin = '';
  try {
    origin = url ? new URL(url).origin : '';
  } catch {
    origin = '';
  }
  return {
    browser: BROWSER_BRAND,
    instanceId: INSTANCE_ID,
    windowId: tab.windowId,
    tabId: tab.id ?? 0,
    url,
    title: tab.title || url,
    origin,
    locked: tabLocked,
    isRestrictedPage: isRestrictedBrowserUrl(url),
  };
}

async function getEffectiveTabTarget(preferredTabId?: number): Promise<TabTargetRef | null> {
  if (preferredTabId) {
    try {
      const t = await chrome.tabs.get(preferredTabId);
      if (!isRestrictedBrowserUrl(t.url || '')) {
        lastActiveWebTabId = t.id ?? lastActiveWebTabId;
        return buildTabTargetRef(t);
      }
    } catch {
      // Fallback below
    }
  }

  if (tabLocked && lockedTarget) {
    try {
      const t = await chrome.tabs.get(lockedTarget.tabId);
      const updated = await buildTabTargetRef(t);
      lockedTarget = { ...updated, locked: true };
      return lockedTarget;
    } catch {
      tabLocked = false;
      lockedTarget = null;
    }
  }

  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  let active = tabs[0] ?? (await chrome.tabs.query({ active: true }))[0];

  if (active && typeof active.id === 'number' && !isRestrictedBrowserUrl(active.url || '')) {
    lastActiveWebTabId = active.id;
    return buildTabTargetRef(active);
  }

  // If current focused surface is an extension/system tab (e.g. sidepanel.html or edge://extensions),
  // automatically route back to the most recent normal web tab!
  if (lastActiveWebTabId !== null) {
    try {
      const prevWebTab = await chrome.tabs.get(lastActiveWebTabId);
      if (!isRestrictedBrowserUrl(prevWebTab.url || '')) {
        return buildTabTargetRef(prevWebTab);
      }
    } catch {
      lastActiveWebTabId = null;
    }
  }

  const allTabs = await chrome.tabs.query({});
  const anyWebTab = allTabs.find(
    (t) => typeof t.id === 'number' && !isRestrictedBrowserUrl(t.url || '')
  );
  if (anyWebTab) {
    lastActiveWebTabId = anyWebTab.id!;
    return buildTabTargetRef(anyWebTab);
  }

  if (!active || typeof active.id !== 'number') return null;
  return buildTabTargetRef(active);
}

async function broadcastExtensionState(changedTabId?: number, forcedLevel?: EngineLevel): Promise<void> {
  const target = await getEffectiveTabTarget(changedTabId);
  const tabId = target?.tabId ?? 0;
  const theme = tabThemes.get(tabId);
  const engineLevel = forcedLevel ?? cdpManager.getTabLevel(tabId);
  const undoCount = tabUndoCounts.get(tabId) ?? 0;

  if (target && daemonConnected) {
    sendWs({
      type: 'browser:tab_updated',
      payload: {
        target,
        theme,
        engineLevel,
        undoCount,
      },
    });
  }

  chrome.runtime
    .sendMessage({
      type: 'ext:state-sync',
      payload: {
        browser: BROWSER_BRAND,
        prefsLoaded,
        setupCompleted,
        daemonConnected,
        daemonStatus: latestDaemonStatus,
        bridgeHttpUrl,
        bridgeToken,
        sessionId: currentSessionId,
        mode: currentMode,
        backend: currentBackend,
        apiProvider: currentApiProvider,
        model: currentModel,
        desktopSync: latestDesktopSync,
        selectedText: latestSelectedText,
        micActive,
        target,
        theme,
        engineLevel,
        undoCount,
        latestContextBundle,
      },
    })
    .catch(() => {});
}

// -------------------- Content Script & Hybrid Visual Bundle Capture --------------------

async function sendToContentScript<T = unknown>(
  tabId: number,
  message: Record<string, unknown>
): Promise<{ ok: boolean; data?: T; error?: string }> {
  try {
    const res = await chrome.tabs.sendMessage(tabId, message);
    return { ok: true, data: res as T };
  } catch {
    // Content script may not have injected yet if extension reloaded on an existing tab: inject dynamically
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js'],
      });
      const res = await chrome.tabs.sendMessage(tabId, message);
      return { ok: true, data: res as T };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

async function captureAlignedContextBundle(params: {
  tabId?: number;
  lassoPoints?: Point2D[];
  boundingBox?: BoundingBox;
  cursor?: Point2D & { timestamp: number };
  selectionMode?: 'cursor-only' | 'lasso' | 'box' | 'full-viewport';
  annotateElements?: boolean;
  pierceIframesViaCdp?: boolean;
  includeVisualCapture?: boolean;
}): Promise<ContextBundle> {
  const target = await getEffectiveTabTarget(params.tabId);
  if (!target) {
    throw new Error('No active browser tab found');
  }

  const csSnap = await sendToContentScript<{
    viewport: ContextBundle['viewport'];
    selectedText?: string;
    pageReadableExcerpt?: string;
    elements: ContextBundle['elements'];
    cursor?: Point2D & { timestamp: number };
    hasCrossOriginFrames?: boolean;
    hasClosedShadowRoots?: boolean;
    isPdfOrCanvasHeavy?: boolean;
  }>(target.tabId, {
    type: 'cs:collect-context',
    payload: {
      boundingBox: params.boundingBox,
      lassoPoints: params.lassoPoints,
    },
  });

  const csData = csSnap.data;
  const viewport = csData?.viewport ?? {
    url: target.url,
    title: target.title,
    tabId: target.tabId,
    dpr: 1,
    scrollX: 0,
    scrollY: 0,
    innerWidth: 1280,
    innerHeight: 800,
    capturedAt: Date.now(),
  };

  let engineLevelUsed: EngineLevel = 'LEVEL_0_CS';
  let axTreeSummary: string | undefined;

  // Smart On-Demand CDP Escalation: ONLY attach CDP if explicitly asked OR cross-origin iframe sits inside selection
  if (params.pierceIframesViaCdp || (params.boundingBox && csData?.hasCrossOriginFrames)) {
    axTreeSummary = await cdpManager.captureAxTreeSummary(target.tabId);
    engineLevelUsed = cdpManager.getTabLevel(target.tabId);
  }

  let overviewImageBase64: string | undefined;
  let regionCropBase64: string | undefined;
  let annotatedOverlayBase64: string | undefined;

  const shouldCaptureVisual =
    params.includeVisualCapture ??
    (params.selectionMode === 'lasso' || params.selectionMode === 'box');

  if (!target.isRestrictedPage && shouldCaptureVisual) {
    try {
      // Hide our own lasso UI briefly? No, offscreen draws clean Set-of-Mark + lasso onto clean screenshot!
      const rawDataUrl = await chrome.tabs.captureVisibleTab(target.windowId, {
        format: 'png',
      });
      await ensureOffscreenDocument();
      const composed = (await chrome.runtime.sendMessage({
        type: 'offscreen:compose-bundle-images',
        payload: {
          screenshotDataUrl: rawDataUrl,
          dpr: viewport.dpr,
          lassoPoints: params.lassoPoints,
          boundingBox: params.boundingBox,
          cursor: params.cursor ?? csData?.cursor,
          elements: csData?.elements ?? [],
          annotateElements: params.annotateElements ?? true,
        },
      })) as {
        ok: boolean;
        images?: {
          overviewImageBase64: string;
          regionCropBase64?: string;
          annotatedOverlayBase64: string;
        };
      };

      if (composed?.ok && composed.images) {
        overviewImageBase64 = composed.images.overviewImageBase64;
        regionCropBase64 = composed.images.regionCropBase64;
        annotatedOverlayBase64 = composed.images.annotatedOverlayBase64;
      }

      // If PDF/Canvas heavy page could not compute DOM theme, run 32x32 pixel theme fallback
      if (csData?.isPdfOrCanvasHeavy || !tabThemes.has(target.tabId)) {
        const themeRes = (await chrome.runtime.sendMessage({
          type: 'offscreen:sample-color',
          payload: { dataUrl: rawDataUrl },
        })) as { ok: boolean; theme?: AdaptiveThemeTokens };
        if (themeRes?.ok && themeRes.theme) {
          tabThemes.set(target.tabId, themeRes.theme);
          sendToContentScript(target.tabId, {
            type: 'cs:apply-theme',
            payload: themeRes.theme,
          }).catch(() => {});
        }
      }
    } catch {
      // Tab screenshot unavailable on system/minimized window
    }
  }

  const bundle: ContextBundle = {
    bundleId: `bundle-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sessionId: currentSessionId,
    target: {
      ...target,
      isPdfOrCanvasHeavy: csData?.isPdfOrCanvasHeavy,
    },
    viewport,
    selection: {
      mode: params.selectionMode ?? (params.lassoPoints ? 'lasso' : params.boundingBox ? 'box' : 'full-viewport'),
      cursor: params.cursor ?? csData?.cursor,
      lassoPoints: params.lassoPoints,
      boundingBox: params.boundingBox,
    },
    selectedText: csData?.selectedText,
    pageReadableExcerpt: csData?.pageReadableExcerpt,
    axTreeSummary,
    overviewImageBase64,
    regionCropBase64,
    annotatedOverlayBase64,
    elements: csData?.elements ?? [],
    hasCrossOriginFrames: csData?.hasCrossOriginFrames,
    hasClosedShadowRoots: csData?.hasClosedShadowRoots,
    engineLevelUsed,
    createdAt: Date.now(),
  };

  latestContextBundle = bundle;
  sendWs({ type: 'browser:context_bundle', payload: bundle });
  await broadcastExtensionState(target.tabId);
  return bundle;
}

// -------------------- Incoming Daemon WS & Tool RPC Execution --------------------

async function handleDaemonWsMessage(msg: BridgeWsMessage): Promise<void> {
  if (msg.type === 'daemon:status') {
    latestDaemonStatus = msg.payload;
    if (msg.payload.desktopSync) {
      latestDesktopSync = msg.payload.desktopSync as unknown as Record<string, unknown>;
      // Preserve user's explicitly chosen model once setup is completed
      if (!setupCompleted && msg.payload.desktopSync.activeModel) {
        currentModel = msg.payload.desktopSync.activeModel;
      }
    }
    await broadcastExtensionState();
    return;
  }

  if (msg.type === 'desktop:sync_state') {
    latestDesktopSync = msg.payload as unknown as Record<string, unknown>;
    if (!setupCompleted && msg.payload.activeModel) {
      currentModel = msg.payload.activeModel;
    }
    await broadcastExtensionState();
    return;
  }

  if (msg.type === 'chat:stream_event') {
    if (!setupCompleted && msg.payload.kind === 'model_synced' && msg.payload.syncedModel) {
      currentModel = msg.payload.syncedModel;
    }
    // Route audio playback / barge-in interruption to Offscreen AudioEngine
    if (msg.payload.kind === 'voice_audio_chunk' && msg.payload.audioBase64) {
      await ensureOffscreenDocument();
      chrome.runtime
        .sendMessage({
          type: 'offscreen:play-pcm24',
          payload: { audioBase64: msg.payload.audioBase64 },
        })
        .catch(() => {});
    } else if (msg.payload.kind === 'voice_interrupted') {
      chrome.runtime.sendMessage({ type: 'offscreen:flush-playback' }).catch(() => {});
    }

    // Forward stream event to SidePanel & Content Script Voice Orb
    chrome.runtime
      .sendMessage({
        type: 'ext:chat-stream-event',
        payload: msg.payload,
      })
      .catch(() => {});
    return;
  }

  if (msg.type === 'rpc:tool_request') {
    const { requestId, toolName, args, target: requestedTarget } = msg.payload;
    try {
      const target = await getEffectiveTabTarget(requestedTarget?.tabId);
      if (!target) {
        sendWs({
          type: 'rpc:tool_response',
          payload: { requestId, ok: false, error: 'No active browser tab' },
        });
        return;
      }

      const tabId = target.tabId;
      let result: unknown;
      let engineLevelUsed: EngineLevel = 'LEVEL_0_CS';

      switch (toolName) {
        case 'browser_get_page_context': {
          const cs = await sendToContentScript<Record<string, unknown>>(tabId, {
            type: 'cs:get-page-context',
            payload: args,
          });
          if (!cs.ok) throw new Error(cs.error || 'Content script unreachable');
          let axTree: string | undefined;
          if (args.includeAxTree) {
            axTree = await cdpManager.captureAxTreeSummary(tabId);
            engineLevelUsed = cdpManager.getTabLevel(tabId);
          }
          result = { ...cs.data, axTree };
          break;
        }

        case 'browser_capture_visual_context': {
          const bundle = await captureAlignedContextBundle({
            tabId,
            boundingBox: args.region as BoundingBox | undefined,
            annotateElements: args.annotateElements !== false,
            pierceIframesViaCdp: Boolean(args.pierceIframesViaCdp),
          });
          engineLevelUsed = bundle.engineLevelUsed;
          result = bundle;
          break;
        }

        case 'browser_query_elements':
        case 'browser_highlight_elements':
        case 'browser_jump_to_element':
        case 'browser_clear_annotations':
        case 'browser_modify_element':
        case 'browser_undo_modification': {
          const cs = await sendToContentScript<{
            result: unknown;
            undoCount?: number;
          }>(tabId, {
            type: `cs:tool:${toolName}`,
            payload: args,
          });
          if (!cs.ok) throw new Error(cs.error || `Failed executing ${toolName}`);
          if (typeof cs.data?.undoCount === 'number') {
            tabUndoCounts.set(tabId, cs.data.undoCount);
            await broadcastExtensionState(tabId);
          }
          result = cs.data?.result ?? cs.data;
          break;
        }

        case 'browser_simulate_mouse': {
          let x = typeof args.x === 'number' ? args.x : undefined;
          let y = typeof args.y === 'number' ? args.y : undefined;
          if ((x === undefined || y === undefined) && (args.refId || args.selector)) {
            const center = await sendToContentScript<{ x: number; y: number }>(tabId, {
              type: 'cs:resolve-element-center',
              payload: { refId: args.refId, selector: args.selector },
            });
            if (!center.ok || !center.data) {
              throw new Error(`Target element not found for ${String(args.refId || args.selector)}`);
            }
            x = center.data.x;
            y = center.data.y;
          }
          if (x === undefined || y === undefined) {
            throw new Error('Mouse coordinates (x, y) or valid refId/selector required');
          }
          const cdpRes = await cdpManager.dispatchTrustedMouse(tabId, {
            action: (args.action as 'click' | 'dblclick' | 'move' | 'wheel') || 'click',
            x,
            y,
            deltaY: typeof args.deltaY === 'number' ? args.deltaY : undefined,
          });
          engineLevelUsed = cdpRes.level;
          if (!cdpRes.ok) throw new Error(cdpRes.error);
          result = cdpRes.value;
          break;
        }

        case 'browser_simulate_keyboard': {
          if (args.refId || args.selector) {
            const center = await sendToContentScript<{ x: number; y: number; sensitive?: boolean }>(
              tabId,
              {
                type: 'cs:resolve-element-center',
                payload: { refId: args.refId, selector: args.selector, focus: true },
              }
            );
            if (center.data?.sensitive) {
              throw new Error('Sensitive password/payment input is blocked by security gate');
            }
          }
          const cdpRes = await cdpManager.dispatchTrustedKeyboard(tabId, {
            text: typeof args.text === 'string' ? args.text : undefined,
            key: typeof args.key === 'string' ? args.key : undefined,
          });
          engineLevelUsed = cdpRes.level;
          if (!cdpRes.ok) throw new Error(cdpRes.error);
          result = cdpRes.value;
          break;
        }

        case 'browser_capture_snapshot': {
          const csDom = await sendToContentScript<Record<string, unknown>>(tabId, {
            type: 'cs:get-page-context',
            payload: { maxTextChars: 25000 },
          });
          const snapRes = await cdpManager.captureMhtmlAndAxSnapshot(tabId);
          engineLevelUsed = snapRes.level;
          if (snapRes.ok) {
            result = {
              url: target.url,
              mhtml: snapRes.value.mhtml,
              screenshotBase64: snapRes.value.screenshotBase64,
              domSummary: csDom.data,
            };
          } else {
            // Level 2 fallback when native F12 DevTools is already open
            const fallbackShot = await chrome.tabs
              .captureVisibleTab(target.windowId, { format: 'png' })
              .catch(() => undefined);
            result = {
              url: target.url,
              screenshotBase64: fallbackShot,
              domSummary: csDom.data,
              note: 'Captured via Level 0/2 fallback because native F12 DevTools occupied CDP',
            };
          }
          break;
        }

        case 'browser_render_mindmap': {
          result = { renderedInSidePanel: true };
          break;
        }

        default:
          throw new Error(`Unsupported tool ${toolName}`);
      }

      sendWs({
        type: 'rpc:tool_response',
        payload: { requestId, ok: true, result, engineLevelUsed },
      });
    } catch (err) {
      sendWs({
        type: 'rpc:tool_response',
        payload: {
          requestId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }
}

// -------------------- Extension Runtime Messaging & Lifecycle --------------------

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel
    ?.setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => {});

  chrome.contextMenus?.removeAll(() => {
    chrome.contextMenus.create({
      id: 'omnibridge-lasso',
      title: '使用 OmniPage AI 圈选解读此区域 (Alt+Q)',
      contexts: ['all'],
    });
  });

  connectToDaemon().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  connectToDaemon().catch(() => {});
});

chrome.contextMenus?.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'omnibridge-lasso' && tab?.id) {
    await sendToContentScript(tab.id, { type: 'cs:activate-lasso' });
  }
});

chrome.commands?.onCommand.addListener(async (command) => {
  const target = await getEffectiveTabTarget();
  if (!target) return;
  if (command === 'toggle-lasso') {
    await sendToContentScript(target.tabId, { type: 'cs:activate-lasso' });
  } else if (command === 'toggle-voice-orb') {
    await toggleVoiceMicrophone(!micActive);
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  latestSelectedText = '';
  latestContextBundle = null;
  broadcastExtensionState(tabId).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    latestSelectedText = '';
    latestContextBundle = null;
    broadcastExtensionState(tabId).catch(() => {});
  } else if (changeInfo.status === 'complete') {
    broadcastExtensionState(tabId).catch(() => {});
  }
});

async function toggleVoiceMicrophone(enable: boolean): Promise<{ ok: boolean; error?: string }> {
  if (!enable) {
    micActive = false;
    chrome.runtime.sendMessage({ type: 'offscreen:mic-stop' }).catch(() => {});
    sendWs({
      type: 'voice:stream_end',
      payload: {
        sessionId: currentSessionId,
        mode: currentMode,
        backend: currentBackend,
        contextBundle: latestContextBundle ?? undefined,
      },
    });
    await broadcastExtensionState();
    return { ok: true };
  }

  const stored = await chrome.storage.local.get(['omnibridgeMicGranted']);
  await ensureOffscreenDocument();
  const started = (await chrome.runtime.sendMessage({
    type: 'offscreen:mic-start',
    payload: { sessionId: currentSessionId },
  })) as { ok: boolean; error?: string };

  if (!started?.ok) {
    if (!stored.omnibridgeMicGranted) {
      await chrome.tabs.create({ url: chrome.runtime.getURL('mic-setup.html') });
    }
    micActive = false;
    await broadcastExtensionState();
    return {
      ok: false,
      error:
        started?.error ||
        '首次使用麦克风请在新打开的授权标签页中点击允许。',
    };
  }

  micActive = true;
  await connectToDaemon();
  // Capture fresh passive cursor context when user opens mic
  captureAlignedContextBundle({ selectionMode: 'cursor-only' }).catch(() => {});
  await broadcastExtensionState();
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;

  // 1. Content Script reports real-time OKLCH page theme tokens or text selection
  if (message.type === 'cs:theme-updated') {
    const tabId = sender.tab?.id;
    if (typeof tabId === 'number' && message.payload) {
      tabThemes.set(tabId, message.payload as AdaptiveThemeTokens);
      broadcastExtensionState(tabId).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'cs:selection-changed') {
    latestSelectedText = String(message.payload?.selectedText ?? '').trim();
    broadcastExtensionState(sender.tab?.id).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'cs:url-changed') {
    latestSelectedText = '';
    latestContextBundle = null;
    manualSessionPinned = false;
    broadcastExtensionState(sender.tab?.id).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  // 2. Content Script finished a Lasso / Box selection (+ optional immediate prompt)
  if (message.type === 'cs:lasso-completed') {
    const tabId = sender.tab?.id;
    (async () => {
      await connectToDaemon();
      if (tabId && sender.tab?.windowId) {
        chrome.sidePanel?.open({ tabId }).catch(() => {});
      }
      const bundle = await captureAlignedContextBundle({
        tabId,
        lassoPoints: message.payload.lassoPoints,
        boundingBox: message.payload.boundingBox,
        cursor: message.payload.cursor,
        selectionMode: message.payload.mode,
      });

      if (message.payload.promptText) {
        sendWs({
          type: 'chat:send_turn',
          payload: {
            sessionId: currentSessionId,
            mode: currentMode,
            backend: currentBackend,
            model: currentModel,
            text: String(message.payload.promptText),
            modality: 'text',
            contextBundle: bundle,
            target: bundle.target,
          },
        });
        chrome.runtime
          .sendMessage({
            type: 'ext:user-prompt-dispatched',
            payload: {
              text: String(message.payload.promptText),
              bundle,
            },
          })
          .catch(() => {});
      }
      sendResponse({ ok: true, bundleId: bundle.bundleId });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  // 3. Content Script Floating Orb toggles microphone or SidePanel
  if (message.type === 'cs:orb-toggle-mic') {
    toggleVoiceMicrophone(!micActive)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'cs:orb-open-sidepanel') {
    if (sender.tab?.id) {
      chrome.sidePanel?.open({ tabId: sender.tab.id }).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  // 3b. Content Script queries whether SidePanel is currently open (controls Floating Orb visibility)
  if (message.type === 'cs:get-sidepanel-open') {
    sendResponse({ ok: true, open: keepAlivePorts.size > 0 });
    return false;
  }

  // 4. Offscreen or SidePanel forwards 16kHz PCM audio chunks & Hybrid VAD turn-end
  if (message.type === 'offscreen:audio-chunk' || message.type === 'sp:voice-audio-chunk') {
    sendWs({
      type: 'voice:pcm_chunk',
      payload: {
        sessionId: currentSessionId,
        mode: currentMode,
        backend: currentBackend,
        apiProvider: currentApiProvider,
        model: currentModel,
        pcm16Base64: message.payload.pcm16Base64,
        rms: message.payload.rms,
      },
    });
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]?.id) {
        chrome.tabs
          .sendMessage(tabs[0].id, {
            type: 'cs:voice-rms',
            payload: { rms: message.payload.rms, active: true },
          })
          .catch(() => {});
      }
    });
    if (message.type === 'offscreen:audio-chunk') {
      chrome.runtime
        .sendMessage({
          type: 'ext:voice-rms',
          payload: { rms: message.payload.rms, active: micActive },
        })
        .catch(() => {});
    }
    return false;
  }

  if (message.type === 'offscreen:vad-turn-end' || message.type === 'sp:voice-audio-end') {
    (async () => {
      const target = await getEffectiveTabTarget();
      let liveSel = latestSelectedText;
      if (target && !target.isRestrictedPage) {
        const selRes = await sendToContentScript<{ selectedText?: string }>(
          target.tabId,
          { type: 'cs:get-live-selection' }
        );
        if (selRes.ok && typeof selRes.data?.selectedText === 'string') {
          liveSel = selRes.data.selectedText.trim();
        }
      }
      sendWs({
        type: 'voice:stream_end',
        payload: {
          sessionId: currentSessionId,
          mode: currentMode,
          backend: currentBackend,
          apiProvider: currentApiProvider,
          model: currentModel,
          selectedText: liveSel || undefined,
          contextBundle: latestContextBundle ?? undefined,
        },
      });
    })().catch(() => {});
    return false;
  }

  // 5. SidePanel UI commands
  if (message.type === 'sp:init') {
    (async () => {
      await loadPersistedPrefs();
      const connected = await connectToDaemon();
      const target = await getEffectiveTabTarget();
      if (target && !tabThemes.has(target.tabId) && !target.isRestrictedPage) {
        await sendToContentScript(target.tabId, { type: 'cs:request-theme' });
      }
      await broadcastExtensionState();

      // Auto-sync current page only when setup is already completed and caller did not skip
      if (
        setupCompleted &&
        connected &&
        target &&
        !target.isRestrictedPage &&
        message.payload?.autoSyncPage !== false &&
        (message.payload?.forceNewConversation || lastAutoSyncedUrl !== target.url)
      ) {
        lastAutoSyncedUrl = target.url;
        const bundle = await captureAlignedContextBundle({
          tabId: target.tabId,
          selectionMode: 'full-viewport',
        }).catch(() => null);
        if (bundle) {
          sendWs({
            type: 'session:open_page',
            payload: {
              sessionId: currentSessionId,
              mode: currentMode,
              backend: currentBackend,
              model: currentModel,
              contextBundle: bundle,
              forceNewConversation: Boolean(message.payload?.forceNewConversation),
            },
          });
        }
      }
      sendResponse({
        ok: true,
        setupCompleted,
        sessionId: currentSessionId,
        daemonConnected: connected,
        mode: currentMode,
        backend: currentBackend,
        apiProvider: currentApiProvider,
        model: currentModel,
      });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'sp:verify-and-enter') {
    (async () => {
      await loadPersistedPrefs();
      const reqMode = (message.payload?.mode ?? currentMode) as ExecutionMode;
      const reqBackend = (message.payload?.backend ?? currentBackend) as LocalAgentBackend;
      const reqApiProvider = (message.payload?.apiProvider ??
        currentApiProvider) as ApiProviderKind;
      const reqModel = String(message.payload?.model ?? currentModel);
      const apiConfig = message.payload?.apiConfig as
        | { apiKey?: string; baseUrl?: string; customModelId?: string }
        | undefined;
      const autoStart = message.payload?.autoStart !== false;

      // Step 1: Ensure local Bridge Daemon is connected (auto-wake via Native Host if needed)
      let connected = await connectToDaemon(false);
      if (!connected) {
        connected = await connectToDaemon(true);
      }
      if (!connected) {
        sendResponse({
          ok: false,
          stage: 'daemon',
          error:
            '本地 Bridge Daemon 未启动且自动唤醒失败。请先手动运行 npm run daemon:start（或重新运行 scripts/install-native-host.ps1），然后点击「重试连接」。',
        });
        return;
      }

      // Step 2: Persist API settings on daemon if Mode A
      if (reqMode === 'mode-a-live' && apiConfig) {
        const cfgRes = await fetch(`${bridgeHttpUrl}/api/config`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bridgeToken}`,
          },
          body: JSON.stringify({
            provider: reqApiProvider,
            apiKey: apiConfig.apiKey || undefined,
            baseUrl: apiConfig.baseUrl || undefined,
            customModelId: apiConfig.customModelId || undefined,
          }),
        }).catch(() => null);
        if (!cfgRes || !cfgRes.ok) {
          sendResponse({
            ok: false,
            stage: 'config',
            error: '保存多模态 API 配置失败，请确认本地 Bridge Daemon 运行正常后重试。',
          });
          return;
        }
      }

      // Step 3: Verify selected backend service (auto-start if closed)
      const readyRes = await fetch(`${bridgeHttpUrl}/api/backend/ensure-ready`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bridgeToken}`,
        },
        body: JSON.stringify({
          mode: reqMode,
          backend: reqBackend,
          apiProvider: reqApiProvider,
          autoStart,
        }),
      })
        .then((r) => r.json())
        .catch((err) => ({
          ok: false,
          error: `后台服务链路检测异常：${err instanceof Error ? err.message : String(err)}`,
        }));

      if (!readyRes?.ok) {
        await broadcastExtensionState();
        sendResponse({
          ok: false,
          stage: 'backend',
          launched: Boolean(readyRes?.launched),
          error:
            readyRes?.error ||
            '所选后台服务未启动或不可用，请手动开启后点击「重试连接」。',
        });
        return;
      }

      // Step 4: Link verified! Commit & persist user choice so it never resets automatically
      currentMode = reqMode;
      currentBackend = reqBackend;
      currentApiProvider = reqApiProvider;
      currentModel = reqModel;
      setupCompleted = true;
      await savePersistedPrefs();

      sendWs({
        type: 'session:set_model',
        payload: {
          sessionId: currentSessionId,
          mode: currentMode,
          backend: currentBackend,
          apiProvider: currentApiProvider,
          model: currentModel,
        },
      });

      await broadcastExtensionState();

      // Respond immediately once link is verified (do NOT spawn a new greeting turn —
      // SidePanel calls sp:resolve-page-session to resume existing webpage history or create a fresh session)
      sendResponse({
        ok: true,
        autoStarted: Boolean(readyRes.autoStarted),
        detail: readyRes.detail || '链路已就绪',
      });
    })().catch((err) =>
      sendResponse({
        ok: false,
        stage: 'unknown',
        error: err instanceof Error ? err.message : String(err),
      })
    );
    return true;
  }

  if (message.type === 'sp:resolve-page-session') {
    (async () => {
      await loadPersistedPrefs();
      const connected = await connectToDaemon(false);
      const target = await getEffectiveTabTarget();
      const pageUrl = String(message.payload?.pageUrl || target?.url || '').trim();
      const pageTitle = String(message.payload?.pageTitle || target?.title || '').trim();
      const forceNew = Boolean(message.payload?.forceNew);

      if (!connected) {
        sendResponse({
          ok: false,
          sessionId: currentSessionId,
          turns: [],
          meta: null,
          pageUrl,
        });
        return;
      }

      const res = await fetch(`${bridgeHttpUrl}/api/sessions/resolve-for-page`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bridgeToken}`,
        },
        body: JSON.stringify({ pageUrl, pageTitle, forceNew }),
      })
        .then((r) => r.json())
        .catch(() => null);

      if (res?.ok && res.sessionId) {
        currentSessionId = String(res.sessionId);
        manualSessionPinned = false;
        lastAutoSyncedUrl = pageUrl;
        await savePersistedPrefs();
        await broadcastExtensionState();
        sendResponse({
          ok: true,
          action: res.action,
          sessionId: currentSessionId,
          meta: res.meta ?? null,
          turns: res.turns ?? [],
          pageUrl,
        });
        return;
      }

      sendResponse({
        ok: false,
        sessionId: currentSessionId,
        turns: [],
        meta: null,
        pageUrl,
      });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'sp:new-session') {
    (async () => {
      await loadPersistedPrefs();
      const connected = await connectToDaemon(false);
      const target = await getEffectiveTabTarget();
      const pageUrl = String(message.payload?.pageUrl || target?.url || '').trim();
      const pageTitle = String(message.payload?.pageTitle || target?.title || '').trim();
      let newSid = `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

      if (connected && pageUrl && !target?.isRestrictedPage) {
        const res = await fetch(`${bridgeHttpUrl}/api/sessions/resolve-for-page`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bridgeToken}`,
          },
          body: JSON.stringify({ pageUrl, pageTitle, forceNew: true }),
        })
          .then((r) => r.json())
          .catch(() => null);
        if (res?.ok && res.sessionId) {
          newSid = String(res.sessionId);
        }
      }

      currentSessionId = newSid;
      manualSessionPinned = false;
      lastAutoSyncedUrl = pageUrl;
      latestDesktopSync = null;
      await savePersistedPrefs();
      await broadcastExtensionState();
      sendResponse({ ok: true, sessionId: currentSessionId });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'sp:switch-session') {
    (async () => {
      await loadPersistedPrefs();
      const targetSid = String(message.payload?.sessionId || currentSessionId).trim();
      if (!targetSid) {
        sendResponse({ ok: false, error: 'Invalid sessionId' });
        return;
      }
      const target = await getEffectiveTabTarget();
      const pageUrl = String(message.payload?.pageUrl || target?.url || '').trim();
      currentSessionId = targetSid;
      manualSessionPinned = true;
      if (pageUrl) lastAutoSyncedUrl = pageUrl;
      await savePersistedPrefs();
      const connected = await connectToDaemon(false);
      if (!connected) {
        await broadcastExtensionState();
        sendResponse({ ok: true, sessionId: targetSid, turns: [], meta: null });
        return;
      }
      const res = await fetch(`${bridgeHttpUrl}/api/sessions/switch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bridgeToken}`,
        },
        body: JSON.stringify({
          sessionId: targetSid,
          pageUrl: target?.isRestrictedPage ? undefined : pageUrl || undefined,
        }),
      })
        .then((r) => r.json())
        .catch(() => ({ ok: false, turns: [], meta: null }));
      await broadcastExtensionState();
      sendResponse({
        ok: Boolean(res?.ok),
        sessionId: targetSid,
        meta: res?.meta ?? null,
        turns: res?.turns ?? [],
      });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'sp:list-sessions') {
    (async () => {
      const connected = await connectToDaemon(false);
      if (!connected) {
        sendResponse({ ok: false, sessions: [] });
        return;
      }
      const res = await fetch(`${bridgeHttpUrl}/api/sessions`, {
        headers: { Authorization: `Bearer ${bridgeToken}` },
      })
        .then((r) => r.json())
        .catch(() => ({ ok: false, sessions: [] }));
      sendResponse({ ok: Boolean(res?.ok), sessions: res?.sessions ?? [] });
    })().catch((err) => sendResponse({ ok: false, sessions: [], error: String(err) }));
    return true;
  }

  if (message.type === 'sp:delete-session') {
    (async () => {
      const targetSid = String(message.payload?.sessionId || '').trim();
      const connected = await connectToDaemon(false);
      if (!connected || !targetSid) {
        sendResponse({ ok: false });
        return;
      }
      await fetch(
        `${bridgeHttpUrl}/api/sessions/${encodeURIComponent(targetSid)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${bridgeToken}` },
        }
      ).catch(() => {});
      if (targetSid === currentSessionId) {
        currentSessionId = `session-${Date.now().toString(36)}`;
        lastAutoSyncedUrl = '';
        await savePersistedPrefs();
        await broadcastExtensionState();
      }
      sendResponse({ ok: true, activeSessionId: currentSessionId });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'sp:fetch-models') {
    (async () => {
      const connected = await connectToDaemon(false);
      if (!connected) {
        sendResponse({ ok: false });
        return;
      }
      const qMode = String(message.payload?.mode ?? currentMode);
      const qBackend = String(message.payload?.backend ?? currentBackend);
      const qApi = String(message.payload?.apiProvider ?? currentApiProvider);
      const refresh = message.payload?.refresh ? '&refresh=1' : '';
      const res = await fetch(
        `${bridgeHttpUrl}/api/models?mode=${encodeURIComponent(qMode)}&backend=${encodeURIComponent(qBackend)}&apiProvider=${encodeURIComponent(qApi)}${refresh}`,
        {
          headers: { Authorization: `Bearer ${bridgeToken}` },
        }
      )
        .then((r) => r.json())
        .catch(() => ({ ok: false }));
      sendResponse(res);
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'sp:set-preferences') {
    if (message.payload.mode) currentMode = message.payload.mode;
    if (message.payload.backend) currentBackend = message.payload.backend;
    if (message.payload.apiProvider) currentApiProvider = message.payload.apiProvider;
    if (message.payload.model) {
      currentModel = String(message.payload.model);
      sendWs({
        type: 'session:set_model',
        payload: {
          sessionId: currentSessionId,
          mode: currentMode,
          backend: currentBackend,
          apiProvider: currentApiProvider,
          model: currentModel,
        },
      });
    }
    if (typeof message.payload.setupCompleted === 'boolean') {
      setupCompleted = message.payload.setupCompleted;
    }
    if (typeof message.payload.cdpIdleMs === 'number') {
      cdpManager.setIdleDetachMs(message.payload.cdpIdleMs);
    }
    savePersistedPrefs().catch(() => {});
    if (typeof message.payload.tabLocked === 'boolean') {
      tabLocked = message.payload.tabLocked;
      getEffectiveTabTarget().then((t) => {
        lockedTarget = tabLocked && t ? { ...t, locked: true } : null;
        broadcastExtensionState().catch(() => {});
      });
    } else {
      broadcastExtensionState().catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'sp:start-lasso') {
    (async () => {
      const target = await getEffectiveTabTarget();
      if (!target) return sendResponse({ ok: false, error: 'No active tab' });
      const res = await sendToContentScript(target.tabId, {
        type: 'cs:activate-lasso',
      });
      // Fallback for PDF / restricted canvas where Content Script cannot mount overlay
      if (!res.ok) {
        const shot = await chrome.tabs.captureVisibleTab(target.windowId, {
          format: 'png',
        });
        sendResponse({ ok: true, pdfFallbackScreenshot: shot });
        return;
      }
      sendResponse({ ok: true });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'sp:capture-context') {
    captureAlignedContextBundle({
      boundingBox: message.payload?.boundingBox,
      selectionMode: message.payload?.boundingBox ? 'box' : 'full-viewport',
    })
      .then((bundle) => sendResponse({ ok: true, bundle }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'sp:send-chat') {
    (async () => {
      let connected = await connectToDaemon(false);
      if (!connected) {
        // Retry once bypassing session cache to wake daemon via Native Host if it was stopped
        connected = await connectToDaemon(true);
      }
      if (!connected) {
        sendResponse({
          ok: false,
          error:
            '本地 Bridge Daemon 未连接。请先运行 scripts/install-native-host.ps1 或 npm run daemon:start。',
        });
        return;
      }
      const target = await getEffectiveTabTarget();
      const userPromptText = String(message.payload.text || '');
      const needsVisualCapture =
        /图|截|画|界面|样式|颜色|布局|排版|公式|架构|流程图|看到|看下|视觉|UI|screenshot|image|chart|diagram|visual|layout|color/i.test(
          userPromptText
        );

      // 1. ALWAYS pull real-time live selection directly from active webpage DOM first
      //    so stale Turn-1 selection NEVER shadows what the user just highlighted!
      let liveSelectedText = '';
      if (target && !target.isRestrictedPage) {
        const selRes = await sendToContentScript<{ selectedText?: string }>(
          target.tabId,
          { type: 'cs:get-live-selection' }
        );
        if (selRes.ok && typeof selRes.data?.selectedText === 'string') {
          liveSelectedText = selRes.data.selectedText.trim();
        } else if (typeof message.payload.selectedText === 'string') {
          liveSelectedText = message.payload.selectedText.trim();
        }
      } else if (typeof message.payload.selectedText === 'string') {
        liveSelectedText = message.payload.selectedText.trim();
      }
      latestSelectedText = liveSelectedText;

      // 2. Keep staged Lasso/Box bundle on same URL; otherwise ALWAYS refresh lightweight live DOM
      //    context (<15ms when no visual capture needed) so scroll/elements/selection are 100% fresh!
      const hasFreshLasso =
        latestContextBundle &&
        (latestContextBundle.selection.mode === 'lasso' ||
          latestContextBundle.selection.mode === 'box') &&
        (!target?.url || latestContextBundle.target.url === target.url);
      let bundle: ContextBundle | null = hasFreshLasso
        ? latestContextBundle
        : await captureAlignedContextBundle({
            selectionMode: 'full-viewport',
            includeVisualCapture: needsVisualCapture,
          }).catch(() => latestContextBundle);
      if (bundle) {
        bundle = {
          ...bundle,
          selectedText: liveSelectedText || undefined,
        };
      }

      // 3. Honor SidePanel sessionId if provided, and enforce per-page URL isolation before dispatch
      if (typeof message.payload.sessionId === 'string' && message.payload.sessionId.trim()) {
        currentSessionId = message.payload.sessionId.trim();
      }
      const normTargetUrl = (target?.url || '').split('#')[0].replace(/\/+$/, '');
      const normSyncedUrl = (lastAutoSyncedUrl || '').split('#')[0].replace(/\/+$/, '');
      if (
        (!currentSessionId || (!manualSessionPinned && normTargetUrl && normTargetUrl !== normSyncedUrl)) &&
        target &&
        !target.isRestrictedPage
      ) {
        const resolved = await fetch(`${bridgeHttpUrl}/api/sessions/resolve-for-page`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bridgeToken}`,
          },
          body: JSON.stringify({ pageUrl: target.url, pageTitle: target.title }),
        })
          .then((r) => r.json())
          .catch(() => null);
        if (resolved?.ok && resolved.sessionId) {
          currentSessionId = String(resolved.sessionId);
          lastAutoSyncedUrl = target.url;
          await savePersistedPrefs();
          await broadcastExtensionState();
        }
      }

      sendWs({
        type: 'chat:send_turn',
        payload: {
          sessionId: currentSessionId,
          mode: currentMode,
          backend: currentBackend,
          apiProvider: currentApiProvider,
          model: currentModel,
          text: String(message.payload.text),
          modality: 'text',
          // Pass explicit string (even '') so agent-types NEVER falls back to stale bundle.selectedText!
          selectedText: liveSelectedText,
          contextBundle: bundle ?? undefined,
          userAttachments: message.payload.userAttachments,
          target: target ?? undefined,
        },
      });
      sendResponse({ ok: true, bundle });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'sp:abort-chat') {
    chrome.runtime.sendMessage({ type: 'offscreen:flush-playback' }).catch(() => {});
    sendWs({
      type: 'chat:abort_turn',
      payload: { sessionId: currentSessionId },
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'sp:toggle-mic') {
    toggleVoiceMicrophone(Boolean(message.payload?.enable))
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'sp:approval-decision') {
    sendWs({
      type: 'approval:decision',
      payload: message.payload,
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'sp:element-action') {
    (async () => {
      const target = await getEffectiveTabTarget();
      if (!target) return sendResponse({ ok: false });
      const { action, refId, selector, textQuote } = message.payload;
      if (action === 'hover') {
        await sendToContentScript(target.tabId, {
          type: 'cs:tool:browser_highlight_elements',
          payload: { items: [{ refId, selector, label: refId }] },
        });
      } else if (action === 'jump') {
        await sendToContentScript(target.tabId, {
          type: 'cs:tool:browser_jump_to_element',
          payload: { refId, selector, textQuote },
        });
      } else if (action === 'clear') {
        await sendToContentScript(target.tabId, {
          type: 'cs:tool:browser_clear_annotations',
          payload: {},
        });
      } else if (action === 'undo-all') {
        const res = await sendToContentScript<{ undoCount?: number }>(
          target.tabId,
          {
            type: 'cs:tool:browser_undo_modification',
            payload: { undoAll: true },
          }
        );
        if (typeof res.data?.undoCount === 'number') {
          tabUndoCounts.set(target.tabId, res.data.undoCount);
          await broadcastExtensionState(target.tabId);
        }
      } else if (action === 'snapshot') {
        const snap = await cdpManager.captureMhtmlAndAxSnapshot(target.tabId);
        await broadcastExtensionState(target.tabId);
        sendResponse({ ok: snap.ok, level: snap.level });
        return;
      }
      sendResponse({ ok: true });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  return false;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.omnibridgeDaemonEndpoint?.newValue) {
    const switchEndpoint = async () => {
      if (connectingPromise) {
        await connectingPromise.catch(() => {});
      }
      if (bridgeWs) {
        const old = bridgeWs;
        bridgeWs = null;
        daemonConnected = false;
        try {
          old.close();
        } catch {
          // Ignore close error
        }
      }
      connectingPromise = null;
      await connectToDaemon();
    };
    switchEndpoint().catch(() => {});
  }
});

// Keep MV3 Service Worker & WebSocket alive while SidePanel is open (prevents 30s idle disconnect!)
const keepAlivePorts = new Set<chrome.runtime.Port>();
let wsKeepAliveTimer: ReturnType<typeof setInterval> | null = null;

function broadcastOrbVisibility(visible: boolean): void {
  chrome.tabs.query({}, (tabs) => {
    for (const t of tabs) {
      if (typeof t.id === 'number' && !isRestrictedBrowserUrl(t.url || '')) {
        chrome.tabs
          .sendMessage(t.id, {
            type: 'cs:set-orb-visible',
            payload: { visible },
          })
          .catch(() => {});
      }
    }
  });
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'sidepanel-keepalive') return;
  const wasClosed = keepAlivePorts.size === 0;
  keepAlivePorts.add(port);
  if (wasClosed) {
    broadcastOrbVisibility(true);
  }

  if (!wsKeepAliveTimer) {
    wsKeepAliveTimer = setInterval(() => {
      if (keepAlivePorts.size === 0) {
        if (wsKeepAliveTimer) clearInterval(wsKeepAliveTimer);
        wsKeepAliveTimer = null;
        return;
      }
      if (!bridgeWs || bridgeWs.readyState !== WebSocket.OPEN) {
        connectToDaemon(false).catch(() => {});
      } else {
        try {
          // Lightweight ping frame keeps MV3 worker + local WebSocket active
          bridgeWs.send(JSON.stringify({ type: 'ping' }));
        } catch {
          connectToDaemon(false).catch(() => {});
        }
      }
    }, 18_000);
  }

  port.onDisconnect.addListener(() => {
    keepAlivePorts.delete(port);
    if (keepAlivePorts.size === 0) {
      broadcastOrbVisibility(false);
      if (wsKeepAliveTimer) {
        clearInterval(wsKeepAliveTimer);
        wsKeepAliveTimer = null;
      }
    }
  });
});

// Load persisted user preferences & attempt proactive connection on worker wake
loadPersistedPrefs()
  .then(() => connectToDaemon())
  .catch(() => {});
