'use strict';

const api = window.captureBridge;
let stream = null;
let ctx = null;

async function start() {
  if (stream) return;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        // Whisper does better on natural audio; keep only noise suppression.
        echoCancellation: false,
        autoGainControl: true,
        noiseSuppression: true,
      },
    });
    ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.audioWorklet.addModule('worklet.js');
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'chunk-processor');
    node.port.onmessage = (e) => api.audio(e.data);
    source.connect(node);
    // Not connected to the speakers: nothing is played back.
    api.status({ ok: true, label: stream.getAudioTracks()[0]?.label || '' });
  } catch (error) {
    await stop();
    api.status({ ok: false, error: `${error.name}: ${error.message}` });
  }
}

async function stop() {
  if (stream) stream.getTracks().forEach((t) => t.stop()); // releases the mic (and its indicator)
  stream = null;
  if (ctx) await ctx.close().catch(() => {});
  ctx = null;
}

api.onCommand((cmd) => (cmd === 'start' ? start() : stop()));
api.ready();
