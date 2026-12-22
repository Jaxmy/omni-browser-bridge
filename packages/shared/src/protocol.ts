export type BrowserBrand = 'chrome' | 'edge' | 'chromium';

export type EngineLevel =
  | 'LEVEL_0_CS'
  | 'LEVEL_1_CDP'
  | 'LEVEL_2_EXTERNAL_DEVTOOLS';

export type ExecutionMode = 'mode-b-cli' | 'mode-a-live';

/**
 * Distinct local client targets: Desktop Apps vs CLIs are explicitly separated.
 */
export type LocalAgentBackend =
  | 'antigravity-app'
  | 'agy'
  | 'claude'
  | 'codex-app'
  | 'codex';

export type ApiProviderKind = 'gemini' | 'openai' | 'openai-compatible';

export interface ApiProviderSettings {
  provider: ApiProviderKind;
  apiKey?: string;
  baseUrl?: string;
  customModelId?: string;
}

export type GateCategory =
  | 'READ_ONLY'
  | 'REVERSIBLE_EDIT'
  | 'CONFIRM_INTERACTION';

export interface ModelOption {
  id: string;
  label: string;
  badge?: string;
  description?: string;
}

export interface SessionSummary {
  sessionId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  turnCount: number;
  mode?: ExecutionMode;
  backend?: LocalAgentBackend;
  apiProvider?: ApiProviderKind;
  model?: string;
  pageUrl?: string;
  normalizedUrl?: string;
  pageTitle?: string;
  externalThreadId?: string;
}

export const MODEL_CATALOG: Record<string, ModelOption[]> = {
  'antigravity-app': [
    {
      id: 'gemini-4-carbon-medium',
      label: 'Gemini 4 Carbon (Medium)',
      badge: 'Frontier',
      description: 'Antigravity 桌面端均衡前沿模型',
    },
    {
      id: 'gemini-4-neon-high',
      label: 'Gemini 4 Neon (High)',
      badge: 'Reasoning',
      description: '深度推理旗舰模型',
    },
    {
      id: 'gemini-4-neon-xhigh',
      label: 'Gemini 4 Neon (XHigh)',
      badge: 'Max',
      description: '最高思考预算深度推理',
    },
    {
      id: 'flash',
      label: 'Gemini 4 Hydrogen',
      badge: 'Fast',
      description: '极速响应多模态模型',
    },
    {
      id: 'pro',
      label: 'Gemini Pro',
      description: '通用高能力模型',
    },
  ],
  agy: [
    { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)', badge: 'CLI' },
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', badge: 'CLI' },
    { id: 'flash', label: 'Gemini 4 Hydrogen', badge: 'Fast' },
    { id: 'pro', label: 'Gemini Pro' },
  ],
  claude: [
    {
      id: 'sonnet',
      label: 'Claude Sonnet 4.5',
      badge: 'Default',
      description: '均衡速度与深度代码/文档理解',
    },
    {
      id: 'opus',
      label: 'Claude Opus 4.5',
      badge: 'Reasoning',
      description: '复杂逻辑与深度学术研究',
    },
    {
      id: 'haiku',
      label: 'Claude Haiku 4.5',
      badge: 'Fast',
      description: '轻量极速问答',
    },
  ],
  'codex-app': [
    { id: 'gpt-5-codex', label: 'GPT-5 Codex (Desktop)', badge: 'Desktop' },
    { id: 'o3', label: 'o3', badge: 'Reasoning' },
    { id: 'o4-mini', label: 'o4-mini', badge: 'Fast' },
  ],
  codex: [
    { id: 'gpt-5-codex', label: 'GPT-5 Codex (CLI)', badge: 'CLI' },
    { id: 'o3', label: 'o3', badge: 'Reasoning' },
    { id: 'o4-mini', label: 'o4-mini', badge: 'Fast' },
  ],
  'api-gemini': [
    {
      id: 'gemini-2.5-flash',
      label: 'Gemini 2.5 Flash',
      badge: 'Vision+Audio',
      description: '低延迟原生图音文多模态与工具调用',
    },
    {
      id: 'gemini-2.5-pro',
      label: 'Gemini 2.5 Pro',
      badge: 'Pro',
      description: '高精度图文音频深度推理',
    },
    {
      id: 'gemini-3.8-live',
      label: 'Gemini 3.8 Live',
      badge: 'Live Voice',
      description: '全双工实时语音与视觉流',
    },
    {
      id: 'gemini-3.8-live-extended-thinking',
      label: 'Gemini 3.8 Live Thinking',
      badge: 'Live+',
      description: '带后台深度思考的实时语音',
    },
  ],
  'api-openai': [
    {
      id: 'gpt-4o',
      label: 'GPT-4o',
      badge: 'Vision',
      description: 'OpenAI 原生多模态旗舰模型',
    },
    {
      id: 'gpt-4o-audio-preview',
      label: 'GPT-4o Audio',
      badge: 'Audio+Vision',
      description: '支持原生音频输入输出的 GPT-4o',
    },
    {
      id: 'gpt-4.1',
      label: 'GPT-4.1',
      badge: 'Reasoning',
      description: '长上下文与高精度工具调用',
    },
  ],
  'api-openai-compatible': [
    {
      id: 'qwen-omni-turbo',
      label: 'Qwen-Omni Turbo',
      badge: 'Omni',
      description: '兼容任意支持图/音/文模态的 OpenAI 协议端点',
    },
    {
      id: 'custom',
      label: '自定义模型 ID (设置中填写)',
      badge: 'Custom',
    },
  ],
};

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface TabTargetRef {
  browser: BrowserBrand;
  instanceId: string;
  windowId: number;
  tabId: number;
  url: string;
  title: string;
  origin: string;
  locked: boolean;
  isRestrictedPage?: boolean;
  isPdfOrCanvasHeavy?: boolean;
}

