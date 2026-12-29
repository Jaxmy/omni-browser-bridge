import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ApiProviderKind,
  CanonicalTurn,
  ContextBundle,
  ExecutionMode,
  LocalAgentBackend,
  SessionSummary,
} from '@omnibridge/shared';

export interface DaemonLockInfo {
  pid: number;
  host: string;
  port: number;
  startedAt: number;
  version: string;
}

export function normalizePageUrl(rawUrl?: string): string {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl.trim());
    u.hash = '';
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.origin}${pathname}${u.search}`;
  } catch {
    return rawUrl.trim().split('#')[0];
  }
}

export interface PageSessionBinding {
  sessionId: string;
  updatedAt: number;
  source: 'auto' | 'manual-switch' | 'new-chat';
}

export class BridgeStorage {
  readonly baseDir: string;
  readonly bundlesDir: string;
  readonly snapshotsDir: string;
  readonly sessionsDir: string;
  private readonly authFile: string;
  private readonly lockFile: string;
  private readonly pageBindingsFile: string;

  constructor(customBaseDir?: string) {
    this.baseDir = customBaseDir ?? path.join(os.homedir(), '.omni-bridge');
    this.bundlesDir = path.join(this.baseDir, 'bundles');
    this.snapshotsDir = path.join(this.baseDir, 'snapshots');
    this.sessionsDir = path.join(this.baseDir, 'sessions');
    this.authFile = path.join(this.baseDir, 'auth.json');
    this.lockFile = path.join(this.baseDir, 'daemon.json');
    this.pageBindingsFile = path.join(this.sessionsDir, 'page-bindings.json');

    for (const dir of [
      this.baseDir,
      this.bundlesDir,
      this.snapshotsDir,
      this.sessionsDir,
    ]) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  getOrCreateAuthToken(): string {
    if (fs.existsSync(this.authFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.authFile, 'utf8')) as {
          token?: string;
        };
        if (parsed.token && parsed.token.length >= 32) {
          return parsed.token;
        }
      } catch {
        // Regenerate below
      }
    }
    const token = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(
      this.authFile,
      JSON.stringify({ token, createdAt: Date.now() }, null, 2),
      { mode: 0o600 }
    );
    return token;
  }

  readDaemonLock(): DaemonLockInfo | null {
    if (!fs.existsSync(this.lockFile)) return null;
    try {
      return JSON.parse(fs.readFileSync(this.lockFile, 'utf8')) as DaemonLockInfo;
    } catch {
      return null;
    }
  }

  writeDaemonLock(info: DaemonLockInfo): void {
    fs.writeFileSync(this.lockFile, JSON.stringify(info, null, 2), 'utf8');
  }

  clearDaemonLockIfOwned(pid = process.pid): void {
    const current = this.readDaemonLock();
    if (current && current.pid === pid && fs.existsSync(this.lockFile)) {
      try {
        fs.unlinkSync(this.lockFile);
      } catch {
        // Ignore cleanup race
      }
    }
  }

  /**
   * Saves multimodal ContextBundle screenshots & DOM manifest to disk so local CLI agents
   * (`agy` / `codex`) can inspect high-res PNG files directly without CLI arg overflow.
   */
  persistContextBundle(bundle: ContextBundle): ContextBundle {
    const safeSession = bundle.sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeBundle = bundle.bundleId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const dir = path.join(this.bundlesDir, safeSession, safeBundle);
    fs.mkdirSync(dir, { recursive: true });

    const writePng = (filename: string, b64?: string): string | undefined => {
      if (!b64) return undefined;
      const raw = b64.replace(/^data:image\/\w+;base64,/, '');
      const fullPath = path.join(dir, filename);
      fs.writeFileSync(fullPath, Buffer.from(raw, 'base64'));
      return fullPath;
    };

    writePng('overview.png', bundle.overviewImageBase64);
    writePng('region-crop.png', bundle.regionCropBase64);
    writePng('annotated-overlay.png', bundle.annotatedOverlayBase64);

    if (bundle.userAttachments && bundle.userAttachments.length > 0) {
      const attDir = path.join(dir, 'attachments');
      fs.mkdirSync(attDir, { recursive: true });
      for (const att of bundle.userAttachments) {
        const safeName = att.name.replace(/[^a-zA-Z0-9._-]/g, '_');
        const raw = att.dataBase64.replace(/^data:[^;]+;base64,/, '');
        fs.writeFileSync(path.join(attDir, safeName), Buffer.from(raw, 'base64'));
      }
    }

    const metadata = {
      ...bundle,
      overviewImageBase64: bundle.overviewImageBase64 ? '[SAVED:overview.png]' : undefined,
      regionCropBase64: bundle.regionCropBase64 ? '[SAVED:region-crop.png]' : undefined,
      annotatedOverlayBase64: bundle.annotatedOverlayBase64
        ? '[SAVED:annotated-overlay.png]'
        : undefined,
      bundleDiskDir: dir,
    };
    fs.writeFileSync(
      path.join(dir, 'manifest.json'),
      JSON.stringify(metadata, null, 2),
      'utf8'
    );

    return {
      ...bundle,
      bundleDiskDir: dir,
    };
  }

  saveSnapshotArchive(params: {
    label?: string;
    url: string;
    mhtml?: string;
    screenshotBase64?: string;
    domSummary?: unknown;
  }): { snapshotDir: string; files: string[] } {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const slug = (params.label || 'page-snapshot').replace(/[^a-zA-Z0-9_-]/g, '_');
    const dir = path.join(this.snapshotsDir, `${stamp}_${slug}`);
    fs.mkdirSync(dir, { recursive: true });
    const files: string[] = [];

    if (params.mhtml) {
      const p = path.join(dir, 'archive.mhtml');
      fs.writeFileSync(p, params.mhtml, 'utf8');
      files.push(p);
    }
    if (params.screenshotBase64) {
      const p = path.join(dir, 'viewport.png');
      const raw = params.screenshotBase64.replace(/^data:image\/\w+;base64,/, '');
      fs.writeFileSync(p, Buffer.from(raw, 'base64'));
      files.push(p);
    }
    const metaPath = path.join(dir, 'snapshot.json');
    fs.writeFileSync(
      metaPath,
      JSON.stringify(
        {
          url: params.url,
          capturedAt: new Date().toISOString(),
          domSummary: params.domSummary,
        },
        null,
        2
      ),
      'utf8'
    );
    files.push(metaPath);

    return { snapshotDir: dir, files };
  }

  appendSessionTurn(turn: CanonicalTurn): void {
    const turns = this.getSessionTurns(turn.sessionId);
    turns.push(turn);
    const file = this.sessionFilePath(turn.sessionId);
    fs.writeFileSync(file, JSON.stringify(turns, null, 2), 'utf8');

    const existingMeta = this.getSessionMeta(turn.sessionId);
    const derivedTitle =
      existingMeta?.title ||
      (turn.role === 'user' ? turn.content.trim().slice(0, 36) : '新对话');
    this.upsertSessionMeta(turn.sessionId, {
      title: derivedTitle,
      turnCount: turns.length,
      updatedAt: turn.timestamp || Date.now(),
    });
  }

  getSessionTurns(sessionId: string): CanonicalTurn[] {
    const file = this.sessionFilePath(sessionId);
    if (!fs.existsSync(file)) return [];
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as CanonicalTurn[];
    } catch {
      return [];
    }
  }

  getSessionMeta(sessionId: string): SessionSummary | null {
    const metaFile = this.sessionMetaFilePath(sessionId);
    if (!fs.existsSync(metaFile)) return null;
    try {
      return JSON.parse(fs.readFileSync(metaFile, 'utf8')) as SessionSummary;
    } catch {
      return null;
    }
  }

  upsertSessionMeta(
    sessionId: string,
    patch: Partial<{
      title: string;
      turnCount: number;
      mode: ExecutionMode;
      backend: LocalAgentBackend;
      apiProvider: ApiProviderKind;
      model: string;
      pageUrl: string;
      normalizedUrl: string;
      pageTitle: string;
      externalThreadId: string;
      updatedAt: number;
    }>
  ): SessionSummary {
    const existing = this.getSessionMeta(sessionId);
    const now = Date.now();
    // Preserve the session's original bound webpage URL once set so cross-tab sends
    // can NEVER hijack an older conversation onto a brand-new webpage!
    const effectivePageUrl = existing?.pageUrl || patch.pageUrl;
    const effectiveNormUrl =
      existing?.normalizedUrl ||
      patch.normalizedUrl ||
      (effectivePageUrl ? normalizePageUrl(effectivePageUrl) : undefined);
    const next: SessionSummary = {
      sessionId,
      title: existing?.title || patch.title || patch.pageTitle || '新对话',
      createdAt: existing?.createdAt ?? now,
      updatedAt: patch.updatedAt ?? now,
      turnCount:
        typeof patch.turnCount === 'number'
          ? patch.turnCount
          : existing?.turnCount ?? this.getSessionTurns(sessionId).length,
      mode: patch.mode ?? existing?.mode,
      backend: patch.backend ?? existing?.backend,
      apiProvider: patch.apiProvider ?? existing?.apiProvider,
      model: patch.model ?? existing?.model,
      pageUrl: effectivePageUrl,
      normalizedUrl: effectiveNormUrl,
      pageTitle: existing?.pageTitle || patch.pageTitle,
      externalThreadId: patch.externalThreadId ?? existing?.externalThreadId,
    };
    fs.writeFileSync(
      this.sessionMetaFilePath(sessionId),
      JSON.stringify(next, null, 2),
      'utf8'
    );
    return next;
  }

  private readPageBindings(): Record<string, PageSessionBinding> {
    if (!fs.existsSync(this.pageBindingsFile)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.pageBindingsFile, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private writePageBindings(map: Record<string, PageSessionBinding>): void {
    fs.writeFileSync(this.pageBindingsFile, JSON.stringify(map, null, 2), 'utf8');
  }

  getPageBinding(pageUrl: string): PageSessionBinding | null {
    const norm = normalizePageUrl(pageUrl);
    if (!norm) return null;
    const map = this.readPageBindings();
    return map[norm] ?? null;
  }

  bindPageToSession(
    pageUrl: string,
    sessionId: string,
    source: PageSessionBinding['source'] = 'auto'
  ): void {
    const norm = normalizePageUrl(pageUrl);
    if (!norm || !sessionId) return;
    const map = this.readPageBindings();
    map[norm] = {
      sessionId,
      updatedAt: Date.now(),
      source,
    };
    this.writePageBindings(map);
  }

  hasSessionOnDisk(sessionId: string): boolean {
    return (
      fs.existsSync(this.sessionFilePath(sessionId)) ||
      fs.existsSync(this.sessionMetaFilePath(sessionId))
    );
  }

  resolveSessionForPage(params: {
    pageUrl?: string;
    pageTitle?: string;
    forceNew?: boolean;
  }): {
    action: 'resumed' | 'created';
    sessionId: string;
    meta: SessionSummary | null;
    turns: CanonicalTurn[];
    bindingSource: PageSessionBinding['source'];
  } {
    const pageUrl = (params.pageUrl || '').trim();
    const norm = normalizePageUrl(pageUrl);

    if (!params.forceNew && norm) {
      // Priority 1: Explicit or previously recorded persistent binding for this exact webpage
      const binding = this.getPageBinding(norm);
      if (binding?.sessionId) {
        const meta = this.getSessionMeta(binding.sessionId);
        const turns = this.getSessionTurns(binding.sessionId);
        // Honor 'new-chat' binding even if 0 turns so reopening SidePanel doesn't snap back to an older chat!
        if (binding.source === 'new-chat' || meta || turns.length > 0) {
          return {
            action: 'resumed',
            sessionId: binding.sessionId,
            meta,
            turns,
            bindingSource: binding.source,
          };
        }
      }

      // Priority 2: Fallback to most recent saved session whose normalizedUrl matches this webpage
      const matched = this.findLatestSessionByUrl(pageUrl);
      if (matched) {
        this.bindPageToSession(pageUrl, matched.sessionId, 'auto');
        return {
          action: 'resumed',
          sessionId: matched.sessionId,
          meta: matched,
          turns: this.getSessionTurns(matched.sessionId),
          bindingSource: 'auto',
        };
      }
    }

    // Priority 3: New webpage (or explicit + New Chat) -> allocate fresh sessionId
    // Only write to page-bindings.json immediately for explicit `new-chat`;
    // passive browsing (`auto`) binds when the user actually sends their first turn!
    const newSid = `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const source: PageSessionBinding['source'] = params.forceNew ? 'new-chat' : 'auto';
    if (norm && params.forceNew) {
      this.bindPageToSession(pageUrl, newSid, 'new-chat');
    }
    return {
      action: 'created',
      sessionId: newSid,
      meta: null,
      turns: [],
      bindingSource: source,
    };
  }

  /**
   * Ironclad server-side guard: prevents turns from Webpage B from EVER being appended
   * into Webpage A's session (or legacy `session-main`), unless the user explicitly
   * bound Webpage B to that historical session via `manual-switch`.
   */
  ensureSafeSessionForTurn(params: {
    requestedSessionId?: string;
    pageUrl?: string;
    pageTitle?: string;
  }): { sessionId: string; isolated: boolean } {
    const reqSid = (params.requestedSessionId || '').trim();
    const pageUrl = (params.pageUrl || '').trim();
    const normUrl = normalizePageUrl(pageUrl);

    if (!reqSid) {
      const resolved = this.resolveSessionForPage({
        pageUrl,
        pageTitle: params.pageTitle,
      });
      return { sessionId: resolved.sessionId, isolated: true };
    }

    if (!normUrl) {
      return { sessionId: reqSid, isolated: false };
    }

    const existingMeta = this.getSessionMeta(reqSid);
    const pageBinding = this.getPageBinding(pageUrl);

    // If user explicitly manually switched THIS webpage to reqSid, honor it!
    if (
      pageBinding &&
      pageBinding.sessionId === reqSid &&
      pageBinding.source === 'manual-switch'
    ) {
      return { sessionId: reqSid, isolated: false };
    }

    // If reqSid is already owned by a DIFFERENT webpage (or archive), isolate strictly!
    if (
      existingMeta &&
      existingMeta.normalizedUrl &&
      existingMeta.normalizedUrl !== normUrl
    ) {
      const resolved = this.resolveSessionForPage({
        pageUrl,
        pageTitle: params.pageTitle,
      });
      return { sessionId: resolved.sessionId, isolated: true };
    }

    // Never allow legacy 'session-main' to absorb new pages unless explicitly manual-switched above
    if (reqSid === 'session-main' && existingMeta && existingMeta.turnCount > 0) {
      const resolved = this.resolveSessionForPage({
        pageUrl,
        pageTitle: params.pageTitle,
      });
      return { sessionId: resolved.sessionId, isolated: true };
    }

    return { sessionId: reqSid, isolated: false };
  }

  findLatestSessionByUrl(pageUrl: string): SessionSummary | null {
    const targetNorm = normalizePageUrl(pageUrl);
    if (!targetNorm) return null;
    const all = this.listSessions(100);
    for (const s of all) {
      const sNorm = s.normalizedUrl || (s.pageUrl ? normalizePageUrl(s.pageUrl) : '');
      if (sNorm && sNorm === targetNorm) {
        return s;
      }
    }
    return null;
  }

  listSessions(limit = 50): SessionSummary[] {
    if (!fs.existsSync(this.sessionsDir)) return [];
    const files = fs.readdirSync(this.sessionsDir);
    const summaries = new Map<string, SessionSummary>();

    for (const f of files) {
      if (f === 'page-bindings.json') continue;
      if (f.endsWith('.meta.json')) {
        try {
          const meta = JSON.parse(
            fs.readFileSync(path.join(this.sessionsDir, f), 'utf8')
          ) as SessionSummary;
          if (meta?.sessionId) {
            summaries.set(meta.sessionId, meta);
          }
        } catch {
          // Skip corrupted meta
        }
      }
    }

    // Also include legacy .json session files that predate .meta.json
    for (const f of files) {
      if (f === 'page-bindings.json') continue;
      if (f.endsWith('.json') && !f.endsWith('.meta.json')) {
        const sid = f.slice(0, -'.json'.length);
        if (!summaries.has(sid)) {
          const turns = this.getSessionTurns(sid);
          if (turns.length > 0) {
            const firstUser = turns.find((t) => t.role === 'user');
            const firstTs = turns[0]?.timestamp ?? Date.now();
            const lastTs = turns[turns.length - 1]?.timestamp ?? firstTs;
            summaries.set(sid, {
              sessionId: sid,
              title: firstUser?.content?.trim().slice(0, 36) || sid,
              createdAt: firstTs,
              updatedAt: lastTs,
              turnCount: turns.length,
            });
          }
        }
      }
    }

    return [...summaries.values()]
      .filter((s) => s.turnCount > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit);
  }

  deleteSession(sessionId: string): boolean {
    let removed = false;
    for (const p of [
      this.sessionFilePath(sessionId),
      this.sessionMetaFilePath(sessionId),
    ]) {
      if (fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
          removed = true;
        } catch {
          // Ignore unlink error
        }
      }
    }
    // Remove any page bindings pointing to the deleted session
    const bindings = this.readPageBindings();
    let changed = false;
    for (const [urlKey, b] of Object.entries(bindings)) {
      if (b.sessionId === sessionId) {
        delete bindings[urlKey];
        changed = true;
      }
    }
    if (changed) {
      this.writePageBindings(bindings);
    }
    return removed;
  }

  /**
   * Builds a compact cross-mode memory handoff block when the user switches
   * between Mode A (Realtime Live API) and Mode B (Local CLI Agent agy / codex).
   */
  buildCrossModeHandoffDelta(
    sessionId: string,
    targetMode: 'mode-a-live' | 'mode-b-cli',
    maxTurns = 8
  ): string {
    const turns = this.getSessionTurns(sessionId);
    const crossTurns = turns.filter((t) => t.sourceMode !== targetMode).slice(-maxTurns);
    if (crossTurns.length === 0) return '';

    const lines = crossTurns.map(
      (t) =>
        `[${t.sourceMode} | ${t.role.toUpperCase()}]: ${t.content.slice(0, 600)}`
    );
    return [
      '<SESSION_HISTORY_HANDOFF>',
      'Prior conversation turns from the alternate interaction mode in this same browser session:',
      ...lines,
      '</SESSION_HISTORY_HANDOFF>',
    ].join('\n');
  }

  private sessionFilePath(sessionId: string): string {
    const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.sessionsDir, `${safe}.json`);
  }

  private sessionMetaFilePath(sessionId: string): string {
    const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.sessionsDir, `${safe}.meta.json`);
  }
}
