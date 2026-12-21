import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  wrapUntrustedPageContent,
  type ContextBundle,
  type LocalAgentBackend,
} from '@omnibridge/shared';

export interface AgentStreamCallbacks {
  onThinkingDelta: (delta: string) => void;
  onTextDelta: (delta: string) => void;
  onToolStart: (call: { id: string; name: string; args: Record<string, unknown> }) => void;
  onToolEnd: (call: { id: string; name: string; resultSummary?: string }) => void;
  onModelSynced?: (modelId: string) => void;
}

export interface SendAgentTurnParams {
  sessionId: string;
  userText: string;
  selectedText?: string;
  model?: string;
  crossModeHandoff?: string;
  contextBundle?: ContextBundle;
  callbacks: AgentStreamCallbacks;
  signal: AbortSignal;
}

export interface LocalAgentAdapter {
  readonly backend: LocalAgentBackend;
  detectInstallation(): { installed: boolean; executablePath?: string };
  sendTurn(params: SendAgentTurnParams): Promise<{
    fullText: string;
    thinkingText: string;
    externalThreadId?: string;
  }>;
  getDesktopHandoffCommand(sessionId: string): string | null;
}

export const OMNIBRIDGE_CONCISE_SYSTEM_ROLE = [
  '<SYSTEM_ROLE>',
  '你是桥接在用户浏览器与桌面端之间的网页阅读与操作助手（通过 omni-browser-bridge MCP 读写当前页面）。',
  '核心原则：严格、直接响应 <USER_INSTRUCTION> 中的具体问题；若存在 <USER_SELECTED_TEXT> 或 <USER_LASSO_REGION>，将其视为用户提问的唯一焦点对象。',
  '能力提示：仅在用户明确要求时调用工具——术语高亮用 browser_highlight_elements，思维导图总结用 browser_render_mindmap（绑定 [E1] 原文引用），原地翻译/改写用 browser_modify_element。',
  '</SYSTEM_ROLE>',
].join('\n');

const executableCache = new Map<
  string,
  { checkedAt: number; result: { installed: boolean; executablePath?: string } }
>();

/**
 * Pure Node.js filesystem binary lookup — ZERO `where.exe` / `cmd.exe` subprocesses!
 */
export function detectCliExecutable(
  binaryName: string,
  envOverrideKey: string
): { installed: boolean; executablePath?: string } {
  const override = process.env[envOverrideKey];
  if (override && fs.existsSync(override)) {
    return { installed: true, executablePath: override };
  }

  const cacheKey = `${binaryName}:${envOverrideKey}`;
  const cached = executableCache.get(cacheKey);
  if (cached && Date.now() - cached.checkedAt < 30_000) {
    return cached.result;
  }

  const candidates: string[] = [];

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

    if (binaryName === 'claude') {
      candidates.push(
        path.join(
          appData,
          'npm',
          'node_modules',
          '@anthropic-ai',
          'claude-code',
          'bin',
          'claude.exe'
        ),
        path.join(os.homedir(), '.local', 'bin', 'claude.exe'),
        path.join(localAppData, 'Programs', 'claude', 'claude.exe')
      );
    }
    if (binaryName === 'codex') {
      candidates.push(
        path.join(appData, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.exe')
      );
    }
    if (binaryName === 'agy') {
      candidates.push(
        path.join(localAppData, 'Programs', 'agy', 'agy.exe'),
        path.join(os.homedir(), '.gemini', 'antigravity-cli', 'bin', 'agy.exe')
      );
    }
  }

  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  if (process.platform === 'win32' && process.env.APPDATA) {
    pathDirs.push(path.join(process.env.APPDATA, 'npm'));
  }

  const exts =
    process.platform === 'win32' ? ['.exe', '.js', '.cmd', '.bat', ''] : [''];

  for (const dir of pathDirs) {
    for (const ext of exts) {
      candidates.push(path.join(dir, `${binaryName}${ext}`));
    }
  }

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const result = { installed: true, executablePath: candidate };
        executableCache.set(cacheKey, { checkedAt: Date.now(), result });
        return result;
      }
    } catch {
      // Ignore inaccessible path entry
    }
  }

  const notFound = { installed: false };
  executableCache.set(cacheKey, { checkedAt: Date.now(), result: notFound });
  return notFound;
}

