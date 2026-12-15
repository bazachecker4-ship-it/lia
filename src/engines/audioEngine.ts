import type { MicrophoneDeviceInfo } from '../types/nexus';
import { mapMediaErrorToRussian } from './cameraEngine';

export interface AudioEngineCallbacks {
  onVolumeLevel?: (level: number) => void;
  onSpeechStart?: () => void;
  onSpeechEnd?: (recordedBlob?: Blob, mimeType?: string) => void;
  onPcmChunk?: (base64Pcm16k: string) => void;
  onPlaybackStateChange?: (isPlaying: boolean) => void;
}

function floatTo16BitPcmBase64(float32Array: Float32Array): string {
  const len = float32Array.length;
  const buffer = new ArrayBuffer(len * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < len; i++) {
    const s = Math.max(-1, Math.min(1, float32Array[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function downsampleBuffer(input: Float32Array, inputRate: number, outputRate: number): Float32Array {
  if (inputRate === outputRate) return input;
  const ratio = inputRate / outputRate;
  const newLength = Math.round(input.length / ratio);
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < input.length; i++) {
      accum += input[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

export class AudioEngine {
  private stream: MediaStream | null = null;
  private inputAudioCtx: AudioContext | null = null;
  private outputAudioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private activePlaybackNodes = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private currentWavAudio: HTMLAudioElement | null = null;

  private callbacks: AudioEngineCallbacks = {};
  private sensitivity = 1.2;
  private vadThreshold = 0.035;
  private isSpeaking = false;
  private lastVoiceTime = 0;
  private speechStartedAt = 0;
  private recordUtterances = false;

  setCallbacks(cb: AudioEngineCallbacks) {
    this.callbacks = cb;
  }

  updateConfig(opts: { sensitivity?: number; vadThreshold?: number; recordUtterances?: boolean }) {
    if (typeof opts.sensitivity === 'number') {
      this.sensitivity = opts.sensitivity;
      if (this.gainNode) {
        this.gainNode.gain.value = opts.sensitivity;
      }
    }
    if (typeof opts.vadThreshold === 'number') {
      this.vadThreshold = opts.vadThreshold;
    }
    if (typeof opts.recordUtterances === 'boolean') {
      this.recordUtterances = opts.recordUtterances;
    }
  }

  async listMicrophones(): Promise<MicrophoneDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Микрофон ${idx + 1}`,
      }));
  }

  async start(options: {
    deviceId?: string;
    noiseSuppression: boolean;
    echoCancellation: boolean;
    sensitivity: number;
    vadThreshold: number;
    recordUtterances?: boolean;
  }): Promise<MediaStream> {
    this.stop();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Браузер не поддерживает захват аудио через getUserMedia.');
    }

    this.sensitivity = options.sensitivity;
    this.vadThreshold = options.vadThreshold;
    this.recordUtterances = Boolean(options.recordUtterances);

    const audioConstraints: MediaTrackConstraints = {
      noiseSuppression: options.noiseSuppression,
      echoCancellation: options.echoCancellation,
      autoGainControl: true,
    };
    if (options.deviceId) {
      audioConstraints.deviceId = { exact: options.deviceId };
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'OverconstrainedError') {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } else {
        throw new Error(mapMediaErrorToRussian(err));
      }
    }

    this.stream = stream;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.inputAudioCtx = new AudioCtx({ sampleRate: 16000 });
    if (this.inputAudioCtx.state === 'suspended') {
      await this.inputAudioCtx.resume();
    }

    this.sourceNode = this.inputAudioCtx.createMediaStreamSource(stream);
    this.gainNode = this.inputAudioCtx.createGain();
    this.gainNode.gain.value = this.sensitivity;

    this.processorNode = this.inputAudioCtx.createScriptProcessor(4096, 1, 1);
    const silentGain = this.inputAudioCtx.createGain();
    silentGain.gain.value = 0;

    this.sourceNode.connect(this.gainNode);
    this.gainNode.connect(this.processorNode);
    this.processorNode.connect(silentGain);
    silentGain.connect(this.inputAudioCtx.destination);

    const actualSampleRate = this.inputAudioCtx.sampleRate;

    this.processorNode.onaudioprocess = (event) => {
      const channelData = event.inputBuffer.getChannelData(0);
      let sumSquares = 0;
      for (let i = 0; i < channelData.length; i++) {
        sumSquares += channelData[i] * channelData[i];
      }
      const rms = Math.sqrt(sumSquares / channelData.length);
      this.callbacks.onVolumeLevel?.(Math.min(1, rms * 4));

      const now = performance.now();
      if (rms >= this.vadThreshold) {
        this.lastVoiceTime = now;
        if (!this.isSpeaking) {
          this.isSpeaking = true;
          this.speechStartedAt = now;
          // Interrupt AI playback naturally when user starts speaking
          this.interruptPlayback();
          this.callbacks.onSpeechStart?.();
          if (this.recordUtterances) {
            this.startUtteranceRecorder();
          }
        }
      } else if (this.isSpeaking && now - this.lastVoiceTime > 950) {
        this.isSpeaking = false;
        const duration = now - this.speechStartedAt;
        if (this.recordUtterances && duration > 350) {
          this.stopUtteranceRecorder();
        } else {
          if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
            this.mediaRecorder.stop();
          }
          this.callbacks.onSpeechEnd?.();
        }
      }

      // Always stream 16kHz PCM chunks for Live API
      if (this.callbacks.onPcmChunk) {
        const downsampled = downsampleBuffer(channelData, actualSampleRate, 16000);
        const base64Pcm = floatTo16BitPcmBase64(downsampled);
        this.callbacks.onPcmChunk(base64Pcm);
      }
    };

    return stream;
  }

  private startUtteranceRecorder() {
    if (!this.stream || typeof MediaRecorder === 'undefined') return;
    if (this.mediaRecorder && this.mediaRecorder.state === 'recording') return;

    this.recordedChunks = [];
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';

    try {
      this.mediaRecorder = mimeType
        ? new MediaRecorder(this.stream, { mimeType })
        : new MediaRecorder(this.stream);

      this.mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          this.recordedChunks.push(e.data);
        }
      };

      this.mediaRecorder.start(200);
    } catch {
      this.mediaRecorder = null;
    }
  }

  private stopUtteranceRecorder() {
    if (!this.mediaRecorder || this.mediaRecorder.state !== 'recording') {
      this.callbacks.onSpeechEnd?.();
      return;
    }

    const recorder = this.mediaRecorder;
    const mimeType = recorder.mimeType || 'audio/webm';
    recorder.onstop = () => {
      const blob = new Blob(this.recordedChunks, { type: mimeType });
      this.recordedChunks = [];
      if (blob.size > 1000) {
        this.callbacks.onSpeechEnd?.(blob, mimeType);
      } else {
        this.callbacks.onSpeechEnd?.();
      }
    };
    recorder.stop();
  }

  /**
   * Gapless 24kHz PCM playback scheduler for Gemini Live API audio output.
   */
  async playPcm24kChunk(base64Pcm: string) {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!this.outputAudioCtx) {
      this.outputAudioCtx = new AudioCtx({ sampleRate: 24000 });
      this.nextStartTime = 0;
    }
    if (this.outputAudioCtx.state === 'suspended') {
      await this.outputAudioCtx.resume();
    }

    const binaryStr = atob(base64Pcm);
    const byteLen = binaryStr.length;
    const bytes = new Uint8Array(byteLen);
    for (let i = 0; i < byteLen; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }

    const sampleCount = Math.floor(byteLen / 2);
    if (sampleCount === 0) return;

    const floatData = new Float32Array(sampleCount);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < sampleCount; i++) {
      floatData[i] = view.getInt16(i * 2, true) / 32768;
    }

    const audioBuffer = this.outputAudioCtx.createBuffer(1, sampleCount, 24000);
    audioBuffer.copyToChannel(floatData, 0);

    const source = this.outputAudioCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.outputAudioCtx.destination);

    const now = this.outputAudioCtx.currentTime;
    if (this.nextStartTime < now) {
      this.nextStartTime = now + 0.02;
    }
    const startAt = this.nextStartTime;
    this.nextStartTime += audioBuffer.duration;

    this.activePlaybackNodes.add(source);
    if (this.activePlaybackNodes.size === 1) {
      this.callbacks.onPlaybackStateChange?.(true);
    }

    source.onended = () => {
      this.activePlaybackNodes.delete(source);
      if (this.activePlaybackNodes.size === 0) {
        this.callbacks.onPlaybackStateChange?.(false);
      }
    };
    source.start(startAt);
  }

  /**
   * Plays WAV audio returned from fallback Gemini TTS endpoint.
   */
  async playWavBase64(base64Wav: string): Promise<void> {
    this.interruptPlayback();
    return new Promise((resolve) => {
      const audio = new Audio(`data:audio/wav;base64,${base64Wav}`);
      this.currentWavAudio = audio;
      this.callbacks.onPlaybackStateChange?.(true);

      const finish = () => {
        if (this.currentWavAudio === audio) {
          this.currentWavAudio = null;
        }
        this.callbacks.onPlaybackStateChange?.(false);
        resolve();
      };
      audio.onended = finish;
      audio.onerror = finish;
      audio.play().catch(finish);
    });
  }

  interruptPlayback() {
    for (const node of this.activePlaybackNodes) {
      try {
        node.stop();
        node.disconnect();
      } catch {
        // ignore
      }
    }
    this.activePlaybackNodes.clear();
    if (this.outputAudioCtx) {
      this.nextStartTime = this.outputAudioCtx.currentTime;
    }
    if (this.currentWavAudio) {
      try {
        this.currentWavAudio.pause();
        this.currentWavAudio.currentTime = 0;
      } catch {
        // ignore
      }
      this.currentWavAudio = null;
    }
    this.callbacks.onPlaybackStateChange?.(false);
  }

  isActive(): boolean {
    return Boolean(this.stream && this.stream.getAudioTracks().some((t) => t.readyState === 'live'));
  }

  stop() {
    this.interruptPlayback();
    this.isSpeaking = false;

    if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
      try {
        this.mediaRecorder.stop();
      } catch {
        // ignore
      }
    }
    this.mediaRecorder = null;

    if (this.processorNode) {
      this.processorNode.onaudioprocess = null;
      this.processorNode.disconnect();
      this.processorNode = null;
    }
    if (this.gainNode) {
      this.gainNode.disconnect();
      this.gainNode = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.inputAudioCtx) {
      this.inputAudioCtx.close().catch(() => {});
      this.inputAudioCtx = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
  }
}
