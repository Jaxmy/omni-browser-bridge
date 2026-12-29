import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  OMNIBRIDGE_EXTENSION_ID,
  type BridgeWsMessage,
} from '@omnibridge/shared';
import {
  NativeMessageDecoder,
  encodeNativeMessage,
} from '../src/native-protocol.js';
import { buildPcm16MonoWavBuffer } from '../src/voice/local-stt-tts-engine.js';
import { BridgeDaemonServer } from '../src/server.js';
import { BridgeStorage } from '../src/storage.js';
import { composeMultimodalAgentPrompt } from '../src/agents/agent-types.js';

describe('@omnibridge/bridge-daemon — Native Protocol & Audio WAV', () => {
  it('decodes fragmented and concatenated 4-byte LE Native Messaging frames', () => {
    const f1 = encodeNativeMessage({ type: 'handshake', seq: 1 });
    const f2 = encodeNativeMessage({ type: 'ping', text: '中文UTF8测试' });
    const combined = Buffer.concat([f1, f2]);

    const decoder = new NativeMessageDecoder();
    // Feed first 3 bytes (incomplete header)
    expect(decoder.push(combined.subarray(0, 3))).toEqual([]);
    // Feed partial body
    expect(decoder.push(combined.subarray(3, 12))).toEqual([]);
    // Feed remainder of f1 + all of f2
    const out = decoder.push(combined.subarray(12));
    expect(out).toEqual([
      { type: 'handshake', seq: 1 },
      { type: 'ping', text: '中文UTF8测试' },
    ]);
  });

  it('builds a valid 44-byte RIFF PCM16 16kHz Mono WAV buffer', () => {
    const pcm = Buffer.alloc(3200, 1);
    const wav = buildPcm16MonoWavBuffer(pcm, 16000);
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt32LE(40)).toBe(3200);
    expect(wav.length).toBe(3244);
  });
});

