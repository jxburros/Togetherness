/**
 * What runs inside the locked-down browser when an agent watches a page: one
 * part records the page's sound from within, the other puts the recording
 * together in a tab of its own. Kept as text because build tools may rewrite a
 * function in ways that only work here.
 */

/** Added before the page's own scripts. Copies what they send to the speakers to a recorder; the browser itself is muted. */
export const HEAR = `(() => {
  const Context = window.AudioContext;
  if (!Context || !window.MediaRecorder) return;
  const { connect, disconnect } = AudioNode.prototype;
  const { play, captureStream } = HTMLMediaElement.prototype;
  const fromElement = Context.prototype.createMediaElementSource;
  const { start } = AudioScheduledSourceNode.prototype;
  const touched = () => !navigator.userActivation || navigator.userActivation.hasBeenActive;
  let mixer = null;
  let mix = null;
  let early = false;
  const ready = () => {
    if (mixer) return;
    mixer = new Context();
    mix = mixer.createMediaStreamDestination();
    // Without a steady input, a silent stretch would be missing from the recording and everything after it too early.
    const still = mixer.createConstantSource();
    still.offset.value = 0;
    connect.call(still, mix);
    start.call(still);
  };
  const taps = new WeakMap();
  const tapOf = (context) => {
    let tap = taps.get(context);
    if (!tap) {
      ready();
      tap = context.createMediaStreamDestination();
      connect.call(mixer.createMediaStreamSource(tap.stream), mix);
      taps.set(context, tap);
    }
    return tap;
  };
  const toSpeakers = (node, target) => target && node.context instanceof Context && node.context !== mixer && target === node.context.destination;
  AudioNode.prototype.connect = function (target, output, ...rest) {
    const result = connect.apply(this, arguments);
    if (toSpeakers(this, target)) try { connect.call(this, tapOf(this.context), output || 0); } catch {}
    return result;
  };
  AudioNode.prototype.disconnect = function (target) {
    const result = disconnect.apply(this, arguments);
    if (toSpeakers(this, target)) try { disconnect.call(this, tapOf(this.context)); } catch {}
    return result;
  };
  AudioScheduledSourceNode.prototype.start = function () {
    if (this.context instanceof Context && !touched()) early = true;
    return start.apply(this, arguments);
  };
  // <audio> and <video>, also ones that were never put on the page.
  const followed = new WeakMap();
  const follow = (element) => {
    if (followed.has(element) || !captureStream) return;
    ready();
    const known = new Set();
    const gain = mixer.createGain();
    const level = () => { gain.gain.value = element.muted || followed.get(element) === 'routed' ? 0 : element.volume; };
    followed.set(element, 'own');
    level();
    element.addEventListener('volumechange', level);
    connect.call(gain, mix);
    const stream = captureStream.call(element);
    const attach = () => {
      level();
      for (const track of stream.getAudioTracks()) {
        if (known.has(track.id)) continue;
        known.add(track.id);
        connect.call(mixer.createMediaStreamSource(new MediaStream([track])), gain);
      }
    };
    stream.addEventListener('addtrack', attach);
    element.addEventListener('playing', attach);
    attach();
  };
  HTMLMediaElement.prototype.play = function () {
    if (!touched() && !this.muted) early = true;
    try { follow(this); } catch {}
    return play.apply(this, arguments);
  };
  document.addEventListener('play', (event) => { if (event.target instanceof HTMLMediaElement) try { if (!touched() && !event.target.muted) early = true; follow(event.target); } catch {} }, true);
  // Its sound then goes through the page's own nodes, which are followed already.
  Context.prototype.createMediaElementSource = function (element) {
    const node = fromElement.apply(this, arguments);
    followed.set(element, 'routed');
    element.dispatchEvent(new Event('volumechange'));
    return node;
  };
  let recorder = null;
  const parts = [];
  Object.defineProperty(window, '__togethernessHearing', { value: {
    begin: async () => {
      ready();
      await mixer.resume();
      recorder = new MediaRecorder(mix.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 128000 });
      recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
      await new Promise((resolve) => { recorder.onstart = resolve; recorder.start(); });
    },
    end: async () => {
      await new Promise((resolve) => { recorder.onstop = resolve; recorder.stop(); });
      const data = new Uint8Array(await new Blob(parts).arrayBuffer());
      let text = '';
      for (let i = 0; i < data.length; i += 32768) text += String.fromCharCode(...data.subarray(i, i + 32768));
      return { sound: btoa(text), early };
    },
  } });
})()`;

