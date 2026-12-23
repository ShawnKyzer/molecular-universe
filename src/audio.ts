/** Open voicings in Hz, close enough to one another that any order sounds calm. */
const CHORDS: readonly (readonly [number, number, number])[] = [
  [110, 164.81, 246.94], // A2 E3 B3
  [98, 146.83, 246.94], // G2 D3 B3
  [130.81, 196, 293.66], // C3 G3 D4
  [87.31, 130.81, 220], // F2 C3 A3
  [146.83, 220, 329.63], // D3 A3 E4
  [82.41, 123.47, 196], // E2 B2 G3
];

const DETUNE_CENTS = 5;
const REVERB_SECONDS = 5;
/** Time constants in seconds for chords, and for volume and on/off. */
const CHORD_FADE = 2.5;
const VOLUME_FADE = 0.4;
/** After this many time constants a fade is inaudible. */
const SETTLED = 5;

interface Graph {
  context: AudioContext;
  master: GainNode;
  filter: BiquadFilterNode;
  chord: Chord | null;
}

interface Chord {
  gain: GainNode;
  oscillators: OscillatorNode[];
}

/** Soft synthesized pads. Nothing is created until sound is first switched on. */
export class AmbientSound {
  #graph: Graph | null = null;
  #enabled = false;
  #volume = 0.4;
  #scene = 0;
  #suspendTimer: ReturnType<typeof setTimeout> | undefined;

  setEnabled(on: boolean): void {
    if (on === this.#enabled) return;
    this.#enabled = on;
    clearTimeout(this.#suspendTimer);
    if (on) {
      this.#graph ??= createGraph();
      this.#playChord(this.#graph);
      this.#resume();
      // Browsers hold sound back until the first input when it was switched on in an earlier visit.
      addEventListener('pointerdown', this.#resume);
      addEventListener('keydown', this.#resume);
    } else {
      this.#stopWaiting();
      const { context } = this.#graph!;
      this.#suspendTimer = setTimeout(() => void context.suspend(), VOLUME_FADE * SETTLED * 1000);
    }
    this.#applyVolume();
  }

  /** @param volume 0 to 1. */
  setVolume(volume: number): void {
    this.#volume = volume;
    this.#applyVolume();
  }

  /** Moves to the chord of the scene with this index. */
  sceneChanged(index: number): void {
    this.#scene = index;
    if (this.#enabled && this.#graph) this.#playChord(this.#graph);
  }

  dispose(): void {
    clearTimeout(this.#suspendTimer);
    this.#stopWaiting();
    void this.#graph?.context.close();
    this.#graph = null;
    this.#enabled = false;
  }

  #resume = (): void => {
    const context = this.#graph?.context;
    if (!context) return;
    // Without an input the promise stays pending, so the listeners stay until one arrives.
    void context.resume().then(() => {
      if (context.state === 'running') this.#stopWaiting();
    });
  };

  #stopWaiting(): void {
    removeEventListener('pointerdown', this.#resume);
    removeEventListener('keydown', this.#resume);
  }

  #applyVolume(): void {
    if (!this.#graph) return;
    const { context, master } = this.#graph;
    // Squared, because loudness is not linear in amplitude.
    const target = this.#enabled ? this.#volume ** 2 : 0;
    master.gain.setTargetAtTime(target, context.currentTime, VOLUME_FADE);
  }

  /** Starts the chord of the current scene under the old one, which fades out and ends by itself. */
  #playChord(graph: Graph): void {
    const { context, filter } = graph;
    const now = context.currentTime;
    if (graph.chord) {
      const { gain, oscillators } = graph.chord;
      gain.gain.setTargetAtTime(0, now, CHORD_FADE);
      for (const oscillator of oscillators) oscillator.stop(now + CHORD_FADE * SETTLED);
    }

    const gain = new GainNode(context, { gain: 0 });
    gain.gain.setTargetAtTime(0.14, now, CHORD_FADE);
    gain.connect(filter);
    const oscillators: OscillatorNode[] = [];
    for (const frequency of CHORDS[this.#scene % CHORDS.length]!) {
      for (const detune of [-DETUNE_CENTS, DETUNE_CENTS]) {
        const oscillator = new OscillatorNode(context, { type: 'sine', frequency, detune });
        oscillator.connect(gain);
        oscillator.start();
        oscillators.push(oscillator);
      }
    }
    oscillators[0]!.addEventListener('ended', () => gain.disconnect());
    graph.chord = { gain, oscillators };
  }
}

function createGraph(): Graph {
  const context = new AudioContext({ latencyHint: 'playback' });
  const master = new GainNode(context, { gain: 0 });
  const filter = new BiquadFilterNode(context, { type: 'lowpass', frequency: 700, Q: 0.3 });
  const reverb = new ConvolverNode(context, { buffer: createImpulse(context) });
  const wet = new GainNode(context, { gain: 0.8 });
  filter.connect(master);
  filter.connect(reverb).connect(wet).connect(master);
  master.connect(context.destination);
  return { context, master, filter, chord: null };
}

/** Decaying stereo noise: the echo of a large, soft room. */
function createImpulse(context: AudioContext): AudioBuffer {
  const length = Math.floor(REVERB_SECONDS * context.sampleRate);
  const buffer = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const samples = buffer.getChannelData(channel);
    for (let i = 0; i < length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3;
  }
  return buffer;
}
