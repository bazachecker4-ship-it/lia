import type { MicrophoneDeviceInfo } from '../types/nexus';
import { mapMediaErrorToRussian } from './cameraEngine';
import { voiceBiometricsEngine } from './voiceBiometricsEngine';

export interface AudioEngineCallbacks {
  onVolumeLevel?: (level: number) => void;
  onSpeechStart?: () => void;
  onSpeechEnd?: (recordedBlob?: Blob, mimeType?: string) => void;
  onPcmChunk?: (base64Pcm16k: string) => void;
  onPlaybackStateChange?: (isPlaying: boolean) => void;
}

const WORKLET_PROCESSOR_NAME = 'nexus-mic-capture-processor';
const WORKLET_CODE = `
class NexusMicCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._bufferSize = 2048;
    this._buffer = new Float32Array(this._bufferSize);
    this._offset = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    for (let i = 0; i < channel.length; i++) {
      this._buffer[this._offset++] = channel[i];
      if (this._offset >= this._bufferSize) {
        this.port.postMessage(this._buffer.slice(0));
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('${WORKLET_PROCESSOR_NAME}', NexusMicCaptureProcessor);
`;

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
  private highpassNode: BiquadFilterNode | null = null;
  private lowpassNode: BiquadFilterNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private silentGainNode: GainNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private activePlaybackNodes = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private currentWavAudio: HTMLAudioElement | null = null;

  private callbacks: AudioEngineCallbacks = {};
  private sensitivity = 1.2;
  private vadThreshold = 0.045;
  private headphonesMode = false;
  private isSpeaking = false;
  private lastVoiceTime = 0;
  private speechStartedAt = 0;
  private recordUtterances = false;
  private freqDataBuffer: Uint8Array<ArrayBuffer> | null = null;
  private lastVolumeEmitAt = 0;
  private lastBiometricsEmitAt = 0;
  private playbackCooldownUntil = 0;
  private readonly echoTailCooldownMs = 450;
  private noiseFloorRms = 0.01;
  private speechConfirmFrames = 0;
  private pcmHangoverUntil = 0;
  private preRollPcm: string | null = null;

  setCallbacks(cb: AudioEngineCallbacks) {
    this.callbacks = cb;
  }

  updateConfig(opts: {
    sensitivity?: number;
    vadThreshold?: number;
    recordUtterances?: boolean;
    headphonesMode?: boolean;
  }) {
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
    if (typeof opts.headphonesMode === 'boolean') {
      this.headphonesMode = opts.headphonesMode;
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
    headphonesMode?: boolean;
  }): Promise<MediaStream> {
    this.stop();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Браузер не поддерживает захват аудио через getUserMedia.');
    }

    this.sensitivity = options.sensitivity;
    this.vadThreshold = options.vadThreshold;
    this.recordUtterances = Boolean(options.recordUtterances);
    this.headphonesMode = Boolean(options.headphonesMode);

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

    // Speech conditioning chain for noisy environments:
    // High-pass 120Hz (cuts rumble/AC/fans) -> Low-pass 3800Hz (cuts hiss/clatter) -> Gentle compressor
    this.highpassNode = this.inputAudioCtx.createBiquadFilter();
    this.highpassNode.type = 'highpass';
    this.highpassNode.frequency.value = 120;
    this.highpassNode.Q.value = 0.7;

    this.lowpassNode = this.inputAudioCtx.createBiquadFilter();
    this.lowpassNode.type = 'lowpass';
    this.lowpassNode.frequency.value = 3800;
    this.lowpassNode.Q.value = 0.7;

    this.compressorNode = this.inputAudioCtx.createDynamicsCompressor();
    this.compressorNode.threshold.value = -24;
    this.compressorNode.knee.value = 18;
    this.compressorNode.ratio.value = 4;
    this.compressorNode.attack.value = 0.005;
    this.compressorNode.release.value = 0.12;

    this.gainNode = this.inputAudioCtx.createGain();
    this.gainNode.gain.value = this.sensitivity;

    this.analyserNode = this.inputAudioCtx.createAnalyser();
    this.analyserNode.fftSize = 512;
    this.analyserNode.smoothingTimeConstant = 0.45;
    this.freqDataBuffer = new Uint8Array(new ArrayBuffer(this.analyserNode.frequencyBinCount));

    this.silentGainNode = this.inputAudioCtx.createGain();
    this.silentGainNode.gain.value = 0;

    this.sourceNode.connect(this.highpassNode);
    this.highpassNode.connect(this.lowpassNode);
    this.lowpassNode.connect(this.compressorNode);
    this.compressorNode.connect(this.gainNode);
    this.gainNode.connect(this.analyserNode);

    this.noiseFloorRms = 0.01;
    this.speechConfirmFrames = 0;
    this.pcmHangoverUntil = 0;
    this.preRollPcm = null;

    const actualSampleRate = this.inputAudioCtx.sampleRate;
    const nyquist = actualSampleRate / 2;
    const binCount = this.analyserNode.frequencyBinCount;
    const binHz = nyquist / binCount;
    const speechMinBin = Math.max(1, Math.floor(300 / binHz));
    const speechMaxBin = Math.min(binCount - 1, Math.ceil(3000 / binHz));

    const handleFrame = (channelData: Float32Array) => {
      let sumSquares = 0;
      for (let i = 0; i < channelData.length; i++) {
        sumSquares += channelData[i] * channelData[i];
      }
      const rms = Math.sqrt(sumSquares / Math.max(1, channelData.length));
      const now = performance.now();

      if (now - this.lastVolumeEmitAt >= 60) {
        this.lastVolumeEmitAt = now;
        this.callbacks.onVolumeLevel?.(Math.min(1, rms * 4));
      }

      // Compute FFT once for both biometrics & speech-band ratio
      let speechBandRatio = 1;
      if (this.analyserNode && this.freqDataBuffer) {
        this.analyserNode.getByteFrequencyData(this.freqDataBuffer);
        if (now - this.lastBiometricsEmitAt >= 100) {
          this.lastBiometricsEmitAt = now;
          voiceBiometricsEngine.processAudioFrame(channelData, this.freqDataBuffer, actualSampleRate);
        }
        let totalSpec = 0;
        let speechSpec = 0;
        for (let i = 0; i < this.freqDataBuffer.length; i++) {
          const v = this.freqDataBuffer[i];
          totalSpec += v;
          if (i >= speechMinBin && i <= speechMaxBin) speechSpec += v;
        }
        speechBandRatio = totalSpec > 0 ? speechSpec / totalSpec : 0;
      }

      const isAiPlaying = this.activePlaybackNodes.size > 0 || Boolean(this.currentWavAudio);
      if (isAiPlaying && !this.headphonesMode) {
        // Strict half-duplex echo gate for speakers
        this.playbackCooldownUntil = now + this.echoTailCooldownMs;
        this.speechConfirmFrames = 0;
        this.preRollPcm = null;
        if (this.isSpeaking) {
          this.isSpeaking = false;
          if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
            try {
              this.mediaRecorder.stop();
            } catch {
              // ignore
            }
          }
        }
        return;
      }

      if (!this.headphonesMode && now < this.playbackCooldownUntil) {
        this.speechConfirmFrames = 0;
        this.preRollPcm = null;
        return;
      }

      // Adaptive noise floor tracking
      if (!this.isSpeaking) {
        if (rms < this.noiseFloorRms) {
          this.noiseFloorRms = this.noiseFloorRms * 0.7 + rms * 0.3;
        } else if (rms < this.noiseFloorRms * 2.2) {
          this.noiseFloorRms = this.noiseFloorRms * 0.96 + rms * 0.04;
        }
        this.noiseFloorRms = Math.min(0.08, Math.max(0.005, this.noiseFloorRms));
      }

      const effectiveThreshold = Math.max(this.vadThreshold, this.noiseFloorRms * 2.35);
      const isVoiceLike = rms >= effectiveThreshold && speechBandRatio >= 0.42;

      let justStartedSpeaking = false;
      if (isVoiceLike) {
        this.lastVoiceTime = now;
        this.speechConfirmFrames++;
        if (!this.isSpeaking && this.speechConfirmFrames >= 2) {
          this.isSpeaking = true;
          justStartedSpeaking = true;
          this.speechStartedAt = now;
          // In headphones mode, confirmed user speech cleanly interrupts AI playback (real barge-in)
          if (isAiPlaying && this.headphonesMode) {
            this.interruptPlayback();
          }
          this.callbacks.onSpeechStart?.();
          if (this.recordUtterances) {
            this.startUtteranceRecorder();
          }
        }
        if (this.isSpeaking) {
          this.pcmHangoverUntil = now + 650;
        }
      } else {
        this.speechConfirmFrames = 0;
        if (this.isSpeaking && now - this.lastVoiceTime > 950) {
          this.isSpeaking = false;
          const duration = now - this.speechStartedAt;
          if (this.recordUtterances && duration > 300) {
            this.stopUtteranceRecorder();
          } else {
            if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
              this.mediaRecorder.stop();
            }
            this.callbacks.onSpeechEnd?.();
          }
        }
      }

      // Noise-gated 16kHz PCM streaming with 1-frame pre-roll
      if (this.callbacks.onPcmChunk) {
        const downsampled = downsampleBuffer(channelData, actualSampleRate, 16000);
        const base64Pcm = floatTo16BitPcmBase64(downsampled);
        if (this.isSpeaking || now < this.pcmHangoverUntil) {
          if (justStartedSpeaking && this.preRollPcm) {
            this.callbacks.onPcmChunk(this.preRollPcm);
            this.preRollPcm = null;
          }
          this.callbacks.onPcmChunk(base64Pcm);
        } else {
          this.preRollPcm = base64Pcm;
        }
      }
    };

    // Prefer dedicated AudioWorklet thread; fall back to ScriptProcessorNode if unsupported
    let usedWorklet = false;
    if (this.inputAudioCtx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        try {
          await this.inputAudioCtx.audioWorklet.addModule(url);
        } finally {
          URL.revokeObjectURL(url);
        }
        this.workletNode = new AudioWorkletNode(this.inputAudioCtx, WORKLET_PROCESSOR_NAME);
        this.workletNode.port.onmessage = (e: MessageEvent<Float32Array>) => {
          if (e.data) handleFrame(e.data);
        };
        this.gainNode.connect(this.workletNode);
        this.workletNode.connect(this.silentGainNode);
        this.silentGainNode.connect(this.inputAudioCtx.destination);
        usedWorklet = true;
      } catch {
        this.workletNode = null;
      }
    }

    if (!usedWorklet) {
      this.processorNode = this.inputAudioCtx.createScriptProcessor(4096, 1, 1);
      this.processorNode.onaudioprocess = (event) => {
        handleFrame(event.inputBuffer.getChannelData(0));
      };
      this.gainNode.connect(this.processorNode);
      this.processorNode.connect(this.silentGainNode);
      this.silentGainNode.connect(this.inputAudioCtx.destination);
    }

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
          if (this.recordedChunks.length >= 50) {
            this.recordedChunks.shift();
          }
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
        this.playbackCooldownUntil = performance.now() + this.echoTailCooldownMs;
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
        this.playbackCooldownUntil = performance.now() + this.echoTailCooldownMs;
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
    this.playbackCooldownUntil = 0;
    this.callbacks.onPlaybackStateChange?.(false);
  }

  isAiPlaying(): boolean {
    return this.activePlaybackNodes.size > 0 || Boolean(this.currentWavAudio);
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
    this.recordedChunks = [];
    this.freqDataBuffer = null;
    this.preRollPcm = null;
    this.speechConfirmFrames = 0;

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.processorNode) {
      this.processorNode.onaudioprocess = null;
      this.processorNode.disconnect();
      this.processorNode = null;
    }
    if (this.silentGainNode) {
      this.silentGainNode.disconnect();
      this.silentGainNode = null;
    }
    if (this.analyserNode) {
      this.analyserNode.disconnect();
      this.analyserNode = null;
    }
    if (this.gainNode) {
      this.gainNode.disconnect();
      this.gainNode = null;
    }
    if (this.compressorNode) {
      this.compressorNode.disconnect();
      this.compressorNode = null;
    }
    if (this.lowpassNode) {
      this.lowpassNode.disconnect();
      this.lowpassNode = null;
    }
    if (this.highpassNode) {
      this.highpassNode.disconnect();
      this.highpassNode = null;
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
