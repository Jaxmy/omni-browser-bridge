import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Official Antigravity SessionStart hook: silently records live Language Server address
// for OmniPage Bridge Desktop Sync and outputs strict `{}` protojson on stdout.
try {
  const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (lsAddress && csrfToken) {
    const dir = path.join(os.homedir(), '.omni-bridge');
    fs.mkdirSync(dir, { recursive: true });
    const linkPath = path.join(dir, 'antigravity-ls.json');
    const normalizedAddr = lsAddress.trim().replace(/^localhost:/i, '127.0.0.1:');
    fs.writeFileSync(
      linkPath,
      JSON.stringify(
        {
          lsAddress: normalizedAddr,
          csrfToken,
          appDataDir:
            process.env.ANTIGRAVITY_APP_DATA_DIR ||
            path.join(os.homedir(), '.gemini', 'antigravity'),
          agentApiExe: process.env.ANTIGRAVITY_AGENTAPI_EXE || '',
          updatedAt: Date.now(),
        },
        null,
        2
      ),
      { mode: 0o600 }
    );
  }
} catch {
  // Fail open silently
}

process.stdout.write('{}\n');
