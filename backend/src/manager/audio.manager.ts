import fs from 'fs';
import path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { transcribe, transcribeAudioChunk } from '../utils/ai.utils';

const CHUNK_SIZE = 32000 * 2;

type Recorder = {
  command: string;
  args: string[];
  /** human readable name used in error messages */
  label: string;
};

/** Looks a binary up on PATH (PATHEXT aware on Windows). */
function findExecutable(name: string): string | null {
  const rawPath = process.env.PATH ?? "";
  const separator = process.platform === "win32" ? ";" : ":";
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")
      : [""];

  for (const directory of rawPath.split(separator)) {
    if (!directory) continue;

    for (const extension of extensions) {
      const candidate = path.join(directory, `${name}${extension.toLowerCase()}`);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // keep looking
      }
    }
  }

  return null;
}

/**
 * Picks a recorder that can stream 16kHz mono s16le PCM to stdout, which is
 * what the chunked transcription path expects.
 */
function resolveRecorder(): Recorder | null {
  const isWsl = process.platform === "win32" || Boolean(process.env.WSL_DISTRO_NAME);

  if (isWsl) {
    return findExecutable("sox")
      ? { command: "sox", args: ["-t", "waveaudio", "default", "-t", "wav", "-r", "16000", "-c", "1", "-b", "16", "-"], label: "sox" }
      : null;
  }

  if (process.platform === "darwin") {
    if (findExecutable("sox")) {
      return { command: "sox", args: ["-t", "coreaudio", "default", "-t", "wav", "-r", "16000", "-c", "1", "-b", "16", "-"], label: "sox" };
    }
    if (findExecutable("ffmpeg")) {
      return { command: "ffmpeg", args: ["-hide_banner", "-loglevel", "error", "-f", "avfoundation", "-i", ":0", "-ar", "16000", "-ac", "1", "-f", "s16le", "-"], label: "ffmpeg" };
    }
    return null;
  }

  // linux / bsd: PulseAudio first, then ffmpeg, then ALSA, then sox
  if (findExecutable("parec")) {
    return { command: "parec", args: ["--format=s16le", "--rate=16000", "--channels=1"], label: "parec" };
  }
  if (findExecutable("ffmpeg")) {
    return { command: "ffmpeg", args: ["-hide_banner", "-loglevel", "error", "-f", "pulse", "-i", "default", "-ar", "16000", "-ac", "1", "-f", "s16le", "-"], label: "ffmpeg" };
  }
  if (findExecutable("arecord")) {
    return { command: "arecord", args: ["-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1", "-"], label: "arecord" };
  }
  if (findExecutable("sox")) {
    return { command: "sox", args: ["-t", "alsa", "default", "-t", "wav", "-r", "16000", "-c", "1", "-b", "16", "-"], label: "sox" };
  }

  return null;
}

/** Install hint shown when nothing can capture audio. */
function recorderInstallHint(): string {
  if (process.platform === "darwin") return "brew install sox";
  if (process.platform === "win32" || process.env.WSL_DISTRO_NAME) return "install SoX (sox) and make sure it is on PATH";
  return "sudo apt install pulseaudio-utils   (provides parec)";
}

/** What the TUI checks before it starts recording. */
export function voicePreflight(): { ok: boolean; problems: string[] } {
  const problems: string[] = [];

  if (!resolveRecorder()) {
    problems.push(
      `No audio recorder found on PATH. Install one with:\n      ${recorderInstallHint()}\n      (sox / parec / ffmpeg / arecord all work)`
    );
  }

  return { ok: problems.length === 0, problems };
}

class AudioManager {
  private static instance: AudioManager;
  private soxProcess: ChildProcess | null = null;
  private audioBuffer: Buffer[] = [];
  private totalAudioBytes = 0;
  private pendingTranscriptions: Promise<any>[] = [];

  public fileName: string = '';
  private transcript: string = "";
  private lastError: string | null = null;
  private recorderLabel = "";

  private constructor() {}