export interface ViewportContext {
  url: string;
  title: string;
  tabId: number;
  dpr: number;
  scrollX: number;
  scrollY: number;
  innerWidth: number;
  innerHeight: number;
  capturedAt: number;
}

export interface CursorAndLasso {
  cursor?: Point2D & { timestamp: number };
  lassoPoints?: Point2D[];
  boundingBox?: BoundingBox;
  mode: 'cursor-only' | 'lasso' | 'box' | 'full-viewport';
}

export interface SemanticFingerprint {
  tag: string;
  role?: string;
  accessibleName?: string;
  textPrefixHash: string;
  normBBox: [number, number, number, number];
}

export interface ResilientElementLocator {
  refId: string;
  backendNodeId?: number;
  frameId?: string;
  shadowPath: string[];
  semanticFingerprint: SemanticFingerprint;
}

export interface ElementManifestItem extends ResilientElementLocator {
  selector: string;
  tag: string;
  role?: string;
  name?: string;
  textSnippet: string;
  attributes: Record<string, string>;
  bbox: BoundingBox;
  overlapRatio: number;
  isInteractive: boolean;
  isSensitiveInput?: boolean;
  computedStyleSummary?: {
    color: string;
    backgroundColor: string;
    fontSize: string;
    display: string;
    zIndex: string;
  };
}

export interface UserAttachment {
  name: string;
  mimeType: string;
  dataBase64: string;
}

export interface ContextBundle {
  bundleId: string;
  sessionId: string;
  target: TabTargetRef;
  viewport: ViewportContext;
  selection: CursorAndLasso;
  selectedText?: string;
  pageReadableExcerpt?: string;
  axTreeSummary?: string;
  overviewImageBase64?: string;
  regionCropBase64?: string;
  annotatedOverlayBase64?: string;
  userAttachments?: UserAttachment[];
  elements: ElementManifestItem[];
  hasCrossOriginFrames?: boolean;
  hasClosedShadowRoots?: boolean;
  engineLevelUsed: EngineLevel;
  bundleDiskDir?: string;
  createdAt: number;
}

export interface MindMapNode {
  id: string;
  label: string;
  summary?: string;
  sourceRefs?: Array<{
    refId: string;
    selector?: string;
    textQuote?: string;
  }>;
  children?: MindMapNode[];
}

export interface MutationUndoEntry {
  mutationId: string;
  tabId: number;
  urlOrigin: string;
  refId: string;
  selector: string;
  shadowPath: string[];
  actionSummary: string;
  beforeOuterHTML: string;
  beforeTextContent?: string;
  beforeAttributes: Record<string, string>;
  beforeInlineStyle: string;
  timestamp: number;
}

export interface ApprovalRequest {
  approvalId: string;
  sessionId: string;
  toolName: string;
  args: Record<string, unknown>;
  targetUrl: string;
  reason: string;
  riskLevel: 'medium' | 'high' | 'blocked';
  createdAt: number;
}

export interface CanonicalTurn {
  turnId: string;
  sessionId: string;
  sourceMode: ExecutionMode;
  agentBackend?: LocalAgentBackend;
  model?: string;
  role: 'user' | 'assistant' | 'system';
  modality: 'text' | 'voice';
  content: string;
  thinkingTrace?: string;
  contextBundleId?: string;
  toolCalls?: Array<{
    id: string;
    name: string;
    args: Record<string, unknown>;
    status: 'running' | 'completed' | 'denied' | 'failed';
    resultSummary?: string;
  }>;
  timestamp: number;
}

