import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import {
  composeMultimodalAgentPrompt,
  detectCliExecutable,
  type LocalAgentAdapter,
  type SendAgentTurnParams,
} from './agent-types.js';

interface JsonRpcPending {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
}

/**
 * Official OpenAI Codex CLI (`codex app-server`) Adapter.
 * Maintains a stateful JSON-RPC 2.0 session over stdio (`thread/start`, `turn/start`, `turn/interrupt`),
 * reusing the user's local ChatGPT Codex subscription and `~/.codex/config.toml` MCP servers.
 */
export class CodexAdapter implements LocalAgentAdapter {
  readonly backend = 'codex' as const;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private initialized = false;
  private rpcSeq = 1;
  private readonly pendingRpcs = new Map<number, JsonRpcPending>();
  private readonly sessionThreads = new Map<string, string>();
  private readonly lastPageUrls = new Map<string, string>();

  setThreadId(sessionId: string, threadId?: string, lastUrl?: string): void {
    if (threadId) this.sessionThreads.set(sessionId, threadId);
    if (lastUrl) this.lastPageUrls.set(sessionId, lastUrl);
  }
  private activeTurnHandler: ((method: string, params: Record<string, unknown>) => void) | null =
    null;

  detectInstallation(): { installed: boolean; executablePath?: string } {
    return detectCliExecutable('codex', 'OMNIBRIDGE_CODEX_BIN');
  }

  getDesktopHandoffCommand(sessionId: string): string | null {
    const threadId = this.sessionThreads.get(sessionId);
    return threadId ? `codex resume ${threadId}` : 'codex';
  }

