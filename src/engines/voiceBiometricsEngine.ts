import type { VoiceBiometricsState, VoiceProfile } from '../types/nexus';

const LOCAL_STORAGE_PROFILES_KEY = 'nexus_voice_profiles_v1';

export class VoiceBiometricsEngine {
  private profiles: VoiceProfile[] = [];
  private state: VoiceBiometricsState = {
    currentPitchHz: 0,
    matchPercentage: 0,
    verifiedSpeaker: null,
    isIdentified: false,
    isEnrolling: false,
    enrollmentProgress: 0,
    profiles: [],
  };

  private enrollmentSamples: Array<{ pitch: number; centroid: number; energy: number }> = [];
  private enrollingName = 'Основной оператор';
  private lastNotifyAt = 0;
  private listeners = new Set<(state: VoiceBiometricsState) => void>();

  constructor() {
    this.loadProfiles();
  }

  private loadProfiles() {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_PROFILES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.profiles = parsed;
          this.state.profiles = [...this.profiles];
        }
      }
    } catch {
      // ignore
    }
  }

  private saveProfiles() {
    try {
      localStorage.setItem(LOCAL_STORAGE_PROFILES_KEY, JSON.stringify(this.profiles));
    } catch {
      // ignore
    }
    this.state.profiles = [...this.profiles];
    this.notify();
  }

  private notify(force = false) {
    const now = performance.now();
    if (!force && now - this.lastNotifyAt < 250) return;
    this.lastNotifyAt = now;
    const snapshot: VoiceBiometricsState = { ...this.state, profiles: [...this.profiles] };
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  subscribe(listener: (state: VoiceBiometricsState) => void): () => void {
    this.listeners.add(listener);
    listener({ ...this.state, profiles: [...this.profiles] });
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): VoiceBiometricsState {
    return { ...this.state, profiles: [...this.profiles] };
  }

  startEnrollment(name = 'Основной оператор') {
    this.enrollingName = name.trim() || 'Основной оператор';
    this.enrollmentSamples = [];
    this.state.isEnrolling = true;
    this.state.enrollmentProgress = 0;
    this.notify(true);
  }

  cancelEnrollment() {
    this.state.isEnrolling = false;
    this.state.enrollmentProgress = 0;
    this.enrollmentSamples = [];
    this.notify(true);
  }

  deleteProfile(id: string) {
    this.profiles = this.profiles.filter((p) => p.id !== id);
    if (this.profiles.length === 0) {
      this.state.verifiedSpeaker = null;
      this.state.isIdentified = false;
      this.state.matchPercentage = 0;
    }
    this.saveProfiles();
  }

  /**
   * Estimates fundamental frequency (Pitch F0) using Autocorrelation
   * @param buffer Time-domain audio samples (Float32Array)
   * @param sampleRate Sampling rate (e.g. 16000 or 44100)
   */
  private estimatePitch(buffer: Float32Array, sampleRate: number): number {
    // Human speech fundamental frequency search range: 75 Hz to 450 Hz
    const minPeriod = Math.floor(sampleRate / 450);
    const maxPeriod = Math.floor(sampleRate / 75);

    // Compute RMS to ensure voice presence
    let sumSq = 0;
    for (let i = 0; i < buffer.length; i++) {
      sumSq += buffer[i] * buffer[i];
    }
    const rms = Math.sqrt(sumSq / buffer.length);
    if (rms < 0.02) return 0; // ambient silence or noise

    let bestR = 0;
    let bestPeriod = -1;

    for (let period = minPeriod; period <= maxPeriod; period++) {
      let r = 0;
      for (let i = 0; i < buffer.length - period; i++) {
        r += buffer[i] * buffer[i + period];
      }
      r = r / (buffer.length - period);

      if (r > bestR) {
        bestR = r;
        bestPeriod = period;
      }
    }

    if (bestPeriod > 0 && bestR > 0.001) {
      const pitch = sampleRate / bestPeriod;
      if (pitch >= 75 && pitch <= 450) {
        return Math.round(pitch);
      }
    }
    return 0;
  }

  /**
   * Estimates spectral centroid (timbre brightness) from frequency data
   */
  private estimateSpectralCentroid(freqData: Uint8Array, sampleRate: number): number {
    let num = 0;
    let denom = 0;
    const nyquist = sampleRate / 2;
    const binWidth = nyquist / freqData.length;

    for (let i = 0; i < freqData.length; i++) {
      const magnitude = freqData[i];
      const freq = i * binWidth;
      num += freq * magnitude;
      denom += magnitude;
    }

    return denom > 0 ? Math.round(num / denom) : 0;
  }

  /**
   * Process a frame of live audio for pitch & voice verification
   */
  processAudioFrame(timeData: Float32Array, freqData: Uint8Array, sampleRate = 16000) {
    const pitch = this.estimatePitch(timeData, sampleRate);
    const centroid = this.estimateSpectralCentroid(freqData, sampleRate);

    // Energy calculation
    let sumEnergy = 0;
    for (let i = 0; i < timeData.length; i++) {
      sumEnergy += Math.abs(timeData[i]);
    }
    const energy = sumEnergy / timeData.length;

    if (pitch > 0) {
      this.state.currentPitchHz = pitch;
    }

    // Enrollment in progress
    if (this.state.isEnrolling && pitch > 0 && energy > 0.03) {
      this.enrollmentSamples.push({ pitch, centroid, energy });
      const targetSamples = 30; // ~1-2 seconds of speech
      this.state.enrollmentProgress = Math.min(100, Math.round((this.enrollmentSamples.length / targetSamples) * 100));

      if (this.enrollmentSamples.length >= targetSamples) {
        // Complete enrollment
        const avgPitch = Math.round(
          this.enrollmentSamples.reduce((acc, s) => acc + s.pitch, 0) / this.enrollmentSamples.length
        );
        const avgCentroid = Math.round(
          this.enrollmentSamples.reduce((acc, s) => acc + s.centroid, 0) / this.enrollmentSamples.length
        );
        const avgEnergy =
          this.enrollmentSamples.reduce((acc, s) => acc + s.energy, 0) / this.enrollmentSamples.length;

        const profile: VoiceProfile = {
          id: `vp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: this.enrollingName,
          enrolledAt: Date.now(),
          fundamentalFreqAvg: avgPitch,
          spectralCentroidAvg: avgCentroid,
          spectralEnergyAvg: Math.round(avgEnergy * 1000) / 1000,
          sampleCount: this.enrollmentSamples.length,
          isDefault: this.profiles.length === 0,
        };

        this.profiles.push(profile);
        this.saveProfiles();

        this.state.isEnrolling = false;
        this.state.enrollmentProgress = 100;
        this.state.verifiedSpeaker = profile.name;
        this.state.isIdentified = true;
        this.state.matchPercentage = 98;
        this.enrollmentSamples = [];
        this.notify(true);
        return;
      }
      this.notify(false);
      return;
    }

    // Speaker Verification against enrolled profiles
    if (this.profiles.length > 0 && pitch > 0 && energy > 0.02) {
      let bestMatchScore = 0;
      let matchedSpeaker: string | null = null;

      for (const p of this.profiles) {
        // Pitch difference percentage (within 25% tolerance for normal speech intonation)
        const pitchDiffRatio = Math.abs(pitch - p.fundamentalFreqAvg) / p.fundamentalFreqAvg;
        const pitchScore = Math.max(0, 1 - pitchDiffRatio / 0.35);

        // Centroid difference percentage (within 35% tolerance)
        const centroidDiffRatio = Math.abs(centroid - p.spectralCentroidAvg) / Math.max(1, p.spectralCentroidAvg);
        const centroidScore = Math.max(0, 1 - centroidDiffRatio / 0.45);

        const compositeScore = Math.round((pitchScore * 0.65 + centroidScore * 0.35) * 100);

        if (compositeScore > bestMatchScore) {
          bestMatchScore = compositeScore;
          matchedSpeaker = p.name;
        }
      }

      const prevIdentified = this.state.isIdentified;
      const prevSpeaker = this.state.verifiedSpeaker;
      this.state.matchPercentage = Math.min(100, Math.max(0, bestMatchScore));
      if (bestMatchScore >= 68) {
        this.state.isIdentified = true;
        this.state.verifiedSpeaker = matchedSpeaker;
      } else {
        this.state.isIdentified = false;
        this.state.verifiedSpeaker = 'Неопознанный голос';
      }
      this.notify(prevIdentified !== this.state.isIdentified || prevSpeaker !== this.state.verifiedSpeaker);
    } else if (pitch === 0 && !this.state.isEnrolling) {
      // Decay pitch slightly on silence
      if (this.state.currentPitchHz > 0) {
        this.state.currentPitchHz = Math.max(0, this.state.currentPitchHz - 5);
        this.notify(false);
      }
    }
  }
}

export const voiceBiometricsEngine = new VoiceBiometricsEngine();
