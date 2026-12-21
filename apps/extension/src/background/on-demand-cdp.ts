import {
  DEFAULT_CDP_IDLE_DETACH_MS,
  type EngineLevel,
} from '@omnibridge/shared';

interface TabCdpSession {
  tabId: number;
  level: EngineLevel;
  idleTimer?: ReturnType<typeof setTimeout>;
  lastUsedAt: number;
}

/**
 * Three-Tier On-Demand F12 CDP Manager (`chrome.debugger`).
 * - Level 0 (Default): Zero yellow banner; handled via Content Script + captureVisibleTab.
 * - Level 1 (On-Demand Short-Lease): Attaches `chrome.debugger` 1.3 only when piercing iframes/closed shadow DOM,
 *   capturing MHTML/AXTree, or dispatching hardware-trusted `Input.dispatchMouseEvent` / `dispatchKeyEvent`;
 *   automatically detaches after `idleMs` (default 10s) so the browser yellow debug banner vanishes!
 * - Level 2 (External F12 Coexistence): Detects native F12 DevTools open and degrades cleanly without errors.
 */
export class OnDemandCdpManager {
  private readonly sessions = new Map<number, TabCdpSession>();
  private idleDetachMs: number = DEFAULT_CDP_IDLE_DETACH_MS;
  private readonly onLevelChange: (tabId: number, level: EngineLevel) => void;

  constructor(onLevelChange: (tabId: number, level: EngineLevel) => void) {
    this.onLevelChange = onLevelChange;

    chrome.debugger.onDetach.addListener((source, reason) => {
      if (typeof source.tabId === 'number') {
        const prev = this.sessions.get(source.tabId);
        if (prev?.idleTimer) clearTimeout(prev.idleTimer);
        const nextLevel: EngineLevel =
          reason === 'replaced_with_devtools'
            ? 'LEVEL_2_EXTERNAL_DEVTOOLS'
            : 'LEVEL_0_CS';
        this.sessions.set(source.tabId, {
          tabId: source.tabId,
          level: nextLevel,
          lastUsedAt: Date.now(),
        });
        this.onLevelChange(source.tabId, nextLevel);
      }
    });

    chrome.tabs.onRemoved.addListener((tabId) => {
      const s = this.sessions.get(tabId);
      if (s?.idleTimer) clearTimeout(s.idleTimer);
      this.sessions.delete(tabId);
    });
  }

  setIdleDetachMs(ms: number): void {
    this.idleDetachMs = ms;
  }

  getTabLevel(tabId: number): EngineLevel {
    return this.sessions.get(tabId)?.level ?? 'LEVEL_0_CS';
  }

