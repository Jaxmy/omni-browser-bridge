import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MODEL_CATALOG,
  type ApiProviderKind,
  type ApiProviderSettings,
  type ExecutionMode,
  type LocalAgentBackend,
  type ModelOption,
} from '@omnibridge/shared';

export interface LiveModelSyncResult {
  catalogKey: string;
  models: ModelOption[];
  source: 'live-api' | 'desktop-sync' | 'cli-config' | 'catalog';
  syncedAt: number;
  note?: string;
}

const modelCache = new Map<string, LiveModelSyncResult>();
const CACHE_TTL_MS = 60_000;

function mergeUniqueModels(primary: ModelOption[], fallback: ModelOption[]): ModelOption[] {
  const seen = new Set<string>();
  const out: ModelOption[] = [];
  for (const item of [...primary, ...fallback]) {
    if (!item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

async function fetchGeminiApiModels(apiKey: string): Promise<ModelOption[] | null> {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      models?: Array<{
        name?: string;
        displayName?: string;
        description?: string;
        supportedGenerationMethods?: string[];
      }>;
    };
    const items = (json.models ?? [])
      .filter(
        (m) =>
          m.name &&
          m.name.includes('gemini') &&
          (m.supportedGenerationMethods?.includes('generateContent') ||
            m.supportedGenerationMethods?.includes('bidiGenerateContent'))
      )
      .map((m): ModelOption => {
        const id = m.name!.replace(/^models\//, '');
        const isLive = m.supportedGenerationMethods?.includes('bidiGenerateContent');
        return {
          id,
          label: m.displayName || id,
          badge: isLive ? 'Live' : 'API',
          description: m.description?.slice(0, 72),
        };
      })
      .sort((a, b) => b.id.localeCompare(a.id));

    return items.length > 0 ? items.slice(0, 30) : null;
  } catch {
    return null;
  }
}

async function fetchOpenAiLikeModels(
  baseUrl: string,
  apiKey?: string,
  customModelId?: string
): Promise<ModelOption[] | null> {
  try {
    const cleanBase = baseUrl.replace(/\/+$/, '');
    const res = await fetch(`${cleanBase}/models`, {
      headers: {
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: Array<{ id?: string; owned_by?: string }>;
    };
    const raw = (json.data ?? [])
      .filter((m) => typeof m.id === 'string' && m.id.trim().length > 0)
      .map((m) => m.id!.trim());
    if (raw.length === 0) return null;

    // Prioritize chat/multimodal models over embeddings/tts/whisper/moderation
    const filtered = raw.filter(
      (id) =>
        !/^(text-embedding|embedding|whisper|tts-|dall-e|omni-moderation|babbage|davinci)/i.test(
          id
        )
    );
    const list = (filtered.length > 0 ? filtered : raw).slice(0, 40);
    const models: ModelOption[] = list.map((id) => ({
      id,
      label: id,
      badge: /omni|audio|4o|vision|vl|gemini|claude|deepseek|qwen/i.test(id)
        ? 'API'
        : undefined,
    }));

    if (customModelId && !models.some((m) => m.id === customModelId)) {
      models.unshift({
        id: customModelId,
        label: customModelId,
        badge: 'Custom',
        description: '用户自定义模型 ID',
      });
    }
    return models;
  } catch {
    return null;
  }
}

function readLocalClaudeConfigModels(): ModelOption[] {
  const out: ModelOption[] = [];
  const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
  if (fs.existsSync(settingsPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as {
        model?: string;
        availableModels?: string[];
      };
      if (cfg.model) {
        out.push({
          id: cfg.model,
          label: cfg.model,
          badge: 'CLI 默认',
          description: '同步自 ~/.claude/settings.json',
        });
      }
      for (const m of cfg.availableModels ?? []) {
        out.push({
          id: m,
          label: m,
          badge: 'CLI',
          description: '同步自本地 Claude 配置',
        });
      }
    } catch {
      // Ignore parse error
    }
  }
  return out;
}

function readLocalCodexConfigModels(): ModelOption[] {
  const out: ModelOption[] = [];
  const tomlPath = path.join(os.homedir(), '.codex', 'config.toml');
  if (fs.existsSync(tomlPath)) {
    try {
      const raw = fs.readFileSync(tomlPath, 'utf8');
      const m = raw.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
      if (m?.[1]) {
        out.push({
          id: m[1],
          label: m[1],
          badge: '本机配置',
          description: '同步自 ~/.codex/config.toml',
        });
      }
    } catch {
      // Ignore read error
    }
  }
  return out;
}

function readLocalAntigravityModels(latestSyncedModel?: string): ModelOption[] {
  const out: ModelOption[] = [];
  if (latestSyncedModel && latestSyncedModel.trim()) {
    out.push({
      id: latestSyncedModel.trim(),
      label: latestSyncedModel.trim(),
      badge: '桌面同步',
      description: '当前连接的 Antigravity 桌面端模型',
    });
  }
  const settingsCandidates = [
    path.join(os.homedir(), '.gemini', 'antigravity', 'settings.json'),
    path.join(os.homedir(), '.gemini', 'settings.json'),
  ];
  for (const p of settingsCandidates) {
    if (!fs.existsSync(p)) continue;
    try {
      const cfg = JSON.parse(fs.readFileSync(p, 'utf8')) as {
        model?: string;
        defaultModel?: string;
        models?: Array<string | { id?: string; label?: string }>;
      };
      const def = cfg.model || cfg.defaultModel;
      if (def) {
        out.push({
          id: def,
          label: def,
          badge: '本机配置',
          description: '同步自 Antigravity 本地配置',
        });
      }
      for (const entry of cfg.models ?? []) {
        if (typeof entry === 'string') {
          out.push({ id: entry, label: entry, badge: '桌面' });
        } else if (entry?.id) {
          out.push({
            id: entry.id,
            label: entry.label || entry.id,
            badge: '桌面',
          });
        }
      }
    } catch {
      // Ignore parse error
    }
  }
  return out;
}

export async function syncAvailableModels(params: {
  mode: ExecutionMode;
  backend: LocalAgentBackend;
  apiProvider: ApiProviderKind;
  apiSettings: ApiProviderSettings;
  latestDesktopModel?: string;
  forceRefresh?: boolean;
}): Promise<LiveModelSyncResult> {
  const catalogKey =
    params.mode === 'mode-a-live' ? `api-${params.apiProvider}` : params.backend;
  const fallbackCatalog =
    MODEL_CATALOG[catalogKey] ?? MODEL_CATALOG['antigravity-app'] ?? [];

  const cacheKey = `${catalogKey}:${params.apiSettings.baseUrl ?? ''}:${params.apiSettings.customModelId ?? ''}:${params.latestDesktopModel ?? ''}`;
  const cached = modelCache.get(cacheKey);
  if (!params.forceRefresh && cached && Date.now() - cached.syncedAt < CACHE_TTL_MS) {
    return cached;
  }

  let result: LiveModelSyncResult = {
    catalogKey,
    models: fallbackCatalog,
    source: 'catalog',
    syncedAt: Date.now(),
  };

  if (params.mode === 'mode-a-live') {
    if (params.apiProvider === 'gemini' && params.apiSettings.apiKey) {
      const live = await fetchGeminiApiModels(params.apiSettings.apiKey);
      if (live) {
        result = {
          catalogKey,
          models: mergeUniqueModels(live, fallbackCatalog),
          source: 'live-api',
          syncedAt: Date.now(),
          note: `已从 Gemini API 同步 ${live.length} 个模型`,
        };
      }
    } else if (
      params.apiProvider === 'openai' ||
      params.apiProvider === 'openai-compatible'
    ) {
      const baseUrl =
        params.apiSettings.baseUrl ||
        (params.apiProvider === 'openai' ? 'https://api.openai.com/v1' : '');
      if (baseUrl && (params.apiSettings.apiKey || params.apiProvider === 'openai-compatible')) {
        const live = await fetchOpenAiLikeModels(
          baseUrl,
          params.apiSettings.apiKey,
          params.apiSettings.customModelId
        );
        if (live) {
          result = {
            catalogKey,
            models: mergeUniqueModels(live, fallbackCatalog),
            source: 'live-api',
            syncedAt: Date.now(),
            note: `已从端点同步 ${live.length} 个模型`,
          };
        }
      }
    }
  } else if (params.backend === 'antigravity-app' || params.backend === 'agy') {
    const local = readLocalAntigravityModels(params.latestDesktopModel);
    if (local.length > 0) {
      result = {
        catalogKey,
        models: mergeUniqueModels(local, fallbackCatalog),
        source: 'desktop-sync',
        syncedAt: Date.now(),
        note: '已与 Antigravity 本地配置同步',
      };
    }
  } else if (params.backend === 'claude') {
    const local = readLocalClaudeConfigModels();
    if (local.length > 0) {
      result = {
        catalogKey,
        models: mergeUniqueModels(local, fallbackCatalog),
        source: 'cli-config',
        syncedAt: Date.now(),
        note: '已与 Claude Code 本地配置同步',
      };
    }
  } else if (params.backend === 'codex' || params.backend === 'codex-app') {
    const local = readLocalCodexConfigModels();
    if (local.length > 0) {
      result = {
        catalogKey,
        models: mergeUniqueModels(local, fallbackCatalog),
        source: 'cli-config',
        syncedAt: Date.now(),
        note: '已与 Codex 本地配置同步',
      };
    }
  }

  modelCache.set(cacheKey, result);
  return result;
}
