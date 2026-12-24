import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CanonicalTurn, ContextBundle, MindMapNode } from '@omnibridge/shared';
import {
  OMNIBRIDGE_CONCISE_SYSTEM_ROLE,
  composeMultimodalAgentPrompt,
} from './agent-types.js';

export interface AntigravityLsEndpoint {
  lsAddress: string;
  csrfToken: string;
  appDataDir: string;
  agentApiExe: string;
  updatedAt: number;
}

export interface DesktopTranscriptEvent {
  conversationId: string;
  kind:
    | 'user_echo'
    | 'thinking_delta'
    | 'text_replace'
    | 'tool_start'
    | 'mindmap'
    | 'model_synced'
    | 'done';
  text?: string;
  model?: string;
  toolCall?: { id: string; name: string; args: Record<string, unknown> };
  mindMap?: MindMapNode;
}

export class AntigravityDesktopBridge {
  private readonly linkFilePath: string;
  private readonly sessionConversations = new Map<
    string,
    {
      conversationId: string;
      syncedUrl: string;
      title: string;
      model: string;
      lastStepIndex: number;
      sentSidePanelPrompts: Set<string>;
      recentTurns: Array<{ user: string; assistant?: string }>;
      pollTimer?: NodeJS.Timeout;
      wasRunning: boolean;
      sawRunningOrOutput: boolean;
      turnStartedAt: number;
    }
  >();

  constructor(storageBaseDir: string) {
    this.linkFilePath = path.join(storageBaseDir, 'antigravity-ls.json');
    this.captureFromEnvIfPresent();
  }

  isRunningAsManagedSidecar(): boolean {
    return Boolean(
      process.env.ANTIGRAVITY_SIDECAR_ID ||
        process.env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR
    );
  }

  captureFromEnvIfPresent(): void {
    const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS;
    const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN;
    if (lsAddress && csrfToken) {
      this.saveEndpoint({
        lsAddress,
        csrfToken,
        appDataDir:
          process.env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR ||
          process.env.ANTIGRAVITY_APP_DATA_DIR ||
          path.join(os.homedir(), '.gemini', 'antigravity'),
        agentApiExe:
          process.env.ANTIGRAVITY_AGENTAPI_EXE ||
          this.findDefaultLanguageServerExe(),
        updatedAt: Date.now(),
      });
    }
  }

  private normalizeLsAddress(addr: string): string {
    return addr.trim().replace(/^localhost:/i, '127.0.0.1:');
  }

  saveEndpoint(ep: AntigravityLsEndpoint): void {
    const normalized: AntigravityLsEndpoint = {
      ...ep,
      lsAddress: this.normalizeLsAddress(ep.lsAddress),
    };
    fs.writeFileSync(this.linkFilePath, JSON.stringify(normalized, null, 2), {
      mode: 0o600,
    });
  }