  async withCdp<T>(
    tabId: number,
    fn: (send: <R = unknown>(method: string, params?: Record<string, unknown>) => Promise<R>) => Promise<T>
  ): Promise<{ ok: true; value: T; level: EngineLevel } | { ok: false; error: string; level: EngineLevel }> {
    const attached = await this.ensureAttached(tabId);
    if (!attached.ok) {
      return { ok: false, error: attached.error, level: attached.level };
    }

    const send = <R = unknown>(
      method: string,
      params?: Record<string, unknown>
    ): Promise<R> =>
      chrome.debugger.sendCommand({ tabId }, method, params) as Promise<R>;

    try {
      const value = await fn(send);
      this.scheduleIdleDetach(tabId);
      return { ok: true, value, level: 'LEVEL_1_CDP' };
    } catch (err) {
      this.scheduleIdleDetach(tabId);
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        level: this.getTabLevel(tabId),
      };
    }
  }

  async forceDetach(tabId: number): Promise<void> {
    const s = this.sessions.get(tabId);
    if (!s) return;
    if (s.idleTimer) clearTimeout(s.idleTimer);
    if (s.level === 'LEVEL_1_CDP') {
      try {
        await chrome.debugger.detach({ tabId });
      } catch {
        // Ignore already detached
      }
    }
    this.sessions.set(tabId, {
      tabId,
      level: 'LEVEL_0_CS',
      lastUsedAt: Date.now(),
    });
    this.onLevelChange(tabId, 'LEVEL_0_CS');
  }

  private async ensureAttached(
    tabId: number
  ): Promise<{ ok: true; level: 'LEVEL_1_CDP' } | { ok: false; error: string; level: EngineLevel }> {
    const existing = this.sessions.get(tabId);
    if (existing?.level === 'LEVEL_1_CDP') {
      this.scheduleIdleDetach(tabId);
      return { ok: true, level: 'LEVEL_1_CDP' };
    }

    try {
      await chrome.debugger.attach({ tabId }, '1.3');
      await chrome.debugger.sendCommand({ tabId }, 'DOM.enable').catch(() => {});
      await chrome.debugger.sendCommand({ tabId }, 'Page.enable').catch(() => {});
      await chrome.debugger
        .sendCommand({ tabId }, 'Target.setAutoAttach', {
          autoAttach: true,
          waitForDebuggerOnStart: false,
          flatten: true,
        })
        .catch(() => {});

      const session: TabCdpSession = {
        tabId,
        level: 'LEVEL_1_CDP',
        lastUsedAt: Date.now(),
      };
      this.sessions.set(tabId, session);
      this.onLevelChange(tabId, 'LEVEL_1_CDP');
      this.scheduleIdleDetach(tabId);
      return { ok: true, level: 'LEVEL_1_CDP' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isExternalDevTools =
        msg.toLowerCase().includes('another debugger') ||
        msg.toLowerCase().includes('already attached');
      const fallbackLevel: EngineLevel = isExternalDevTools
        ? 'LEVEL_2_EXTERNAL_DEVTOOLS'
        : 'LEVEL_0_CS';

      this.sessions.set(tabId, {
        tabId,
        level: fallbackLevel,
        lastUsedAt: Date.now(),
      });
      this.onLevelChange(tabId, fallbackLevel);
      return { ok: false, error: msg, level: fallbackLevel };
    }
  }

  private scheduleIdleDetach(tabId: number): void {
    const session = this.sessions.get(tabId);
    if (!session || session.level !== 'LEVEL_1_CDP') return;
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.lastUsedAt = Date.now();

    if (this.idleDetachMs <= 0) {
      // Sticky mode if user explicitly configured 0 / negative
      return;
    }

    session.idleTimer = setTimeout(() => {
      this.forceDetach(tabId).catch(() => {});
    }, this.idleDetachMs);
  }

  async dispatchTrustedMouse(
    tabId: number,
    params: {
      action: 'click' | 'dblclick' | 'move' | 'wheel';
      x: number;
      y: number;
      deltaY?: number;
    }
  ) {
    return this.withCdp(tabId, async (send) => {
      const { x, y, action } = params;
      await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x,
        y,
      });

      if (action === 'wheel') {
        await send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x,
          y,
          deltaX: 0,
          deltaY: params.deltaY ?? 240,
        });
      } else if (action === 'click' || action === 'dblclick') {
        const clickCount = action === 'dblclick' ? 2 : 1;
        for (let i = 1; i <= clickCount; i++) {
          await send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x,
            y,
            button: 'left',
            clickCount: i,
          });
          await send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x,
            y,
            button: 'left',
            clickCount: i,
          });
        }
      }
      return { dispatched: action, x, y, isTrusted: true };
    });
  }

  async dispatchTrustedKeyboard(
    tabId: number,
    params: { text?: string; key?: string }
  ) {
    return this.withCdp(tabId, async (send) => {
      if (params.text) {
        await send('Input.insertText', { text: params.text });
      }
      if (params.key) {
        await send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: params.key,
        });
        await send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: params.key,
        });
      }
      return { dispatchedText: params.text, dispatchedKey: params.key, isTrusted: true };
    });
  }

  async captureMhtmlAndAxSnapshot(tabId: number) {
    return this.withCdp(tabId, async (send) => {
      const [mhtmlRes, shotRes, axRes] = await Promise.all([
        send<{ data: string }>('Page.captureSnapshot', { format: 'mhtml' }),
        send<{ data: string }>('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
        }),
        send<{ nodes?: Array<Record<string, unknown>> }>('Accessibility.getFullAXTree').catch(
          () => ({ nodes: [] })
        ),
      ]);

      return {
        mhtml: mhtmlRes.data,
        screenshotBase64: shotRes.data,
        axNodeCount: axRes.nodes?.length ?? 0,
      };
    });
  }

  async captureAxTreeSummary(tabId: number): Promise<string> {
    const res = await this.withCdp(tabId, async (send) => {
      const ax = await send<{
        nodes?: Array<{
          role?: { value?: string };
          name?: { value?: string };
          ignored?: boolean;
        }>;
      }>('Accessibility.getFullAXTree');
      const lines = (ax.nodes ?? [])
        .filter((n) => !n.ignored && n.role?.value && n.role.value !== 'generic')
        .slice(0, 120)
        .map((n) => `[${n.role?.value}] ${n.name?.value ?? ''}`.trim());
      return lines.join('\n');
    });
    return res.ok ? res.value : '';
  }
}
