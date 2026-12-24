import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  composeMultimodalAgentPrompt,
  detectCliExecutable,
  isVisualQuery,
  type LocalAgentAdapter,
  type SendAgentTurnParams,
} from './agent-types.js';

/**
 * Official Claude Client (`claude.exe` / Claude Code) Adapter.
 * Invokes `claude.exe` directly (`shell: false`, `windowsHide: true` -> ZERO terminal flashes!),
 * supports live `--model <sonnet|opus|haiku>` switching, `--resume <session_id>` session continuity,
 * and automatic `--mcp-config` binding to `omni-browser-bridge`.
 */
export class ClaudeAdapter implements LocalAgentAdapter {
  readonly backend = 'claude' as const;
  private readonly sessionIds = new Map<string, string>();
  private readonly lastPageUrls = new Map<string, string>();
  private readonly mcpConfigPath: string;

  constructor(storageBaseDir: string, stdioProxyPath: string) {
    this.mcpConfigPath = path.join(storageBaseDir, 'claude-mcp.json');
    try {
      fs.writeFileSync(
        this.mcpConfigPath,
        JSON.stringify(
          {
            mcpServers: {
              'omni-browser-bridge': {
                command: process.execPath,
                args: [stdioProxyPath],
              },
            },
          },
          null,
          2
        ),
        'utf8'
      );
    } catch {
      // Ignore write error in read-only test mocks
    }
  }

  detectInstallation(): { installed: boolean; executablePath?: string } {
    return detectCliExecutable('claude', 'OMNIBRIDGE_CLAUDE_BIN');
  }

  getSessionId(sessionId: string): string | undefined {
    return this.sessionIds.get(sessionId);
  }

  setSessionId(sessionId: string, externalId?: string, lastUrl?: string): void {
    if (externalId) {
      this.sessionIds.set(sessionId, externalId);
    }
    if (lastUrl) {
      this.lastPageUrls.set(sessionId, lastUrl);
    }
  }

  resetSession(sessionId: string): void {
    this.sessionIds.delete(sessionId);
    this.lastPageUrls.delete(sessionId);
  }

  getDesktopHandoffCommand(sessionId: string): string | null {
    const sid = this.sessionIds.get(sessionId);
    return sid ? `claude --resume ${sid}` : 'claude';
  }

  async sendTurn(params: SendAgentTurnParams): Promise<{
    fullText: string;
    thinkingText: string;
    externalThreadId?: string;
  }> {
    const install = this.detectInstallation();
    if (!install.installed || !install.executablePath) {
      throw new Error(
        '未在本机检测到 Claude 客户端 (`claude`)。请先安装 Claude Code / Claude 客户端，或在右上角设置中切换至 Antigravity 桌面端。'
      );
    }

    const existingSession = this.sessionIds.get(params.sessionId);
    const currentUrl = params.contextBundle?.target.url ?? '';
    const hasLasso =
      params.contextBundle?.selection.mode === 'lasso' ||
      params.contextBundle?.selection.mode === 'box';
    const urlChanged = Boolean(
      currentUrl && currentUrl !== this.lastPageUrls.get(params.sessionId)
    );
    const { promptText } = composeMultimodalAgentPrompt({
      userText: params.userText,
      selectedText: params.selectedText,
      crossModeHandoff: params.crossModeHandoff,
      contextBundle: params.contextBundle,
      includeSystemInstruction: !existingSession,
      includeFullPageContext: !existingSession || urlChanged || hasLasso,
      includeVisual: hasLasso || isVisualQuery(params.userText),
    });
    if (currentUrl) {
      this.lastPageUrls.set(params.sessionId, currentUrl);
    }

    const args: string[] = [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      params.model || 'sonnet',
    ];

    if (fs.existsSync(this.mcpConfigPath)) {
      args.push('--mcp-config', this.mcpConfigPath);
    }

    if (existingSession) {
      args.push('--resume', existingSession);
    }

    args.push(promptText);

    const isJs = install.executablePath.endsWith('.js');
    const isCmd = install.executablePath.toLowerCase().endsWith('.cmd');
    const command = isJs ? process.execPath : install.executablePath;
    const finalArgs = isJs ? [install.executablePath, ...args] : args;

    const child = spawn(command, finalArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: isCmd, // False for claude.exe -> ZERO console flash!
      windowsHide: true,
    });

    const onAbort = () => {
      child.kill();
    };
    params.signal.addEventListener('abort', onAbort, { once: true });

    let fullText = '';
    let thinkingText = '';
    let stderrBuf = '';

    child.stderr.on('data', (c: Buffer) => {
      stderrBuf += c.toString('utf8');
    });

    const rl = readline.createInterface({ input: child.stdout });
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      try {
        const evt = JSON.parse(trimmed) as Record<string, unknown>;
        const sid =
          (evt.session_id as string | undefined) ||
          (evt.sessionId as string | undefined);
        if (sid) {
          this.sessionIds.set(params.sessionId, sid);
        }

        const type = String(evt.type ?? '');
        if (type === 'assistant' && evt.message) {
          const msg = evt.message as {
            content?: Array<{
              type?: string;
              text?: string;
              thinking?: string;
              id?: string;
              name?: string;
              input?: Record<string, unknown>;
            }>;
          };
          for (const part of msg.content ?? []) {
            if (part.type === 'thinking' && part.thinking) {
              thinkingText += part.thinking;
              params.callbacks.onThinkingDelta(part.thinking);
            } else if (part.type === 'text' && part.text) {
              const delta = part.text.startsWith(fullText)
                ? part.text.slice(fullText.length)
                : part.text;
              if (delta) {
                fullText += delta;
                params.callbacks.onTextDelta(delta);
              }
            } else if (part.type === 'tool_use' && part.name) {
              params.callbacks.onToolStart({
                id: part.id || String(Date.now()),
                name: part.name,
                args: part.input ?? {},
              });
            }
          }
        } else if (type === 'result' && typeof evt.result === 'string' && !fullText) {
          fullText = evt.result;
          params.callbacks.onTextDelta(evt.result);
        }
      } catch {
        fullText += trimmed + '\n';
        params.callbacks.onTextDelta(trimmed + '\n');
      }
    }

    const exitCode = await new Promise<number | null>((resolve) => {
      if (child.exitCode !== null) return resolve(child.exitCode);
      child.once('close', (code) => resolve(code));
    });

    params.signal.removeEventListener('abort', onAbort);

    if (exitCode !== 0 && !fullText && !params.signal.aborted) {
      throw new Error(
        `Claude 客户端返回错误 (code ${exitCode}): ${stderrBuf.trim().slice(0, 360) || '请确认已执行 claude login 登录'}`
      );
    }

    return {
      fullText,
      thinkingText,
      externalThreadId: this.sessionIds.get(params.sessionId),
    };
  }
}