export interface AdaptiveThemeTokens {
  polarity: 'dark' | 'light';
  pageHex: string;
  oklch: { l: number; c: number; h: number };
  bgPanel: string;
  bgSurface: string;
  bgCode: string;
  bgElevated: string;
  borderSubtle: string;
  borderStrong: string;
  fgPrimary: string;
  fgSecondary: string;
  fgMuted: string;
  accentCli: string;
  accentSoft: string;
  statusOk: string;
  statusWarn: string;
  statusDanger: string;
  contrastRatioPrimary: number;
  contrastRatioMuted: number;
}

export interface DesktopSyncStatus {
  backend: LocalAgentBackend;
  desktopConversationId?: string;
  desktopTitle?: string;
  syncedUrl?: string;
  activeModel?: string;
  connected: boolean;
  note?: string;
}

export type BridgeWsMessage =
  | {
      type: 'browser:register';
      payload: {
        instanceId: string;
        browser: BrowserBrand;
        activeTarget?: TabTargetRef;
      };
    }
  | {
      type: 'browser:tab_updated';
      payload: {
        target: TabTargetRef;
        theme?: AdaptiveThemeTokens;
        engineLevel: EngineLevel;
        undoCount: number;
      };
    }
  | {
      type: 'browser:context_bundle';
      payload: ContextBundle;
    }
  | {
      type: 'session:open_page';
      payload: {
        sessionId: string;
        mode: ExecutionMode;
        backend: LocalAgentBackend;
        apiProvider?: ApiProviderKind;
        model?: string;
        contextBundle: ContextBundle;
        forceNewConversation?: boolean;
      };
    }
  | {
      type: 'session:set_model';
      payload: {
        sessionId: string;
        mode: ExecutionMode;
        backend: LocalAgentBackend;
        apiProvider?: ApiProviderKind;
        model: string;
      };
    }
  | {
      type: 'desktop:sync_state';
      payload: DesktopSyncStatus;
    }
  | {
      type: 'chat:send_turn';
      payload: {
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
        target?: TabTargetRef;
      };
    }
  | {
      type: 'chat:abort_turn';
      payload: { sessionId: string };
    }
  | {
      type: 'chat:stream_event';
      payload: {
        sessionId: string;
        turnId: string;
        kind:
          | 'user_echo'
          | 'thinking_delta'
          | 'text_delta'
          | 'text_replace'
          | 'tool_start'
          | 'tool_end'
          | 'mindmap'
          | 'approval_required'
          | 'voice_transcript'
          | 'voice_audio_chunk'
          | 'voice_interrupted'
          | 'model_synced'
          | 'error'
          | 'done';
        delta?: string;
        syncedModel?: string;
        toolCall?: {
          id: string;
          name: string;
          args: Record<string, unknown>;
          resultSummary?: string;
          mutationId?: string;
        };
        mindMap?: MindMapNode;
        approval?: ApprovalRequest;
        audioBase64?: string;
        voiceRole?: 'user' | 'assistant';
        error?: string;
      };
    }
  | {
      type: 'approval:decision';
      payload: {
        approvalId: string;
        approved: boolean;
        trustDomainForSession?: boolean;
      };
    }
  | {
      type: 'voice:pcm_chunk';
      payload: {
        sessionId: string;
        mode: ExecutionMode;
        backend: LocalAgentBackend;
        apiProvider?: ApiProviderKind;
        model?: string;
        pcm16Base64: string;
        rms: number;
      };
    }
  | {
      type: 'voice:stream_end';
      payload: {
        sessionId: string;
        mode: ExecutionMode;
        backend: LocalAgentBackend;
        apiProvider?: ApiProviderKind;
        model?: string;
        selectedText?: string;
        contextBundle?: ContextBundle;
      };
    }
  | {
      type: 'rpc:tool_request';
      payload: {
        requestId: string;
        toolName: string;
        args: Record<string, unknown>;
        target?: Partial<TabTargetRef>;
      };
    }
  | {
      type: 'rpc:tool_response';
      payload: {
        requestId: string;
        ok: boolean;
        result?: unknown;
        error?: string;
        engineLevelUsed?: EngineLevel;
      };
    }
  | {
      type: 'daemon:status';
      payload: {
        connectedBrowsers: Array<{ instanceId: string; browser: BrowserBrand }>;
        availableAgents: {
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
        };
        desktopSync?: DesktopSyncStatus;
        mcpEndpoint: string;
      };
    };
