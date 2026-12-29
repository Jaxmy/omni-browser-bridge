import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MODEL_CATALOG,
  themeTokensToCssVars,
  type AdaptiveThemeTokens,
  type ApiProviderKind,
  type ApprovalRequest,
  type CanonicalTurn,
  type ContextBundle,
  type DesktopSyncStatus,
  type ExecutionMode,
  type LocalAgentBackend,
  type MindMapNode,
  type ModelOption,
  type SessionSummary,
  type TabTargetRef,
  type UserAttachment,
} from '@omnibridge/shared';
import { InlineMindMapCard } from './MindMapView.js';
import { MarkdownProse } from './MarkdownProse.js';
import { PdfCanvasLassoModal } from './PdfCanvasLassoModal.js';

interface UiToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: 'running' | 'done';
  resultSummary?: string;
}

interface UiChatTurn {
  id: string;
  role: 'user' | 'assistant';
  modality: 'text' | 'voice';
  text: string;
  thinking: string;
  toolCalls: UiToolCall[];
  mindMap?: MindMapNode;
  bundleThumb?: string;
  attachmentNames?: string[];
  streaming?: boolean;
  error?: string;
}

const TOOL_LABELS: Record<string, string> = {
  browser_get_page_context: '读取页面上下文',
  browser_capture_visual_context: '捕获视觉与元素快照',
  browser_query_elements: '检索页面元素',
  browser_highlight_elements: '高亮页面重点元素',
  browser_jump_to_element: '滚动定位至原文',
  browser_clear_annotations: '清除页面标注',
  browser_modify_element: '原地修改页面元素',
  browser_undo_modification: '回滚页面修改',
  browser_simulate_mouse: '模拟鼠标操作',
  browser_simulate_keyboard: '模拟键盘输入',
  browser_capture_snapshot: '归档页面快照',
  browser_render_mindmap: '生成结构化思维导图',
};

