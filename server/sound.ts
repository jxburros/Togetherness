/** Puts recorded sound into words, for models that cannot hear it and as something to check a hearing model against. */

const WINDOW_S = 0.05;
/** Quieter than this counts as silence: well below what is heard in an ordinary room. */
const SILENCE_DB = -50;
/** Shorter gaps than this are part of the same sound. */
const GAP_S = 0.15;
const MAX_SOUNDS = 12;
const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const decibels = (level: number) => (level > 0 ? 20 * Math.log10(level) : -Infinity);
const seconds = (value: number) => Number(value.toFixed(2));

/** Mono samples from a 16-bit WAV file made by this app. */
export function samplesOf(wav: Buffer): { samples: Float32Array; rate: number } {
  const samples = new Float32Array(Math.max(0, (wav.length - 44) >> 1));
  for (let i = 0; i < samples.length; i += 1) samples[i] = wav.readInt16LE(44 + i * 2) / 32768;
  return { samples, rate: wav.readUInt32LE(24) };
}

/** The pitch around one moment in Hz, or null when there is no single one, as with noise and chords. */
export function pitchAt(samples: Float32Array, rate: number, at: number): number | null {
  const size = Math.round(rate * 0.04);
  const longest = Math.round(rate / 60);
  const start = Math.max(0, Math.min(Math.round(at * rate - size / 2), samples.length - size - longest));
  if (samples.length < size + longest) return null;
  const alike = (lag: number) => {
    let both = 0; let first = 0; let second = 0;
    for (let i = start; i < start + size; i += 1) {
      const a = samples[i]!; const b = samples[i + lag]!;
      both += a * b; first += a * a; second += b * b;
    }
    return first && second ? both / Math.sqrt(first * second) : 0;
  };
  const shortest = Math.max(2, Math.floor(rate / 3000));
  const scores: number[] = [];
  for (let lag = shortest - 1; lag <= longest; lag += 1) scores.push(alike(lag));
  const best = Math.max(...scores.slice(1, -1));
  if (best < 0.9) return null;
  // The first peak that is about as good as the best: later ones are the same wave, two or more periods on.
  for (let i = 1; i < scores.length - 1; i += 1) {
    const [before, here, after] = [scores[i - 1]!, scores[i]!, scores[i + 1]!];
    if (here < best * 0.95 || here < before || here < after) continue;
    const bend = before - 2 * here + after;
    return rate / (shortest - 1 + i + (bend ? (before - after) / (2 * bend) : 0));
  }
  return null;
}

function note(hz: number): string {
  const steps = Math.round(12 * Math.log2(hz / 440)) + 69;
  return `${Math.round(hz)} Hz (${NOTES[steps % 12]}${Math.floor(steps / 12) - 1})`;
}

/** When there is sound, how loud it is and roughly how high, one line each. Empty when all is silent. */
export function describeSound(samples: Float32Array, rate: number): string[] {
  const size = Math.round(rate * WINDOW_S);
  const sounds: Array<{ from: number; to: number; peak: number }> = [];
  for (let from = 0; from < samples.length; from += size) {
    const to = Math.min(samples.length, from + size);
    let power = 0; let peak = 0;
    for (let i = from; i < to; i += 1) { power += samples[i]! ** 2; peak = Math.max(peak, Math.abs(samples[i]!)); }
    if (decibels(Math.sqrt(power / (to - from))) < SILENCE_DB) continue;
    const last = sounds.at(-1);
    if (last && from - last.to <= GAP_S * rate) { last.to = to; last.peak = Math.max(last.peak, peak); } else sounds.push({ from, to, peak });
  }
  const lines = sounds.slice(0, MAX_SOUNDS).map(({ from, to, peak }) => {
    const length = (to - from) / rate;
    const [early, late] = [0.25, 0.75].map((part) => pitchAt(samples, rate, from / rate + length * part));
    const pitch = !early && !late ? 'no single pitch'
      : early && late && Math.abs(Math.log2(late / early)) > 1 / 12 ? `pitch goes from about ${note(early)} to ${note(late)}` : `about ${note((early ?? late)!)}`;
    return `${seconds(from / rate)} to ${seconds(to / rate)} s: peak ${Math.round(decibels(peak))} dB, ${pitch}`;
  });
  if (sounds.length > MAX_SOUNDS) lines.push(`and ${sounds.length - MAX_SOUNDS} more`);
  // Cut-off peaks show as several samples in a row at full level.
  let flat = 0; let cut = 0;
  for (const sample of samples) { flat = Math.abs(sample) >= 0.985 ? flat + 1 : 0; if (flat === 3) cut += 1; }
  if (cut > 5) lines.push('It reaches full level many times, so it is probably distorted: too loud, or too many sounds at once.');
  return lines;
}
