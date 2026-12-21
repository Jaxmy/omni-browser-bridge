import {
  aggregateDominantColor,
  cssBoxToPhysicalPixels,
  synthesizeAdaptiveTheme,
  type BoundingBox,
  type ColorSample,
  type ElementManifestItem,
  type Point2D,
} from '@omnibridge/shared';

// -------------------- 1. Canvas Visual & Color Processor --------------------

async function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(e);
    img.src = dataUrl;
  });
}

async function sampleScreenshotTheme(dataUrl: string) {
  const img = await loadImage(dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, 32, 32);
  const { data } = ctx.getImageData(0, 0, 32, 32);

  const samples: ColorSample[] = [];
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const idx = (y * 32 + x) * 4;
      // Weight outer edge/background pixels slightly higher than center media
      const isEdge = x < 6 || x > 25 || y < 6 || y > 25;
      samples.push({
        color: {
          r: data[idx],
          g: data[idx + 1],
          b: data[idx + 2],
          a: data[idx + 3] / 255,
        },
        weight: isEdge ? 1.6 : 1.0,
      });
    }
  }
  const dominant = aggregateDominantColor(samples);
  return synthesizeAdaptiveTheme(dominant);
}

async function composeAlignedVisualBundle(params: {
  screenshotDataUrl: string;
  dpr: number;
  lassoPoints?: Point2D[];
  boundingBox?: BoundingBox;
  cursor?: Point2D;
  elements: ElementManifestItem[];
  annotateElements?: boolean;
}) {
  const img = await loadImage(params.screenshotDataUrl);
  const dpr = params.dpr > 0 ? params.dpr : 1;

  // 1. Clean overview (capped to 1440px width to save bandwidth)
  const overviewScale = Math.min(1, 1440 / Math.max(1, img.width));
  const ovCanvas = document.createElement('canvas');
  ovCanvas.width = Math.max(1, Math.round(img.width * overviewScale));
  ovCanvas.height = Math.max(1, Math.round(img.height * overviewScale));
  ovCanvas
    .getContext('2d')!
    .drawImage(img, 0, 0, ovCanvas.width, ovCanvas.height);
  const overviewImageBase64 = ovCanvas
    .toDataURL('image/png')
    .replace(/^data:image\/png;base64,/, '');

  // 2. High-DPI Region Crop around lasso / selection bounding box
  let regionCropBase64: string | undefined;
  if (params.boundingBox && params.boundingBox.width > 4 && params.boundingBox.height > 4) {
    const paddedCss: BoundingBox = {
      x: Math.max(0, params.boundingBox.x - 28),
      y: Math.max(0, params.boundingBox.y - 28),
      width: params.boundingBox.width + 56,
      height: params.boundingBox.height + 56,
    };
    const phys = cssBoxToPhysicalPixels(paddedCss, dpr, img.width, img.height);
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = phys.width;
    cropCanvas.height = phys.height;
    cropCanvas
      .getContext('2d')!
      .drawImage(
        img,
        phys.x,
        phys.y,
        phys.width,
        phys.height,
        0,
        0,
        phys.width,
        phys.height
      );
    regionCropBase64 = cropCanvas
      .toDataURL('image/png')
      .replace(/^data:image\/png;base64,/, '');
  }

  // 3. Annotated Set-of-Mark + User Lasso / Cursor Overlay Image
  const annCanvas = document.createElement('canvas');
  annCanvas.width = ovCanvas.width;
  annCanvas.height = ovCanvas.height;
  const ctx = annCanvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, annCanvas.width, annCanvas.height);

  const cssToCanvas = dpr * overviewScale;

  // Draw [E1..En] Set-of-Mark boxes
  if (params.annotateElements !== false) {
    ctx.font = 'bold 12px Consolas, monospace';
    for (const el of params.elements.slice(0, 28)) {
      const x = el.bbox.x * cssToCanvas;
      const y = el.bbox.y * cssToCanvas;
      const w = el.bbox.width * cssToCanvas;
      const h = el.bbox.height * cssToCanvas;
      if (w < 4 || h < 4) continue;

      ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x, y, w, h);

      const label = el.refId;
      const tw = ctx.measureText(label).width + 8;
      const ly = Math.max(0, y - 16);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
      ctx.fillRect(x, ly, tw, 16);
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(label, x + 4, ly + 12);
    }
  }

  // Draw user's freehand lasso curve in vivid coral-red so Vision model sees exact user gesture
  if (params.lassoPoints && params.lassoPoints.length > 1) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(
      params.lassoPoints[0].x * cssToCanvas,
      params.lassoPoints[0].y * cssToCanvas
    );
    for (let i = 1; i < params.lassoPoints.length; i++) {
      ctx.lineTo(
        params.lassoPoints[i].x * cssToCanvas,
        params.lassoPoints[i].y * cssToCanvas
      );
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(244, 63, 94, 0.12)';
    ctx.fill();
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
  } else if (params.boundingBox) {
    ctx.save();
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 3;
    ctx.strokeRect(
      params.boundingBox.x * cssToCanvas,
      params.boundingBox.y * cssToCanvas,
      params.boundingBox.width * cssToCanvas,
      params.boundingBox.height * cssToCanvas
    );
    ctx.restore();
  }

  // Draw user cursor crosshair if present
  if (params.cursor) {
    const cx = params.cursor.x * cssToCanvas;
    const cy = params.cursor.y * cssToCanvas;
    ctx.save();
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 15, cy);
    ctx.lineTo(cx + 15, cy);
    ctx.moveTo(cx, cy - 15);
    ctx.lineTo(cx, cy + 15);
    ctx.stroke();
    ctx.restore();
  }

  const annotatedOverlayBase64 = annCanvas
    .toDataURL('image/png')
    .replace(/^data:image\/png;base64,/, '');

  return {
    overviewImageBase64,
    regionCropBase64,
    annotatedOverlayBase64,
  };
}

