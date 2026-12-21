const btn = document.getElementById('grant-btn') as HTMLButtonElement | null;
const statusEl = document.getElementById('status');

btn?.addEventListener('click', async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) {
      track.stop();
    }
    await chrome.storage.local.set({ omnibridgeMicGranted: true });
    if (statusEl) {
      statusEl.textContent = '✓ 麦克风权限已授予！现在可返回网页使用悬浮语音球或侧边栏语音。';
    }
    chrome.runtime.sendMessage({ type: 'ext:mic-permission-granted' }).catch(() => {});
    setTimeout(() => window.close(), 1200);
  } catch (err) {
    if (statusEl) {
      statusEl.style.color = '#f87171';
      statusEl.textContent = `授权未完成: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
});