  private async ensureAppServer(): Promise<void> {
    if (this.proc && !this.proc.killed && this.initialized) {
      return;
    }

    const install = this.detectInstallation();
    if (!install.installed || !install.executablePath) {
      throw new Error(
        '未在本机 PATH 中检测到 OpenAI Codex CLI (`codex`)。请先安装并登录 ChatGPT Codex CLI，或切换至 Antigravity / Mode A。'
      );
    }

    const isJsScript = install.executablePath.endsWith('.js');
    const cmd = isJsScript ? process.execPath : install.executablePath;
    const args = isJsScript ? [install.executablePath, 'app-server'] : ['app-server'];
    const useShell =
      process.platform === 'win32' && install.executablePath.toLowerCase().endsWith('.cmd');

    this.proc = spawn(cmd, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: useShell,
      windowsHide: true,
    });

    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
          result?: unknown;
          error?: { message?: string };
        };

        if (typeof msg.id === 'number' && this.pendingRpcs.has(msg.id)) {
          const pending = this.pendingRpcs.get(msg.id)!;
          this.pendingRpcs.delete(msg.id);
          if (msg.error) {
            pending.reject(new Error(msg.error.message || 'Codex JSON-RPC error'));
          } else {
            pending.resolve(msg.result);
          }
          return;
        }

        if (msg.method && this.activeTurnHandler) {
          this.activeTurnHandler(msg.method, msg.params ?? {});
        }
      } catch {
        // Ignore non-JSON diagnostic output
      }
    });

    this.proc.once('exit', () => {
      this.initialized = false;
      this.proc = null;
      for (const pending of this.pendingRpcs.values()) {
        pending.reject(new Error('codex app-server exited unexpectedly'));
      }
      this.pendingRpcs.clear();
    });

    await this.sendRpc('initialize', {
      clientInfo: { name: 'omni-browser-bridge', version: '0.1.0' },
      capabilities: {},
    });
    this.sendNotification('initialized', {});
    this.initialized = true;
  }

  private sendRpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.proc) {
      return Promise.reject(new Error('codex app-server is not running'));
    }
    const id = this.rpcSeq++;
    const payload = { jsonrpc: '2.0', id, method, params };
    return new Promise((resolve, reject) => {
      this.pendingRpcs.set(id, { resolve, reject });
      this.proc!.stdin.write(JSON.stringify(payload) + '\n');
    });
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    if (!this.proc) return;
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async sendTurn(params: SendAgentTurnParams): Promise<{
    fullText: string;
    thinkingText: string;
    externalThreadId?: string;
  }> {
    await this.ensureAppServer();

    let threadId = this.sessionThreads.get(params.sessionId);
    const isExistingThread = Boolean(threadId);
    if (!threadId) {
      const startRes = (await this.sendRpc('thread/start', {})) as {
        thread?: { id?: string };
        threadId?: string;
      };
      threadId = startRes?.thread?.id ?? startRes?.threadId ?? `thread-${Date.now()}`;
      this.sessionThreads.set(params.sessionId, threadId);
    }

    const currentUrl = params.contextBundle?.target.url ?? '';
    const hasLasso =
      params.contextBundle?.selection.mode === 'lasso' ||
      params.contextBundle?.selection.mode === 'box';
    const urlChanged = Boolean(
      currentUrl && currentUrl !== this.lastPageUrls.get(params.sessionId)
    );

    const { promptText, imagePaths } = composeMultimodalAgentPrompt({
      userText: params.userText,
      selectedText: params.selectedText,
      crossModeHandoff: params.crossModeHandoff,
      contextBundle: params.contextBundle,
      includeSystemInstruction: !isExistingThread,
      includeFullPageContext: !isExistingThread || urlChanged || hasLasso,
    });
    if (currentUrl) {
      this.lastPageUrls.set(params.sessionId, currentUrl);
    }

    const inputItems: Array<Record<string, unknown>> = [
      { type: 'text', text: promptText },
      ...imagePaths.slice(0, 2).map((p) => ({ type: 'localImage', path: p })),
    ];

    let fullText = '';
    let thinkingText = '';
    let activeTurnId: string | undefined;

    const turnDone = new Promise<void>((resolve, reject) => {
      this.activeTurnHandler = (method, evtParams) => {
        if (
          method === 'item/reasoning/summaryTextDelta' ||
          method === 'item/reasoning/textDelta'
        ) {
          const delta = String(evtParams.delta ?? '');
          if (delta) {
            thinkingText += delta;
            params.callbacks.onThinkingDelta(delta);
          }
        } else if (
          method === 'item/agentMessage/delta' ||
          method === 'agent/textDelta'
        ) {
          const delta = String(evtParams.delta ?? '');
          if (delta) {
            fullText += delta;
            params.callbacks.onTextDelta(delta);
          }
        } else if (method === 'item/started') {
          const item = (evtParams.item ?? {}) as Record<string, unknown>;
          if (item.type === 'mcpToolCall' || item.type === 'commandExecution') {
            params.callbacks.onToolStart({
              id: String(item.id ?? Date.now()),
              name: String(item.tool ?? item.command ?? item.type),
              args: (item.arguments as Record<string, unknown>) ?? {},
            });
          }
        } else if (method === 'item/completed') {
          const item = (evtParams.item ?? {}) as Record<string, unknown>;
          if (item.type === 'mcpToolCall' || item.type === 'commandExecution') {
            params.callbacks.onToolEnd({
              id: String(item.id ?? ''),
              name: String(item.tool ?? item.command ?? item.type),
              resultSummary: String(item.result ?? item.status ?? 'completed').slice(0, 200),
            });
          } else if (item.type === 'agentMessage' && item.text && !fullText) {
            const text = String(item.text);
            fullText += text;
            params.callbacks.onTextDelta(text);
          }
        } else if (method === 'turn/completed') {
          resolve();
        } else if (method === 'turn/failed' || method === 'error') {
          reject(new Error(String(evtParams.message ?? 'Codex turn failed')));
        }
      };
    });

    const onAbort = () => {
      if (threadId) {
        this.sendRpc('turn/interrupt', {
          threadId,
          turnId: activeTurnId,
        }).catch(() => {});
      }
    };
    params.signal.addEventListener('abort', onAbort, { once: true });

    try {
      const turnRes = (await this.sendRpc('turn/start', {
        threadId,
        ...(params.model ? { model: params.model } : {}),
        input: inputItems,
      })) as { turn?: { id?: string }; turnId?: string };
      activeTurnId = turnRes?.turn?.id ?? turnRes?.turnId;

      await turnDone;
    } finally {
      this.activeTurnHandler = null;
      params.signal.removeEventListener('abort', onAbort);
    }

    return {
      fullText,
      thinkingText,
      externalThreadId: threadId,
    };
  }

  shutdown(): void {
    if (this.proc && !this.proc.killed) {
      this.proc.kill();
    }
    this.proc = null;
    this.initialized = false;
  }
}
