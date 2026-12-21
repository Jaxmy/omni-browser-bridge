import { GoogleGenAI, type FunctionDeclaration } from '@google/genai';
import {
  BROWSER_TOOLS,
  type ApiProviderSettings,
  type CanonicalTurn,
  type ContextBundle,
} from '@omnibridge/shared';
import {
  OMNIBRIDGE_CONCISE_SYSTEM_ROLE,
  composeMultimodalAgentPrompt,
} from '../agents/agent-types.js';

export interface MultimodalApiTurnParams {
  sessionId?: string;
  priorTurns?: CanonicalTurn[];
  settings: ApiProviderSettings;
  model: string;
  userText: string;
  selectedText?: string;
  audioWavBase64?: string;
  contextBundle?: ContextBundle;
  crossModeHandoff?: string;
  onTextDelta: (delta: string) => void;
  onToolCall: (
    name: string,
    args: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
  signal: AbortSignal;
}

/**
 * Universal Native Multimodal API Engine supporting:
 * 1. Google Gemini Native API (`@google/genai`: image + audio/wav + text + tools)
 * 2. OpenAI Multimodal API (`gpt-4o`, `gpt-4o-audio-preview`, `gpt-4.1`: image_url + input_audio + text + tools)
 * 3. Any OpenAI-Compatible Multimodal Endpoint (Qwen-Omni, Step-Audio, OpenRouter, Ollama/vLLM, etc.)
 */
export class UniversalMultimodalApiEngine {
  private readonly lastPageUrls = new Map<string, string>();

  setSessionPageUrl(sessionId: string, pageUrl?: string): void {
    if (pageUrl) this.lastPageUrls.set(sessionId, pageUrl);
  }

  async runTurn(params: MultimodalApiTurnParams): Promise<string> {
    const { settings } = params;
    if (!settings.apiKey && settings.provider !== 'openai-compatible') {
      throw new Error(
        `当前 API 模式 (${settings.provider}) 尚未配置 API Key，请点击右上角 ⚙ 填入 API Key（仅存于本机）。`
      );
    }

    if (settings.provider === 'gemini') {
      return this.runGeminiTurn(params);
    }
    return this.runOpenAiCompatibleTurn(params);
  }

  private shouldIncludeFullContext(params: MultimodalApiTurnParams): boolean {
    const sid = params.sessionId || 'session-main';
    const priorCount = params.priorTurns?.length ?? 0;
    const currentUrl = params.contextBundle?.target.url ?? '';
    const hasLasso =
      params.contextBundle?.selection.mode === 'lasso' ||
      params.contextBundle?.selection.mode === 'box';
    const prevUrl = this.lastPageUrls.get(sid);
    const urlChanged = Boolean(currentUrl && currentUrl !== prevUrl);
    if (currentUrl) this.lastPageUrls.set(sid, currentUrl);
    return priorCount === 0 || urlChanged || hasLasso;
  }

