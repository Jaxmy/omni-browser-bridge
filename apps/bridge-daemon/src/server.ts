import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  MODEL_CATALOG,
  OMNIBRIDGE_EXTENSION_ID,
  verifyLocalBridgeAuth,
  type ApiProviderKind,
  type ApiProviderSettings,
  type BridgeWsMessage,
  type ContextBundle,
  type DesktopSyncStatus,
  type ExecutionMode,
  type LocalAgentBackend,
  type UserAttachment,
} from '@omnibridge/shared';
import { BrowserHub } from './browser-hub.js';
import { BridgeStorage } from './storage.js';
import {
  buildOmniBridgeMcpServer,
  createHubDispatcher,
} from './mcp/mcp-server.js';
import {
  AntigravityDesktopBridge,
  type AntigravityLsEndpoint,
  type DesktopTranscriptEvent,
} from './agents/antigravity-desktop-adapter.js';
import { ClaudeAdapter } from './agents/claude-adapter.js';
import { AgyAdapter } from './agents/agy-adapter.js';
import { CodexAdapter } from './agents/codex-adapter.js';
import type { LocalAgentAdapter } from './agents/agent-types.js';
import { LiveApiEngine } from './voice/live-api-engine.js';
import {
  LocalSttTtsEngine,
  buildPcm16MonoWavBuffer,
} from './voice/local-stt-tts-engine.js';
import { UniversalMultimodalApiEngine } from './voice/multimodal-api-engine.js';
import { syncAvailableModels } from './models/model-sync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface BridgeDaemonOptions {
  host?: string;
  port?: number;
  storageDir?: string;
  allowedExtensionIds?: string[];
}

export class BridgeDaemonServer {
  readonly storage: BridgeStorage;
  readonly hub: BrowserHub;
  readonly antigravityDesktop: AntigravityDesktopBridge;
  readonly claudeAdapter: ClaudeAdapter;
  readonly agyAdapter: AgyAdapter;
  readonly codexAdapter: CodexAdapter;
  readonly liveEngine: LiveApiEngine;
  readonly multimodalApi: UniversalMultimodalApiEngine;
  readonly localSpeech: LocalSttTtsEngine;
  private readonly host: string;
  private port: number;
  private readonly allowedExtensionIds: string[];
  private readonly token: string;
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private readonly activeAborts = new Map<string, AbortController>();
  private readonly sessionModels = new Map<string, string>();
  private readonly sessionVoicePcmFallback = new Map<string, Buffer[]>();
  private latestDesktopSync: DesktopSyncStatus | undefined;

  constructor(options: BridgeDaemonOptions = {}) {
    this.host = options.host ?? DEFAULT_DAEMON_HOST;
    this.port = options.port ?? DEFAULT_DAEMON_PORT;
    this.allowedExtensionIds = options.allowedExtensionIds ?? [
      OMNIBRIDGE_EXTENSION_ID,
    ];
    this.storage = new BridgeStorage(options.storageDir);
    this.token = this.storage.getOrCreateAuthToken();
    this.hub = new BrowserHub(this.storage);
    this.antigravityDesktop = new AntigravityDesktopBridge(this.storage.baseDir);
    this.claudeAdapter = new ClaudeAdapter(
      this.storage.baseDir,
      path.resolve(__dirname, 'mcp', 'stdio-proxy.js')
    );
    this.agyAdapter = new AgyAdapter();
    this.codexAdapter = new CodexAdapter();
    this.liveEngine = new LiveApiEngine(() => this.resolveApiSettings().apiKey);
    this.multimodalApi = new UniversalMultimodalApiEngine();
    this.localSpeech = new LocalSttTtsEngine();
  }

  getAuthToken(): string {
    return this.token;
  }

  getPort(): number {
    return this.port;
  }

  private resolveApiSettings(preferredProvider?: ApiProviderKind): ApiProviderSettings {
    const cfgFile = path.join(this.storage.baseDir, 'config.json');
    let saved: {
      provider?: ApiProviderKind;
      apiKey?: string;
      geminiApiKey?: string;
      baseUrl?: string;
      customModelId?: string;
    } = {};
    if (fs.existsSync(cfgFile)) {
      try {
        saved = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      } catch {
        saved = {};
      }
    }

    const provider = preferredProvider ?? saved.provider ?? 'gemini';
    const apiKey =
      saved.apiKey ||
      saved.geminiApiKey ||
      (provider === 'gemini'
        ? process.env.GEMINI_API_KEY
        : process.env.OPENAI_API_KEY);

    return {
      provider,
      apiKey,
      baseUrl: saved.baseUrl,
      customModelId: saved.customModelId,
    };
  }

