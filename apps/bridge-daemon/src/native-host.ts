#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BridgeStorage } from './storage.js';
import { NativeMessageDecoder, encodeNativeMessage } from './native-protocol.js';
import { ensureSingletonDaemonRunning } from './mcp/stdio-proxy.js';

function sendMessage(msg: unknown): void {
  process.stdout.write(encodeNativeMessage(msg));
}

async function handleNativeHost(): Promise<void> {
  const storage = new BridgeStorage();
  const decoder = new NativeMessageDecoder();

  process.stdin.on('end', () => process.exit(0));
  process.stdin.on('close', () => process.exit(0));

  process.stdin.on('data', async (chunk: Buffer) => {
    try {
      const messages = decoder.push(chunk);
      for (const raw of messages) {
        const msg = raw as { type?: string; requestId?: string };
        if (msg.type === 'ping' || msg.type === 'handshake') {
          const daemon = await ensureSingletonDaemonRunning(storage);
          sendMessage({
            type: 'handshake:ok',
            requestId: msg.requestId,
            host: daemon.host,
            port: daemon.port,
            wsUrl: `ws://${daemon.host}:${daemon.port}/ws`,
            httpUrl: `http://${daemon.host}:${daemon.port}`,
            mcpUrl: `http://${daemon.host}:${daemon.port}/mcp`,
            token: daemon.token,
            pid: process.pid,
          });
        } else {
          sendMessage({
            type: 'ack',
            requestId: msg.requestId,
          });
        }
      }
    } catch (err) {
      sendMessage({
        type: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // Immediately send proactive handshake info on connect so Chrome/Edge Service Worker receives endpoint right away
  try {
    const daemon = await ensureSingletonDaemonRunning(storage);
    sendMessage({
      type: 'handshake:ready',
      host: daemon.host,
      port: daemon.port,
      wsUrl: `ws://${daemon.host}:${daemon.port}/ws`,
      httpUrl: `http://${daemon.host}:${daemon.port}`,
      mcpUrl: `http://${daemon.host}:${daemon.port}/mcp`,
      token: daemon.token,
    });
  } catch (err) {
    sendMessage({
      type: 'error',
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  handleNativeHost();
}