  private async runGeminiTurn(params: MultimodalApiTurnParams): Promise<string> {
    const ai = new GoogleGenAI({ apiKey: params.settings.apiKey });
    const model =
      params.model && !params.model.includes('live')
        ? params.model
        : 'gemini-2.5-flash';

    const includeFull = this.shouldIncludeFullContext(params);
    const { promptText } = composeMultimodalAgentPrompt({
      userText: params.userText,
      selectedText: params.selectedText,
      crossModeHandoff: params.crossModeHandoff,
      contextBundle: params.contextBundle,
      includeSystemInstruction: false, // Passed once via config.systemInstruction
      includeFullPageContext: includeFull,
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userParts: any[] = [{ text: promptText }];
    if (includeFull) {
      const imgB64 =
        params.contextBundle?.regionCropBase64 ||
        params.contextBundle?.annotatedOverlayBase64 ||
        params.contextBundle?.overviewImageBase64;
      if (imgB64) {
        userParts.push({
          inlineData: {
            mimeType: 'image/png',
            data: imgB64.replace(/^data:image\/\w+;base64,/, ''),
          },
        });
      }
    }
    if (params.audioWavBase64) {
      userParts.push({
        inlineData: {
          mimeType: 'audio/wav',
          data: params.audioWavBase64,
        },
      });
    }

    const functionDeclarations: FunctionDeclaration[] = BROWSER_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.jsonSchema as unknown as FunctionDeclaration['parameters'],
    }));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const contents: any[] = [];
    for (const t of (params.priorTurns ?? []).slice(-16)) {
      if (!t.content?.trim()) continue;
      contents.push({
        role: t.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: t.content }],
      });
    }
    contents.push({ role: 'user', parts: userParts });
    let fullText = '';

    for (let round = 0; round < 5; round++) {
      if (params.signal.aborted) break;
      const stream = await ai.models.generateContentStream({
        model,
        contents,
        config: {
          systemInstruction: OMNIBRIDGE_CONCISE_SYSTEM_ROLE,
          tools: [{ functionDeclarations }],
        },
      });

      const pendingCalls: Array<{
        name: string;
        args: Record<string, unknown>;
        id?: string;
      }> = [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const modelTurnParts: any[] = [];

      for await (const chunk of stream) {
        if (params.signal.aborted) break;
        const parts = chunk.candidates?.[0]?.content?.parts ?? [];
        for (const p of parts) {
          modelTurnParts.push(p);
          if (p.text) {
            fullText += p.text;
            params.onTextDelta(p.text);
          }
          if (p.functionCall?.name) {
            pendingCalls.push({
              id: p.functionCall.id,
              name: p.functionCall.name,
              args: (p.functionCall.args ?? {}) as Record<string, unknown>,
            });
          }
        }
      }

      if (pendingCalls.length === 0) break;

      contents.push({ role: 'model', parts: modelTurnParts });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const responseParts: any[] = [];
      for (const call of pendingCalls) {
        const res = await params.onToolCall(call.name, call.args);
        responseParts.push({
          functionResponse: {
            id: call.id,
            name: call.name,
            response: res,
          },
        });
      }
      contents.push({ role: 'user', parts: responseParts });
    }

    return fullText;
  }

  private async runOpenAiCompatibleTurn(
    params: MultimodalApiTurnParams
  ): Promise<string> {
    const baseUrl = (
      params.settings.baseUrl || 'https://api.openai.com/v1'
    ).replace(/\/+$/, '');
    const model =
      params.model === 'custom' && params.settings.customModelId
        ? params.settings.customModelId
        : params.model || params.settings.customModelId || 'gpt-4o';

    const includeFull = this.shouldIncludeFullContext(params);
    const { promptText } = composeMultimodalAgentPrompt({
      userText: params.userText,
      selectedText: params.selectedText,
      crossModeHandoff: params.crossModeHandoff,
      contextBundle: params.contextBundle,
      includeSystemInstruction: false, // Passed once as single system message
      includeFullPageContext: includeFull,
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userContent: any[] = [{ type: 'text', text: promptText }];
    if (includeFull) {
      const imgB64 =
        params.contextBundle?.regionCropBase64 ||
        params.contextBundle?.annotatedOverlayBase64 ||
        params.contextBundle?.overviewImageBase64;
      if (imgB64) {
        const clean = imgB64.replace(/^data:image\/\w+;base64,/, '');
        userContent.push({
          type: 'image_url',
          image_url: { url: `data:image/png;base64,${clean}` },
        });
      }
    }
    if (params.audioWavBase64) {
      userContent.push({
        type: 'input_audio',
        input_audio: { data: params.audioWavBase64, format: 'wav' },
      });
    }

    const openAiTools = BROWSER_TOOLS.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: normalizeJsonSchemaToLowercase(t.jsonSchema),
      },
    }));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const messages: any[] = [
      { role: 'system', content: OMNIBRIDGE_CONCISE_SYSTEM_ROLE },
    ];
    for (const t of (params.priorTurns ?? []).slice(-16)) {
      if (!t.content?.trim()) continue;
      messages.push({
        role: t.role === 'assistant' ? 'assistant' : 'user',
        content: t.content,
      });
    }
    messages.push({ role: 'user', content: userContent });
    let fullText = '';

    for (let round = 0; round < 5; round++) {
      if (params.signal.aborted) break;
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(params.settings.apiKey
            ? { Authorization: `Bearer ${params.settings.apiKey}` }
            : {}),
        },
        body: JSON.stringify({
          model,
          messages,
          tools: openAiTools,
          stream: false,
        }),
        signal: params.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(
          `Multimodal API HTTP ${res.status}: ${errText.slice(0, 260)}`
        );
      }

      const json = (await res.json()) as {
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: Array<{
              id: string;
              function: { name: string; arguments: string };
            }>;
          };
        }>;
      };

      const msg = json.choices?.[0]?.message;
      if (!msg) break;

      if (msg.content) {
        fullText += msg.content;
        params.onTextDelta(msg.content);
      }

      const toolCalls = msg.tool_calls ?? [];
      if (toolCalls.length === 0) break;

      messages.push(msg);
      for (const tc of toolCalls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.function.arguments || '{}');
        } catch {
          args = {};
        }
        const toolRes = await params.onToolCall(tc.function.name, args);
        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(toolRes),
        });
      }
    }

    return fullText;
  }
}

function normalizeJsonSchemaToLowercase(
  node: unknown
): Record<string, unknown> {
  if (!node || typeof node !== 'object') return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === 'type' && typeof v === 'string') {
      out[k] = v.toLowerCase();
    } else if (Array.isArray(v)) {
      out[k] = v;
    } else if (v && typeof v === 'object') {
      out[k] = normalizeJsonSchemaToLowercase(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}