  private saveLocalConfig(patch: Partial<ApiProviderSettings> & { geminiApiKey?: string }): void {
    const cfgFile = path.join(this.storage.baseDir, 'config.json');
    let existing: Record<string, unknown> = {};
    if (fs.existsSync(cfgFile)) {
      try {
        existing = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      } catch {
        existing = {};
      }
    }
    const cleanPatch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined && v !== '') {
        cleanPatch[k] = v;
      }
    }
    const next = { ...existing, ...cleanPatch, updatedAt: Date.now() };
    fs.writeFileSync(cfgFile, JSON.stringify(next, null, 2), { mode: 0o600 });
  }

  private resolveDefaultModel(
    mode: ExecutionMode,
    backend: LocalAgentBackend,
    requested?: string,
    apiProvider?: ApiProviderKind
  ): string {
    if (requested) return requested;
    const catalogKey =
      mode === 'mode-a-live'
        ? `api-${apiProvider ?? this.resolveApiSettings().provider}`
        : backend;
    return MODEL_CATALOG[catalogKey]?.[0]?.id ?? 'gemini-4-carbon-medium';
  }

  private hydrateAdaptersForSession(
    sid: string,
    meta: ReturnType<BridgeStorage['getSessionMeta']>,
    turns: ReturnType<BridgeStorage['getSessionTurns']>
  ): void {
    this.antigravityDesktop.hydrateSessionFromHistory({
      sessionId: sid,
      turns,
      externalConversationId: meta?.externalThreadId,
      syncedUrl: meta?.pageUrl,
      title: meta?.title,
      model: meta?.model,
    });
    if (meta?.backend === 'claude') {
      this.claudeAdapter.setSessionId(sid, meta.externalThreadId, meta.pageUrl);
    } else if (meta?.backend === 'agy' || meta?.backend === 'antigravity-app') {
      this.agyAdapter.setConversationId(sid, meta.externalThreadId, meta.pageUrl);
    } else if (meta?.backend === 'codex' || meta?.backend === 'codex-app') {
      this.codexAdapter.setThreadId(sid, meta.externalThreadId, meta.pageUrl);
    }
    if (meta?.pageUrl) {
      this.multimodalApi.setSessionPageUrl(sid, meta.pageUrl);
    }
  }

  private async ensureBackendReady(
    mode: ExecutionMode,
    backend: LocalAgentBackend,
    apiProvider?: ApiProviderKind,
    autoStart = true
  ): Promise<{
    ok: boolean;
    autoStarted?: boolean;
    launched?: boolean;
    detail?: string;
    error?: string;
  }> {
    if (mode === 'mode-a-live') {
      const provider = apiProvider ?? this.resolveApiSettings().provider;
      const settings = this.resolveApiSettings(provider);
      if (!settings.apiKey) {
        return {
          ok: false,
          error: `尚未配置 ${provider === 'gemini' ? 'Gemini' : provider === 'openai' ? 'OpenAI' : '兼容多模态'} API Key，请填写后重试。`,
        };
      }
      if (provider === 'openai-compatible' && !settings.baseUrl) {
        return {
          ok: false,
          error: '兼容 OpenAI 协议端点需要填写 Base URL（例如 https://.../v1）后再连接。',
        };
      }
      return {
        ok: true,
        detail: `${provider === 'gemini' ? 'Gemini API' : provider === 'openai' ? 'OpenAI API' : '通用多模态 API'} 链路配置已校验就绪`,
      };
    }

    if (backend === 'antigravity-app') {
      const liveCheck = await this.antigravityDesktop.isDesktopReachable();
      if (liveCheck.connected) {
        return { ok: true, autoStarted: false, detail: 'Antigravity 桌面端已直连' };
      }
      // Self-healing: if Antigravity Desktop rotated its ephemeral LS port before a hook fired,
      // official `agy` shares the exact same Antigravity server, account & subscription — connect instantly!
      if (this.agyAdapter.detectInstallation().installed) {
        return {
          ok: true,
          autoStarted: false,
          detail: 'Antigravity 已通过官方共享引擎自动连通',
        };
      }
      return this.antigravityDesktop.ensureDesktopRunning(autoStart);
    }

    if (backend === 'claude') {
      const info = this.claudeAdapter.detectInstallation();
      if (info.installed) {
        return { ok: true, detail: 'Claude Code CLI 已就绪' };
      }
      return {
        ok: false,
        error:
          '未检测到 Claude Code CLI。请手动安装并登录 Claude CLI，或切换至其他已就绪的后台。',
      };
    }

    if (backend === 'agy') {
      const info = this.agyAdapter.detectInstallation();
      if (info.installed) {
        return { ok: true, detail: 'Antigravity CLI (agy) 已就绪' };
      }
      return {
        ok: false,
        error:
          '未在本机 PATH 中检测到 Antigravity CLI (agy)。请手动安装 agy，或选择「Antigravity 桌面端」。',
      };
    }

    if (backend === 'codex-app') {
      const localAppData = process.env.LOCALAPPDATA || '';
      const codexExeCandidates = [
        path.join(localAppData, 'Programs', 'Codex', 'Codex.exe'),
        path.join(localAppData, 'Programs', 'OpenAI Codex', 'Codex.exe'),
      ];
      const foundExe = codexExeCandidates.find((p) => p && fs.existsSync(p));
      const codexCli = this.codexAdapter.detectInstallation();
      if (foundExe && autoStart) {
        try {
          const child = spawn(foundExe, [], {
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
          });
          child.unref();
          return {
            ok: true,
            autoStarted: true,
            launched: true,
            detail: '已启动 Codex 桌面端并就绪',
          };
        } catch (err) {
          return {
            ok: false,
            error: `自动启动 Codex 桌面端失败：${err instanceof Error ? err.message : String(err)}。请手动打开 Codex 桌面端后重试。`,
          };
        }
      }
      if (codexCli.installed) {
        return { ok: true, detail: 'Codex 运行环境已就绪' };
      }
      return {
        ok: false,
        error:
          '未检测到 Codex 桌面端或 Codex CLI。请手动打开 Codex 桌面端（或安装 codex CLI）后点击重试。',
      };
    }

    if (backend === 'codex') {
      const info = this.codexAdapter.detectInstallation();
      if (info.installed) {
        return { ok: true, detail: 'Codex CLI 已就绪' };
      }
      return {
        ok: false,
        error:
          '未检测到 Codex CLI。请先安装并登录 codex，或切换至其他已就绪的后台。',
      };
    }

    return { ok: false, error: `未知后台类型：${backend}` };
  }

  async start(): Promise<{ host: string; port: number; token: string }> {
    const dispatcher = createHubDispatcher(this.hub);

    this.httpServer = http.createServer(async (req, res) => {
      const urlObj = new URL(req.url ?? '/', `http://${this.host}:${this.port}`);

      if (req.method === 'GET' && urlObj.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            pid: process.pid,
            version: '0.2.0',
          })
        );
        return;
      }

      if (urlObj.pathname === '/mcp') {
        const origin = req.headers.origin;
        if (
          origin &&
          !origin.startsWith(`chrome-extension://${OMNIBRIDGE_EXTENSION_ID}`)
        ) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ error: 'Forbidden webpage Origin on MCP endpoint' })
          );
          return;
        }
        const mcpInstance = buildOmniBridgeMcpServer(dispatcher);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        res.on('close', () => {
          transport.close().catch(() => {});
        });
        await mcpInstance.connect(transport);
        await transport.handleRequest(req, res);
        return;
      }

      // Handle CORS headers & preflight OPTIONS before Bearer auth (browsers omit Authorization on preflight)
      const reqOrigin = req.headers.origin;
      const isAllowedExtOrigin =
        !reqOrigin ||
        this.allowedExtensionIds.some((id) => reqOrigin === `chrome-extension://${id}`);
      if (isAllowedExtOrigin) {
        res.setHeader(
          'Access-Control-Allow-Origin',
          reqOrigin ?? `chrome-extension://${OMNIBRIDGE_EXTENSION_ID}`
        );
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization'
        );
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(isAllowedExtOrigin ? 204 : 403);
        res.end();
        return;
      }

      const auth = verifyLocalBridgeAuth({
        authorizationHeader: req.headers.authorization,
        tokenQueryParam: urlObj.searchParams.get('token') ?? undefined,
        expectedToken: this.token,
        originHeader: req.headers.origin,
        allowedExtensionIds: this.allowedExtensionIds,
      });

      if (!auth.ok) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: auth.error }));
        return;
      }

      if (req.method === 'POST' && urlObj.pathname === '/api/mcp/tool') {
        const body = await this.readJsonBody<{
          toolName: string;
          args: Record<string, unknown>;
        }>(req);
        const result = await dispatcher.callTool(body.toolName, body.args ?? {});
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === 'GET' && urlObj.pathname === '/api/mcp/resource') {
        const uri = urlObj.searchParams.get('uri') ?? '';
        const content = await dispatcher.readResource(uri);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(content);
        return;
      }

      if (req.method === 'POST' && urlObj.pathname === '/api/antigravity-link') {
        const body = await this.readJsonBody<Partial<AntigravityLsEndpoint>>(req);
        if (body.lsAddress && body.csrfToken) {
          this.antigravityDesktop.saveEndpoint({
            lsAddress: body.lsAddress,
            csrfToken: body.csrfToken,
            appDataDir:
              body.appDataDir ||
              path.join(
                process.env.USERPROFILE || process.env.HOME || '',
                '.gemini',
                'antigravity'
              ),
            agentApiExe: body.agentApiExe || '',
            updatedAt: Date.now(),
          });
          await this.broadcastDaemonStatus();
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.method === 'POST' && urlObj.pathname === '/api/config') {
        const body = await this.readJsonBody<
          Partial<ApiProviderSettings> & { geminiApiKey?: string }
        >(req);
        this.saveLocalConfig(body);
        await this.broadcastDaemonStatus();
        const resolved = this.resolveApiSettings();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            apiConfig: {
              provider: resolved.provider,
              hasApiKey: Boolean(resolved.apiKey),
              baseUrl: resolved.baseUrl,
              customModelId: resolved.customModelId,
            },
          })
        );
        return;
      }

      if (req.method === 'POST' && urlObj.pathname === '/api/backend/ensure-ready') {
        const body = await this.readJsonBody<{
          mode: ExecutionMode;
          backend: LocalAgentBackend;
          apiProvider?: ApiProviderKind;
          autoStart?: boolean;
        }>(req);
        const result = await this.ensureBackendReady(
          body.mode ?? 'mode-b-cli',
          body.backend ?? 'antigravity-app',
          body.apiProvider,
          body.autoStart !== false
        );
        await this.broadcastDaemonStatus();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === 'GET' && urlObj.pathname === '/api/models') {
        const mode = (urlObj.searchParams.get('mode') ?? 'mode-b-cli') as ExecutionMode;
        const backend = (urlObj.searchParams.get('backend') ??
          'antigravity-app') as LocalAgentBackend;
        const apiProvider = (urlObj.searchParams.get('apiProvider') ??
          this.resolveApiSettings().provider) as ApiProviderKind;
        const forceRefresh = urlObj.searchParams.get('refresh') === '1';
        const result = await syncAvailableModels({
          mode,
          backend,
          apiProvider,
          apiSettings: this.resolveApiSettings(apiProvider),
          latestDesktopModel: this.latestDesktopSync?.activeModel,
          forceRefresh,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ...result }));
        return;
      }

      if (req.method === 'GET' && urlObj.pathname === '/api/sessions') {
        const sessions = this.storage.listSessions(50);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, sessions }));
        return;
      }

      if (req.method === 'POST' && urlObj.pathname === '/api/sessions/resolve-for-page') {
        const body = await this.readJsonBody<{
          pageUrl?: string;
          pageTitle?: string;
          forceNew?: boolean;
        }>(req);
        const resolved = this.storage.resolveSessionForPage({
          pageUrl: body.pageUrl,
          pageTitle: body.pageTitle,
          forceNew: Boolean(body.forceNew),
        });
        if (resolved.action === 'resumed') {
          this.hydrateAdaptersForSession(
            resolved.sessionId,
            resolved.meta,
            resolved.turns
          );
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            action: resolved.action,
            sessionId: resolved.sessionId,
            meta: resolved.meta,
            turns: resolved.turns,
            bindingSource: resolved.bindingSource,
          })
        );
        return;
      }

      if (req.method === 'POST' && urlObj.pathname === '/api/sessions/switch') {
        const body = await this.readJsonBody<{ sessionId: string; pageUrl?: string }>(req);
        const sid = String(body.sessionId || '').trim();
        const meta = sid ? this.storage.getSessionMeta(sid) : null;
        const turns = sid ? this.storage.getSessionTurns(sid) : [];
        if (sid) {
          this.hydrateAdaptersForSession(sid, meta, turns);
          if (body.pageUrl) {
            this.storage.bindPageToSession(body.pageUrl, sid, 'manual-switch');
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, sessionId: sid, meta, turns }));
        return;
      }

      if (urlObj.pathname.startsWith('/api/sessions/')) {
        const sid = decodeURIComponent(urlObj.pathname.slice('/api/sessions/'.length));
        if (req.method === 'GET') {
          const meta = this.storage.getSessionMeta(sid);
          const turns = this.storage.getSessionTurns(sid);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, meta, turns }));
          return;
        }
        if (req.method === 'DELETE') {
          const removed = this.storage.deleteSession(sid);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, removed }));
          return;
        }
      }

      if (req.method === 'GET' && urlObj.pathname === '/api/handoff') {
        const sessionId = urlObj.searchParams.get('sessionId') ?? 'session-main';
        const backend = (urlObj.searchParams.get('backend') ??
          'antigravity-app') as LocalAgentBackend;
        const desktopConv =
          this.antigravityDesktop.getSessionState(sessionId)?.conversationId;
        const cmd =
          backend === 'antigravity-app'
            ? desktopConv
              ? `conversation://${desktopConv}`
              : 'Antigravity Desktop App'
            : backend === 'claude'
              ? this.claudeAdapter.getDesktopHandoffCommand(sessionId)
              : backend === 'codex'
                ? this.codexAdapter.getDesktopHandoffCommand(sessionId)
                : this.agyAdapter.getDesktopHandoffCommand(sessionId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            command: cmd,
            latestBundleDir: this.hub.getLatestBundle()?.bundleDiskDir ?? null,
          })
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });

    this.wss = new WebSocketServer({ noServer: true });

    this.httpServer.on('upgrade', (req, socket, head) => {
      const urlObj = new URL(req.url ?? '/', `http://${this.host}:${this.port}`);
      if (urlObj.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      const auth = verifyLocalBridgeAuth({
        authorizationHeader: req.headers.authorization,
        tokenQueryParam: urlObj.searchParams.get('token') ?? undefined,
        expectedToken: this.token,
        originHeader: req.headers.origin,
        allowedExtensionIds: this.allowedExtensionIds,
      });
      if (!auth.ok) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        this.wss!.emit('connection', ws, req);
      });
    });

    this.wss.on('connection', (ws: WebSocket) => {
      this.sendDaemonStatusTo(ws).catch(() => {});

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString('utf8')) as BridgeWsMessage;
          this.handleWsMessage(ws, msg).catch((err) => {
            ws.send(
              JSON.stringify({
                type: 'chat:stream_event',
                payload: {
                  sessionId: 'session-main',
                  turnId: crypto.randomUUID(),
                  kind: 'error',
                  error: err instanceof Error ? err.message : String(err),
                },
              } satisfies BridgeWsMessage)
            );
          });
        } catch {
          // Ignore malformed WS frame
        }
      });

      ws.on('close', () => {
        this.hub.unregisterSocket(ws);
        this.broadcastDaemonStatus().catch(() => {});
      });
    });

    await new Promise<void>((resolve, reject) => {
      this.httpServer!.once('error', reject);
      this.httpServer!.listen(this.port, this.host, () => {
        const addr = this.httpServer!.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        resolve();
      });
    });

    this.storage.writeDaemonLock({
      pid: process.pid,
      host: this.host,
      port: this.port,
      startedAt: Date.now(),
      version: '0.2.0',
    });

    return { host: this.host, port: this.port, token: this.token };
  }

  private async getStatusPayload(): Promise<BridgeWsMessage> {
    const agyAppLive = await this.antigravityDesktop.isDesktopReachable();
    const claude = this.claudeAdapter.detectInstallation();
    const agy = this.agyAdapter.detectInstallation();
    const codex = this.codexAdapter.detectInstallation();
    const agyApp = {
      ...agyAppLive,
      connected: agyAppLive.connected || agy.installed,
    };
    const apiSettings = this.resolveApiSettings();
    const codexAppDetected = fs.existsSync(
      path.join(process.env.USERPROFILE || '', '.codex')
    );

    return {
      type: 'daemon:status',
      payload: {
        connectedBrowsers: this.hub.getConnectedSummary().map((c) => ({
          instanceId: c.instanceId,
          browser: c.browser,
        })),
        availableAgents: {
          antigravityApp: agyApp,
          claude: { installed: claude.installed, path: claude.executablePath },
          agy: { installed: agy.installed, path: agy.executablePath },
          codexApp: { detected: codexAppDetected },
          codex: { installed: codex.installed, path: codex.executablePath },
          apiConfig: {
            provider: apiSettings.provider,
            hasApiKey: Boolean(apiSettings.apiKey),
            baseUrl: apiSettings.baseUrl,
            customModelId: apiSettings.customModelId,
          },
        },
        desktopSync: this.latestDesktopSync,
        mcpEndpoint: `http://${this.host}:${this.port}/mcp`,
      },
    };
  }

  private async sendDaemonStatusTo(ws: WebSocket): Promise<void> {
    if (ws.readyState === 1) {
      const payload = await this.getStatusPayload();
      if (ws.readyState === 1) {
        ws.send(JSON.stringify(payload));
      }
    }
  }

  private async broadcastDaemonStatus(): Promise<void> {
    const payload = await this.getStatusPayload();
    this.hub.broadcast(payload);
  }

  private createDesktopTranscriptBridge(sessionId: string): (evt: DesktopTranscriptEvent) => void {
    let activeStreamTurnId = `agy-desktop-${Date.now()}`;
    let latestAssistantText = '';
    return (evt: DesktopTranscriptEvent) => {
      if (evt.kind === 'user_echo' && evt.text) {
        activeStreamTurnId = `agy-desktop-${Date.now()}`;
        this.hub.broadcast({
          type: 'chat:stream_event',
          payload: {
            sessionId,
            turnId: `user-echo-${Date.now()}`,
            kind: 'user_echo',
            delta: evt.text,
          },
        });
        return;
      }

      if (evt.kind === 'model_synced' && evt.model) {
        this.sessionModels.set(sessionId, evt.model);
        if (this.latestDesktopSync) {
          this.latestDesktopSync.activeModel = evt.model;
          this.hub.broadcast({
            type: 'desktop:sync_state',
            payload: this.latestDesktopSync,
          });
        }
        this.hub.broadcast({
          type: 'chat:stream_event',
          payload: {
            sessionId,
            turnId: activeStreamTurnId,
            kind: 'model_synced',
            syncedModel: evt.model,
          },
        });
        return;
      }

      if (evt.kind === 'thinking_delta' && evt.text) {
        this.hub.broadcast({
          type: 'chat:stream_event',
          payload: {
            sessionId,
            turnId: activeStreamTurnId,
            kind: 'thinking_delta',
            delta: evt.text,
          },
        });
        return;
      }

      if (evt.kind === 'tool_start' && evt.toolCall) {
        this.hub.broadcast({
          type: 'chat:stream_event',
          payload: {
            sessionId,
            turnId: activeStreamTurnId,
            kind: 'tool_start',
            toolCall: evt.toolCall,
          },
        });
        return;
      }

      if (evt.kind === 'text_replace' && evt.text) {
        latestAssistantText = evt.text;
        this.hub.broadcast({
          type: 'chat:stream_event',
          payload: {
            sessionId,
            turnId: activeStreamTurnId,
            kind: 'text_replace',
            delta: evt.text,
          },
        });
        return;
      }

      if (evt.kind === 'done') {
        if (latestAssistantText.trim()) {
          this.storage.appendSessionTurn({
            turnId: activeStreamTurnId,
            sessionId,
            role: 'assistant',
            modality: 'text',
            sourceMode: 'mode-b-cli',
            content: latestAssistantText.trim(),
            timestamp: Date.now(),
          });
          latestAssistantText = '';
        }
        this.hub.broadcast({
          type: 'chat:stream_event',
          payload: {
            sessionId,
            turnId: activeStreamTurnId,
            kind: 'done',
          },
        });
        activeStreamTurnId = `agy-desktop-${Date.now()}`;
      }
    };
  }

  private async handleWsMessage(
    ws: WebSocket,
    msg: BridgeWsMessage
  ): Promise<void> {
    switch (msg.type) {
      case 'browser:register': {
        this.hub.registerClient(ws, msg.payload);
        await this.broadcastDaemonStatus();
        break;
      }
      case 'browser:tab_updated': {
        this.hub.updateClientTab(ws, msg.payload);
        break;
      }
      case 'browser:context_bundle': {
        this.hub.recordContextBundle(msg.payload);
        break;
      }
      case 'session:set_model': {
        this.sessionModels.set(msg.payload.sessionId, msg.payload.model);
        if (this.latestDesktopSync) {
          this.latestDesktopSync = {
            ...this.latestDesktopSync,
            activeModel: msg.payload.model,
          };
          this.hub.broadcast({
            type: 'desktop:sync_state',
            payload: this.latestDesktopSync,
          });
        }
        break;
      }
      case 'session:open_page': {
        await this.handleAutoOpenPageSession(msg.payload);
        break;
      }
      case 'rpc:tool_response': {
        this.hub.handleToolResponse(msg.payload);
        break;
      }
      case 'approval:decision': {
        this.hub.handleApprovalDecision(msg.payload);
        break;
      }
      case 'chat:abort_turn': {
        this.localSpeech.interruptTts();
        const ctrl = this.activeAborts.get(msg.payload.sessionId);
        if (ctrl) {
          ctrl.abort();
          this.activeAborts.delete(msg.payload.sessionId);
        }
        break;
      }
      case 'chat:send_turn': {
        await this.executeChatTurn(msg.payload);
        break;
      }
      case 'voice:pcm_chunk': {
        await this.handleVoiceChunk(msg.payload);
        break;
      }
      case 'voice:stream_end': {
        await this.handleVoiceStreamEnd(msg.payload);
        break;
      }
      default:
        break;
    }
  }

  /**
   * Automatically bridges the open browser webpage into a live Desktop App conversation
   * (Antigravity Desktop App or Claude client) when the user opens the SidePanel!
   */
  private async handleAutoOpenPageSession(payload: {
    sessionId: string;
    mode: ExecutionMode;
    backend: LocalAgentBackend;
    model?: string;
    contextBundle: ContextBundle;
    forceNewConversation?: boolean;
  }): Promise<void> {
    if (payload.contextBundle.target.isRestrictedPage) return;

    const persistedBundle = this.hub.recordContextBundle(payload.contextBundle);
    const chosenModel = this.resolveDefaultModel(
      payload.mode,
      payload.backend,
      payload.model ?? this.sessionModels.get(payload.sessionId)
    );
    this.sessionModels.set(payload.sessionId, chosenModel);

    if (payload.mode === 'mode-b-cli' && payload.backend === 'antigravity-app') {
      const reachable = await this.antigravityDesktop.isDesktopReachable();
      if (!reachable.connected) {
        return;
      }

      const opened = await this.antigravityDesktop.openOrSyncPageConversation({
        sessionId: payload.sessionId,
        model: chosenModel,
        contextBundle: persistedBundle,
        forceNew: payload.forceNewConversation,
        onEvent: this.createDesktopTranscriptBridge(payload.sessionId),
      });

      this.latestDesktopSync = {
        backend: 'antigravity-app',
        desktopConversationId: opened.conversationId,
        desktopTitle: opened.title,
        syncedUrl: persistedBundle.target.url,
        activeModel: chosenModel,
        connected: true,
      };
      this.hub.broadcast({
        type: 'desktop:sync_state',
        payload: this.latestDesktopSync,
      });
    } else if (payload.mode === 'mode-b-cli' && payload.backend === 'claude') {
      if (payload.forceNewConversation) {
        this.claudeAdapter.resetSession(payload.sessionId);
      }
      if (!this.claudeAdapter.getSessionId(payload.sessionId)) {
        await this.executeChatTurn({
          sessionId: payload.sessionId,
          mode: 'mode-b-cli',
          backend: 'claude',
          model: chosenModel,
          text: '我已在浏览器打开此页面并启动侧边栏，请读取页面上下文并用两句话概括本页主题，准备协助我解读或操作页面。',
          modality: 'text',
          contextBundle: persistedBundle,
        });
      }
    }
  }

  private async executeChatTurn(payload: {
    sessionId: string;
    mode: ExecutionMode;
    backend: LocalAgentBackend;
    apiProvider?: ApiProviderKind;
    model?: string;
    text: string;
    modality: 'text' | 'voice';
    selectedText?: string;
    audioWavBase64?: string;
    contextBundle?: ContextBundle;
    userAttachments?: UserAttachment[];
    target?: ContextBundle['target'];
  }): Promise<void> {
    const { mode, backend, text, modality, selectedText, audioWavBase64 } = payload;
    const rawPageUrl = payload.contextBundle?.target.url ?? payload.target?.url;
    const rawPageTitle = payload.contextBundle?.target.title ?? payload.target?.title;
    const safeSession = this.storage.ensureSafeSessionForTurn({
      requestedSessionId: payload.sessionId,
      pageUrl: rawPageUrl,
      pageTitle: rawPageTitle,
    });
    const sessionId = safeSession.sessionId;
    const chosenModel = this.resolveDefaultModel(
      mode,
      backend,
      payload.model ?? this.sessionModels.get(sessionId),
      payload.apiProvider
    );
    this.sessionModels.set(sessionId, chosenModel);

    this.localSpeech.interruptTts();

    const prevAbort = this.activeAborts.get(sessionId);
    if (prevAbort) prevAbort.abort();
    const abortCtrl = new AbortController();
    this.activeAborts.set(sessionId, abortCtrl);

    let bundle = payload.contextBundle;
    if (bundle && payload.userAttachments?.length) {
      bundle = { ...bundle, userAttachments: payload.userAttachments };
    }
    if (bundle) {
      bundle = this.hub.recordContextBundle(bundle);
    } else if (payload.target) {
      this.hub.lockSessionToTarget(sessionId, payload.target);
      bundle = this.hub.getLatestBundle() ?? undefined;
    }

    this.storage.appendSessionTurn({
      turnId: crypto.randomUUID(),
      sessionId,
      sourceMode: mode,
      agentBackend: backend,
      model: chosenModel,
      role: 'user',
      modality,
      content: text,
      contextBundleId: bundle?.bundleId,
      timestamp: Date.now(),
    });
    const activeUrl = bundle?.target.url ?? payload.target?.url;
    this.storage.upsertSessionMeta(sessionId, {
      mode,
      backend,
      apiProvider: payload.apiProvider,
      model: chosenModel,
      pageUrl: activeUrl,
      pageTitle: bundle?.target.title ?? payload.target?.title,
    });
    if (activeUrl) {
      const existingBinding = this.storage.getPageBinding(activeUrl);
      const bindingSource =
        existingBinding?.sessionId === sessionId ? existingBinding.source : 'auto';
      this.storage.bindPageToSession(activeUrl, sessionId, bindingSource);
    }

    // Live Antigravity Desktop App 2-Way Sync Path (with seamless official `agy` shared-server fallback
    // when Desktop App rotated its ephemeral LS port across restarts!)
    if (mode === 'mode-b-cli' && backend === 'antigravity-app') {
      const reachable = await this.antigravityDesktop.isDesktopReachable();
      if (reachable.connected) {
        try {
          const sent = await this.antigravityDesktop.sendSyncedUserMessage({
            sessionId,
            userText: text,
            selectedText,
            model: chosenModel,
            contextBundle: bundle,
            onEvent: this.createDesktopTranscriptBridge(sessionId),
          });
          this.storage.upsertSessionMeta(sessionId, {
            mode: 'mode-b-cli',
            backend: 'antigravity-app',
            model: chosenModel,
            pageUrl: bundle?.target.url,
            pageTitle: bundle?.target.title,
            externalThreadId: sent.conversationId,
          });
          this.latestDesktopSync = {
            backend: 'antigravity-app',
            desktopConversationId: sent.conversationId,
            desktopTitle:
              this.antigravityDesktop.getSessionState(sessionId)?.title,
            syncedUrl: bundle?.target.url,
            activeModel: chosenModel,
            connected: true,
          };
          this.hub.broadcast({
            type: 'desktop:sync_state',
            payload: this.latestDesktopSync,
          });
        } catch (err) {
          this.hub.broadcast({
            type: 'chat:stream_event',
            payload: {
              sessionId,
              turnId: crypto.randomUUID(),
              kind: 'error',
              error: err instanceof Error ? err.message : String(err),
            },
          });
        }
        return;
      }

      if (!this.agyAdapter.detectInstallation().installed) {
        this.hub.broadcast({
          type: 'chat:stream_event',
          payload: {
            sessionId,
            turnId: crypto.randomUUID(),
            kind: 'error',
            error:
              '未连接到正在运行的 Antigravity 桌面端（Antigravity App）。请确认桌面端已打开，或安装官方 agy CLI 后重试。',
          },
        });
        return;
      }
      // Fall through seamlessly to official `agy` shared server (same Antigravity account & conversation history!)
    }

    // Codex Desktop App path (uses MCP + Codex App Server if installed)
    if (mode === 'mode-b-cli' && backend === 'codex-app') {
      if (!this.codexAdapter.detectInstallation().installed) {
        this.hub.broadcast({
          type: 'chat:stream_event',
          payload: {
            sessionId,
            turnId: crypto.randomUUID(),
            kind: 'error',
            error:
              'Codex 桌面端已通过 MCP (`~/.codex/config.toml`) 接入浏览器页面读写；如需从侧边栏直接驱动对话，请安装 Codex CLI (`codex`) 或在右上角 ⚙ 切换至多模态 API / Claude。',
          },
        });
        return;
      }
    }

    const crossModeHandoff = this.storage.buildCrossModeHandoffDelta(
      sessionId,
      mode
    );
    const assistantTurnId = crypto.randomUUID();

    try {
      let assistantText = '';
      let thinkingTrace = '';

      if (mode === 'mode-a-live') {
        const apiSettings = this.resolveApiSettings(payload.apiProvider);
        // Prior turns excluding the just-appended current user message
        const allStored = this.storage.getSessionTurns(sessionId);
        const priorTurns = allStored.slice(0, -1);
        assistantText = await this.multimodalApi.runTurn({
          sessionId,
          priorTurns,
          settings: apiSettings,
          model: chosenModel,
          userText: text,
          selectedText,
          audioWavBase64,
          contextBundle: bundle,
          crossModeHandoff,
          signal: abortCtrl.signal,
          onTextDelta: (delta) => {
            this.hub.broadcast({
              type: 'chat:stream_event',
              payload: {
                sessionId,
                turnId: assistantTurnId,
                kind: 'text_delta',
                delta,
              },
            });
          },
          onToolCall: async (name, args) => {
            const callId = crypto.randomUUID();
            this.hub.broadcast({
              type: 'chat:stream_event',
              payload: {
                sessionId,
                turnId: assistantTurnId,
                kind: 'tool_start',
                toolCall: { id: callId, name, args },
              },
            });
            const res = await this.hub.executeBrowserTool(name, args, {
              sessionId,
              turnId: assistantTurnId,
            });
            this.hub.broadcast({
              type: 'chat:stream_event',
              payload: {
                sessionId,
                turnId: assistantTurnId,
                kind: 'tool_end',
                toolCall: {
                  id: callId,
                  name,
                  args,
                  resultSummary: res.ok ? 'OK' : res.error,
                },
              },
            });
            return res.ok ? { result: res.result } : { error: res.error };
          },
        });
      } else {
        const adapter: LocalAgentAdapter =
          backend === 'claude'
            ? this.claudeAdapter
            : backend === 'codex' || backend === 'codex-app'
              ? this.codexAdapter
              : this.agyAdapter;

        const out = await adapter.sendTurn({
          sessionId,
          userText: text,
          selectedText,
          model: chosenModel,
          crossModeHandoff,
          contextBundle: bundle,
          signal: abortCtrl.signal,
          callbacks: {
            onThinkingDelta: (delta) => {
              this.hub.broadcast({
                type: 'chat:stream_event',
                payload: {
                  sessionId,
                  turnId: assistantTurnId,
                  kind: 'thinking_delta',
                  delta,
                },
              });
            },
            onTextDelta: (delta) => {
              this.hub.broadcast({
                type: 'chat:stream_event',
                payload: {
                  sessionId,
                  turnId: assistantTurnId,
                  kind: 'text_delta',
                  delta,
                },
              });
            },
            onToolStart: (call) => {
              this.hub.broadcast({
                type: 'chat:stream_event',
                payload: {
                  sessionId,
                  turnId: assistantTurnId,
                  kind: 'tool_start',
                  toolCall: call,
                },
              });
            },
            onToolEnd: (call) => {
              this.hub.broadcast({
                type: 'chat:stream_event',
                payload: {
                  sessionId,
                  turnId: assistantTurnId,
                  kind: 'tool_end',
                  toolCall: { ...call, args: {} },
                },
              });
            },
          },
        });

        assistantText = out.fullText;
        thinkingTrace = out.thinkingText;

        if (out.externalThreadId) {
          this.storage.upsertSessionMeta(sessionId, {
            mode,
            backend,
            model: chosenModel,
            pageUrl: bundle?.target.url,
            pageTitle: bundle?.target.title,
            externalThreadId: out.externalThreadId,
          });
          this.latestDesktopSync = {
            backend,
            desktopConversationId: out.externalThreadId,
            syncedUrl: bundle?.target.url,
            activeModel: chosenModel,
            connected: true,
          };
          this.hub.broadcast({
            type: 'desktop:sync_state',
            payload: this.latestDesktopSync,
          });
        }

        if (modality === 'voice' && assistantText && !abortCtrl.signal.aborted) {
          await this.localSpeech.synthesizeToPcm24Chunks(
            assistantText,
            (pcm24Base64) => {
              this.hub.broadcast({
                type: 'chat:stream_event',
                payload: {
                  sessionId,
                  turnId: assistantTurnId,
                  kind: 'voice_audio_chunk',
                  audioBase64: pcm24Base64,
                },
              });
            }
          );
        }
      }

      if (assistantText) {
        this.storage.appendSessionTurn({
          turnId: assistantTurnId,
          sessionId,
          sourceMode: mode,
          agentBackend: backend,
          model: chosenModel,
          role: 'assistant',
          modality,
          content: assistantText,
          thinkingTrace: thinkingTrace || undefined,
          contextBundleId: bundle?.bundleId,
          timestamp: Date.now(),
        });
      }

      this.hub.broadcast({
        type: 'chat:stream_event',
        payload: {
          sessionId,
          turnId: assistantTurnId,
          kind: 'done',
        },
      });
    } catch (err) {
      this.hub.broadcast({
        type: 'chat:stream_event',
        payload: {
          sessionId,
          turnId: assistantTurnId,
          kind: 'error',
          error: err instanceof Error ? err.message : String(err),
        },
      });
    } finally {
      if (this.activeAborts.get(sessionId) === abortCtrl) {
        this.activeAborts.delete(sessionId);
      }
    }
  }

  private async handleVoiceChunk(payload: {
    sessionId: string;
    mode: ExecutionMode;
    backend: LocalAgentBackend;
    apiProvider?: ApiProviderKind;
    model?: string;
    pcm16Base64: string;
    rms: number;
  }): Promise<void> {
    const apiSettings = this.resolveApiSettings(payload.apiProvider);
    const useGeminiLiveWs =
      payload.mode === 'mode-a-live' &&
      apiSettings.provider === 'gemini' &&
      (payload.model?.includes('live') ?? false);

    if (!useGeminiLiveWs) {
      if (payload.rms > 0.03) {
        this.localSpeech.interruptTts();
      }
      if (payload.mode === 'mode-a-live') {
        const list = this.sessionVoicePcmFallback.get(payload.sessionId) ?? [];
        list.push(Buffer.from(payload.pcm16Base64, 'base64'));
        this.sessionVoicePcmFallback.set(payload.sessionId, list);
      } else {
        this.localSpeech.appendPcmChunk(payload.sessionId, payload.pcm16Base64);
      }
      return;
    }

    const turnId = `live-${payload.sessionId}`;
    const crossHandoff = this.storage.buildCrossModeHandoffDelta(
      payload.sessionId,
      'mode-a-live'
    );
    await this.liveEngine.pushAudioChunk(
      payload.sessionId,
      payload.pcm16Base64,
      {
        onAudioChunk: (audioBase64) => {
          this.hub.broadcast({
            type: 'chat:stream_event',
            payload: {
              sessionId: payload.sessionId,
              turnId,
              kind: 'voice_audio_chunk',
              audioBase64,
            },
          });
        },
        onTranscript: (role, text) => {
          this.hub.broadcast({
            type: 'chat:stream_event',
            payload: {
              sessionId: payload.sessionId,
              turnId,
              kind: 'voice_transcript',
              voiceRole: role,
              delta: text,
            },
          });
          this.storage.appendSessionTurn({
            turnId: crypto.randomUUID(),
            sessionId: payload.sessionId,
            sourceMode: 'mode-a-live',
            role,
            modality: 'voice',
            content: text,
            timestamp: Date.now(),
          });
        },
        onInterrupted: () => {
          this.hub.broadcast({
            type: 'chat:stream_event',
            payload: {
              sessionId: payload.sessionId,
              turnId,
              kind: 'voice_interrupted',
            },
          });
        },
        onToolCall: async (name, args) => {
          const res = await this.hub.executeBrowserTool(name, args, {
            sessionId: payload.sessionId,
            turnId,
          });
          return res.ok ? { result: res.result } : { error: res.error };
        },
        onStatusChange: (status) => {
          if (status === 'IDLE') {
            this.hub.broadcast({
              type: 'chat:stream_event',
              payload: {
                sessionId: payload.sessionId,
                turnId,
                kind: 'done',
              },
            });
          }
        },
        onError: (error) => {
          this.hub.broadcast({
            type: 'chat:stream_event',
            payload: {
              sessionId: payload.sessionId,
              turnId,
              kind: 'error',
              error,
            },
          });
        },
      },
      this.hub.getLatestBundle() ?? undefined,
      crossHandoff
    );
  }

  private async handleVoiceStreamEnd(payload: {
    sessionId: string;
    mode: ExecutionMode;
    backend: LocalAgentBackend;
    apiProvider?: ApiProviderKind;
    model?: string;
    selectedText?: string;
    contextBundle?: ContextBundle;
  }): Promise<void> {
    const apiSettings = this.resolveApiSettings(payload.apiProvider);
    const useGeminiLiveWs =
      payload.mode === 'mode-a-live' &&
      apiSettings.provider === 'gemini' &&
      (payload.model?.includes('live') ?? false);

    if (useGeminiLiveWs) {
      await this.liveEngine.notifyAudioStreamEnd(payload.sessionId);
      return;
    }

    // Native Multimodal API Audio Input (Gemini Flash/Pro, GPT-4o Audio, Qwen-Omni, etc.)
    if (payload.mode === 'mode-a-live') {
      const chunks = this.sessionVoicePcmFallback.get(payload.sessionId) ?? [];
      this.sessionVoicePcmFallback.delete(payload.sessionId);
      const pcm = Buffer.concat(chunks);
      if (pcm.length < 4800) {
        this.hub.broadcast({
          type: 'chat:stream_event',
          payload: {
            sessionId: payload.sessionId,
            turnId: crypto.randomUUID(),
            kind: 'done',
          },
        });
        return;
      }

      const wavB64 = buildPcm16MonoWavBuffer(pcm, 16000).toString('base64');
      this.hub.broadcast({
        type: 'chat:stream_event',
        payload: {
          sessionId: payload.sessionId,
          turnId: crypto.randomUUID(),
          kind: 'voice_transcript',
          voiceRole: 'user',
          delta: '[原生语音指令已发送]',
        },
      });
      await this.executeChatTurn({
        sessionId: payload.sessionId,
        mode: 'mode-a-live',
        backend: payload.backend,
        apiProvider: payload.apiProvider,
        model: payload.model,
        text: '请直接聆听我附带的语音指令并结合当前页面内容作答。',
        modality: 'voice',
        selectedText: payload.selectedText,
        audioWavBase64: wavB64,
        contextBundle: payload.contextBundle,
      });
      return;
    }

    // Mode B: Offline Windows zh-CN Speech Recognition -> Local Desktop / CLI Agent
    const transcript = await this.localSpeech.finalizeAndTranscribe(
      payload.sessionId
    );
    if (!transcript) {
      // Silently ignore empty/ambient noise segments instead of spamming error cards
      this.hub.broadcast({
        type: 'chat:stream_event',
        payload: {
          sessionId: payload.sessionId,
          turnId: crypto.randomUUID(),
          kind: 'done',
        },
      });
      return;
    }

    this.hub.broadcast({
      type: 'chat:stream_event',
      payload: {
        sessionId: payload.sessionId,
        turnId: crypto.randomUUID(),
        kind: 'voice_transcript',
        voiceRole: 'user',
        delta: transcript,
      },
    });

    await this.executeChatTurn({
      sessionId: payload.sessionId,
      mode: 'mode-b-cli',
      backend: payload.backend,
      model: payload.model,
      text: transcript,
      modality: 'voice',
      selectedText: payload.selectedText,
      contextBundle: payload.contextBundle,
    });
  }

  private readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
    return new Promise((resolve, reject) => {
      let buf = '';
      req.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        if (buf.length > 35 * 1024 * 1024) {
          reject(new Error('Payload too large'));
        }
      });
      req.on('end', () => {
        try {
          resolve((buf ? JSON.parse(buf) : {}) as T);
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  async stop(): Promise<void> {
    this.localSpeech.interruptTts();
    this.antigravityDesktop.stopAllWatchers();
    this.codexAdapter.shutdown();
    this.storage.clearDaemonLockIfOwned();
    if (this.wss) {
      for (const client of this.wss.clients) {
        client.terminate();
      }
      this.wss.close();
    }
    if (this.httpServer) {
      const srv = this.httpServer;
      this.httpServer = null;
      srv.closeAllConnections?.();
      await Promise.race([
        new Promise<void>((resolve) => srv.close(() => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 500)),
      ]);
    }
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const daemon = new BridgeDaemonServer();
  daemon
    .start()
    .then(({ host, port }) => {
      process.stdout.write(
        `[OmniBridge Daemon] Listening on http://${host}:${port} (MCP: http://${host}:${port}/mcp)\n`
      );
    })
    .catch((err) => {
      process.stderr.write(`[OmniBridge Daemon Fatal] ${String(err)}\n`);
      process.exit(1);
    });

  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      daemon.stop().finally(() => process.exit(0));
    });
  }
}