export const App: React.FC = () => {
  const [daemonConnected, setDaemonConnected] = useState(false);
  const [bridgeHttpUrl, setBridgeHttpUrl] = useState('http://127.0.0.1:18971');
  const [bridgeToken, setBridgeToken] = useState('');
  const [availableAgents, setAvailableAgents] = useState<{
    antigravityApp: { connected: boolean; lsAddress?: string; isSidecarManaged?: boolean };
    claude: { installed: boolean; path?: string };
    agy: { installed: boolean; path?: string };
    codexApp: { detected: boolean };
    codex: { installed: boolean; path?: string };
    apiConfig: {
      provider: ApiProviderKind;
      hasApiKey: boolean;
      baseUrl?: string;
      customModelId?: string;
    };
  }>({
    antigravityApp: { connected: false },
    claude: { installed: false },
    agy: { installed: false },
    codexApp: { detected: false },
    codex: { installed: false },
    apiConfig: { provider: 'gemini', hasApiKey: false },
  });

  const [mode, setMode] = useState<ExecutionMode>('mode-b-cli');
  const [backend, setBackend] = useState<LocalAgentBackend>('antigravity-app');
  const [apiProvider, setApiProvider] = useState<ApiProviderKind>('gemini');
  const [selectedModel, setSelectedModel] = useState('gemini-4-carbon-medium');
  const [setupCompleted, setSetupCompleted] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState('');
  const [sessionHistory, setSessionHistory] = useState<SessionSummary[]>([]);
  const [historyExpanded, setHistoryExpanded] = useState(true);
  const [liveModelsByKey, setLiveModelsByKey] = useState<
    Record<string, { models: ModelOption[]; source: string; note?: string }>
  >({});
  const [syncingModels, setSyncingModels] = useState(false);
  const [gateState, setGateState] = useState<'loading' | 'setup' | 'connecting' | 'ready'>('loading');
  const [gateStatusText, setGateStatusText] = useState('正在读取本地配置与后台链路...');
  const [gateError, setGateError] = useState<string | null>(null);
  const [setupMode, setSetupMode] = useState<ExecutionMode>('mode-b-cli');
  const [setupBackend, setSetupBackend] = useState<LocalAgentBackend>('antigravity-app');
  const [setupApiProvider, setSetupApiProvider] = useState<ApiProviderKind>('gemini');
  const [setupModel, setSetupModel] = useState('gemini-4-carbon-medium');
  const [openSetupDropdown, setOpenSetupDropdown] = useState<
    'none' | 'backend' | 'model'
  >('none');
  const [desktopSync, setDesktopSync] = useState<DesktopSyncStatus | null>(null);
  const [liveSelectedText, setLiveSelectedText] = useState('');

  const [target, setTarget] = useState<TabTargetRef | null>(null);
  const [theme, setTheme] = useState<AdaptiveThemeTokens | null>(null);
  const [undoCount, setUndoCount] = useState(0);
  const [stagedLassoBundle, setStagedLassoBundle] = useState<ContextBundle | null>(
    null
  );
  const [userAttachments, setUserAttachments] = useState<UserAttachment[]>([]);

  const [turns, setTurns] = useState<UiChatTurn[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [thinkingElapsedSec, setThinkingElapsedSec] = useState(0);
  const [inputText, setInputText] = useState('');
  const [micActive, setMicActive] = useState(false);
  const [voiceRms, setVoiceRms] = useState(0);

  const [pendingApproval, setPendingApproval] = useState<ApprovalRequest | null>(
    null
  );
  const [pdfFallbackShot, setPdfFallbackShot] = useState<string | null>(null);

  const [openMenu, setOpenMenu] = useState<
    'none' | 'settings' | 'models' | 'attach'
  >('none');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [apiBaseUrlInput, setApiBaseUrlInput] = useState('');
  const [apiCustomModelInput, setApiCustomModelInput] = useState('');
  const [cdpIdleMs, setCdpIdleMs] = useState(10000);
  const [toast, setToast] = useState('');

  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const localMicRef = useRef<{
    stream: MediaStream;
    ctx: AudioContext;
    proc: ScriptProcessorNode;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    recognition?: any;
    webSpeechText: string;
  } | null>(null);

  useEffect(() => {
    if (!theme) return;
    const vars = themeTokensToCssVars(theme);
    for (const [k, v] of Object.entries(vars)) {
      document.documentElement.style.setProperty(k, v);
    }
  }, [theme]);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns, pendingApproval, isGenerating]);

  // Live elapsed timer while AI is Thinking...
  useEffect(() => {
    if (!isGenerating) {
      setThinkingElapsedSec(0);
      return;
    }
    const start = Date.now();
    const timer = setInterval(() => {
      setThinkingElapsedSec(Math.floor((Date.now() - start) / 1000));
    }, 500);
    return () => clearInterval(timer);
  }, [isGenerating]);

  // Keep MV3 Background Service Worker & WebSocket alive while SidePanel is open
  useEffect(() => {
    let port: chrome.runtime.Port | null = null;
    let disposed = false;

    const connectKeepAlive = () => {
      if (disposed) return;
      try {
        port = chrome.runtime.connect({ name: 'sidepanel-keepalive' });
        port.onDisconnect.addListener(() => {
          port = null;
          if (!disposed) {
            setTimeout(connectKeepAlive, 800);
          }
        });
      } catch {
        // Ignore extension reload race
      }
    };

    connectKeepAlive();
    return () => {
      disposed = true;
      try {
        port?.disconnect();
      } catch {
        // Ignore disconnect error
      }
    };
  }, []);

  useEffect(() => {
    if (!textareaRef.current) return;
    textareaRef.current.style.height = '24px';
    textareaRef.current.style.height = `${Math.min(
      132,
      textareaRef.current.scrollHeight
    )}px`;
  }, [inputText]);

  const fetchLiveModels = async (
    qMode: ExecutionMode,
    qBackend: LocalAgentBackend,
    qApiProvider: ApiProviderKind,
    forceRefresh = false
  ) => {
    const key = qMode === 'mode-a-live' ? `api-${qApiProvider}` : qBackend;
    setSyncingModels(true);
    try {
      let res = (await chrome.runtime.sendMessage({
        type: 'sp:fetch-models',
        payload: {
          mode: qMode,
          backend: qBackend,
          apiProvider: qApiProvider,
          refresh: forceRefresh,
        },
      })) as
        | { ok?: boolean; models?: ModelOption[]; source?: string; note?: string }
        | undefined;

      if (!res?.ok && bridgeHttpUrl && bridgeToken) {
        res = await fetch(
          `${bridgeHttpUrl}/api/models?mode=${encodeURIComponent(qMode)}&backend=${encodeURIComponent(qBackend)}&apiProvider=${encodeURIComponent(qApiProvider)}${forceRefresh ? '&refresh=1' : ''}`,
          { headers: { Authorization: `Bearer ${bridgeToken}` } }
        )
          .then((r) => r.json())
          .catch(() => undefined);
      }

      if (res?.ok && Array.isArray(res.models) && res.models.length > 0) {
        setLiveModelsByKey((prev) => ({
          ...prev,
          [key]: {
            models: res!.models!,
            source: res!.source || 'catalog',
            note: res!.note,
          },
        }));
        if (forceRefresh && res.note) {
          showToast(res.note);
        }
      }
    } finally {
      setSyncingModels(false);
    }
  };

  const mapCanonicalTurnsToUi = (canonical: CanonicalTurn[]): UiChatTurn[] =>
    canonical.map((t) => ({
      id: t.turnId || `${t.role}-${t.timestamp}`,
      role: t.role === 'assistant' ? 'assistant' : 'user',
      modality: t.modality === 'voice' ? 'voice' : 'text',
      text: t.content || '',
      thinking: t.thinkingTrace || '',
      toolCalls: (t.toolCalls ?? []).map((tc) => ({
        id: tc.id,
        name: tc.name,
        args: tc.args,
        status: 'done',
        resultSummary: tc.resultSummary,
      })),
    }));

  const refreshSessionHistory = async () => {
    try {
      let res = (await chrome.runtime.sendMessage({
        type: 'sp:list-sessions',
      })) as { ok?: boolean; sessions?: SessionSummary[] } | undefined;
      if (!res?.ok && bridgeHttpUrl && bridgeToken) {
        res = await fetch(`${bridgeHttpUrl}/api/sessions`, {
          headers: { Authorization: `Bearer ${bridgeToken}` },
        })
          .then((r) => r.json())
          .catch(() => undefined);
      }
      if (res?.ok && Array.isArray(res.sessions)) {
        setSessionHistory(res.sessions);
      }
    } catch {
      // Ignore transient error
    }
  };

  const restoreSessionById = async (sid: string, notify = false) => {
    try {
      const currentPageUrl = target?.isRestrictedPage ? undefined : target?.url;
      let res = (await chrome.runtime.sendMessage({
        type: 'sp:switch-session',
        payload: { sessionId: sid, pageUrl: currentPageUrl },
      })) as
        | { ok?: boolean; sessionId?: string; turns?: CanonicalTurn[]; meta?: SessionSummary | null }
        | undefined;
      if (!res?.ok && bridgeHttpUrl && bridgeToken) {
        res = await fetch(`${bridgeHttpUrl}/api/sessions/switch`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bridgeToken}`,
          },
          body: JSON.stringify({ sessionId: sid, pageUrl: currentPageUrl }),
        })
          .then((r) => r.json())
          .catch(() => undefined);
      }
      if (res?.ok) {
        setActiveSessionId(res.sessionId || sid);
        setTurns(mapCanonicalTurnsToUi(res.turns ?? []));
        setOpenMenu('none');
        if (notify) {
          showToast(`已绑定并切换至历史对话：${res.meta?.title || sid}`);
        }
      }
    } catch {
      // Ignore restore error
    }
  };

  const resolvePageSession = async (
    pageUrl: string,
    pageTitle?: string,
    forceNew = false
  ) => {
    if (!pageUrl) return;
    try {
      let res = (await chrome.runtime.sendMessage({
        type: 'sp:resolve-page-session',
        payload: { pageUrl, pageTitle, forceNew },
      })) as
        | {
            ok?: boolean;
            action?: 'resumed' | 'created';
            sessionId?: string;
            turns?: CanonicalTurn[];
            meta?: SessionSummary | null;
          }
        | undefined;
      if (!res?.ok && bridgeHttpUrl && bridgeToken) {
        res = await fetch(`${bridgeHttpUrl}/api/sessions/resolve-for-page`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bridgeToken}`,
          },
          body: JSON.stringify({ pageUrl, pageTitle, forceNew }),
        })
          .then((r) => r.json())
          .catch(() => undefined);
      }
      if (res?.ok && res.sessionId) {
        setActiveSessionId(res.sessionId);
        const mapped = mapCanonicalTurnsToUi(res.turns ?? []);
        setTurns(mapped);
        if (res.action === 'resumed' && mapped.length > 0) {
          showToast(`已续接当前网页历史对话（${mapped.length} 条记录）`);
        }
        refreshSessionHistory().catch(() => {});
      }
    } catch {
      // Ignore transient error
    }
  };

  const deleteSessionById = async (sid: string) => {
    let res = (await chrome.runtime.sendMessage({
      type: 'sp:delete-session',
      payload: { sessionId: sid },
    })) as { ok?: boolean; activeSessionId?: string } | undefined;
    if (!res?.ok && bridgeHttpUrl && bridgeToken) {
      res = await fetch(
        `${bridgeHttpUrl}/api/sessions/${encodeURIComponent(sid)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${bridgeToken}` },
        }
      )
        .then((r) => r.json())
        .catch(() => undefined);
    }
    if (res?.ok) {
      if (sid === activeSessionId) {
        setTurns([]);
        if (res.activeSessionId) setActiveSessionId(res.activeSessionId);
      }
      await refreshSessionHistory();
      showToast('已删除该历史对话');
    }
  };

  // Auto-sync live models when connected or when target backend/provider changes
  useEffect(() => {
    if (!daemonConnected) return;
    if (gateState === 'setup') {
      fetchLiveModels(setupMode, setupBackend, setupApiProvider, false).catch(() => {});
    } else if (gateState === 'ready') {
      fetchLiveModels(mode, backend, apiProvider, false).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [daemonConnected, gateState, setupMode, setupBackend, setupApiProvider, mode, backend, apiProvider]);

  // URL-bound cross-restart session resolution:
  // Same webpage -> automatically resume its saved conversation & full history;
  // Switched to a new webpage -> automatically switch to that webpage's conversation or start a fresh one!
  const lastResolvedNormUrlRef = useRef<string>('');
  useEffect(() => {
    if (gateState !== 'ready' || !daemonConnected) return;
    const rawUrl = target?.url || '';
    if (!rawUrl || target?.isRestrictedPage) {
      refreshSessionHistory().catch(() => {});
      return;
    }
    const normUrl = rawUrl.split('#')[0].replace(/\/+$/, '');
    if (normUrl && normUrl !== lastResolvedNormUrlRef.current) {
      lastResolvedNormUrlRef.current = normUrl;
      setLiveSelectedText('');
      resolvePageSession(rawUrl, target?.title, false).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gateState, daemonConnected, target?.url]);

  // Refresh history whenever Settings dropdown opens
  useEffect(() => {
    if (openMenu === 'settings' && daemonConnected) {
      refreshSessionHistory().catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openMenu, daemonConnected]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 2600);
  };

  const verifyAndEnterBackend = async (params: {
    mode: ExecutionMode;
    backend: LocalAgentBackend;
    apiProvider: ApiProviderKind;
    model: string;
    apiConfig?: { apiKey?: string; baseUrl?: string; customModelId?: string };
    silentLabel?: string;
  }) => {
    setGateError(null);
    setGateState('connecting');
    const targetName =
      params.mode === 'mode-a-live'
        ? params.apiProvider === 'gemini'
          ? 'Gemini API'
          : params.apiProvider === 'openai'
            ? 'OpenAI API'
            : '通用多模态 API'
        : params.backend === 'antigravity-app'
          ? 'Antigravity 桌面端'
          : params.backend === 'agy'
            ? 'Antigravity CLI'
            : params.backend === 'claude'
              ? 'Claude Code'
              : params.backend === 'codex-app'
                ? 'Codex 桌面端'
                : 'Codex CLI';
    setGateStatusText(
      params.silentLabel || `正在检测并连接 ${targetName}（若未启动将自动尝试拉起）...`
    );

    try {
      let res = (await chrome.runtime.sendMessage({
        type: 'sp:verify-and-enter',
        payload: {
          mode: params.mode,
          backend: params.backend,
          apiProvider: params.apiProvider,
          model: params.model,
          apiConfig: params.apiConfig,
          autoStart: true,
        },
      })) as
        | {
            ok?: boolean;
            autoStarted?: boolean;
            detail?: string;
            error?: string;
          }
        | undefined;

      // Fallback: if Service Worker hasn't reloaded yet (res === undefined) but Daemon HTTP is reachable,
      // verify directly against Bridge Daemon and persist prefs in chrome.storage.local!
      if (!res && bridgeHttpUrl && bridgeToken) {
        if (params.mode === 'mode-a-live' && params.apiConfig) {
          await fetch(`${bridgeHttpUrl}/api/config`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${bridgeToken}`,
            },
            body: JSON.stringify({
              provider: params.apiProvider,
              apiKey: params.apiConfig.apiKey || undefined,
              baseUrl: params.apiConfig.baseUrl || undefined,
              customModelId: params.apiConfig.customModelId || undefined,
            }),
          }).catch(() => null);
        }
        const directRes = await fetch(`${bridgeHttpUrl}/api/backend/ensure-ready`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bridgeToken}`,
          },
          body: JSON.stringify({
            mode: params.mode,
            backend: params.backend,
            apiProvider: params.apiProvider,
            autoStart: true,
          }),
        })
          .then((r) => r.json())
          .catch((e) => ({
            ok: false,
            error: `直连本地 Bridge Daemon 失败：${e instanceof Error ? e.message : String(e)}`,
          }));
        res = directRes;
        if (res?.ok) {
          await chrome.storage.local
            .set({
              omnibridgeUserPrefs: {
                setupCompleted: true,
                mode: params.mode,
                backend: params.backend,
                apiProvider: params.apiProvider,
                model: params.model,
              },
            })
            .catch(() => {});
          await chrome.runtime
            .sendMessage({
              type: 'sp:set-preferences',
              payload: {
                mode: params.mode,
                backend: params.backend,
                apiProvider: params.apiProvider,
                model: params.model,
                setupCompleted: true,
              },
            })
            .catch(() => {});
        }
      }

      if (res?.ok) {
        setMode(params.mode);
        setBackend(params.backend);
        setApiProvider(params.apiProvider);
        setSelectedModel(params.model);
        setSetupCompleted(true);
        setGateState('ready');
        if (res.autoStarted) {
          showToast(res.detail || `已自动启动并连接 ${targetName}`);
        }
      } else {
        setGateError(
          res?.error ||
            `未能连接到 ${targetName}，请手动启动对应后台服务后点击「重试连接」（若刚更新扩展请在 edge://extensions 点一次刷新）。`
        );
        setGateState('setup');
      }
    } catch (err) {
      setGateError(
        `链路校验失败：${err instanceof Error ? err.message : String(err)}。请手动确认后台服务已开启后重试。`
      );
      setGateState('setup');
    }
  };

  useEffect(() => {
    chrome.runtime
      .sendMessage({ type: 'sp:init', payload: { autoSyncPage: false } })
      .then((res?: {
        ok?: boolean;
        setupCompleted?: boolean;
        mode?: ExecutionMode;
        backend?: LocalAgentBackend;
        apiProvider?: ApiProviderKind;
        model?: string;
      }) => {
        if (!res) {
          setGateState('setup');
          return;
        }
        const m = res.mode ?? 'mode-b-cli';
        const b = res.backend ?? 'antigravity-app';
        const ap = res.apiProvider ?? 'gemini';
        const mod = res.model ?? 'gemini-4-carbon-medium';
        setSetupMode(m);
        setSetupBackend(b);
        setSetupApiProvider(ap);
        setSetupModel(mod);
        setSetupCompleted(Boolean(res.setupCompleted));

        if (res.setupCompleted) {
          // Returning user with saved config: verify / auto-start saved backend & enter chat directly
          verifyAndEnterBackend({
            mode: m,
            backend: b,
            apiProvider: ap,
            model: mod,
          }).catch(() => setGateState('setup'));
        } else {
          // First time: require full-screen backend + model selection before entering chat
          setGateState('setup');
        }
      })
      .catch(() => {
        setGateState('setup');
      });

    const listener = (message: {
      type?: string;
      payload?: Record<string, unknown>;
    }) => {
      if (!message || !message.type) return;

      if (message.type === 'ext:state-sync' && message.payload) {
        const p = message.payload;
        setDaemonConnected(Boolean(p.daemonConnected));
        if (typeof p.setupCompleted === 'boolean') {
          setSetupCompleted(p.setupCompleted);
        }
        if (typeof p.sessionId === 'string' && p.sessionId) {
          setActiveSessionId(p.sessionId);
        }
        if (typeof p.bridgeHttpUrl === 'string') setBridgeHttpUrl(p.bridgeHttpUrl);
        if (typeof p.bridgeToken === 'string') setBridgeToken(p.bridgeToken);
        if (p.daemonStatus) {
          const ds = p.daemonStatus as {
            availableAgents?: typeof availableAgents;
          };
          if (ds.availableAgents) setAvailableAgents(ds.availableAgents);
        }
        if (p.mode) setMode(p.mode as ExecutionMode);
        if (p.backend) setBackend(p.backend as LocalAgentBackend);
        if (p.apiProvider) setApiProvider(p.apiProvider as ApiProviderKind);
        if (typeof p.model === 'string') setSelectedModel(p.model);
        if (typeof p.selectedText === 'string') setLiveSelectedText(p.selectedText);
        if (p.desktopSync) setDesktopSync(p.desktopSync as DesktopSyncStatus);
        if (!localMicRef.current) setMicActive(Boolean(p.micActive));
        if (p.target) setTarget(p.target as TabTargetRef);
        if (p.theme) setTheme(p.theme as AdaptiveThemeTokens);
        if (typeof p.undoCount === 'number') setUndoCount(p.undoCount);
        if (p.latestContextBundle) {
          const b = p.latestContextBundle as ContextBundle;
          if (b.selection.mode === 'lasso' || b.selection.mode === 'box') {
            setStagedLassoBundle(b);
          }
        }
      }

      if (message.type === 'ext:voice-rms' && message.payload) {
        setVoiceRms(Number(message.payload.rms ?? 0));
      }

      if (message.type === 'ext:user-prompt-dispatched' && message.payload) {
        const b = message.payload.bundle as ContextBundle | undefined;
        setStagedLassoBundle(null);
        setIsGenerating(true);
        setTurns((prev) => [
          ...prev,
          {
            id: `u-${Date.now()}`,
            role: 'user',
            modality: 'text',
            text: String(message.payload?.text ?? ''),
            thinking: '',
            toolCalls: [],
            bundleThumb: b?.regionCropBase64 || b?.annotatedOverlayBase64,
          },
        ]);
      }

      if (message.type === 'ext:chat-stream-event' && message.payload) {
        handleStreamEvent(message.payload);
      }
    };

    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);

  const handleStreamEvent = (evt: Record<string, unknown>) => {
    const turnId = String(evt.turnId ?? 'turn-stream');
    const kind = String(evt.kind ?? '');

    if (kind === 'model_synced' && typeof evt.syncedModel === 'string') {
      setSelectedModel(evt.syncedModel);
      return;
    }

    if (kind === 'user_echo' && evt.delta) {
      setIsGenerating(true);
      setTurns((prev) => [
        ...prev,
        {
          id: turnId,
          role: 'user',
          modality: 'text',
          text: String(evt.delta),
          thinking: '',
          toolCalls: [],
        },
      ]);
      return;
    }

    if (kind === 'approval_required' && evt.approval) {
      setPendingApproval(evt.approval as ApprovalRequest);
      return;
    }

    if (kind === 'voice_transcript' && evt.voiceRole === 'user' && evt.delta) {
      setTurns((prev) => [
        ...prev,
        {
          id: `vu-${Date.now()}`,
          role: 'user',
          modality: 'voice',
          text: String(evt.delta),
          thinking: '',
          toolCalls: [],
        },
      ]);
      return;
    }

    if (kind === 'done') {
      setIsGenerating(false);
      refreshSessionHistory().catch(() => {});
      setTurns((prev) =>
        prev.map((t) => (t.id === turnId ? { ...t, streaming: false } : t))
      );
      return;
    }

    if (kind === 'error') {
      setIsGenerating(false);
      setTurns((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          modality: 'text',
          text: '',
          thinking: '',
          toolCalls: [],
          error: String(evt.error ?? '请求失败'),
        },
      ]);
      return;
    }

    setTurns((prev) => {
      const idx = prev.findIndex((t) => t.id === turnId);
      const base: UiChatTurn =
        idx >= 0
          ? { ...prev[idx], toolCalls: [...prev[idx].toolCalls] }
          : {
              id: turnId,
              role: 'assistant',
              modality: 'text',
              text: '',
              thinking: '',
              toolCalls: [],
              streaming: true,
            };

      if (kind === 'thinking_delta') {
        base.thinking = String(evt.delta ?? '');
      } else if (kind === 'text_delta') {
        base.text += String(evt.delta ?? '');
      } else if (kind === 'text_replace') {
        base.text = String(evt.delta ?? '');
      } else if (kind === 'mindmap' && evt.mindMap) {
        base.mindMap = evt.mindMap as MindMapNode;
      } else if (kind === 'tool_start' && evt.toolCall) {
        const tc = evt.toolCall as {
          id: string;
          name: string;
          args: Record<string, unknown>;
        };
        if (!base.toolCalls.some((c) => c.id === tc.id)) {
          base.toolCalls.push({
            id: tc.id,
            name: tc.name,
            args: tc.args,
            status: 'running',
          });
        }
      } else if (kind === 'tool_end' && evt.toolCall) {
        const tc = evt.toolCall as {
          id: string;
          name: string;
          resultSummary?: string;
        };
        base.toolCalls = base.toolCalls.map((c) =>
          c.id === tc.id || c.name === tc.name
            ? { ...c, status: 'done', resultSummary: tc.resultSummary }
            : c
        );
      }

      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = base;
        return copy;
      }
      return [...prev, base];
    });
  };

  const modelList = useMemo(() => {
    const key = mode === 'mode-a-live' ? `api-${apiProvider}` : backend;
    return (
      liveModelsByKey[key]?.models ??
      MODEL_CATALOG[key] ??
      MODEL_CATALOG['antigravity-app']
    );
  }, [mode, backend, apiProvider, liveModelsByKey]);

  const activeModelOption = useMemo(() => {
    return (
      modelList.find((m) => m.id === selectedModel) ?? {
        id: selectedModel,
        label: selectedModel,
      }
    );
  }, [modelList, selectedModel]);

  const switchProvider = (
    nextMode: ExecutionMode,
    nextBackend: LocalAgentBackend,
    nextApiProvider: ApiProviderKind = apiProvider
  ) => {
    const catalogKey =
      nextMode === 'mode-a-live' ? `api-${nextApiProvider}` : nextBackend;
    const defaultModel = MODEL_CATALOG[catalogKey]?.[0]?.id ?? selectedModel;
    setMode(nextMode);
    setBackend(nextBackend);
    setApiProvider(nextApiProvider);
    setSelectedModel(defaultModel);
    chrome.runtime
      .sendMessage({
        type: 'sp:set-preferences',
        payload: {
          mode: nextMode,
          backend: nextBackend,
          apiProvider: nextApiProvider,
          model: defaultModel,
        },
      })
      .catch(() => {});
  };

  const stopDirectVoice = (sendEndSignal = true) => {
    const active = localMicRef.current;
    let spoken = '';
    if (active) {
      localMicRef.current = null;
      spoken = active.webSpeechText.trim();
      try {
        active.recognition?.stop?.();
      } catch {
        // Ignore stop race
      }
      active.proc.disconnect();
      active.proc.onaudioprocess = null;
      for (const t of active.stream.getTracks()) t.stop();
      active.ctx.close().catch(() => {});
    }
    setMicActive(false);
    setVoiceRms(0);
    if (sendEndSignal) {
      if (spoken && mode === 'mode-b-cli') {
        sendPrompt(spoken).catch(() => {});
      } else {
        setIsGenerating(true);
        chrome.runtime.sendMessage({ type: 'sp:voice-audio-end' }).catch(() => {});
      }
    }
  };

  const toggleDirectVoice = async () => {
    if (micActive) {
      stopDirectVoice(true);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const ctx = new AudioContext({ sampleRate: 16000 });
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const actualRate = ctx.sampleRate || 16000;
      const source = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(2048, 1, 1);

      let heardSpeech = false;
      let speechFrames = 0;
      let lastSpeechAt = Date.now();

      // Parallel browser Web Speech API for real-time live Chinese/English dictation preview
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let recognition: any = null;
      if (SpeechRec && mode === 'mode-b-cli') {
        try {
          recognition = new SpeechRec();
          recognition.lang = 'zh-CN';
          recognition.interimResults = true;
          recognition.continuous = true;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          recognition.onresult = (evt: any) => {
            let full = '';
            for (let i = 0; i < evt.results.length; i++) {
              full += evt.results[i][0].transcript;
            }
            if (localMicRef.current && full.trim()) {
              localMicRef.current.webSpeechText = full.trim();
              setInputText(full.trim());
            }
          };
          recognition.onerror = () => {
            // Silently fall back to backend PCM/STT pipeline
          };
          recognition.start();
        } catch {
          recognition = null;
        }
      }

      proc.onaudioprocess = (event) => {
        const input = event.inputBuffer.getChannelData(0);
        let sumSq = 0;
        for (let i = 0; i < input.length; i++) {
          const s = Math.max(-1, Math.min(1, input[i]));
          sumSq += s * s;
        }
        const rms = Math.sqrt(sumSq / input.length);
        setVoiceRms(rms);

        const ratio = actualRate / 16000;
        const outLen = Math.max(1, Math.round(input.length / ratio));
        const pcm16 = new Int16Array(outLen);
        for (let i = 0; i < outLen; i++) {
          const idx = Math.min(input.length - 1, Math.floor(i * ratio));
          const s = Math.max(-1, Math.min(1, input[idx]));
          pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }

        const bytes = new Uint8Array(pcm16.buffer);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);

        chrome.runtime
          .sendMessage({
            type: 'sp:voice-audio-chunk',
            payload: { pcm16Base64: btoa(bin), rms: Number(rms.toFixed(4)) },
          })
          .catch(() => {});

        if (rms > 0.045) {
          speechFrames++;
          lastSpeechAt = Date.now();
          if (speechFrames >= 3) heardSpeech = true;
        } else if (heardSpeech && Date.now() - lastSpeechAt > 1500) {
          heardSpeech = false;
          stopDirectVoice(true);
        }
      };

      source.connect(proc);
      proc.connect(ctx.destination);
      localMicRef.current = {
        stream,
        ctx,
        proc,
        recognition,
        webSpeechText: '',
      };
      setMicActive(true);
      showToast('正在聆听，说完停顿或再次点击波形键发送');
    } catch {
      chrome.tabs?.create({ url: chrome.runtime.getURL('mic-setup.html') });
      showToast('请在新打开的页面中点击允许麦克风权限');
    }
  };

  const selectModel = (modelId: string) => {
    setSelectedModel(modelId);
    setOpenMenu('none');
    chrome.runtime
      .sendMessage({
        type: 'sp:set-preferences',
        payload: { model: modelId },
      })
      .catch(() => {});
  };

  const handleFilesChosen = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const added: UserAttachment[] = [];
    for (const file of Array.from(files).slice(0, 4)) {
      const dataBase64 = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.readAsDataURL(file);
      });
      added.push({
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataBase64,
      });
    }
    setUserAttachments((prev) => [...prev, ...added]);
    setOpenMenu('none');
  };

  const triggerLasso = async () => {
    setOpenMenu('none');
    const res = (await chrome.runtime.sendMessage({ type: 'sp:start-lasso' })) as {
      ok: boolean;
      pdfFallbackScreenshot?: string;
    };
    if (res?.pdfFallbackScreenshot) {
      setPdfFallbackShot(res.pdfFallbackScreenshot);
    }
  };

  const sendPrompt = async (overrideText?: string) => {
    const text = (overrideText ?? inputText).trim();
    if (!text && userAttachments.length === 0 && !stagedLassoBundle) return;
    const finalPrompt = text || '请解读我附加的内容。';

    const outgoingAttachments = [...userAttachments];
    const thumb =
      stagedLassoBundle?.regionCropBase64 ||
      stagedLassoBundle?.annotatedOverlayBase64 ||
      (outgoingAttachments[0]?.mimeType.startsWith('image/')
        ? outgoingAttachments[0].dataBase64.replace(/^data:[^;]+;base64,/, '')
        : undefined);

    setInputText('');
    setUserAttachments([]);
    setStagedLassoBundle(null);
    setIsGenerating(true);

    setTurns((prev) => [
      ...prev,
      {
        id: `u-${Date.now()}`,
        role: 'user',
        modality: 'text',
        text: finalPrompt,
        thinking: '',
        toolCalls: [],
        bundleThumb: thumb,
        attachmentNames: outgoingAttachments.map((a) => a.name),
      },
    ]);

    const res = (await chrome.runtime.sendMessage({
      type: 'sp:send-chat',
      payload: {
        sessionId: activeSessionId || undefined,
        text: finalPrompt,
        selectedText: liveSelectedText || undefined,
        userAttachments: outgoingAttachments,
      },
    })) as { ok: boolean; error?: string };

    if (!res?.ok) {
      setIsGenerating(false);
      setTurns((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          modality: 'text',
          text: '',
          thinking: '',
          toolCalls: [],
          error: res?.error || '发送失败',
        },
      ]);
    }
  };

  const startFreshSyncedConversation = async () => {
    setTurns([]);
    setOpenMenu('none');
    const created = (await chrome.runtime
      .sendMessage({
        type: 'sp:new-session',
        payload: {
          pageUrl: target?.isRestrictedPage ? undefined : target?.url,
          pageTitle: target?.title,
        },
      })
      .catch(() => null)) as { ok?: boolean; sessionId?: string } | null;
    if (created?.sessionId) {
      setActiveSessionId(created.sessionId);
    }
    refreshSessionHistory().catch(() => {});
    showToast('已为当前页面开启新对话（旧对话已保存在历史记录中）');
  };

  const saveMultimodalApiConfig = async () => {
    try {
      const res = await fetch(`${bridgeHttpUrl}/api/config`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bridgeToken}`,
        },
        body: JSON.stringify({
          provider: apiProvider,
          apiKey: apiKeyInput.trim() || undefined,
          baseUrl: apiBaseUrlInput.trim() || undefined,
          customModelId: apiCustomModelInput.trim() || undefined,
        }),
      });
      if (res.ok) {
        setApiKeyInput('');
        showToast('多模态 API 配置已保存，正在同步可用模型...');
        fetchLiveModels('mode-a-live', backend, apiProvider, true).catch(() => {});
      }
    } catch {
      showToast('保存失败');
    }
  };

  const providerSubtitle =
    mode === 'mode-a-live'
      ? apiProvider === 'gemini'
        ? 'Gemini API'
        : apiProvider === 'openai'
          ? 'OpenAI API'
          : 'Omni API'
      : backend === 'antigravity-app'
        ? 'Antigravity 桌面'
        : backend === 'agy'
          ? 'Antigravity CLI'
          : backend === 'claude'
            ? 'Claude'
            : backend === 'codex-app'
              ? 'Codex 桌面'
              : 'Codex CLI';

  const setupCatalogKey =
    setupMode === 'mode-a-live' ? `api-${setupApiProvider}` : setupBackend;
  const setupModelMeta = liveModelsByKey[setupCatalogKey];
  const setupModelList = useMemo(() => {
    const base =
      liveModelsByKey[setupCatalogKey]?.models ??
      MODEL_CATALOG[setupCatalogKey] ??
      MODEL_CATALOG['antigravity-app'];
    if (
      setupMode === 'mode-a-live' &&
      setupApiProvider === 'openai-compatible' &&
      (apiCustomModelInput.trim() || availableAgents.apiConfig.customModelId)
    ) {
      const cid =
        apiCustomModelInput.trim() || availableAgents.apiConfig.customModelId || '';
      return [
        { id: cid, label: cid, badge: 'Custom', description: '自定义兼容多模态模型' },
        ...base.filter((m) => m.id !== cid && m.id !== 'custom'),
      ];
    }
    return base;
  }, [
    setupCatalogKey,
    setupMode,
    setupApiProvider,
    apiCustomModelInput,
    availableAgents.apiConfig.customModelId,
    liveModelsByKey,
  ]);

  const selectSetupTarget = (
    nextMode: ExecutionMode,
    nextBackend: LocalAgentBackend,
    nextApiProv: ApiProviderKind = setupApiProvider
  ) => {
    setSetupMode(nextMode);
    setSetupBackend(nextBackend);
    setSetupApiProvider(nextApiProv);
    setGateError(null);
    const key = nextMode === 'mode-a-live' ? `api-${nextApiProv}` : nextBackend;
    const list = MODEL_CATALOG[key] ?? [];
    if (list.length > 0 && !list.some((m) => m.id === setupModel)) {
      setSetupModel(list[0].id);
    }
  };

  if (gateState !== 'ready') {
    const localBackends: Array<{
      id: string;
      mode: ExecutionMode;
      backend: LocalAgentBackend;
      apiProv?: ApiProviderKind;
      title: string;
      tag: string;
      desc: string;
      iconText: string;
      iconColor: string;
      ready: boolean;
      statusLabel: string;
    }> = [
      {
        id: 'antigravity-app',
        mode: 'mode-b-cli',
        backend: 'antigravity-app',
        title: 'Antigravity 桌面端',
        tag: '官方',
        desc: '同步桌面会话 · 原生订阅额度',
        iconText: 'A',
        iconColor: '#2563eb',
        ready: availableAgents.antigravityApp.connected,
        statusLabel: availableAgents.antigravityApp.connected ? '运行中' : '未启动',
      },
      {
        id: 'claude',
        mode: 'mode-b-cli',
        backend: 'claude',
        title: 'Claude Code',
        tag: 'CLI',
        desc: '本地 Claude Code 原生直连',
        iconText: 'C',
        iconColor: '#d97706',
        ready: availableAgents.claude.installed,
        statusLabel: availableAgents.claude.installed ? '已就绪' : '未安装',
      },
      {
        id: 'agy',
        mode: 'mode-b-cli',
        backend: 'agy',
        title: 'Antigravity CLI',
        tag: 'CLI',
        desc: '通过 agy 命令行直连',
        iconText: 'A>',
        iconColor: '#4f46e5',
        ready: availableAgents.agy.installed,
        statusLabel: availableAgents.agy.installed ? '已就绪' : '未安装',
      },
      {
        id: 'codex-app',
        mode: 'mode-b-cli',
        backend: 'codex-app',
        title: 'Codex 桌面端',
        tag: '桌面',
        desc: 'OpenAI Codex 桌面客户端',
        iconText: 'X',
        iconColor: '#0f766e',
        ready: availableAgents.codexApp.detected,
        statusLabel: availableAgents.codexApp.detected ? '已检测' : '未启动',
      },
      {
        id: 'codex',
        mode: 'mode-b-cli',
        backend: 'codex',
        title: 'Codex CLI',
        tag: 'CLI',
        desc: '通过 codex 命令行直连',
        iconText: 'X>',
        iconColor: '#0d9488',
        ready: availableAgents.codex.installed,
        statusLabel: availableAgents.codex.installed ? '已就绪' : '未安装',
      },
    ];

    const apiBackends: typeof localBackends = [
      {
        id: 'api-gemini',
        mode: 'mode-a-live',
        backend: setupBackend,
        apiProv: 'gemini',
        title: 'Google Gemini API',
        tag: '官方',
        desc: '原生图/音/文多模态 & Live 语音',
        iconText: 'G',
        iconColor: '#2563eb',
        ready:
          availableAgents.apiConfig.provider === 'gemini' &&
          availableAgents.apiConfig.hasApiKey,
        statusLabel:
          availableAgents.apiConfig.provider === 'gemini' &&
          availableAgents.apiConfig.hasApiKey
            ? '已配置'
            : '需填 Key',
      },
      {
        id: 'api-openai',
        mode: 'mode-a-live',
        backend: setupBackend,
        apiProv: 'openai',
        title: 'OpenAI Multimodal API',
        tag: '官方',
        desc: 'GPT-4o / Audio 原生多模态',
        iconText: 'O',
        iconColor: '#10b981',
        ready:
          availableAgents.apiConfig.provider === 'openai' &&
          availableAgents.apiConfig.hasApiKey,
        statusLabel:
          availableAgents.apiConfig.provider === 'openai' &&
          availableAgents.apiConfig.hasApiKey
            ? '已配置'
            : '需填 Key',
      },
      {
        id: 'api-openai-compatible',
        mode: 'mode-a-live',
        backend: setupBackend,
        apiProv: 'openai-compatible',
        title: '兼容 OpenAI 协议端点',
        tag: '自定义',
        desc: 'Qwen-Omni / DeepSeek / OpenRouter 等',
        iconText: '⇄',
        iconColor: '#7c3aed',
        ready:
          availableAgents.apiConfig.provider === 'openai-compatible' &&
          availableAgents.apiConfig.hasApiKey,
        statusLabel:
          availableAgents.apiConfig.provider === 'openai-compatible' &&
          availableAgents.apiConfig.hasApiKey
            ? '已配置'
            : '需配置',
      },
    ];

    const activeList = setupMode === 'mode-b-cli' ? localBackends : apiBackends;
    const activeCardId =
      setupMode === 'mode-a-live' ? `api-${setupApiProvider}` : setupBackend;
    const selectedBackendItem =
      activeList.find((c) => c.id === activeCardId) ?? activeList[0];
    const selectedModelItem =
      setupModelList.find((m) => m.id === setupModel) ?? setupModelList[0];
    const hasReadyLocal = localBackends.some((b) => b.ready);
    const hasReadyApi = apiBackends.some((b) => b.ready);

    return (
      <div
        className="ag-shell ag-gate-shell"
        onClick={() => {
          if (openSetupDropdown !== 'none') setOpenSetupDropdown('none');
        }}
      >
        <div className="ag-gate-container">
          <div className="ag-gate-header">
            <div className="ag-gate-logo">
              <svg
                width="24"
                height="24"
                viewBox="0 0 32 32"
                fill="none"
              >
                <defs>
                  <linearGradient id="omniTechGrad" x1="2" y1="2" x2="30" y2="30" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#22D3EE" />
                    <stop offset="52%" stopColor="#3B82F6" />
                    <stop offset="100%" stopColor="#8B5CF6" />
                  </linearGradient>
                </defs>
                <path
                  d="M16 4.5L26 10.25V21.75L16 27.5L6 21.75V10.25L16 4.5Z"
                  stroke="url(#omniTechGrad)"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                <path
                  d="M27.8 11.2A12.4 12.4 0 0 1 20.6 27.4M4.2 20.8A12.4 12.4 0 0 1 11.4 4.6"
                  stroke="#38BDF8"
                  strokeOpacity="0.65"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                />
                <path
                  d="M16 10.8L17.6 14.4L21.2 16L17.6 17.6L16 21.2L14.4 17.6L10.8 16L14.4 14.4L16 10.8Z"
                  fill="#E0F2FE"
                />
                <circle cx="16" cy="4.5" r="1.7" fill="#38BDF8" />
                <circle cx="26" cy="21.75" r="1.7" fill="#38BDF8" />
                <circle cx="6" cy="21.75" r="1.7" fill="#38BDF8" />
              </svg>
            </div>
            <div className="ag-gate-header-text">
              <h1 className="ag-gate-title">连接 AI 后台与模型</h1>
              <p className="ag-gate-subtitle">
                选定后永久记忆，仅在手动更改时切换
              </p>
            </div>
          </div>

          {gateState === 'loading' || gateState === 'connecting' ? (
            <div className="ag-gate-connecting-card">
              <div className="ag-gate-spinner" />
              <div className="ag-gate-connecting-title">
                {gateState === 'loading' ? '正在初始化本地桥接...' : '正在建立后台链路'}
              </div>
              <div className="ag-gate-connecting-desc">{gateStatusText}</div>
              {gateState === 'connecting' && (
                <button
                  type="button"
                  className="ag-gate-ghost-btn"
                  onClick={() => setGateState('setup')}
                >
                  取消并更改配置
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Reference-style Segmented Mode Tabs */}
              <div
                className="ag-gate-tabs"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  className={`ag-gate-tab ${setupMode === 'mode-b-cli' ? 'active' : ''}`}
                  onClick={() => {
                    setOpenSetupDropdown('none');
                    selectSetupTarget('mode-b-cli', setupBackend, setupApiProvider);
                  }}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M12 22v-5M9 8V2M15 8V2M18 8v5a6 6 0 0 1-12 0V8z" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>本地直连</span>
                  {hasReadyLocal && <span className="ag-gate-tab-dot" />}
                </button>
                <button
                  type="button"
                  className={`ag-gate-tab ${setupMode === 'mode-a-live' ? 'active' : ''}`}
                  onClick={() => {
                    setOpenSetupDropdown('none');
                    selectSetupTarget('mode-a-live', setupBackend, setupApiProvider);
                  }}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M4 12h16M12 4l8 8-8 8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>多模态 API</span>
                  {hasReadyApi && <span className="ag-gate-tab-dot" />}
                </button>
              </div>

              {gateError && (
                <div className="ag-gate-error-box">
                  <div className="ag-gate-error-title">后台服务未能自动连通</div>
                  <div className="ag-gate-error-body">{gateError}</div>
                </div>
              )}

              {/* 1. Backend Selector Dropdown */}
              <div
                className="ag-gate-field"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="ag-gate-field-label">后台服务</div>
                <div className="ag-gate-dropdown-wrap">
                  <button
                    type="button"
                    className={`ag-gate-select-card ${openSetupDropdown === 'backend' ? 'open' : ''}`}
                    onClick={() =>
                      setOpenSetupDropdown((prev) =>
                        prev === 'backend' ? 'none' : 'backend'
                      )
                    }
                  >
                    <span
                      className="ag-gate-brand-badge"
                      style={{
                        color: selectedBackendItem.iconColor,
                        background: `${selectedBackendItem.iconColor}18`,
                      }}
                    >
                      {selectedBackendItem.iconText}
                    </span>
                    <div className="ag-gate-select-info">
                      <div className="ag-gate-select-row">
                        <span className="ag-gate-select-title">
                          {selectedBackendItem.title}
                        </span>
                        <span className="ag-gate-tag-chip">
                          {selectedBackendItem.tag}
                        </span>
                        <span
                          className={`ag-gate-pill ${selectedBackendItem.ready ? 'ready' : ''}`}
                        >
                          {selectedBackendItem.statusLabel}
                        </span>
                      </div>
                      <span className="ag-gate-select-desc">
                        {selectedBackendItem.desc}
                      </span>
                    </div>
                    <svg
                      className={`ag-gate-chevron ${openSetupDropdown === 'backend' ? 'rotated' : ''}`}
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>

                  {openSetupDropdown === 'backend' && (
                    <div className="ag-gate-dropdown-menu">
                      {activeList.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className={`ag-gate-dropdown-option ${activeCardId === item.id ? 'selected' : ''}`}
                          onClick={() => {
                            selectSetupTarget(
                              item.mode,
                              item.backend,
                              item.apiProv ?? setupApiProvider
                            );
                            setOpenSetupDropdown('none');
                          }}
                        >
                          <span
                            className="ag-gate-brand-badge sm"
                            style={{
                              color: item.iconColor,
                              background: `${item.iconColor}18`,
                            }}
                          >
                            {item.iconText}
                          </span>
                          <div className="ag-gate-select-info">
                            <div className="ag-gate-select-row">
                              <span className="ag-gate-select-title">
                                {item.title}
                              </span>
                              <span className="ag-gate-tag-chip">{item.tag}</span>
                            </div>
                            <span className="ag-gate-select-desc">{item.desc}</span>
                          </div>
                          <span
                            className={`ag-gate-pill ${item.ready ? 'ready' : ''}`}
                          >
                            {item.statusLabel}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* 2. Model Selector Dropdown */}
              <div
                className="ag-gate-field"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="ag-gate-field-label-row">
                  <span className="ag-gate-field-label">默认模型</span>
                  <div className="ag-gate-sync-tools">
                    {setupModelMeta && setupModelMeta.source !== 'catalog' && (
                      <span className="ag-gate-sync-badge">
                        {setupModelMeta.source === 'live-api'
                          ? 'API 实时同步'
                          : '本地已同步'}
                      </span>
                    )}
                    <button
                      type="button"
                      className="ag-gate-sync-btn"
                      disabled={syncingModels}
                      onClick={() =>
                        fetchLiveModels(
                          setupMode,
                          setupBackend,
                          setupApiProvider,
                          true
                        )
                      }
                      title="立即从所选后台同步最新可用模型"
                    >
                      {syncingModels ? '同步中...' : '↻ 同步模型'}
                    </button>
                  </div>
                </div>
                <div className="ag-gate-dropdown-wrap">
                  <button
                    type="button"
                    className={`ag-gate-select-card ${openSetupDropdown === 'model' ? 'open' : ''}`}
                    onClick={() =>
                      setOpenSetupDropdown((prev) =>
                        prev === 'model' ? 'none' : 'model'
                      )
                    }
                  >
                    <span
                      className="ag-gate-brand-badge"
                      style={{ color: '#2563eb', background: '#2563eb18' }}
                    >
                      ✦
                    </span>
                    <div className="ag-gate-select-info">
                      <div className="ag-gate-select-row">
                        <span className="ag-gate-select-title">
                          {selectedModelItem?.label || setupModel}
                        </span>
                        {selectedModelItem?.badge && (
                          <span className="ag-gate-tag-chip">
                            {selectedModelItem.badge}
                          </span>
                        )}
                      </div>
                      <span className="ag-gate-select-desc">
                        {selectedModelItem?.description ||
                          '将在本会话与桌面端中保持同步'}
                      </span>
                    </div>
                    <svg
                      className={`ag-gate-chevron ${openSetupDropdown === 'model' ? 'rotated' : ''}`}
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>

                  {openSetupDropdown === 'model' && (
                    <div className="ag-gate-dropdown-menu">
                      {setupModelList.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className={`ag-gate-dropdown-option ${setupModel === m.id ? 'selected' : ''}`}
                          onClick={() => {
                            setSetupModel(m.id);
                            setOpenSetupDropdown('none');
                          }}
                        >
                          <div className="ag-gate-select-info">
                            <div className="ag-gate-select-row">
                              <span className="ag-gate-select-title">{m.label}</span>
                              {m.badge && (
                                <span className="ag-gate-tag-chip">{m.badge}</span>
                              )}
                            </div>
                            {m.description && (
                              <span className="ag-gate-select-desc">
                                {m.description}
                              </span>
                            )}
                          </div>
                          {setupModel === m.id && (
                            <span className="ag-gate-check">✓</span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Compact inline API fields when API mode selected */}
              {setupMode === 'mode-a-live' && (
                <div className="ag-gate-field">
                  <div className="ag-gate-field-label">API 凭据（仅存本机）</div>
                  <div className="ag-gate-api-fields">
                    {setupApiProvider !== 'gemini' && (
                      <input
                        type="text"
                        className="ag-clean-input"
                        placeholder={
                          setupApiProvider === 'openai'
                            ? 'Base URL (默认 https://api.openai.com/v1)'
                            : 'Base URL (必填，如 https://.../v1)'
                        }
                        value={apiBaseUrlInput}
                        onChange={(e) => setApiBaseUrlInput(e.target.value)}
                      />
                    )}
                    {setupApiProvider === 'openai-compatible' && (
                      <input
                        type="text"
                        className="ag-clean-input"
                        placeholder="自定义模型 ID (如 qwen-omni-turbo)"
                        value={apiCustomModelInput}
                        onChange={(e) => {
                          setApiCustomModelInput(e.target.value);
                          if (e.target.value.trim()) {
                            setSetupModel(e.target.value.trim());
                          }
                        }}
                      />
                    )}
                    <input
                      type="password"
                      className="ag-clean-input"
                      placeholder={
                        availableAgents.apiConfig.hasApiKey
                          ? '已保存 API Key（留空沿用或输入覆盖）'
                          : '输入 API Key'
                      }
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                    />
                  </div>
                </div>
              )}

              <div className="ag-gate-footer">
                <button
                  type="button"
                  className="ag-gate-primary-btn"
                  onClick={() =>
                    verifyAndEnterBackend({
                      mode: setupMode,
                      backend: setupBackend,
                      apiProvider: setupApiProvider,
                      model: setupModel,
                      apiConfig:
                        setupMode === 'mode-a-live'
                          ? {
                              apiKey: apiKeyInput.trim() || undefined,
                              baseUrl: apiBaseUrlInput.trim() || undefined,
                              customModelId: apiCustomModelInput.trim() || undefined,
                            }
                          : undefined,
                    })
                  }
                >
                  <span>
                    {gateError ? '重试连接并进入对话' : '确认并连接进入对话'}
                  </span>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <path d="M5 12h14M13 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                {setupCompleted && (
                  <button
                    type="button"
                    className="ag-gate-ghost-btn"
                    onClick={() => {
                      setGateError(null);
                      setGateState('ready');
                    }}
                  >
                    返回当前对话
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="ag-shell">
      {/* 1:1 Antigravity Minimal Header */}
      <header className="ag-topbar">
        <div
          className="ag-title-group"
          onClick={() => {
            if (!daemonConnected) {
              showToast('正在连接本地桌面桥接服务...');
              chrome.runtime.sendMessage({ type: 'sp:init' }).catch(() => {});
            }
          }}
          title={
            desktopSync?.desktopConversationId
              ? `已同步至桌面端会话 (${desktopSync.desktopConversationId.slice(0, 8)})`
              : target?.url
          }
        >
          <span className={`ag-status-dot ${daemonConnected ? 'online' : ''}`} />
          <span className="ag-title-text">
            {desktopSync?.desktopTitle || target?.title || 'New Conversation'}
          </span>
          <span className="ag-subtitle-badge">{providerSubtitle}</span>
        </div>

        <div className="ag-topbar-actions">
          <button
            className="ag-icon-btn"
            onClick={startFreshSyncedConversation}
            title="新建桌面同步对话"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>

          <button
            className={`ag-icon-btn ${openMenu === 'settings' ? 'active' : ''}`}
            onClick={() =>
              setOpenMenu((m) => (m === 'settings' ? 'none' : 'settings'))
            }
            title="连接与页面设置"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            {undoCount > 0 && <span className="ag-badge-dot" />}
          </button>
        </div>
      </header>

      {/* Consolidated Settings Popover (All secondary controls neatly folded here) */}
      {openMenu !== 'none' && (
        <div
          className="ag-popover-backdrop"
          onClick={() => setOpenMenu('none')}
        />
      )}

      {openMenu === 'settings' && (
        <div className="ag-settings-popover">
          <div className="ag-setting-group">
            <span className="ag-setting-label">本地客户端（区分桌面端与 CLI）</span>
            <div className="ag-segmented">
              <button
                className={`ag-seg-btn ${
                  mode === 'mode-b-cli' && backend === 'antigravity-app'
                    ? 'active'
                    : ''
                }`}
                onClick={() => switchProvider('mode-b-cli', 'antigravity-app')}
              >
                Antigravity 桌面 {availableAgents.antigravityApp.connected ? '•' : ''}
              </button>
              <button
                className={`ag-seg-btn ${
                  mode === 'mode-b-cli' && backend === 'agy' ? 'active' : ''
                }`}
                onClick={() => switchProvider('mode-b-cli', 'agy')}
              >
                Antigravity CLI {availableAgents.agy.installed ? '•' : ''}
              </button>
              <button
                className={`ag-seg-btn ${
                  mode === 'mode-b-cli' && backend === 'claude' ? 'active' : ''
                }`}
                onClick={() => switchProvider('mode-b-cli', 'claude')}
              >
                Claude {availableAgents.claude.installed ? '•' : ''}
              </button>
              <button
                className={`ag-seg-btn ${
                  mode === 'mode-b-cli' && backend === 'codex-app' ? 'active' : ''
                }`}
                onClick={() => switchProvider('mode-b-cli', 'codex-app')}
              >
                Codex 桌面 {availableAgents.codexApp.detected ? '•' : ''}
              </button>
              <button
                className={`ag-seg-btn ${
                  mode === 'mode-b-cli' && backend === 'codex' ? 'active' : ''
                }`}
                onClick={() => switchProvider('mode-b-cli', 'codex')}
              >
                Codex CLI {availableAgents.codex.installed ? '•' : ''}
              </button>
              <button
                className={`ag-seg-btn ${
                  mode === 'mode-a-live' ? 'active' : ''
                }`}
                onClick={() => switchProvider('mode-a-live', backend, apiProvider)}
              >
                多模态 API {availableAgents.apiConfig.hasApiKey ? '•' : ''}
              </button>
            </div>
          </div>

          {mode === 'mode-a-live' && (
            <div className="ag-setting-group">
              <span className="ag-setting-label">
                通用多模态 API（支持图/音/文原生模态）
              </span>
              <select
                className="ag-clean-select"
                value={apiProvider}
                onChange={(e) => {
                  const nextProv = e.target.value as ApiProviderKind;
                  switchProvider('mode-a-live', backend, nextProv);
                }}
              >
                <option value="gemini">Google Gemini API</option>
                <option value="openai">OpenAI Multimodal API (GPT-4o)</option>
                <option value="openai-compatible">
                  OpenAI 兼容多模态 API (Qwen-Omni / OpenRouter 等)
                </option>
              </select>
              {apiProvider !== 'gemini' && (
                <input
                  type="text"
                  className="ag-clean-input"
                  placeholder={
                    apiProvider === 'openai'
                      ? 'Base URL (默认 https://api.openai.com/v1)'
                      : 'Base URL (如 https://dashscope.aliyuncs.com/compatible-mode/v1)'
                  }
                  value={apiBaseUrlInput}
                  onChange={(e) => setApiBaseUrlInput(e.target.value)}
                />
              )}
              {apiProvider === 'openai-compatible' && (
                <input
                  type="text"
                  className="ag-clean-input"
                  placeholder="自定义模型 ID (如 qwen-omni-turbo)"
                  value={apiCustomModelInput}
                  onChange={(e) => setApiCustomModelInput(e.target.value)}
                />
              )}
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="password"
                  className="ag-clean-input"
                  style={{ flex: 1 }}
                  placeholder={
                    availableAgents.apiConfig.hasApiKey
                      ? '已配置 API Key（输入新 Key 可更新）'
                      : '输入 API Key（仅存本机）'
                  }
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                />
                <button
                  className="ag-btn-primary"
                  onClick={saveMultimodalApiConfig}
                >
                  保存
                </button>
              </div>
            </div>
          )}

          <div className="ag-setting-row">
            <span>锁定当前网页标签</span>
            <input
              type="checkbox"
              checked={Boolean(target?.locked)}
              onChange={(e) =>
                chrome.runtime.sendMessage({
                  type: 'sp:set-preferences',
                  payload: { tabLocked: e.target.checked },
                })
              }
            />
          </div>

          <div className="ag-setting-row">
            <span>F12 权限按需释放</span>
            <select
              className="ag-clean-select"
              value={cdpIdleMs}
              onChange={(e) => {
                const v = Number(e.target.value);
                setCdpIdleMs(v);
                chrome.runtime.sendMessage({
                  type: 'sp:set-preferences',
                  payload: { cdpIdleMs: v },
                });
              }}
            >
              <option value={2000}>2 秒自动释放</option>
              <option value={10000}>10 秒自动释放</option>
              <option value={0}>常驻挂载</option>
            </select>
          </div>

          <div className="ag-setting-group">
            <div className="ag-history-header">
              <button
                type="button"
                className="ag-history-toggle"
                onClick={() => setHistoryExpanded((v) => !v)}
              >
                <span className="ag-setting-label" style={{ margin: 0 }}>
                  历史对话记录 ({sessionHistory.length})
                </span>
                <span className="ag-history-chevron">
                  {historyExpanded ? '▾' : '▸'}
                </span>
              </button>
              <button
                type="button"
                className="ag-history-new-btn"
                onClick={() => startFreshSyncedConversation()}
              >
                + 新建对话
              </button>
            </div>
            {historyExpanded && (
              <div className="ag-history-list">
                {sessionHistory.length === 0 ? (
                  <div className="ag-history-empty">
                    暂无历史记录，当前对话将自动保存并持续沿用上下文
                  </div>
                ) : (
                  sessionHistory.map((sess) => {
                    const isActive = sess.sessionId === activeSessionId;
                    const timeStr = new Date(sess.updatedAt).toLocaleString(
                      'zh-CN',
                      { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }
                    );
                    return (
                      <div
                        key={sess.sessionId}
                        className={`ag-history-item ${isActive ? 'active' : ''}`}
                      >
                        <button
                          type="button"
                          className="ag-history-item-main"
                          onClick={() => restoreSessionById(sess.sessionId, true)}
                          title={sess.pageTitle || sess.title}
                        >
                          <div className="ag-history-item-top">
                            <span className="ag-history-item-title">
                              {isActive ? '● ' : ''}
                              {sess.title || '未命名对话'}
                            </span>
                          </div>
                          <div className="ag-history-item-meta">
                            <span>{sess.turnCount} 条消息</span>
                            <span>·</span>
                            <span>{timeStr}</span>
                            {sess.model && (
                              <>
                                <span>·</span>
                                <span className="ag-history-model-tag">
                                  {sess.model}
                                </span>
                              </>
                            )}
                          </div>
                        </button>
                        <button
                          type="button"
                          className="ag-history-del-btn"
                          title="删除该对话"
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteSessionById(sess.sessionId);
                          }}
                        >
                          ×
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>

          <div className="ag-setting-group" style={{ gap: 6 }}>
            <button
              className="ag-menu-action"
              onClick={() => {
                setSetupMode(mode);
                setSetupBackend(backend);
                setSetupApiProvider(apiProvider);
                setSetupModel(selectedModel);
                setGateError(null);
                setOpenMenu('none');
                setGateState('setup');
              }}
            >
              <span>重新选择后台与模型（全屏）</span>
              <span>⇄</span>
            </button>
            {undoCount > 0 && (
              <button
                className="ag-menu-action"
                onClick={() => {
                  chrome.runtime.sendMessage({
                    type: 'sp:element-action',
                    payload: { action: 'undo-all' },
                  });
                  setOpenMenu('none');
                  showToast('已撤销页面修改');
                }}
              >
                <span>撤销页面修改</span>
                <span>{undoCount} 处</span>
              </button>
            )}
            <button
              className="ag-menu-action"
              onClick={() => {
                chrome.runtime.sendMessage({
                  type: 'sp:element-action',
                  payload: { action: 'clear' },
                });
                setOpenMenu('none');
              }}
            >
              <span>清除页面高亮标注</span>
              <span>×</span>
            </button>
            <button
              className="ag-menu-action"
              onClick={async () => {
                setOpenMenu('none');
                await chrome.runtime.sendMessage({
                  type: 'sp:element-action',
                  payload: { action: 'snapshot' },
                });
                showToast('页面离线快照已归档');
              }}
            >
              <span>保存当前网页完整快照</span>
              <span>↓</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Antigravity Chat Canvas */}
      <main className="ag-canvas">
        {turns.length === 0 && (
          <div className="ag-welcome">
            <div className="ag-welcome-heading">有什么可以帮您解读？</div>
            <div className="ag-welcome-sub">
              已关联当前页面与 {providerSubtitle} 桌面端。您可以直接提问，或长按/右键页面悬浮球圈选任意局部。
            </div>
            <div className="ag-suggestions">
              <button
                className="ag-suggestion-chip"
                onClick={() =>
                  sendPrompt('梳理当前页面的核心逻辑，生成一份结构化思维导图。')
                }
              >
                梳理本页核心脉络并生成思维导图
              </button>
              <button
                className="ag-suggestion-chip"
                onClick={() =>
                  sendPrompt('提取本页的关键专业术语进行通俗解释，并在页面上高亮对应位置。')
                }
              >
                提取关键专业术语解释并高亮原文
              </button>
              <button
                className="ag-suggestion-chip"
                onClick={() =>
                  sendPrompt('总结这篇页面的核心结论与值得注意的要点。')
                }
              >
                总结本页核心结论与重点细节
              </button>
            </div>
          </div>
        )}

        {turns.map((turn) =>
          turn.role === 'user' ? (
            <div key={turn.id} className="ag-user-row">
              {turn.bundleThumb && (
                <img
                  className="ag-user-thumb"
                  src={`data:image/png;base64,${turn.bundleThumb}`}
                  alt="Selection"
                />
              )}
              {turn.attachmentNames && turn.attachmentNames.length > 0 && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {turn.attachmentNames.map((n, idx) => (
                    <span key={idx} className="ag-attach-chip">
                      {n}
                    </span>
                  ))}
                </div>
              )}
              <div className="ag-user-bubble">{turn.text}</div>
            </div>
          ) : (
            <div key={turn.id} className="ag-assistant-row">
              {turn.thinking && (
                <details className="ag-thought-block">
                  <summary>
                    <svg
                      className="ag-thought-chevron"
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="m9 18 6-6-6-6" />
                    </svg>
                    <span>Thought process</span>
                  </summary>
                  <div className="ag-thought-content">{turn.thinking}</div>
                </details>
              )}

              {turn.toolCalls.map((tc) => (
                <div key={tc.id} className="ag-tool-step">
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                  >
                    <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" />
                  </svg>
                  <span>{TOOL_LABELS[tc.name] || tc.name}</span>
                </div>
              ))}

              {turn.text && (
                <div className="ag-prose">
                  <MarkdownProse
                    content={turn.text}
                    onCiteHover={(refId) =>
                      chrome.runtime
                        .sendMessage({
                          type: 'sp:element-action',
                          payload: { action: 'hover', refId },
                        })
                        .catch(() => {})
                    }
                    onCiteLeave={() =>
                      chrome.runtime
                        .sendMessage({
                          type: 'sp:element-action',
                          payload: { action: 'clear' },
                        })
                        .catch(() => {})
                    }
                    onCiteClick={(refId) =>
                      chrome.runtime
                        .sendMessage({
                          type: 'sp:element-action',
                          payload: { action: 'jump', refId },
                        })
                        .catch(() => {})
                    }
                  />
                </div>
              )}

              {turn.mindMap && (
                <InlineMindMapCard
                  root={turn.mindMap}
                  onJumpToRef={(ref) =>
                    chrome.runtime
                      .sendMessage({
                        type: 'sp:element-action',
                        payload: { action: 'jump', ...ref },
                      })
                      .catch(() => {})
                  }
                />
              )}

              {turn.error && (
                <div
                  style={{
                    color: 'var(--ob-status-danger)',
                    fontSize: 12.5,
                    padding: '8px 10px',
                    borderRadius: 10,
                    background:
                      'color-mix(in srgb, var(--ob-status-danger) 10%, transparent)',
                  }}
                >
                  {turn.error}
                </div>
              )}
            </div>
          )
        )}

        {isGenerating &&
          (turns.length === 0 ||
            turns[turns.length - 1].role === 'user' ||
            !turns[turns.length - 1].text) && (
            <div className="ag-thinking-live">
              <span className="ag-thinking-dots">
                <span />
                <span />
                <span />
              </span>
              <span>
                Thinking...{thinkingElapsedSec > 0 ? ` ${thinkingElapsedSec}s` : ''}
              </span>
            </div>
          )}

        {pendingApproval && (
          <div className="ag-approval-card">
            <div style={{ fontWeight: 600, color: 'var(--ob-status-warn)' }}>
              允许 AI 在当前页面模拟操作？
            </div>
            <div style={{ color: 'var(--ob-fg-secondary)' }}>
              {pendingApproval.reason}
            </div>
            <div className="ag-approval-actions">
              <button
                className="ag-btn-primary"
                onClick={() => {
                  chrome.runtime.sendMessage({
                    type: 'sp:approval-decision',
                    payload: {
                      approvalId: pendingApproval.approvalId,
                      approved: true,
                    },
                  });
                  setPendingApproval(null);
                }}
              >
                允许执行
              </button>
              <button
                className="ag-btn-ghost"
                onClick={() => {
                  chrome.runtime.sendMessage({
                    type: 'sp:approval-decision',
                    payload: {
                      approvalId: pendingApproval.approvalId,
                      approved: true,
                      trustDomainForSession: true,
                    },
                  });
                  setPendingApproval(null);
                }}
              >
                本会话信任此站点
              </button>
              <button
                className="ag-btn-ghost"
                onClick={() => {
                  chrome.runtime.sendMessage({
                    type: 'sp:approval-decision',
                    payload: {
                      approvalId: pendingApproval.approvalId,
                      approved: false,
                    },
                  });
                  setPendingApproval(null);
                }}
              >
                拒绝
              </button>
            </div>
          </div>
        )}

        <div ref={feedEndRef} />
      </main>

      {/* 1:1 Antigravity Bottom Composer Card */}
      <footer className="ag-composer-outer">
        {/* Upward Attach Menu (`+`) */}
        {openMenu === 'attach' && (
          <div className="ag-upward-menu" style={{ minWidth: 196 }}>
            <button
              className="ag-model-option"
              onClick={() => fileInputRef.current?.click()}
            >
              <span>附加图片或本地文件</span>
            </button>
            <button className="ag-model-option" onClick={triggerLasso}>
              <span>圈选网页区域 (Alt+Q)</span>
            </button>
          </div>
        )}

        {/* Upward Dynamic Model Picker Menu (Synced with Desktop App!) */}
        {openMenu === 'models' && (
          <div className="ag-upward-menu">
            {modelList.map((m) => {
              const isSel = m.id === selectedModel;
              return (
                <button
                  key={m.id}
                  className={`ag-model-option ${isSel ? 'selected' : ''}`}
                  onClick={() => selectModel(m.id)}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <span style={{ fontSize: 12.5, fontWeight: isSel ? 600 : 400 }}>
                      {m.label}
                    </span>
                    {m.description && (
                      <span
                        style={{ fontSize: 11, color: 'var(--ob-fg-muted)' }}
                      >
                        {m.description}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {m.badge && <span className="ag-model-badge">{m.badge}</span>}
                    {isSel && (
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="var(--ob-accent-cli)"
                        strokeWidth="2.2"
                      >
                        <path d="M20 6 9 17l-5-5" />
                      </svg>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,.pdf,.md,.txt,.json,.csv"
          style={{ display: 'none' }}
          onChange={(e) => handleFilesChosen(e.target.files)}
        />

        <div className="ag-composer-card">
          {(liveSelectedText || stagedLassoBundle || userAttachments.length > 0) && (
            <div className="ag-attachment-strip">
              {liveSelectedText && (
                <div
                  className="ag-attach-chip"
                  title={liveSelectedText}
                  style={{ maxWidth: 240 }}
                >
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    已划选: {liveSelectedText}
                  </span>
                  <button
                    className="ag-attach-remove"
                    onClick={() => setLiveSelectedText('')}
                  >
                    ×
                  </button>
                </div>
              )}
              {stagedLassoBundle && (
                <div className="ag-attach-chip">
                  {stagedLassoBundle.regionCropBase64 && (
                    <img
                      src={`data:image/png;base64,${stagedLassoBundle.regionCropBase64}`}
                      alt="crop"
                    />
                  )}
                  <span>网页圈选区域</span>
                  <button
                    className="ag-attach-remove"
                    onClick={() => setStagedLassoBundle(null)}
                  >
                    ×
                  </button>
                </div>
              )}
              {userAttachments.map((att, idx) => (
                <div key={idx} className="ag-attach-chip">
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {att.name}
                  </span>
                  <button
                    className="ag-attach-remove"
                    onClick={() =>
                      setUserAttachments((prev) =>
                        prev.filter((_, i) => i !== idx)
                      )
                    }
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            className="ag-textarea"
            rows={1}
            placeholder="针对当前网页提问，或下达导图、术语解释任务..."
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onPaste={(e) => {
              if (e.clipboardData.files.length > 0) {
                handleFilesChosen(e.clipboardData.files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendPrompt();
              }
            }}
          />

          <div className="ag-composer-toolbar">
            <div className="ag-toolbar-left">
              {/* 1. Antigravity `+` Attach Button */}
              <button
                className="ag-plus-btn"
                onClick={() =>
                  setOpenMenu((m) => (m === 'attach' ? 'none' : 'attach'))
                }
                title="附加文件或圈选区域"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>

              {/* 2. Antigravity Model Selector Dropdown Pill */}
              <button
                className={`ag-model-btn ${openMenu === 'models' ? 'open' : ''}`}
                onClick={() =>
                  setOpenMenu((m) => (m === 'models' ? 'none' : 'models'))
                }
                title="切换模型（与桌面端实时同步）"
              >
                <span>{activeModelOption.label}</span>
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            </div>

            <div className="ag-toolbar-right">
              {/* 3. Antigravity Voice Waveform Toggle Button (Direct User-Gesture Capture) */}
              <button
                className={`ag-voice-btn ${micActive ? 'listening' : ''}`}
                style={{
                  transform: micActive
                    ? `scale(${(1 + Math.min(0.18, voiceRms * 1.8)).toFixed(3)})`
                    : 'scale(1)',
                }}
                onClick={toggleDirectVoice}
                title={micActive ? '正在聆听语音（点击结束并发送）' : '开启语音输入'}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                >
                  <path d="M3 10v4" />
                  <path d="M7.5 6v12" />
                  <path d="M12 3v18" />
                  <path d="M16.5 7v10" />
                  <path d="M21 10v4" />
                </svg>
              </button>

              {/* 4. Antigravity Circular Send (`↑`) / Stop (`■`) Button */}
              {isGenerating ? (
                <button
                  className="ag-send-btn"
                  onClick={() => {
                    chrome.runtime.sendMessage({ type: 'sp:abort-chat' });
                    setIsGenerating(false);
                  }}
                  title="停止生成"
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
                    <rect x="4" y="4" width="16" height="16" rx="2" />
                  </svg>
                </button>
              ) : (
                <button
                  className="ag-send-btn"
                  disabled={
                    !inputText.trim() &&
                    userAttachments.length === 0 &&
                    !stagedLassoBundle
                  }
                  onClick={() => sendPrompt()}
                  title="发送 (Enter)"
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M12 19V5" />
                    <path d="m5 12 7-7 7 7" />
                  </svg>
                </button>
              )}
            </div>
          </div>
        </div>
      </footer>

      {toast && <div className="ag-toast">{toast}</div>}

      {pdfFallbackShot && (
        <PdfCanvasLassoModal
          screenshotDataUrl={pdfFallbackShot}
          onCancel={() => setPdfFallbackShot(null)}
          onConfirmRegion={async (boundingBox) => {
            setPdfFallbackShot(null);
            const res = (await chrome.runtime.sendMessage({
              type: 'sp:capture-context',
              payload: { boundingBox },
            })) as { ok: boolean; bundle?: ContextBundle };
            if (res?.bundle) {
              setStagedLassoBundle(res.bundle);
            }
          }}
        />
      )}
    </div>
  );
};
