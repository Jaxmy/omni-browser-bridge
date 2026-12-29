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
  '核心原则：直接、精炼地回答 <USER_INSTRUCTION>；若有 <USER_SELECTED_TEXT> 或 <USER_LASSO_REGION>，将其视为唯一焦点对象。',
  '效率要求：普通提问、概念解释或划词解读请直接文字作答，不要调用多余工具或读取本地文件；仅当用户明确要求高亮、跳转、改写、快照或生成思维导图时，才调用对应 browser_* 工具。',
  '</SYSTEM_ROLE>',
].join('\n');

export function isVisualQuery(text: string): boolean {
  return /图|截|画|界面|样式|颜色|布局|排版|公式|架构|流程图|看到|看下|视觉|UI|screenshot|image|chart|diagram|visual|layout|color/i.test(
    text || ''
  );
}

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
  includeVisual?: boolean;
}): { promptText: string; imagePaths: string[] } {
  const sections: string[] = [];
  const imagePaths: string[] = [];

  if (params.includeSystemInstruction !== false) {
    sections.push(OMNIBRIDGE_CONCISE_SYSTEM_ROLE);
  }

  // 1. Place USER_INSTRUCTION prominently at the top so model focus is 100% anchored!
  sections.push(`<USER_INSTRUCTION>\n${params.userText.trim()}\n</USER_INSTRUCTION>`);

  const bundle = params.contextBundle;
  // Strictly honor explicit params.selectedText (even empty string '') so stale Turn-1 bundle.selectedText NEVER leaks!
  const activeSelection = (
    params.selectedText !== undefined
      ? params.selectedText
      : bundle?.selectedText ?? ''
  ).trim();

  // 2. User's live mouse-highlighted text on webpage
  if (activeSelection) {
    sections.push(
      `<USER_SELECTED_TEXT>\n${activeSelection.slice(0, 1500)}\n</USER_SELECTED_TEXT>`
    );
  }

  const isLasso =
    bundle?.selection.mode === 'lasso' || bundle?.selection.mode === 'box';
  const wantVisual =
    isLasso ||
    params.includeVisual === true ||
    isVisualQuery(params.userText) ||
    Boolean(bundle?.userAttachments?.length);

  // 3. Only attach local screenshots/files when user drew a Lasso, attached files, or asked a visual question!
  if (bundle?.bundleDiskDir && wantVisual) {
    const preferredImages = isLasso
      ? ['region-crop.png', 'annotated-overlay.png']
      : ['overview.png'];
    for (const fname of preferredImages) {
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

  if (bundle && isLasso) {
    const b = bundle.selection.boundingBox;
    const lassoElems = bundle.elements
      .slice(0, 10)
      .map(
        (el) =>
          `[${el.refId}] <${el.tag}> "${el.textSnippet.replace(/\s+/g, ' ').slice(0, 100)}"`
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

  // 4. Compact passive page background context (only on first turn or URL change, trimmed to prevent thinking bloat!)
  if (bundle && params.includeFullPageContext !== false) {
    const maxElems = activeSelection ? 6 : 12;
    const maxExcerpt = activeSelection ? 700 : 1600;
    const manifestCompact = bundle.elements
      .slice(0, maxElems)
      .map(
        (el) =>
          `[${el.refId}] <${el.tag}> ${el.textSnippet.replace(/\s+/g, ' ').slice(0, 70)}`
      )
      .join('\n');

    const rawPageBlock = [
      `页面标题: ${bundle.target.title}`,
      `页面地址: ${bundle.target.url}`,
      manifestCompact ? `可见元素索引:\n${manifestCompact}` : '',
      bundle.pageReadableExcerpt
        ? `正文摘录:\n${bundle.pageReadableExcerpt.slice(0, maxExcerpt)}`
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