describe('@omnibridge/bridge-daemon — Server Auth, Dual Browser MCP & CLI Adapters', () => {
  let tmpDir: string;
  let daemon: BridgeDaemonServer;
  let port: number;
  let token: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnibridge-test-'));
    daemon = new BridgeDaemonServer({
      host: '127.0.0.1',
      port: 0,
      storageDir: tmpDir,
    });
    const started = await daemon.start();
    port = started.port;
    token = started.token;
  });

  afterEach(async () => {
    delete process.env.OMNIBRIDGE_AGY_BIN;
    delete process.env.OMNIBRIDGE_CODEX_BIN;
    await daemon.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('blocks webpage Origin probing even with valid token while allowing pinned extension Origin', async () => {
    const blockedRes = await fetch(`http://127.0.0.1:${port}/api/handoff`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: 'https://malicious-site.example',
      },
    });
    expect(blockedRes.status).toBe(403);

    const allowedRes = await fetch(`http://127.0.0.1:${port}/api/handoff`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: `chrome-extension://${OMNIBRIDGE_EXTENSION_ID}`,
      },
    });
    expect(allowedRes.status).toBe(200);
  });

  it('routes MCP tool calls between Chrome and Edge instances accurately', async () => {
    const connectBrowser = (brand: 'chrome' | 'edge', tabId: number) =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`,
          {
            headers: {
              Origin: `chrome-extension://${OMNIBRIDGE_EXTENSION_ID}`,
            },
          }
        );
        ws.once('open', () => {
          ws.send(
            JSON.stringify({
              type: 'browser:register',
              payload: {
                instanceId: `${brand}-inst-1`,
                browser: brand,
                activeTarget: {
                  browser: brand,
                  instanceId: `${brand}-inst-1`,
                  windowId: 1,
                  tabId,
                  url: `https://docs.example.com/${brand}`,
                  title: `${brand.toUpperCase()} Docs`,
                  origin: 'https://docs.example.com',
                  locked: false,
                },
              },
            } satisfies BridgeWsMessage)
          );
          resolve(ws);
        });
        ws.once('error', reject);
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString('utf8')) as BridgeWsMessage;
          if (msg.type === 'rpc:tool_request') {
            ws.send(
              JSON.stringify({
                type: 'rpc:tool_response',
                payload: {
                  requestId: msg.payload.requestId,
                  ok: true,
                  result: {
                    handledBy: brand,
                    tool: msg.payload.toolName,
                    args: msg.payload.args,
                  },
                  engineLevelUsed: 'LEVEL_0_CS',
                },
              } satisfies BridgeWsMessage)
            );
          }
        });
      });

    const chromeWs = await connectBrowser('chrome', 101);
    const edgeWs = await connectBrowser('edge', 202);
    await new Promise((r) => setTimeout(r, 80));

    // Explicitly target Microsoft Edge via MCP tool call
    const res = await fetch(`http://127.0.0.1:${port}/api/mcp/tool`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        toolName: 'browser_highlight_elements',
        args: {
          browser: 'edge',
          items: [{ refId: 'E1', label: 'Core Concept' }],
        },
      }),
    });
    const json = (await res.json()) as {
      ok: boolean;
      result: { handledBy: string };
    };
    expect(json.ok).toBe(true);
    expect(json.result.handledBy).toBe('edge');

    chromeWs.close();
    edgeWs.close();
  });

  it('streams NDJSON from Mock agy CLI and JSON-RPC 2.0 from Mock codex app-server with Cross-Mode memory sync', async () => {
    // 1. Create mock agy stream-json script
    const mockAgyScript = path.join(tmpDir, 'mock-agy.js');
    fs.writeFileSync(
      mockAgyScript,
      `
      let input = '';
      process.stdin.on('data', c => input += c);
      process.stdin.on('end', () => {
        const hasHandoff = input.includes('SESSION_HISTORY_HANDOFF');
        console.log(JSON.stringify({ type: 'thinking', delta: 'Inspecting DOM E1...' }));
        console.log(JSON.stringify({ type: 'text', delta: 'AGY_OK:' + (hasHandoff ? 'WITH_HANDOFF' : 'CLEAN'), conversation_id: 'agy-conv-99' }));
      });
      `,
      'utf8'
    );
    process.env.OMNIBRIDGE_AGY_BIN = mockAgyScript;

    // 2. Create mock codex app-server JSON-RPC 2.0 script
    const mockCodexScript = path.join(tmpDir, 'mock-codex.js');
    fs.writeFileSync(
      mockCodexScript,
      `
      const readline = require('readline');
      const rl = readline.createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'mock-codex' } } }));
        } else if (msg.method === 'thread/start') {
          console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'codex-thread-42' } } }));
        } else if (msg.method === 'turn/start') {
          console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn-1' } } }));
          console.log(JSON.stringify({ jsonrpc: '2.0', method: 'item/reasoning/summaryTextDelta', params: { delta: 'Codex reasoning...' } }));
          console.log(JSON.stringify({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: 'CODEX_REPLY_E1' } }));
          console.log(JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: {} }));
        }
      });
      `,
      'utf8'
    );
    process.env.OMNIBRIDGE_CODEX_BIN = mockCodexScript;

    // Simulate a prior Mode A Live turn in session "sess-sync"
    daemon.storage.appendSessionTurn({
      turnId: 't0',
      sessionId: 'sess-sync',
      sourceMode: 'mode-a-live',
      role: 'user',
      modality: 'voice',
      content: '刚才语音问了梯度下降公式',
      timestamp: Date.now(),
    });

    const agyRes = await daemon.agyAdapter.sendTurn({
      sessionId: 'sess-sync',
      userText: '继续结合 DOM 解释 [E1]',
      crossModeHandoff: daemon.storage.buildCrossModeHandoffDelta(
        'sess-sync',
        'mode-b-cli'
      ),
      signal: new AbortController().signal,
      callbacks: {
        onThinkingDelta: () => {},
        onTextDelta: () => {},
        onToolStart: () => {},
        onToolEnd: () => {},
      },
    });
    expect(agyRes.fullText).toBe('AGY_OK:WITH_HANDOFF');
    expect(agyRes.thinkingText).toContain('Inspecting DOM E1');
    expect(daemon.agyAdapter.getDesktopHandoffCommand('sess-sync')).toBe(
      'agy --conversation agy-conv-99'
    );

    const codexRes = await daemon.codexAdapter.sendTurn({
      sessionId: 'sess-sync',
      userText: '用 Codex 检查这段代码',
      signal: new AbortController().signal,
      callbacks: {
        onThinkingDelta: () => {},
        onTextDelta: () => {},
        onToolStart: () => {},
        onToolEnd: () => {},
      },
    });
    expect(codexRes.fullText).toBe('CODEX_REPLY_E1');
    expect(codexRes.thinkingText).toContain('Codex reasoning');
    expect(daemon.codexAdapter.getDesktopHandoffCommand('sess-sync')).toBe(
      'codex resume codex-thread-42'
    );
  });

  it('persists page-to-session bindings, manual history switches, and +New Chat across restarts', () => {
    const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnibridge-persist-'));
    try {
      const s1 = new BridgeStorage(persistDir);
      const pageA = 'https://docs.example.com/vector/quickstart/';
      const pageB = 'https://docs.example.com/clickhouse/intro';

      // 1. First open on Page A -> creates sessionA and saves turns
      const rA1 = s1.resolveSessionForPage({ pageUrl: pageA, pageTitle: 'Vector' });
      expect(rA1.action).toBe('created');
      s1.appendSessionTurn({
        turnId: 't-a1',
        sessionId: rA1.sessionId,
        sourceMode: 'mode-b-cli',
        role: 'user',
        modality: 'text',
        content: '什么是 stdin 源',
        timestamp: 1000,
      });
      s1.upsertSessionMeta(rA1.sessionId, { pageUrl: pageA, pageTitle: 'Vector' });

      // 2. Open Page B -> creates isolated sessionB
      const rB1 = s1.resolveSessionForPage({ pageUrl: pageB, pageTitle: 'ClickHouse' });
      expect(rB1.action).toBe('created');
      expect(rB1.sessionId).not.toBe(rA1.sessionId);
      s1.appendSessionTurn({
        turnId: 't-b1',
        sessionId: rB1.sessionId,
        sourceMode: 'mode-b-cli',
        role: 'user',
        modality: 'text',
        content: '什么是 OLAP',
        timestamp: 2000,
      });
      s1.upsertSessionMeta(rB1.sessionId, { pageUrl: pageB, pageTitle: 'ClickHouse' });

      // 3. Simulate full restart (brand-new BridgeStorage reading same disk directory)
      const s2 = new BridgeStorage(persistDir);
      const rA2 = s2.resolveSessionForPage({
        pageUrl: 'https://docs.example.com/vector/quickstart#section-2',
      });
      expect(rA2.action).toBe('resumed');
      expect(rA2.sessionId).toBe(rA1.sessionId);
      expect(rA2.turns.length).toBe(1);

      // 4. User manually switches Page A to historical sessionB -> persists across restart!
      s2.bindPageToSession(pageA, rB1.sessionId, 'manual-switch');
      const s3 = new BridgeStorage(persistDir);
      const rA3 = s3.resolveSessionForPage({ pageUrl: pageA });
      expect(rA3.action).toBe('resumed');
      expect(rA3.sessionId).toBe(rB1.sessionId);
      expect(rA3.bindingSource).toBe('manual-switch');
      // Page B still bound to sessionB independently
      expect(s3.resolveSessionForPage({ pageUrl: pageB }).sessionId).toBe(rB1.sessionId);

      // 5. User clicks +New Chat on Page A -> persists new-chat binding across restart, old chats stay in history!
      const rNew = s3.resolveSessionForPage({ pageUrl: pageA, forceNew: true });
      expect(rNew.action).toBe('created');
      expect(rNew.sessionId).not.toBe(rB1.sessionId);

      const s4 = new BridgeStorage(persistDir);
      const rAfterNew = s4.resolveSessionForPage({ pageUrl: pageA });
      expect(rAfterNew.action).toBe('resumed');
      expect(rAfterNew.sessionId).toBe(rNew.sessionId);
      expect(rAfterNew.bindingSource).toBe('new-chat');
      expect(s4.listSessions().length).toBe(2);

      // 6. Deleting sessionB cleans up Page B's binding cleanly
      s4.deleteSession(rB1.sessionId);
      expect(s4.getPageBinding(pageB)).toBeNull();

      // 7. Server-side isolation guard: sending a turn for Page C with Page A's sessionId
      //    (without manual-switch) MUST isolate into a fresh session and NEVER pollute Page A!
      const pageC = 'https://ui.docs.kafbat.io/configuration/configuration-wizard';
      const guardRes = s4.ensureSafeSessionForTurn({
        requestedSessionId: rA1.sessionId,
        pageUrl: pageC,
        pageTitle: 'Configuration wizard',
      });
      expect(guardRes.isolated).toBe(true);
      expect(guardRes.sessionId).not.toBe(rA1.sessionId);

      // Explicit manual-switch DOES allow continuing that session on Page C
      s4.bindPageToSession(pageC, rA1.sessionId, 'manual-switch');
      const allowedRes = s4.ensureSafeSessionForTurn({
        requestedSessionId: rA1.sessionId,
        pageUrl: pageC,
      });
      expect(allowedRes.isolated).toBe(false);
      expect(allowedRes.sessionId).toBe(rA1.sessionId);
    } finally {
      fs.rmSync(persistDir, { recursive: true, force: true });
    }
  });

  it('strictly honors empty selectedText and never leaks stale bundle.selectedText', () => {
    const staleBundle = {
      bundleId: 'b-1',
      sessionId: 's-1',
      target: {
        browser: 'edge' as const,
        instanceId: 'edge-1',
        windowId: 1,
        tabId: 1,
        url: 'https://ui.docs.kafbat.io/configuration/configuration-wizard',
        title: 'Configuration wizard',
        origin: 'https://ui.docs.kafbat.io',
        locked: false,
      },
      viewport: {
        url: 'https://ui.docs.kafbat.io/configuration/configuration-wizard',
        title: 'Configuration wizard',
        tabId: 1,
        dpr: 1,
        scrollX: 0,
        scrollY: 0,
        innerWidth: 1280,
        innerHeight: 800,
        capturedAt: Date.now(),
      },
      selection: { mode: 'full-viewport' as const },
      selectedText: 'cluster',
      elements: [],
      engineLevelUsed: 'LEVEL_0_CS' as const,
      hasCrossOriginFrames: false,
      hasClosedShadowRoots: false,
      isPdfOrCanvasHeavy: false,
    };

    // Case 1: User highlighted new text -> overrides stale bundle.selectedText
    const p1 = composeMultimodalAgentPrompt({
      userText: '解释选中的文本',
      selectedText: 'stateless application',
      contextBundle: staleBundle,
      includeSystemInstruction: false,
      includeFullPageContext: false,
    });
    expect(p1.promptText).toContain('stateless application');
    expect(p1.promptText).not.toContain('cluster');

    // Case 2: User cleared selection ('') -> MUST NOT leak stale 'cluster'
    const p2 = composeMultimodalAgentPrompt({
      userText: '继续解释',
      selectedText: '',
      contextBundle: staleBundle,
      includeSystemInstruction: false,
      includeFullPageContext: false,
    });
    expect(p2.promptText).not.toContain('<USER_SELECTED_TEXT>');
    expect(p2.promptText).not.toContain('cluster');
  });
});