// -------------------- 2. 16kHz Capture / 24kHz Playback Audio Engine --------------------

let micStream: MediaStream | null = null;
let captureCtx: AudioContext | null = null;
let processorNode: ScriptProcessorNode | null = null;
let playbackCtx: AudioContext | null = null;
let nextPlayTime = 0;
const scheduledSources = new Set<AudioBufferSourceNode>();

let vadSpeechDetected = false;
let vadLastVoiceTs = 0;

function int16ToBase64(int16: Int16Array): string {
  const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToInt16(b64: string): Int16Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
}

function downsampleTo16k(
  input: Float32Array,
  inputSampleRate: number
): Int16Array {
  if (inputSampleRate === 16000) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputSampleRate / 16000;
  const newLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(newLen);
  for (let i = 0; i < newLen; i++) {
    const idx = Math.min(input.length - 1, Math.floor(i * ratio));
    const s = Math.max(-1, Math.min(1, input[idx]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

async function startMicCapture(sessionId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await stopMicCapture();
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    captureCtx = new AudioContext({ sampleRate: 16000 });
    if (captureCtx.state === 'suspended') {
      await captureCtx.resume();
    }
    const actualRate = captureCtx.sampleRate || 16000;
    const source = captureCtx.createMediaStreamSource(micStream);
    processorNode = captureCtx.createScriptProcessor(2048, 1, 1);

    let speechFrames = 0;
    vadSpeechDetected = false;
    vadLastVoiceTs = Date.now();

    processorNode.onaudioprocess = (event) => {
      const floatSamples = event.inputBuffer.getChannelData(0);
      let sumSq = 0;
      for (let i = 0; i < floatSamples.length; i++) {
        const s = Math.max(-1, Math.min(1, floatSamples[i]));
        sumSq += s * s;
      }

      const pcm16 = downsampleTo16k(floatSamples, actualRate);
      const rms = Math.sqrt(sumSq / floatSamples.length);
      if (rms > 0.045) {
        speechFrames++;
        vadLastVoiceTs = Date.now();
        if (speechFrames >= 3) {
          vadSpeechDetected = true;
        }
        if (scheduledSources.size > 0) {
          flushAudioPlayback();
        }
      }

      chrome.runtime
        .sendMessage({
          type: 'offscreen:audio-chunk',
          payload: {
            sessionId,
            pcm16Base64: int16ToBase64(pcm16),
            rms: Number(rms.toFixed(4)),
          },
        })
        .catch(() => {});

      // Hybrid VAD: auto-signal turn end after 1.35s of post-speech silence
      if (vadSpeechDetected && Date.now() - vadLastVoiceTs > 1350) {
        vadSpeechDetected = false;
        speechFrames = 0;
        chrome.runtime
          .sendMessage({
            type: 'offscreen:vad-turn-end',
            payload: { sessionId },
          })
          .catch(() => {});
      }
    };

    source.connect(processorNode);
    processorNode.connect(captureCtx.destination);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function stopMicCapture(): Promise<void> {
  if (processorNode) {
    processorNode.disconnect();
    processorNode.onaudioprocess = null;
    processorNode = null;
  }
  if (micStream) {
    for (const t of micStream.getTracks()) t.stop();
    micStream = null;
  }
  if (captureCtx) {
    await captureCtx.close().catch(() => {});
    captureCtx = null;
  }
}

function playPcm24Chunk(pcm24Base64: string): void {
  if (!playbackCtx) {
    playbackCtx = new AudioContext({ sampleRate: 24000 });
  }
  if (playbackCtx.state === 'suspended') {
    playbackCtx.resume().catch(() => {});
  }
  const pcm16 = base64ToInt16(pcm24Base64);
  if (pcm16.length === 0) return;

  const audioBuffer = playbackCtx.createBuffer(1, pcm16.length, 24000);
  const channel = audioBuffer.getChannelData(0);
  for (let i = 0; i < pcm16.length; i++) {
    channel[i] = pcm16[i] / 32768;
  }

  const src = playbackCtx.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(playbackCtx.destination);

  const now = playbackCtx.currentTime;
  const startAt = Math.max(now + 0.01, nextPlayTime);
  src.start(startAt);
  nextPlayTime = startAt + audioBuffer.duration;

  scheduledSources.add(src);
  src.onended = () => {
    scheduledSources.delete(src);
  };
}

function flushAudioPlayback(): void {
  for (const src of scheduledSources) {
    try {
      src.stop();
    } catch {
      // Ignore already stopped
    }
  }
  scheduledSources.clear();
  if (playbackCtx) {
    nextPlayTime = playbackCtx.currentTime;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;

  if (message.type === 'offscreen:sample-color') {
    sampleScreenshotTheme(message.payload.dataUrl)
      .then((theme) => sendResponse({ ok: true, theme }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'offscreen:compose-bundle-images') {
    composeAlignedVisualBundle(message.payload)
      .then((images) => sendResponse({ ok: true, images }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'offscreen:mic-start') {
    startMicCapture(message.payload.sessionId)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'offscreen:mic-stop') {
    stopMicCapture()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'offscreen:play-pcm24') {
    playPcm24Chunk(message.payload.audioBase64);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'offscreen:flush-playback') {
    flushAudioPlayback();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