  getEndpoint(): AntigravityLsEndpoint | null {
    this.captureFromEnvIfPresent();
    if (!fs.existsSync(this.linkFilePath)) return null;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.linkFilePath, 'utf8')
      ) as AntigravityLsEndpoint;
      if (parsed.lsAddress && parsed.csrfToken) {
        if (!parsed.agentApiExe || !fs.existsSync(parsed.agentApiExe)) {
          parsed.agentApiExe = this.findDefaultLanguageServerExe();
        }
        return parsed;
      }
    } catch {
      return null;
    }
    return null;
  }

  private findDefaultLanguageServerExe(): string {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const winExe = path.join(
      localAppData,
      'Programs',
      'antigravity',
      'resources',
      'bin',
      'language_server.exe'
    );
    if (fs.existsSync(winExe)) return winExe;
    return 'agentapi';
  }

  private findDesktopAppExe(): string | null {
    if (process.platform === 'win32') {
      const localAppData =
        process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
      const candidates = [
        path.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe'),
        path.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'),
      ];
      for (const p of candidates) {
        if (fs.existsSync(p)) return p;
      }
      return null;
    }
    if (process.platform === 'darwin') {
      const appPath = '/Applications/Antigravity.app';
      return fs.existsSync(appPath) ? appPath : null;
    }
    return null;
  }

  async ensureDesktopRunning(autoStart = true): Promise<{
    ok: boolean;
    autoStarted?: boolean;
    launched?: boolean;
    detail?: string;
    error?: string;
  }> {
    const initial = await this.isDesktopReachable();
    if (initial.connected) {
      return { ok: true, autoStarted: false, detail: 'Antigravity 桌面端已连接' };
    }
    if (!autoStart) {
      return {
        ok: false,
        launched: false,
        error: 'Antigravity 桌面端未运行，请手动启动后重试。',
      };
    }

    const appExe = this.findDesktopAppExe();
    if (!appExe) {
      return {
        ok: false,
        launched: false,
        error:
          '未在本机找到 Antigravity 桌面端安装路径。请手动打开 Antigravity 桌面端并登录后重试，或切换其他后台。',
      };
    }

    try {
      if (process.platform === 'darwin') {
        const child = spawn('open', ['-a', appExe], {
          detached: true,
          stdio: 'ignore',
        });
        child.unref();
      } else {
        const child = spawn(appExe, [], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.unref();
      }
    } catch (err) {
      return {
        ok: false,
        launched: false,
        error: `自动启动 Antigravity 桌面端失败：${err instanceof Error ? err.message : String(err)}。请手动打开后重试。`,
      };
    }

    // Poll up to 22 seconds for Antigravity Language Server / SessionStart hook to become reachable
    const deadline = Date.now() + 22000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1200));
      const check = await this.isDesktopReachable();
      if (check.connected) {
        return {
          ok: true,
          autoStarted: true,
          launched: true,
          detail: '已自动启动并连接 Antigravity 桌面端',
        };
      }
    }

    return {
      ok: false,
      launched: true,
      error:
        '已尝试启动 Antigravity 桌面端，但尚未收到桌面端会话端口同步信号。请在 Antigravity 桌面端中点击任意对话（触发官方 SessionStart Hook 同步端口），随后点击「重试连接」。',
    };
  }

  async isDesktopReachable(): Promise<{
    connected: boolean;
    lsAddress?: string;
    isSidecarManaged?: boolean;
  }> {
    const ep = this.getEndpoint();
    if (!ep) return { connected: false, isSidecarManaged: this.isRunningAsManagedSidecar() };
    const ipv4Addr = this.normalizeLsAddress(ep.lsAddress);
    try {
      // Probe official Connect-RPC ConversationService over IPv4 127.0.0.1 (avoids Windows localhost -> ::1 hang!)
      const res = await fetch(
        `http://${ipv4Addr}/product.v1.ConversationService/ListConversations`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': ep.csrfToken,
            'x-codeium-csrf-token': ep.csrfToken,
          },
          body: '{"pageSize":1}',
          signal: AbortSignal.timeout(3000),
        }
      );
      if (res.ok) {
        return {
          connected: true,
          lsAddress: ipv4Addr,
          isSidecarManaged: this.isRunningAsManagedSidecar(),
        };
      }
    } catch {
      // Desktop app closed or restarted
    }
    return { connected: false, isSidecarManaged: this.isRunningAsManagedSidecar() };
  }

  getSessionState(sessionId: string) {
    return this.sessionConversations.get(sessionId) ?? null;
  }

  private async callConversationService<T>(
    method: string,
    body: Record<string, unknown>
  ): Promise<T> {
    const ep = this.getEndpoint();
    if (!ep) {
      throw new Error(
        '尚未连接到运行中的 Antigravity 桌面端，请确认已打开 Antigravity App。'
      );
    }

    const ipv4Addr = this.normalizeLsAddress(ep.lsAddress);
    const res = await fetch(
      `http://${ipv4Addr}/product.v1.ConversationService/${method}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': ep.csrfToken,
        },
        body: JSON.stringify(body),
      }
    );

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(
        `Antigravity Desktop ${method} HTTP ${res.status}: ${text.slice(0, 240)}`
      );
    }
    return (await res.json()) as T;
  }

  private runAgentApiSilent(args: string[]): Promise<string> {
    const ep = this.getEndpoint();
    if (!ep) {
      return Promise.reject(new Error('Antigravity Desktop App 连接参数未就绪'));
    }

    const exe = ep.agentApiExe;
    const finalArgs = exe.toLowerCase().endsWith('language_server.exe')
      ? ['agentapi', ...args]
      : args;

    return new Promise((resolve, reject) => {
      execFile(
        exe,
        finalArgs,
        {
          windowsHide: true,
          timeout: 15_000,
          env: {
            ...process.env,
            ANTIGRAVITY_LS_ADDRESS: ep.lsAddress,
            ANTIGRAVITY_CSRF_TOKEN: ep.csrfToken,
            ...(args[0] === 'send-message' && !args.includes('--as-user') && args[1]
              ? { ANTIGRAVITY_CONVERSATION_ID: args[1] }
              : {}),
          },
        },
        (err, stdout, stderr) => {
          if (err) {
            const detail = (stderr || stdout || err.message || '').toString().trim();
            reject(new Error(`agentapi error: ${detail.slice(0, 260)}`));
            return;
          }
          resolve(stdout.toString().trim());
        }
      );
    });
  }

  hydrateSessionFromHistory(params: {
    sessionId: string;
    turns: CanonicalTurn[];
    externalConversationId?: string;
    syncedUrl?: string;
    title?: string;
    model?: string;
  }): void {
    const existing = this.sessionConversations.get(params.sessionId);
    if (existing?.pollTimer) {
      clearInterval(existing.pollTimer);
    }
    const recentTurns: Array<{ user: string; assistant?: string }> = [];
    for (const t of params.turns) {
      if (t.role === 'user') {
        recentTurns.push({ user: t.content });
      } else if (t.role === 'assistant' && recentTurns.length > 0) {
        recentTurns[recentTurns.length - 1].assistant = t.content;
      }
    }
    this.sessionConversations.set(params.sessionId, {
      conversationId: params.externalConversationId || existing?.conversationId || '',
      syncedUrl: params.syncedUrl || existing?.syncedUrl || '',
      title: params.title || existing?.title || '[网页] 历史对话',
      model: params.model || existing?.model || 'gemini-4-carbon-medium',
      lastStepIndex: 0,
      sentSidePanelPrompts: new Set(),
      recentTurns: recentTurns.slice(-8),
      wasRunning: false,
      sawRunningOrOutput: false,
      turnStartedAt: 0,
    });
  }

  async openOrSyncPageConversation(params: {
    sessionId: string;
    model: string;
    contextBundle: ContextBundle;
    forceNew?: boolean;
    onEvent: (evt: DesktopTranscriptEvent) => void;
  }): Promise<{ conversationId: string; title: string; createdNew: boolean }> {
    const existing = this.sessionConversations.get(params.sessionId);
    const pageUrl = params.contextBundle.target.url;

    // Keep continuing inside the same conversation unless user explicitly requested a new conversation!
    if (existing && !params.forceNew && existing.conversationId) {
      return {
        conversationId: existing.conversationId,
        title: existing.title,
        createdNew: false,
      };
    }

    if (existing?.pollTimer) {
      clearInterval(existing.pollTimer);
    }

    const rawTitle =
      params.contextBundle.target.title?.trim() ||
      pageUrl.replace(/^https?:\/\//, '').slice(0, 40);
    const title = `[网页] ${rawTitle.slice(0, 42)}`;

    const { promptText } = composeMultimodalAgentPrompt({
      userText:
        '请用 2 句话简要概括当前打开网页的主题，无需展开长篇大论，等待我的具体提问。',
      contextBundle: params.contextBundle,
      includeSystemInstruction: true,
      includeFullPageContext: true,
    });

    const created = await this.callConversationService<{
      conversation?: { id?: string };
    }>('CreateConversation', {
      title,
      model: params.model || 'gemini-4-carbon-medium',
      tags: ['omnibridge', 'browser-sync'],
      prompt: [{ text: promptText }],
    });

    const conversationId = created.conversation?.id;
    if (!conversationId) {
      throw new Error('CreateConversation 未返回有效的 conversationId');
    }

    const sentPrompts = new Set<string>([promptText.trim().slice(0, 120)]);
    this.sessionConversations.set(params.sessionId, {
      conversationId,
      syncedUrl: pageUrl,
      title,
      model: params.model || 'gemini-4-carbon-medium',
      lastStepIndex: 0,
      sentSidePanelPrompts: sentPrompts,
      recentTurns: [],
      wasRunning: true,
      sawRunningOrOutput: false,
      turnStartedAt: Date.now(),
    });
    this.startTranscriptWatcher(params.sessionId, params.onEvent);

    return { conversationId, title, createdNew: true };
  }

  async sendSyncedUserMessage(params: {
    sessionId: string;
    userText: string;
    selectedText?: string;
    model: string;
    contextBundle?: ContextBundle;
    onEvent: (evt: DesktopTranscriptEvent) => void;
  }): Promise<{ conversationId: string }> {
    let state = this.sessionConversations.get(params.sessionId);

    // Build crisp, noise-free follow-up message (ONLY user instruction + live selection / lasso, NO repeated page dump!)
    const { promptText: focusedFollowUp } = composeMultimodalAgentPrompt({
      userText: params.userText,
      selectedText: params.selectedText,
      contextBundle: params.contextBundle,
      includeSystemInstruction: false,
      includeFullPageContext: false,
    });

    if (!state) {
      const title = `[网页] ${params.contextBundle?.target.title?.slice(0, 36) || params.userText.slice(0, 28)}`;
      const { promptText: firstTurnPrompt } = composeMultimodalAgentPrompt({
        userText: params.userText,
        selectedText: params.selectedText,
        contextBundle: params.contextBundle,
        includeSystemInstruction: true,
        includeFullPageContext: true,
      });

      const created = await this.callConversationService<{
        conversation?: { id?: string };
      }>('CreateConversation', {
        title,
        model: params.model || 'gemini-4-carbon-medium',
        tags: ['omnibridge'],
        prompt: [{ text: firstTurnPrompt || `${OMNIBRIDGE_CONCISE_SYSTEM_ROLE}\n\n${params.userText}` }],
      });
      const convId = created.conversation?.id;
      if (!convId) throw new Error('未能创建 Antigravity 桌面端同步会话');

      state = {
        conversationId: convId,
        syncedUrl: params.contextBundle?.target.url ?? '',
        title,
        model: params.model || 'gemini-4-carbon-medium',
        lastStepIndex: 0,
        sentSidePanelPrompts: new Set([
          params.userText.trim().slice(0, 120),
          firstTurnPrompt.trim().slice(0, 120),
        ]),
        recentTurns: [{ user: params.userText }],
        wasRunning: true,
        sawRunningOrOutput: false,
        turnStartedAt: Date.now(),
      };
      this.sessionConversations.set(params.sessionId, state);
      this.startTranscriptWatcher(params.sessionId, params.onEvent);
      return { conversationId: convId };
    }

    state.model = params.model || state.model;
    state.sentSidePanelPrompts.add(params.userText.trim().slice(0, 120));
    state.sentSidePanelPrompts.add(focusedFollowUp.trim().slice(0, 120));
    state.recentTurns.push({ user: params.userText });
    if (state.recentTurns.length > 6) state.recentTurns.shift();
    state.wasRunning = true;
    state.sawRunningOrOutput = false;
    state.turnStartedAt = Date.now();

    // 1. If managed by Antigravity Sidecar, use official `--as-user --model=...` in-place
    if (this.isRunningAsManagedSidecar()) {
      await this.runAgentApiSilent([
        'send-message',
        '--as-user',
        `--model=${state.model}`,
        state.conversationId,
        focusedFollowUp,
      ]);
      return { conversationId: state.conversationId };
    }

    // 2. Outside Sidecar: use official CreateConversation carrying compact prior Q&A history + selected text + model
    // so every follow-up is 100% guaranteed to trigger a live response without `--as-user` rejection or silent drops!
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
    }

    const priorHistory = state.recentTurns
      .slice(0, -1)
      .slice(-5)
      .map(
        (t) =>
          `User: ${t.user}\nAssistant: ${(t.assistant || '').slice(0, 500)}`
      )
      .join('\n---\n');

    const incomingUrl = params.contextBundle?.target.url ?? '';
    const hasLasso =
      params.contextBundle?.selection.mode === 'lasso' ||
      params.contextBundle?.selection.mode === 'box';
    const urlChanged = Boolean(incomingUrl && incomingUrl !== state.syncedUrl);

    // Same conversation: NEVER repeat <SYSTEM_ROLE>, and only include full page dump if URL changed or new lasso!
    const { promptText: continuationPrompt } = composeMultimodalAgentPrompt({
      userText: params.userText,
      selectedText: params.selectedText,
      crossModeHandoff: priorHistory
        ? `<PRIOR_TURNS>\n${priorHistory}\n</PRIOR_TURNS>`
        : undefined,
      contextBundle: params.contextBundle,
      includeSystemInstruction: false,
      includeFullPageContext: urlChanged || hasLasso,
    });

    const title = `[网页] ${params.userText.slice(0, 32)}`;
    const created = await this.callConversationService<{
      conversation?: { id?: string };
    }>('CreateConversation', {
      title,
      model: state.model,
      tags: ['omnibridge', 'browser-sync'],
      prompt: [{ text: continuationPrompt }],
    });
    const newConvId = created.conversation?.id;
    if (!newConvId) {
      throw new Error('Antigravity 桌面端会话续发失败');
    }
    this.sessionConversations.set(params.sessionId, {
      conversationId: newConvId,
      syncedUrl: params.contextBundle?.target.url ?? state.syncedUrl,
      title,
      model: state.model,
      lastStepIndex: 0,
      sentSidePanelPrompts: new Set([
        params.userText.trim().slice(0, 120),
        continuationPrompt.trim().slice(0, 120),
      ]),
      recentTurns: state.recentTurns,
      wasRunning: true,
      sawRunningOrOutput: false,
      turnStartedAt: Date.now(),
    });
    this.startTranscriptWatcher(params.sessionId, params.onEvent);
    return { conversationId: newConvId };
  }

  private startTranscriptWatcher(
    sessionId: string,
    onEvent: (evt: DesktopTranscriptEvent) => void
  ): void {
    const state = this.sessionConversations.get(sessionId);
    const ep = this.getEndpoint();
    if (!state || !ep) return;

    const logsDir = path.join(
      ep.appDataDir,
      'brain',
      state.conversationId,
      '.system_generated',
      'logs'
    );
    const transcriptFile = path.join(logsDir, 'transcript.jsonl');
    const fullTranscriptFile = path.join(logsDir, 'transcript_full.jsonl');

    const pollOnce = async () => {
      const cur = this.sessionConversations.get(sessionId);
      if (!cur || cur.conversationId !== state.conversationId) return;

      if (fs.existsSync(transcriptFile)) {
        try {
          const lines = fs
            .readFileSync(transcriptFile, 'utf8')
            .split(/\r?\n/)
            .filter(Boolean);
          let fullLines: string[] | null = null;

          for (let idx = 0; idx < lines.length; idx++) {
            const step = JSON.parse(lines[idx]) as {
              step_index?: number;
              type?: string;
              model?: string;
              thinking?: string;
              content?: string;
              tool_calls?: Array<{ name?: string; args?: Record<string, unknown> }>;
              truncated_fields?: string[];
            };

            const stepIndex =
              typeof step.step_index === 'number' ? step.step_index : idx;
            if (stepIndex <= cur.lastStepIndex) continue;
            cur.lastStepIndex = stepIndex;

            if (step.model && step.model !== cur.model) {
              cur.model = step.model;
              onEvent({
                conversationId: cur.conversationId,
                kind: 'model_synced',
                model: step.model,
              });
            }

            let rawContent = step.content ?? '';
            if (
              step.truncated_fields?.includes('content') &&
              fs.existsSync(fullTranscriptFile)
            ) {
              if (!fullLines) {
                fullLines = fs
                  .readFileSync(fullTranscriptFile, 'utf8')
                  .split(/\r?\n/)
                  .filter(Boolean);
              }
              if (fullLines[idx]) {
                try {
                  const fullObj = JSON.parse(fullLines[idx]) as {
                    content?: string;
                  };
                  if (fullObj.content) rawContent = fullObj.content;
                } catch {
                  // Keep compact content
                }
              }
            }

            if (step.type === 'USER_INPUT' && rawContent) {
              const match = rawContent.match(
                /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/
              );
              const extractedUser = (match ? match[1] : rawContent).trim();
              const prefixKey = extractedUser.slice(0, 120);
              if (
                extractedUser &&
                !cur.sentSidePanelPrompts.has(prefixKey)
              ) {
                onEvent({
                  conversationId: cur.conversationId,
                  kind: 'user_echo',
                  text: extractedUser,
                });
                cur.wasRunning = true;
              }
            }

            if (step.type === 'PLANNER_RESPONSE') {
              if (step.thinking) {
                onEvent({
                  conversationId: cur.conversationId,
                  kind: 'thinking_delta',
                  text: step.thinking,
                });
              }

              if (Array.isArray(step.tool_calls)) {
                for (const tc of step.tool_calls) {
                  if (
                    !tc.name ||
                    tc.name === 'update_focus' ||
                    tc.name === 'update_steps'
                  ) {
                    continue;
                  }
                  onEvent({
                    conversationId: cur.conversationId,
                    kind: 'tool_start',
                    toolCall: {
                      id: `step-${stepIndex}-${tc.name}`,
                      name: tc.name,
                      args: tc.args ?? {},
                    },
                  });
                }
              }

              if (rawContent) {
                cur.sawRunningOrOutput = true;
                if (cur.recentTurns.length > 0) {
                  cur.recentTurns[cur.recentTurns.length - 1].assistant = rawContent;
                }
                onEvent({
                  conversationId: cur.conversationId,
                  kind: 'text_replace',
                  text: rawContent,
                });
              }
            }
          }
        } catch {
          // Ignore partial file write race
        }
      }

      if (cur.wasRunning) {
        try {
          const conv = await this.callConversationService<{
            state?: { runState?: string };
          }>('GetConversation', {
            conversationId: cur.conversationId,
          });
          if (conv.state?.runState === 'RUN_STATE_RUNNING') {
            cur.sawRunningOrOutput = true;
          } else if (
            conv.state?.runState === 'RUN_STATE_IDLE' &&
            (cur.sawRunningOrOutput || Date.now() - cur.turnStartedAt > 12_000)
          ) {
            cur.wasRunning = false;
            onEvent({
              conversationId: cur.conversationId,
              kind: 'done',
            });
          }
        } catch {
          // Ignore transient RPC error
        }
      }
    };

    state.pollTimer = setInterval(() => {
      pollOnce().catch(() => {});
    }, 320);
  }

  stopAllWatchers(): void {
    for (const s of this.sessionConversations.values()) {
      if (s.pollTimer) clearInterval(s.pollTimer);
    }
    this.sessionConversations.clear();
  }
}
