// Zero-dependency procedural Web Audio engine for the 1985 Toyota Land Cruiser (2F/3F inline-6)

export class VehicleAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private osc1: OscillatorNode | null = null;
  private osc2: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private exhaustFilter: BiquadFilterNode | null = null;
  private roadNoiseGain: GainNode | null = null;
  private roadNoiseFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private lfo: OscillatorNode | null = null;
  private lfoGain: GainNode | null = null;
  private initialized = false;
  private paused = false;
  public muted = false;

  public unlock(): void {
    if (this.initialized) {
      if (!this.paused && this.ctx && this.ctx.state === 'suspended') {
        try {
          void this.ctx.resume().catch(() => {});
        } catch {
          // Ignore resume errors on restricted browsers
        }
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.42;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Engine inline-6 harmonic core
      const engineFilter = ctx.createBiquadFilter();
      engineFilter.type = 'lowpass';
      engineFilter.frequency.value = 260;
      engineFilter.Q.value = 2.6;
      this.exhaustFilter = engineFilter;

      const engineGain = ctx.createGain();
      engineGain.gain.value = 0;
      engineFilter.connect(engineGain);
      engineGain.connect(master);
      this.engineGain = engineGain;

      const osc1 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.value = 46;
      const g1 = ctx.createGain();
      g1.gain.value = 0.24;
      osc1.connect(g1);
      g1.connect(engineFilter);

      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.value = 92;
      const g2 = ctx.createGain();
      g2.gain.value = 0.16;
      osc2.connect(g2);
      g2.connect(engineFilter);

      const oscSub = ctx.createOscillator();
      oscSub.type = 'sine';
      oscSub.frequency.value = 23;
      const gSub = ctx.createGain();
      gSub.gain.value = 0.34;
      oscSub.connect(gSub);
      gSub.connect(engineFilter);

      // Slight classic carbureted idle chug
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 11.5;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 2.2;
      lfo.connect(lfoGain);
      lfoGain.connect(osc1.frequency);

      osc1.start();
      osc2.start();
      oscSub.start();
      lfo.start();

      this.osc1 = osc1;
      this.osc2 = osc2;
      this.oscSub = oscSub;
      this.lfo = lfo;
      this.lfoGain = lfoGain;

      // White noise buffer for tires, dust, wind
      const bufferSize = ctx.sampleRate * 2;
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const out = noiseBuffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        out[i] = Math.random() * 2 - 1;
      }

      const roadSrc = ctx.createBufferSource();
      roadSrc.buffer = noiseBuffer;
      roadSrc.loop = true;
      const roadFilter = ctx.createBiquadFilter();
      roadFilter.type = 'bandpass';
      roadFilter.frequency.value = 420;
      roadFilter.Q.value = 0.7;
      const roadGain = ctx.createGain();
      roadGain.gain.value = 0;
      roadSrc.connect(roadFilter);
      roadFilter.connect(roadGain);
      roadGain.connect(master);
      roadSrc.start();

      this.roadNoiseFilter = roadFilter;
      this.roadNoiseGain = roadGain;

      // Highland breeze / ambient air
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = noiseBuffer;
      windSrc.loop = true;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'lowpass';
      windFilter.frequency.value = 240;
      const windGain = ctx.createGain();
      windGain.gain.value = 0.03;
      windSrc.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(master);
      windSrc.start();
      this.windGain = windGain;

      this.initialized = true;
    } catch {
      // Audio unavailable in restricted environments
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      const target = muted || this.paused ? 0 : 0.42;
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.06);
    }
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (!this.ctx || !this.masterGain) return;
    try {
      const now = this.ctx.currentTime;
      if (paused) {
        this.masterGain.gain.setTargetAtTime(0, now, 0.025);
        if (this.ctx.state === 'running') {
          void this.ctx.suspend().catch(() => {});
        }
      } else {
        if (this.ctx.state === 'suspended') {
          void this.ctx.resume().catch(() => {});
        }
        this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.42, this.ctx.currentTime, 0.05);
      }
    } catch {
      // Never throw audio errors during pause/resume transitions
    }
  }

  public update(rpm: number, speedKmh: number, throttle: number, engineOn: boolean, surface: string): void {
    if (this.paused || !this.initialized || !this.ctx || !this.engineGain || !this.osc1 || !this.osc2 || !this.oscSub || !this.exhaustFilter) {
      return;
    }
    const now = this.ctx.currentTime;
    const targetEngineVol = engineOn ? 0.24 + throttle * 0.22 + Math.min(0.24, (rpm / 4500) * 0.26) : 0;
    this.engineGain.gain.setTargetAtTime(targetEngineVol, now, 0.06);

    const baseFreq = Math.max(28, (rpm / 60) * 3.1); // 6-cylinder firing rate feel
    this.osc1.frequency.setTargetAtTime(baseFreq, now, 0.05);
    this.osc2.frequency.setTargetAtTime(baseFreq * 1.99, now, 0.05);
    this.oscSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.05);

    const cutoff = 180 + (rpm / 4500) * 760 + throttle * 260;
    this.exhaustFilter.frequency.setTargetAtTime(cutoff, now, 0.06);

    if (this.lfo && this.lfoGain) {
      this.lfo.frequency.setTargetAtTime(8 + (rpm / 1000) * 4, now, 0.08);
      this.lfoGain.gain.setTargetAtTime(rpm < 1100 ? 2.6 : 0.9, now, 0.1);
    }

    if (this.roadNoiseGain && this.roadNoiseFilter) {
      const speedNorm = Math.min(1, Math.abs(speedKmh) / 95);
      const isDust = surface === 'dust';
      this.roadNoiseGain.gain.setTargetAtTime(speedNorm * (isDust ? 0.24 : 0.14), now, 0.08);
      this.roadNoiseFilter.frequency.setTargetAtTime(isDust ? 680 : 380 + speedNorm * 280, now, 0.08);
    }

    if (this.windGain) {
      const windLevel = 0.025 + Math.min(0.11, (Math.abs(speedKmh) / 110) * 0.1);
      this.windGain.gain.setTargetAtTime(windLevel, now, 0.15);
    }
  }

  public playStarter(): void {
    if (this.paused) return;
    this.unlock();
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(105, now);
    osc.frequency.exponentialRampToValueAtTime(68, now + 0.18);
    osc.frequency.exponentialRampToValueAtTime(122, now + 0.36);
    osc.frequency.exponentialRampToValueAtTime(75, now + 0.56);
    osc.frequency.exponentialRampToValueAtTime(185, now + 0.85);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.95);
    const flt = this.ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.value = 320;
    osc.connect(flt);
    flt.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 1.0);
  }

  public playGearShift(): void {
    if (this.paused || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.08);
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  public playThud(strength = 0.6): void {
    if (this.paused || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(95, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.16);
    gain.gain.setValueAtTime(Math.min(0.45, 0.25 * strength), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.22);
  }

  public playHorn(on: boolean): void {
    if (!on || this.paused) return;
    this.unlock();
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    // Classic twin-tone Toyota horn (392Hz + 494Hz)
    [392, 494].forEach((freq) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      const flt = this.ctx.createBiquadFilter();
      osc.type = 'sawtooth';
      osc.frequency.value = freq;
      flt.type = 'bandpass';
      flt.frequency.value = 920;
      flt.Q.value = 1.4;
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.14, now + 0.025);
      gain.gain.setValueAtTime(0.14, now + 0.28);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
      osc.connect(flt);
      flt.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.38);
    });
  }

  public playArrivalChime(): void {
    if (this.paused || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      const t0 = now + idx * 0.14;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(0.15, t0 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.55);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.6);
    });
  }

  public dispose(): void {
    try {
      this.osc1?.stop();
      this.osc2?.stop();
      this.oscSub?.stop();
      this.lfo?.stop();
      void this.ctx?.close();
    } catch {
      // Ignore cleanup errors
    }
    this.initialized = false;
    this.paused = false;
    this.ctx = null;
    this.masterGain = null;
    this.engineGain = null;
    this.osc1 = null;
    this.osc2 = null;
    this.oscSub = null;
    this.exhaustFilter = null;
    this.roadNoiseGain = null;
    this.roadNoiseFilter = null;
    this.windGain = null;
    this.lfo = null;
    this.lfoGain = null;
  }
}
