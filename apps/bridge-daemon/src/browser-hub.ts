import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  evaluateActionGate,
  getBrowserToolByName,
  wrapUntrustedPageContent,
  type ApprovalRequest,
  type BridgeWsMessage,
  type BrowserBrand,
  type ContextBundle,
  type EngineLevel,
  type MindMapNode,
  type TabTargetRef,
} from '@omnibridge/shared';
import type { BridgeStorage } from './storage.js';

interface ConnectedBrowserClient {
  instanceId: string;
  browser: BrowserBrand;
  ws: WebSocket;
  activeTarget?: TabTargetRef;
  engineLevel: EngineLevel;
  undoCount: number;
  lastSeenAt: number;
}

interface PendingRpc {
  resolve: (res: { ok: boolean; result?: unknown; error?: string; engineLevelUsed?: EngineLevel }) => void;
  timer: NodeJS.Timeout;
}

interface PendingApproval {
  request: ApprovalRequest;
  origin: string;
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout;
}

export class BrowserHub {
  private readonly clients = new Map<string, ConnectedBrowserClient>();
  private readonly sessionTabLocks = new Map<string, TabTargetRef>();
  private readonly pendingRpcs = new Map<string, PendingRpc>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly trustedSessionOrigins = new Set<string>();
  private latestBundle: ContextBundle | null = null;
  private readonly storage: BridgeStorage;

  constructor(storage: BridgeStorage) {
    this.storage = storage;
  }

  registerClient(
    ws: WebSocket,
    info: { instanceId: string; browser: BrowserBrand; activeTarget?: TabTargetRef }
  ): void {
    this.clients.set(info.instanceId, {
      instanceId: info.instanceId,
      browser: info.browser,
      ws,
      activeTarget: info.activeTarget,
      engineLevel: 'LEVEL_0_CS',
      undoCount: 0,
      lastSeenAt: Date.now(),
    });
  }

  unregisterSocket(ws: WebSocket): void {
    for (const [id, client] of this.clients.entries()) {
      if (client.ws === ws) {
        this.clients.delete(id);
      }
    }
  }

  updateClientTab(
    ws: WebSocket,
    payload: {
      target: TabTargetRef;
      engineLevel: EngineLevel;
      undoCount: number;
    }
  ): void {
    for (const client of this.clients.values()) {
      if (client.ws === ws) {
        client.activeTarget = payload.target;
        client.engineLevel = payload.engineLevel;
        client.undoCount = payload.undoCount;
        client.lastSeenAt = Date.now();
        return;
      }
    }
  }

  recordContextBundle(bundle: ContextBundle): ContextBundle {
    const persisted = this.storage.persistContextBundle(bundle);
    this.latestBundle = persisted;
    if (bundle.target.locked) {
      this.sessionTabLocks.set(bundle.sessionId, bundle.target);
    }
    return persisted;
  }

  getLatestBundle(): ContextBundle | null {
    return this.latestBundle;
  }

  lockSessionToTarget(sessionId: string, target: TabTargetRef): void {
    if (target.locked) {
      this.sessionTabLocks.set(sessionId, target);
    } else {
      this.sessionTabLocks.delete(sessionId);
    }
  }

  getConnectedSummary(): Array<{
    instanceId: string;
    browser: BrowserBrand;
    activeTarget?: TabTargetRef;
    engineLevel: EngineLevel;
    undoCount: number;
  }> {
    return Array.from(this.clients.values()).map((c) => ({
      instanceId: c.instanceId,
      browser: c.browser,
      activeTarget: c.activeTarget,
      engineLevel: c.engineLevel,
      undoCount: c.undoCount,
    }));
  }

  broadcast(msg: BridgeWsMessage): void {
    const raw = JSON.stringify(msg);
    for (const client of this.clients.values()) {
      if (client.ws.readyState === 1) {
        client.ws.send(raw);
      }
    }
  }