export interface FilmJob {
  /** When each frame was taken, in seconds. */
  times: number[];
  /** Which of them go in the strip. */
  strip: number[];
  columns: number;
  /** Of one frame in the strip, and of the clip. */
  cell: { width: number; height: number };
  clip: { width: number; height: number };
  seconds: number;
  sound: boolean;
}

export interface Film { strip: string; width: number; height: number; clip: string | null; wav: string | null }

/** Runs in a tab that holds /frame/<n> and /sound and nothing else. Making the clip takes as long as the clip lasts. */
export const MAKE_FILM = (job: FilmJob) => `(async () => {
  const job = ${JSON.stringify(job)};
  const text = async (blob) => {
    const data = new Uint8Array(await blob.arrayBuffer());
    let out = '';
    for (let i = 0; i < data.length; i += 32768) out += String.fromCharCode(...data.subarray(i, i + 32768));
    return btoa(out);
  };
  const frames = await Promise.all(job.times.map(async (_, index) => createImageBitmap(await (await fetch('/frame/' + index)).blob())));

  const gap = 6;
  const label = 22;
  const rows = Math.ceil(job.strip.length / job.columns);
  const canvas = document.createElement('canvas');
  canvas.width = job.columns * (job.cell.width + gap) + gap;
  canvas.height = rows * (job.cell.height + label + gap) + gap;
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#777';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.font = 'bold 15px sans-serif';
  job.strip.forEach((frame, index) => {
    const x = gap + (index % job.columns) * (job.cell.width + gap);
    const y = gap + Math.floor(index / job.columns) * (job.cell.height + label + gap);
    pen.fillStyle = '#fff';
    pen.fillText(job.times[frame].toFixed(2) + ' s', x + 2, y + 16);
    pen.drawImage(frames[frame], x, y + label, job.cell.width, job.cell.height);
  });
  const strip = await text(await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85)));

  // Twice: small and plain for a model, and as it was for the clip.
  let wav = null;
  let original = null;
  if (job.sound) {
    const recorded = await (await fetch('/sound')).arrayBuffer();
    try {
      const plain = await new OfflineAudioContext(1, 1, 24000).decodeAudioData(recorded.slice(0));
      const count = Math.min(plain.length, Math.round(job.seconds * 24000));
      const view = new DataView(new ArrayBuffer(44 + count * 2));
      const put = (at, word) => [...word].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)));
      put(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); put(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
      view.setUint32(24, 24000, true); view.setUint32(28, 48000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); put(36, 'data'); view.setUint32(40, count * 2, true);
      const channels = Array.from({ length: plain.numberOfChannels }, (_, i) => plain.getChannelData(i));
      for (let i = 0; i < count; i += 1) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, channels.reduce((sum, channel) => sum + channel[i], 0) / channels.length)) * 32767, true);
      wav = await text(new Blob([view]));
      original = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(recorded);
    } catch {}
  }

  let clip = null;
  try {
    const screen = document.createElement('canvas');
    screen.width = job.clip.width;
    screen.height = job.clip.height;
    const paint = screen.getContext('2d');
    paint.drawImage(frames[0], 0, 0, screen.width, screen.height);
    const stream = screen.captureStream(30);
    let source = null;
    if (original) {
      const context = new AudioContext();
      const out = context.createMediaStreamDestination();
      source = context.createBufferSource();
      source.buffer = original;
      source.connect(out);
      out.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
      await Promise.race([context.resume(), new Promise((resolve) => setTimeout(resolve, 2000))]);
    }
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' + (source ? ',opus' : ''), videoBitsPerSecond: 1500000 });
    const parts = [];
    recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
    // Not waiting for it to begin: it does so with the first frame that is drawn from here on.
    recorder.start();
    if (source) source.start();
    const from = performance.now();
    let at = 0;
    await new Promise((resolve) => {
      const step = () => {
        const now = (performance.now() - from) / 1000;
        while (at + 1 < frames.length && job.times[at + 1] <= now) at += 1;
        paint.drawImage(frames[at], 0, 0, screen.width, screen.height);
        if (now >= job.seconds) resolve(); else setTimeout(step, 25);
      };
      step();
    });
    // The clip is the least of it, so nothing waits for it for long.
    const stopped = await Promise.race([new Promise((resolve) => { recorder.onstop = () => resolve(true); recorder.stop(); }), new Promise((resolve) => setTimeout(() => resolve(false), 5000))]);
    if (stopped && parts.length) clip = await text(new Blob(parts));
  } catch {}
  return { strip, width: canvas.width, height: canvas.height, clip, wav };
})()`;