/**
 * Cleanly separates `<USER_INSTRUCTION>`, `<USER_SELECTED_TEXT>`, `<USER_LASSO_REGION>`,
 * `<SYSTEM_ROLE>` (only on initial turn), and compact `<PAGE_CONTEXT>` so the model
 * never confuses passive webpage content with the user's direct instruction!
 */
export function composeMultimodalAgentPrompt(params: {
  userText: string;
  selectedText?: string;
  crossModeHandoff?: string;
  contextBundle?: ContextBundle;
  includeSystemInstruction?: boolean;
  includeFullPageContext?: boolean;
}): { promptText: string; imagePaths: string[] } {
  const sections: string[] = [];
  const imagePaths: string[] = [];

  if (params.includeSystemInstruction !== false) {
    sections.push(OMNIBRIDGE_CONCISE_SYSTEM_ROLE);
  }

  // 1. Place USER_INSTRUCTION prominently at the top so model focus is 100% anchored!
  sections.push(`<USER_INSTRUCTION>\n${params.userText.trim()}\n</USER_INSTRUCTION>`);

  const bundle = params.contextBundle;
  const activeSelection = (params.selectedText ?? bundle?.selectedText ?? '').trim();

  // 2. User's live mouse-highlighted text on webpage
  if (activeSelection) {
    sections.push(
      `<USER_SELECTED_TEXT>\n${activeSelection.slice(0, 2000)}\n</USER_SELECTED_TEXT>`
    );
  }

  // 3. User's drawn Lasso/Box region & local image attachments
  if (bundle?.bundleDiskDir) {
    for (const fname of ['region-crop.png', 'annotated-overlay.png', 'overview.png']) {
      const p = path.join(bundle.bundleDiskDir, fname);
      if (fs.existsSync(p)) {
        imagePaths.push(p);
      }
    }
    const attachDir = path.join(bundle.bundleDiskDir, 'attachments');
    if (fs.existsSync(attachDir)) {
      for (const f of fs.readdirSync(attachDir)) {
        imagePaths.push(path.join(attachDir, f));
      }
    }
  }

  if (
    bundle &&
    (bundle.selection.mode === 'lasso' || bundle.selection.mode === 'box')
  ) {
    const b = bundle.selection.boundingBox;
    const lassoElems = bundle.elements
      .slice(0, 15)
      .map(
        (el) =>
          `[${el.refId}] <${el.tag}> "${el.textSnippet.replace(/\s+/g, ' ').slice(0, 120)}"`
      )
      .join('\n');
    sections.push(
      [
        '<USER_LASSO_REGION>',
        b ? `圈选坐标: x=${b.x}, y=${b.y}, w=${b.width}, h=${b.height}` : '',
        imagePaths[0] ? `圈选截图文件: ${imagePaths[0]}` : '',
        lassoElems ? `圈选内元素:\n${lassoElems}` : '',
        '</USER_LASSO_REGION>',
      ]
        .filter(Boolean)
        .join('\n')
    );
  }

  if (params.crossModeHandoff) {
    sections.push(params.crossModeHandoff);
  }

  // 4. Passive page background context (only when explicitly requested, e.g., first turn)
  if (bundle && params.includeFullPageContext !== false) {
    const manifestCompact = bundle.elements
      .slice(0, 24)
      .map(
        (el) =>
          `[${el.refId}] <${el.tag}> ${el.textSnippet.replace(/\s+/g, ' ').slice(0, 90)}`
      )
      .join('\n');

    const rawPageBlock = [
      `页面标题: ${bundle.target.title}`,
      `页面地址: ${bundle.target.url}`,
      imagePaths[0] ? `页面截图路径: ${imagePaths[0]}` : '',
      manifestCompact ? `可见元素索引:\n${manifestCompact}` : '',
      bundle.pageReadableExcerpt
        ? `正文摘录:\n${bundle.pageReadableExcerpt.slice(0, 3200)}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    sections.push(
      wrapUntrustedPageContent(bundle.target.url, rawPageBlock, 'PAGE_CONTEXT')
    );
  }

  return {
    promptText: sections.join('\n\n'),
    imagePaths,
  };
}