  handleToolResponse(payload: {
    requestId: string;
    ok: boolean;
    result?: unknown;
    error?: string;
    engineLevelUsed?: EngineLevel;
  }): void {
    const pending = this.pendingRpcs.get(payload.requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingRpcs.delete(payload.requestId);
    pending.resolve(payload);
  }

  handleApprovalDecision(payload: {
    approvalId: string;
    approved: boolean;
    trustDomainForSession?: boolean;
  }): void {
    const pending = this.pendingApprovals.get(payload.approvalId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingApprovals.delete(payload.approvalId);
    if (payload.approved && payload.trustDomainForSession && pending.origin) {
      this.trustedSessionOrigins.add(pending.origin);
    }
    pending.resolve(payload.approved);
  }

  private resolveTargetClient(options?: {
    sessionId?: string;
    browser?: BrowserBrand;
    tabId?: number;
  }): { client: ConnectedBrowserClient; target?: Partial<TabTargetRef> } | null {
    if (this.clients.size === 0) return null;

    if (options?.sessionId) {
      const locked = this.sessionTabLocks.get(options.sessionId);
      if (locked) {
        const lockedClient = this.clients.get(locked.instanceId);
        if (lockedClient && lockedClient.ws.readyState === 1) {
          return { client: lockedClient, target: locked };
        }
      }
    }

    const candidates = Array.from(this.clients.values())
      .filter((c) => c.ws.readyState === 1)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt);

    if (candidates.length === 0) return null;

    if (options?.browser) {
      const byBrand = candidates.find((c) => c.browser === options.browser);
      if (byBrand) {
        return {
          client: byBrand,
          target: {
            browser: options.browser,
            tabId: options.tabId ?? byBrand.activeTarget?.tabId,
          },
        };
      }
    }

    const chosen = candidates[0];
    return {
      client: chosen,
      target: {
        browser: chosen.browser,
        tabId: options?.tabId ?? chosen.activeTarget?.tabId,
        url: chosen.activeTarget?.url,
      },
    };
  }

  async executeBrowserTool(
    toolName: string,
    args: Record<string, unknown>,
    context?: { sessionId?: string; turnId?: string }
  ): Promise<{
    ok: boolean;
    result?: unknown;
    error?: string;
    engineLevelUsed?: EngineLevel;
  }> {
    const toolDef = getBrowserToolByName(toolName);
    if (!toolDef) {
      return { ok: false, error: `Unknown browser tool: ${toolName}` };
    }

    const parsed = toolDef.schema.safeParse(args);
    if (!parsed.success) {
      return {
        ok: false,
        error: `Invalid arguments for ${toolName}: ${parsed.error.message}`,
      };
    }

    const resolved = this.resolveTargetClient({
      sessionId: context?.sessionId,
      browser: args.browser as BrowserBrand | undefined,
      tabId: typeof args.tabId === 'number' ? args.tabId : undefined,
    });

    if (!resolved) {
      return {
        ok: false,
        error:
          '当前未检测到已连接的 Edge 或 Chrome 浏览器扩展实例，请打开浏览器并激活 OmniPage Bridge。',
      };
    }

    const targetUrl =
      resolved.target?.url || resolved.client.activeTarget?.url || 'https://unknown.local';

    // Check if target refId corresponds to a sensitive password/payment input in latest manifest
    const refIdArg = typeof args.refId === 'string' ? args.refId : undefined;
    const matchedEl = refIdArg
      ? this.latestBundle?.elements.find((e) => e.refId === refIdArg)
      : undefined;

    const gate = evaluateActionGate({
      gateCategory: toolDef.gateCategory,
      targetUrl,
      isSensitiveInput: matchedEl?.isSensitiveInput,
      trustedSessionOrigins: this.trustedSessionOrigins,
    });

    if (gate.decision === 'block') {
      return { ok: false, error: `[安全拦截] ${gate.reason}` };
    }

    if (gate.decision === 'require_confirmation') {
      const approved = await this.requestUserApproval({
        sessionId: context?.sessionId ?? 'mcp-external',
        turnId: context?.turnId ?? 'mcp-turn',
        toolName,
        args,
        targetUrl,
        reason: gate.reason,
        riskLevel: gate.riskLevel === 'high' ? 'high' : 'medium',
      });
      if (!approved) {
        return { ok: false, error: '用户拒绝了该浏览器交互操作请求。' };
      }
    }

    // Special local handling when rendering mindmap: also broadcast to SidePanel immediately
    if (toolName === 'browser_render_mindmap' && args.root) {
      this.broadcast({
        type: 'chat:stream_event',
        payload: {
          sessionId: context?.sessionId ?? 'mcp-external',
          turnId: context?.turnId ?? crypto.randomUUID(),
          kind: 'mindmap',
          mindMap: args.root as MindMapNode,
        },
      });
    }

    const requestId = crypto.randomUUID();
    const rpcPromise = new Promise<{
      ok: boolean;
      result?: unknown;
      error?: string;
      engineLevelUsed?: EngineLevel;
    }>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(requestId);
        resolve({
          ok: false,
          error: `Browser tool ${toolName} timed out after 20s`,
        });
      }, 20_000);
      this.pendingRpcs.set(requestId, { resolve, timer });
    });

    const msg: BridgeWsMessage = {
      type: 'rpc:tool_request',
      payload: {
        requestId,
        toolName,
        args: parsed.data as Record<string, unknown>,
        target: resolved.target,
      },
    };
    resolved.client.ws.send(JSON.stringify(msg));

    const response = await rpcPromise;

    // Persist snapshot files if browser_capture_snapshot returned MHTML/PNG data
    if (response.ok && toolName === 'browser_capture_snapshot' && response.result) {
      const snap = response.result as {
        url?: string;
        mhtml?: string;
        screenshotBase64?: string;
        domSummary?: unknown;
      };
      const saved = this.storage.saveSnapshotArchive({
        label: typeof args.label === 'string' ? args.label : undefined,
        url: snap.url ?? targetUrl,
        mhtml: snap.mhtml,
        screenshotBase64: snap.screenshotBase64,
        domSummary: snap.domSummary,
      });
      return {
        ...response,
        result: {
          snapshotDir: saved.snapshotDir,
          files: saved.files,
          url: snap.url ?? targetUrl,
        },
      };
    }

    // Wrap untrusted webpage text outputs against Prompt Injection
    if (
      response.ok &&
      (toolName === 'browser_get_page_context' || toolName === 'browser_query_elements') &&
      response.result
    ) {
      return {
        ...response,
        result: {
          data: response.result,
          securityWrappedText: wrapUntrustedPageContent(
            targetUrl,
            JSON.stringify(response.result).slice(0, 24000),
            toolName.toUpperCase()
          ),
        },
      };
    }

    return response;
  }

  private requestUserApproval(params: {
    sessionId: string;
    turnId: string;
    toolName: string;
    args: Record<string, unknown>;
    targetUrl: string;
    reason: string;
    riskLevel: 'medium' | 'high';
  }): Promise<boolean> {
    const approvalId = crypto.randomUUID();
    let origin = '';
    try {
      origin = new URL(params.targetUrl).origin;
    } catch {
      origin = '';
    }

    const request: ApprovalRequest = {
      approvalId,
      sessionId: params.sessionId,
      toolName: params.toolName,
      args: params.args,
      targetUrl: params.targetUrl,
      reason: params.reason,
      riskLevel: params.riskLevel,
      createdAt: Date.now(),
    };

    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingApprovals.delete(approvalId);
        resolve(false);
      }, 60_000);

      this.pendingApprovals.set(approvalId, {
        request,
        origin,
        resolve,
        timer,
      });

      this.broadcast({
        type: 'chat:stream_event',
        payload: {
          sessionId: params.sessionId,
          turnId: params.turnId,
          kind: 'approval_required',
          approval: request,
        },
      });
    });
  }
}
