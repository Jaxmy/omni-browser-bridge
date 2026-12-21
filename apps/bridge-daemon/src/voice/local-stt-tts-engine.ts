import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Wraps raw 16-bit Little-Endian Mono PCM samples into a valid 44-byte RIFF WAV buffer.
 */
export function buildPcm16MonoWavBuffer(pcmBuffer: Buffer, sampleRate = 16000): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * 2;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  header.writeUInt16LE(1, 22); // NumChannels = 1 (Mono)
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(2, 32); // BlockAlign
  header.writeUInt16LE(16, 34); // BitsPerSample
  header.write('data', 36);
  header.writeUInt32LE(pcmBuffer.length, 40);
  return Buffer.concat([header, pcmBuffer]);
}

/**
 * Mode B Cross-Browser Offline Speech Engine (Edge + Chrome safe).
 * Avoids Edge's broken `webkitSpeechRecognition` cloud dependency by running
 * zero-download Windows System.Speech offline STT/TTS (or optional local ONNX Whisper CLI).
 */
export class LocalSttTtsEngine {
  private readonly sessionAudioBuffers = new Map<string, Buffer[]>();
  private activeTtsProcess: ChildProcess | null = null;

  appendPcmChunk(sessionId: string, pcm16Base64: string): void {
    const list = this.sessionAudioBuffers.get(sessionId) ?? [];
    list.push(Buffer.from(pcm16Base64, 'base64'));
    this.sessionAudioBuffers.set(sessionId, list);
  }

  clearBuffer(sessionId: string): void {
    this.sessionAudioBuffers.delete(sessionId);
  }

  interruptTts(): void {
    if (this.activeTtsProcess && !this.activeTtsProcess.killed) {
      this.activeTtsProcess.kill();
    }
    this.activeTtsProcess = null;
  }

  async finalizeAndTranscribe(sessionId: string): Promise<string> {
    const chunks = this.sessionAudioBuffers.get(sessionId) ?? [];
    this.sessionAudioBuffers.delete(sessionId);

    const pcm = Buffer.concat(chunks);
    // Require at least ~0.2s of 16kHz 16-bit audio (6400 bytes)
    if (pcm.length < 6400) {
      return '';
    }

    const tmpWav = path.join(
      os.tmpdir(),
      `omnibridge-stt-${crypto.randomUUID()}.wav`
    );
    fs.writeFileSync(tmpWav, buildPcm16MonoWavBuffer(pcm, 16000));

    try {
      // Optional pluggable ONNX / Whisper CLI command hook (e.g. `whisper-cli -f {wav}`)
      const customCmd = process.env.OMNIBRIDGE_LOCAL_STT_CMD;
      if (customCmd) {
        return await this.runCustomSttCommand(customCmd, tmpWav);
      }

      if (process.platform === 'win32') {
        return await this.runWindowsNativeStt(tmpWav);
      }

      return '';
    } finally {
      try {
        if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
      } catch {
        // Ignore temp cleanup
      }
    }
  }

  private runCustomSttCommand(template: string, wavPath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const cmdLine = template.includes('{wav}')
        ? template.replace('{wav}', `"${wavPath}"`)
        : `${template} "${wavPath}"`;
      const child = spawn(cmdLine, { shell: true, windowsHide: true });
      let out = '';
      child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
      child.once('error', reject);
      child.once('close', () => resolve(out.trim()));
    });
  }

  private runWindowsNativeStt(wavPath: string): Promise<string> {
    const psScript = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Speech',
      '$installed = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()',
      'if ($installed.Count -eq 0) { exit 0 }',
      '$chosen = $installed | Where-Object { $_.Culture.Name -like "zh*" } | Select-Object -First 1',
      'if (-not $chosen) { $chosen = $installed[0] }',
      '$engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine($chosen.Id)',
      '$engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))',
      `$engine.SetInputToWaveFile('${wavPath.replace(/'/g, "''")}')`,
      '$sb = New-Object System.Text.StringBuilder',
      'while ($true) { $res = $engine.Recognize(); if (-not $res) { break }; [void]$sb.Append($res.Text + " ") }',
      '$engine.Dispose()',
      'Write-Output $sb.ToString().Trim()',
    ].join('; ');

    return new Promise((resolve) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
        { windowsHide: true }
      );
      let stdout = '';
      child.stdout.on('data', (d: Buffer) => {
        stdout += d.toString('utf8');
      });
      child.once('error', () => resolve(''));
      child.once('close', () => resolve(stdout.trim()));
    });
  }

  /**
   * Synthesizes text to 24kHz 16-bit Mono PCM chunks via Windows System.Speech
   * so the browser Offscreen AudioEngine plays Mode A and Mode B through the exact same pipeline.
   */
  async synthesizeToPcm24Chunks(
    text: string,
    onChunk: (pcm24Base64: string) => void
  ): Promise<void> {
    const cleaned = text
      .replace(/```[\s\S]*?```/g, ' 代码块已省略。 ')
      .replace(/\[E\d+\]/g, '')
      .replace(/[*#_`~>]/g, '')
      .trim()
      .slice(0, 600);

    if (!cleaned || process.platform !== 'win32') return;

    this.interruptTts();

    const tmpOutWav = path.join(
      os.tmpdir(),
      `omnibridge-tts-${crypto.randomUUID()}.wav`
    );

    const psScript = [
      'Add-Type -AssemblyName System.Speech',
      '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      '$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(24000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
      `$synth.SetOutputToWaveFile('${tmpOutWav.replace(/'/g, "''")}', $fmt)`,
      '$text = [Console]::In.ReadToEnd()',
      '$synth.Speak($text)',
      '$synth.Dispose()',
    ].join('; ');

    await new Promise<void>((resolve) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
        { windowsHide: true }
      );
      this.activeTtsProcess = child;
      child.stdin.write(cleaned, 'utf8');
      child.stdin.end();
      child.once('error', () => resolve());
      child.once('close', () => {
        if (this.activeTtsProcess === child) {
          this.activeTtsProcess = null;
        }
        resolve();
      });
    });

    try {
      if (fs.existsSync(tmpOutWav)) {
        const wavBytes = fs.readFileSync(tmpOutWav);
        if (wavBytes.length > 44) {
          const pcmBytes = wavBytes.subarray(44);
          const chunkSize = 24000; // ~0.5s of 24kHz 16-bit PCM per WebSocket frame
          for (let offset = 0; offset < pcmBytes.length; offset += chunkSize) {
            onChunk(pcmBytes.subarray(offset, offset + chunkSize).toString('base64'));
          }
        }
        fs.unlinkSync(tmpOutWav);
      }
    } catch {
      // Ignore cleanup race
    }
  }
}
