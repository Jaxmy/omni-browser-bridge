import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';
import {
  composeMultimodalAgentPrompt,
  detectCliExecutable,
  isVisualQuery,
  type LocalAgentAdapter,
  type SendAgentTurnParams,
} from './agent-types.js';

function mapModelToAgyName(requested?: string): string | undefined {
  if (!requested) return 'Gemini Hydrogen (Low)';
  const r = requested.trim();
  const map: Record<string, string> = {
    flash: 'Gemini Hydrogen (Low)',
    'gemini-4-hydrogen': 'Gemini Hydrogen (Low)',
    'gemini-4-carbon-medium': 'Gemini Carbon (Medium)',
    'gemini-4-carbon-low': 'Gemini Carbon (Low)',
    'gemini-4-carbon-high': 'Gemini Carbon (High)',
    'gemini-4-neon-high': 'Gemini Neon (High)',
    'gemini-4-neon-xhigh': 'Gemini Neon (XHigh)',
    'gemini-4-neon-medium': 'Gemini Neon (Medium)',
    'gemini-4-neon-low': 'Gemini Neon (Low)',
    pro: 'Gemini Carbon (Medium)',
  };
  return map[r.toLowerCase()] ?? r;
}

/**
 * Official Google Antigravity CLI (`agy`) Adapter.
 * Uses `agy --disable-slash-commands --output-format stream-json --model <name> -p=<prompt>`
 * and `--conversation <id>` to reuse the user's authenticated desktop subscription & shared server.
 */
export class AgyAdapter implements LocalAgentAdapter {
  readonly backend = 'agy' as const;
  private readonly conversationIds = new Map<string, string>();
  private readonly lastPageUrls = new Map<string, string>();

  setConversationId(sessionId: string, externalId?: string, lastUrl?: string): void {
    if (externalId) this.conversationIds.set(sessionId, externalId);
    if (lastUrl) this.lastPageUrls.set(sessionId, lastUrl);
  }

  detectInstallation(): { installed: boolean; executablePath?: string } {
    return detectCliExecutable('agy', 'OMNIBRIDGE_AGY_BIN');
  }

  getDesktopHandoffCommand(sessionId: string): string | null {
    const convId = this.conversationIds.get(sessionId);
    return convId ? `agy --conversation ${convId}` : 'agy -c';
  }