  public static getInstance() {
    if (!AudioManager.instance) {
      AudioManager.instance = new AudioManager();
    }

    return AudioManager.instance;
  }

  private getCurrAudioFile() {
    const directory = path.join(import.meta.dirname, 'recordings');

    if (!fs.existsSync(directory)) {
      fs.mkdirSync(directory, { recursive: true });
    }

    return path.join(directory, `${Date.now()}.wav`);
  }

  public startRecording() {
    if (this.soxProcess) {
      // console.log('Already recording...');
      return;
    }

    this.lastError = null;
    this.transcript = "";
    this.audioBuffer = [];
    this.totalAudioBytes = 0;
    this.pendingTranscriptions = [];
    
    // Create a new file for every recording
    this.fileName = this.getCurrAudioFile();

    const recorder = resolveRecorder();

    if (!recorder) {
      this.lastError = `no recorder on PATH — ${recorderInstallHint()}`;
      console.error(`[voice] ${this.lastError}`);
      return;
    }

    this.recorderLabel = recorder.label;

    this.soxProcess = spawn(recorder.command, recorder.args);

    this.soxProcess.stderr?.on('data', (error: Buffer) => {
      const text = error.toString().trim();
      if (text) this.lastError = text.split("\n")[0] ?? text;
    });

    this.soxProcess.on('error', (error: NodeJS.ErrnoException) => {
      // keep this to one line: a missing binary used to dump a full stack trace
      this.lastError =
        error.code === "ENOENT"
          ? `${recorder.label} disappeared from PATH — ${recorderInstallHint()}`
          : `${recorder.label} failed: ${error.message}`;
      console.error(`[voice] ${this.lastError}`);
      this.soxProcess = null;
    });

    this.soxProcess.stdout?.on(
      'data',
      (chunk: Buffer) => {

        this.audioBuffer.push(chunk);
        this.totalAudioBytes += chunk.length;

        if (this.totalAudioBytes >= CHUNK_SIZE) {

          const audio = Buffer.concat(
            this.audioBuffer
          );

          this.audioBuffer = [];
          this.totalAudioBytes = 0;

          const request =
            this.processAudioChunk(audio);

          this.pendingTranscriptions.push(request);

          request.finally(() => {
            this.pendingTranscriptions =
              this.pendingTranscriptions.filter(
                (p) => p !== request
              );
          });
        }
      }
    );
    
    this.soxProcess.on('close', () => {
      this.soxProcess = null;
    });
  }

  private async processAudioChunk(audio: Buffer) {
    try {
      const result = await transcribeAudioChunk(audio);
      const text = (result as { content?: string })?.content ?? "";

      this.transcript += text;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.lastError = `transcription failed: ${message}`;
      console.error(`[voice] ${this.lastError}`);
    }
  }
  
  /** Last recorder/transcription failure, or null. */
  public getLastError(): string | null {
    return this.lastError;
  }

  public async stopRecording() {
    if (!this.soxProcess) {
      return this.transcript;
    }

    const process = this.soxProcess;

    // 1. Stop microphone / recorder
    await new Promise<void>((resolve) => {
      const done = () => resolve();

      process.once('close', done);

      // never hang the TUI if the recorder is already gone
      const timer = setTimeout(done, 3000);

      try {
        process.kill('SIGINT');
      } catch {
        clearTimeout(timer);
        done();
      }
    });

    this.soxProcess = null;

    // 2. Process leftover audio
    if (this.totalAudioBytes > 0) {

      const finalAudio = Buffer.concat(
        this.audioBuffer
      );

      this.audioBuffer = [];
      this.totalAudioBytes = 0;

      const request =
        this.processAudioChunk(finalAudio);

      this.pendingTranscriptions.push(request);

      request.finally(() => {
        this.pendingTranscriptions =
          this.pendingTranscriptions.filter(
            (p) => p !== request
          );
      });
    }

    // 3. Wait for every STT request
    await Promise.all(
      this.pendingTranscriptions
    );

    // 4. Everything is done
    return this.transcript;
  }
  
}

export const audioManager = AudioManager.getInstance();