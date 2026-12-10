'use strict';

const api = window.captureBridge;
let stream = null;
let ctx = null;
let current = null; // the device preference the running stream was opened with
let activeId = ''; // the device actually opened ('' = system default)

const AUDIO = {
  channelCount: 1,
  // Speech recognition does better on natural audio; keep only noise suppression.
  echoCancellation: false,
  autoGainControl: true,
  noiseSuppression: true,
};

/** Real audio inputs. Chromium's 'default'/'communications' aliases are left out: the UI offers its own "System default". */
async function listInputs() {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all
    .filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
    .map((d) => ({ deviceId: d.deviceId, label: d.label }));
}

async function sendDevices() {
  try {
    api.devices(await listInputs());
  } catch (error) {
    api.devices([]);
  }
}

/** Match the wanted mic by id, then by label (ids can change across launches). null = system default. */
async function resolveDevice(pref) {
  if (!pref || !pref.deviceId) return null;
  const inputs = await listInputs();
  return (
    inputs.find((d) => d.deviceId === pref.deviceId) ||
    (pref.label && inputs.find((d) => d.label === pref.label)) ||
    undefined // wanted, but not connected
  );
}

async function start(pref) {
  const same = current && pref && current.deviceId === pref.deviceId && current.label === pref.label;
  if (stream && same) return;
  if (stream) await stop();
  current = pref || { deviceId: '', label: '' };
  try {
    const device = await resolveDevice(pref);
    const audio = device ? { ...AUDIO, deviceId: { exact: device.deviceId } } : AUDIO;
    stream = await navigator.mediaDevices.getUserMedia({ audio });
    activeId = device ? device.deviceId : '';
    ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.audioWorklet.addModule('worklet.js');
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'chunk-processor');
    node.port.onmessage = (e) => api.audio(e.data);
    source.connect(node);
    // Not connected to the speakers: nothing is played back.
    api.status({
      ok: true,
      label: stream.getAudioTracks()[0]?.label || '',
      // The chosen mic isn't plugged in, so we fell back to the default.
      missing: device === undefined ? pref.label || 'Selected microphone' : null,
    });
    // Labels are only filled in once permission is granted, so refresh now.
    sendDevices();
  } catch (error) {
    await stop();
    api.status({ ok: false, error: `${error.name}: ${error.message}` });
  }
}

async function stop() {
  if (stream) stream.getTracks().forEach((t) => t.stop()); // releases the mic (and its indicator)
  stream = null;
  current = null;
  activeId = '';
  if (ctx) await ctx.close().catch(() => {});
  ctx = null;
}

navigator.mediaDevices.addEventListener('devicechange', async () => {
  await sendDevices();
  // A device was plugged in or out. Reopen only if that changes which mic
  // we should be on: the chosen one came back, or the open one vanished.
  if (!stream) return;
  const pref = current;
  const device = await resolveDevice(pref);
  const wantId = device ? device.deviceId : '';
  const ended = stream.getAudioTracks().every((t) => t.readyState === 'ended');
  if (wantId !== activeId || ended) {
    await stop();
    await start(pref);
  }
});

api.onCommand(({ cmd, device }) => {
  if (cmd === 'start') start(device);
  else if (cmd === 'list') sendDevices();
  else stop();
});
api.ready();
sendDevices();