  async sendTurn(params: SendAgentTurnParams): Promise<{
    fullText: string;
    thinkingText: string;
    externalThreadId?: string;
  }> {
    const install = this.detectInstallation();
    if (!install.installed || !install.executablePath) {
      throw new Error(
        '未在本机 PATH 中检测到 Antigravity CLI (`agy`)。请先安装并执行 `agy` 登录您的 Google Antigravity 账号，或切换至 Mode A / Codex。'
      );
    }

    const existingConv = this.conversationIds.get(params.sessionId);
    const currentUrl = params.contextBundle?.target.url ?? '';
    const hasLasso =
      params.contextBundle?.selection.mode === 'lasso' ||
      params.contextBundle?.selection.mode === 'box';
    const urlChanged = Boolean(
      currentUrl && currentUrl !== this.lastPageUrls.get(params.sessionId)
    );

    const hasAttachments = Boolean(params.contextBundle?.userAttachments?.length);
    const wantVisual =
      hasLasso || hasAttachments || isVisualQuery(params.userText);

    const { promptText, imagePaths } = composeMultimodalAgentPrompt({
      userText: params.userText,
      selectedText: params.selectedText,
      crossModeHandoff: params.crossModeHandoff,
      contextBundle: params.contextBundle,
      includeSystemInstruction: !existingConv,
      includeFullPageContext: !existingConv || urlChanged || hasLasso,
      includeVisual: wantVisual,
    });
    if (currentUrl) {
      this.lastPageUrls.set(params.sessionId, currentUrl);
    }

    const isJsScript = install.executablePath.endsWith('.js');
    const resolvedModel = mapModelToAgyName(params.model);

    // Note: Real agy.exe accepts `-p=<prompt>` + `--output-format stream-json` + `--disable-slash-commands`,
    // while test mock JS scripts read NDJSON from stdin (`--input-format stream-json`).
    const args: string[] = isJsScript
      ? ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json']
      : ['--disable-slash-commands', '--output-format', 'stream-json'];

    if (resolvedModel) {
      args.push('--model', resolvedModel);
    }

    if (existingConv) {
      args.push('--conversation', existingConv);
    }

    const finalPromptWithImages =
      !isJsScript && wantVisual && imagePaths.length > 0
        ? `${promptText}\n\n[视觉参考截图路径]: ${imagePaths[0]}`
        : promptText;

    if (!isJsScript) {
      args.push(`-p=${finalPromptWithImages}`);
    }

    const command = isJsScript ? process.execPath : install.executablePath;
    const finalArgs = isJsScript ? [install.executablePath, ...args] : args;
    const useShell =
      process.platform === 'win32' && install.executablePath.toLowerCase().endsWith('.cmd');

    const child = spawn(command, finalArgs, {
      stdio: [isJsScript ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      shell: useShell,
      windowsHide: true,
    });

    const onAbort = () => {
      child.kill();
    };
    params.signal.addEventListener('abort', onAbort, { once: true });

    if (isJsScript && child.stdin) {
      const attachments: Array<{ type: 'image'; mime_type: string; data: string; path: string }> = [];
      if (wantVisual && imagePaths[0] && fs.existsSync(imagePaths[0])) {
        attachments.push({
          type: 'image',
          mime_type: 'image/png',
          data: fs.readFileSync(imagePaths[0]).toString('base64'),
          path: imagePaths[0],
        });
      }
      const inputPayload = {
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: promptText },
            ...attachments.map((img) => ({
              type: 'image',
              source: {
                type: 'base64',
                media_type: img.mime_type,
                data: img.data,
              },
            })),
          ],
        },
      };
      child.stdin.write(JSON.stringify(inputPayload) + '\n');
      child.stdin.end();
    }

    let fullText = '';
    let thinkingText = '';
    let stderrBuf = '';

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
    });

    if (!child.stdout) {
      throw new Error('agy CLI stdout stream unavailable');
    }
    const rl = readline.createInterface({ input: child.stdout });

    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      try {
        const evt = JSON.parse(trimmed) as Record<string, unknown>;
        const stepUpdate = evt.step_update as Record<string, unknown> | undefined;
        const resultObj = evt.result as Record<string, unknown> | string | undefined;

        const convId =
          (evt.conversation_id as string | undefined) ||
          (evt.conversationId as string | undefined) ||
          (evt.session_id as string | undefined) ||
          (stepUpdate?.conversation_id as string | undefined) ||
          (typeof resultObj === 'object' && resultObj
            ? (resultObj.conversation_id as string | undefined)
            : undefined);
        if (convId) {
          this.conversationIds.set(params.sessionId, convId);
        }

        // 1. Official agy.exe stream-json schema: { event: "init" | "step_update" | "result", ... }
        const agyEvent = String(evt.event ?? '');
        if (agyEvent === 'step_update' && stepUpdate) {
          const stepType = String(stepUpdate.step_type ?? '');
          const textDelta = String(stepUpdate.text_delta ?? '');
          const thoughtDelta = String(
            stepUpdate.thinking_delta ?? stepUpdate.thought_delta ?? ''
          );
          if (thoughtDelta) {
            thinkingText += thoughtDelta;
            params.callbacks.onThinkingDelta(thoughtDelta);
          }
          if (stepType === 'agent_response' && textDelta) {
            fullText += textDelta;
            params.callbacks.onTextDelta(textDelta);
          } else if (stepType === 'thinking' && textDelta) {
            thinkingText += textDelta;
            params.callbacks.onThinkingDelta(textDelta);
          }
          continue;
        }
        if (agyEvent === 'result' && typeof resultObj === 'object' && resultObj) {
          const status = String(resultObj.status ?? '');
          if (status === 'ERROR' && resultObj.error) {
            throw new Error(String(resultObj.error));
          }
          const resp = String(resultObj.response ?? '');
          if (resp && !fullText) {
            fullText += resp;
            params.callbacks.onTextDelta(resp);
          }
          continue;
        }
        if (agyEvent === 'init') {
          continue;
        }

        // 2. Legacy / mock stream-json schema: { type: "thinking" | "text" | "assistant" | "result", ... }
        const evtType = String(evt.type ?? '');
        if (evtType === 'thinking' || evtType === 'thought') {
          const delta = String(evt.delta ?? evt.text ?? '');
          if (delta) {
            thinkingText += delta;
            params.callbacks.onThinkingDelta(delta);
          }
        } else if (
          evtType === 'text' ||
          evtType === 'content_block_delta' ||
          evtType === 'assistant_delta'
        ) {
          const deltaObj = evt.delta as Record<string, unknown> | string | undefined;
          const delta =
            typeof deltaObj === 'string'
              ? deltaObj
              : String(deltaObj?.text ?? evt.text ?? '');
          if (delta) {
            fullText += delta;
            params.callbacks.onTextDelta(delta);
          }
        } else if (evtType === 'assistant' || evtType === 'result') {
          const text = String(evt.result ?? evt.text ?? '');
          if (text && !fullText) {
            fullText += text;
            params.callbacks.onTextDelta(text);
          }
        } else if (evtType === 'tool_use' || evtType === 'tool_call') {
          params.callbacks.onToolStart({
            id: String(evt.id ?? Date.now()),
            name: String(evt.name ?? 'tool'),
            args: (evt.input as Record<string, unknown>) ?? (evt.args as Record<string, unknown>) ?? {},
          });
        } else if (evtType === 'tool_result') {
          params.callbacks.onToolEnd({
            id: String(evt.tool_use_id ?? evt.id ?? ''),
            name: String(evt.name ?? 'tool'),
            resultSummary: String(evt.output ?? evt.content ?? '').slice(0, 200),
          });
        }
      } catch (parseOrStreamErr) {
        if (
          parseOrStreamErr instanceof Error &&
          !parseOrStreamErr.message.includes('JSON')
        ) {
          throw parseOrStreamErr;
        }
        // Plain-text fallback line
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
        `agy CLI exited with code ${exitCode}: ${stderrBuf.trim().slice(0, 400) || 'Unknown CLI error'}`
      );
    }

    return {
      fullText,
      thinkingText,
      externalThreadId: this.conversationIds.get(params.sessionId),
    };
  }
}
