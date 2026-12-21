#!/usr/bin/env node
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { DEFAULT_DAEMON_HOST, DEFAULT_DAEMON_PORT } from '@omnibridge/shared';
import { BridgeStorage } from '../storage.js';
import { buildOmniBridgeMcpServer, type McpBackendDispatcher } from './mcp-server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function isDaemonHealthy(host: string, port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://${host}:${port}/health`, {
      signal: AbortSignal.timeout(1200),
    });
    return res.ok;
  } catch {
    return false;
  }
}

let inflightDaemonBoot: Promise<{ host: string; port: number; token: string }> | null =
  null;

export async function ensureSingletonDaemonRunning(
  storage: BridgeStorage
): Promise<{ host: string; port: number; token: string }> {
  if (inflightDaemonBoot) {
    return inflightDaemonBoot;
  }

  inflightDaemonBoot = (async () => {
    const token = storage.getOrCreateAuthToken();
    const lock = storage.readDaemonLock();
    if (lock && (await isDaemonHealthy(lock.host, lock.port))) {
      return { host: lock.host, port: lock.port, token };
    }
    if (await isDaemonHealthy(DEFAULT_DAEMON_HOST, DEFAULT_DAEMON_PORT)) {
      return { host: DEFAULT_DAEMON_HOST, port: DEFAULT_DAEMON_PORT, token };
    }

    const serverScript = path.resolve(__dirname, '..', 'server.js');
    const child = spawn(process.execPath, [serverScript], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();

    // Allow up to ~12s on Windows cold boot (ESM + Windows Defender scan)
    for (let i = 0; i < 75; i++) {
      await new Promise((r) => setTimeout(r, 160));
      const freshLock = storage.readDaemonLock();
      const host = freshLock?.host ?? DEFAULT_DAEMON_HOST;
      const port = freshLock?.port ?? DEFAULT_DAEMON_PORT;
      if (await isDaemonHealthy(host, port)) {
        return { host, port, token };
      }
    }

    return { host: DEFAULT_DAEMON_HOST, port: DEFAULT_DAEMON_PORT, token };
  })().finally(() => {
    inflightDaemonBoot = null;
  });

  return inflightDaemonBoot;
}

async function main(): Promise<void> {
  const storage = new BridgeStorage();
  const endpoint = await ensureSingletonDaemonRunning(storage);
  const baseUrl = `http://${endpoint.host}:${endpoint.port}`;

  const dispatcher: McpBackendDispatcher = {
    async callTool(toolName, args) {
      const res = await fetch(`${baseUrl}/api/mcp/tool`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${endpoint.token}`,
        },
        body: JSON.stringify({ toolName, args }),
      });
      if (!res.ok) {
        return { ok: false, error: `Bridge daemon HTTP ${res.status}` };
      }
      return (await res.json()) as { ok: boolean; result?: unknown; error?: string };
    },
    async readResource(uri) {
      const res = await fetch(
        `${baseUrl}/api/mcp/resource?uri=${encodeURIComponent(uri)}`,
        {
          headers: { Authorization: `Bearer ${endpoint.token}` },
        }
      );
      return res.ok ? await res.text() : JSON.stringify({ error: `HTTP ${res.status}` });
    },
  };

  const mcpServer = buildOmniBridgeMcpServer(dispatcher);
  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  main().catch((err) => {
    process.stderr.write(`[OmniBridge Stdio MCP Error] ${String(err)}\n`);
    process.exit(1);
  });
}
