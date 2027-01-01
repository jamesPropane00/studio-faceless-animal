// Run: node tests/canvas-local-editor.test.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'canvas.html'), 'utf8');
const script = html.match(/<script>\s*\/\/ ─+[\s\S]+?<\/script>/)[0].replace(/^<script>/, '').replace(/<\/script>$/, '');
new vm.Script(script); // syntax-check the full inline script
const start = script.indexOf('    function clipAudioGain');
const end = script.indexOf('    let editorAudio', start);
assert(start >= 0 && end > start);
const context = vm.createContext({});
vm.runInContext(script.slice(start, end), context);
const clip = { startTime: 2, duration: 4, volume: 0.8, fadeIn: 1, fadeOut: 1 };
assert.equal(context.clipAudioGain(clip, 2), 0);
assert.equal(context.clipAudioGain(clip, 2.5), 0.4);
assert.equal(context.clipAudioGain(clip, 4), 0.8);
assert.equal(context.clipAudioGain(clip, 5.5), 0.4);
assert.equal(context.clipAudioGain(clip, 6), 0);
assert.equal(context.clipAudioGain({ ...clip, muted: true }, 4), 0);
assert(script.includes('const TV_EDITOR_LIMIT = 20 * 1024 * 1024;'));
assert(script.includes('const LOCAL_PROJECT_LIMIT = 250 * 1024 * 1024;'));
assert(script.includes('if (toBoard && !toTv)'));
assert(!html.includes('id="postToBoard" type="checkbox" checked'));
assert(script.includes("mix.destination.stream.getAudioTracks().forEach"));
console.log('Canvas syntax, gain/fade/mute and local-first publishing path checks passed.');

// Reproduce the header-only download and reject it before an export is cached.
const validateStart = script.indexOf('    function waitForMedia');
const validateEnd = script.indexOf('    async function startExport', validateStart);
const probe = new EventTarget();
probe.readyState = 2;
probe.videoWidth = 1080;
probe.videoHeight = 1920;
probe.duration = 3;
probe.seeking = false;
probe.currentTime = 0;
probe.removeAttribute = () => {};
probe.setAttribute = () => {};
probe.style = {};
probe.remove = () => {};
probe.pause = () => {};
probe.load = () => {};
probe.seekable = {length: 1, start: () => 0, end: () => 3};
let revoked = false;
const exportContext = vm.createContext({
  document: { createElement: () => probe, body: { appendChild() {} } },
  URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL: () => { revoked = true; } },
  setTimeout, clearTimeout, setInterval, clearInterval,
});
const decodeStart = script.indexOf('    function mediaErrorDetail');
const decodeEnd = script.indexOf('    let ffmpegInstance', decodeStart);
vm.runInContext(script.slice(decodeStart, decodeEnd) + script.slice(validateStart, validateEnd), exportContext);
vm.runInContext(script.slice(script.indexOf('    function clipSourceTime'), script.indexOf('    function isTimedFeatureActive')), exportContext);
const video = { id: 'v', type: 'video', src: 'blob:fixture', startTime: 1, duration: 2, trimStart: 4, speed: 2, label: 'street' };
const frame = { readyState: 2, videoWidth: 320, videoHeight: 180, currentTime: 4, seeking: false };
const sample = exportContext.captureGuard(30, 0);
const check = (ms, t) => sample(ms, t, [video], { v: frame });
assert.equal(check(0, 0), true); // no active video; static images remain allowed
assert.equal(check(30, 1), true);
frame.seeking = true;
assert.equal(check(60, 1.03), false);
frame.seeking = false;
frame.readyState = 1;
assert.equal(check(90, 1.06), false);
frame.readyState = 2;
frame.currentTime = 4.2;
assert.equal(check(130, 1.1), true);
assert.equal(check(160, 1.13), true); // multiple samples of a low-fps source
assert.equal(check(200, 1.3), false); // wrong frame after a speed/trim change
assert.throws(() => check(520, 1.49), /fell behind/);
const stalledClock = exportContext.captureGuard(24, 0);
const slow = { ...video, speed: 0.5, startTime: 0 };
frame.currentTime = 4;
for (const ms of [0, 100, 200, 300]) assert(stalledClock(ms, ms / 1000, [slow], { v: frame }));
assert.throws(() => stalledClock(360, 0.36, [slow], { v: frame }), /stalled: street/);
const transitions = exportContext.captureGuard(30, 0);
assert(transitions(0, 1, [video], { v: frame }));
assert(transitions(200, 3, [video], {})); // clip has ended
assert(transitions(400, 4, [{ ...video, startTime: 4 }], { v: frame }));
assert.throws(() => transitions(450, 4.05, [video, { ...video, id: 'b', startTime: 4 }], { b: {error: {code: 3}} }), /decoding failed/);
assert(script.indexOf('if (canCapture(performance.now()') < script.indexOf('          captureFrame();'));
console.log('Capture guard: trim, speed, seeking, decode errors, frame gaps, stalled clocks and clip changes passed.');
(async () => {
  await assert.rejects(exportContext.validateRenderedVideo({size: 110}, 3), /incomplete video/);
  await assert.doesNotReject(exportContext.validateRenderedVideo({size: 12000}, 3));
  assert(revoked, 'temporary playback URL must be revoked');
  // Readiness can move without a loadeddata event, e.g. data-saver or
  // a late listener. Playback fallback must decode before resolving.
  const cold = new EventTarget();
  cold.readyState = 1; cold.videoWidth = 0; cold.videoHeight = 0;
  cold.paused = true; cold.muted = false;
  cold.play = () => { setTimeout(() => { cold.readyState = 2; cold.videoWidth = 320; cold.videoHeight = 180; }, 70); return Promise.resolve(); };
  cold.pause = () => {};
  await exportContext.ensureDecodedMedia(cold, 'video', 'Cold source');
  assert.equal(cold.muted, false);
  assert.equal(cold.videoWidth, 320);
  const rejected = new EventTarget();
  rejected.readyState = 1;
  rejected.error = { code: 3 };
  await assert.rejects(exportContext.waitForMedia(rejected, 'loadeddata', () => false, 100, 'Source test'), /Source test.*decode failed/);
  const stalled = new EventTarget();
  stalled.readyState = 1;
  await assert.rejects(exportContext.waitForMedia(stalled, 'loadeddata', () => false, 75, 'Source stalled'), /Source stalled: timed out/);
  // Recorder WebM without a seekable range must play through target.
  probe.seekable = {length: 0};
  probe.currentTime = 0;
  probe.play = () => { setTimeout(() => { probe.currentTime = 2.6; }, 75); return Promise.resolve(); };
  await assert.doesNotReject(exportContext.validateRenderedVideo({ size: 12000 }, 3));
  assert.equal(probe.currentTime, 2.6);
  probe.seekable = {length: 1, start: () => 0, end: () => 3};
  probe.duration = 0.1;
  await assert.rejects(exportContext.validateRenderedVideo({size: 12000}, 3), /ended before/);
  assert(script.indexOf('await validateRenderedVideo(videoBlob') < script.indexOf("rememberExport(videoBlob, 'video'"));
  assert(script.includes('captureContext.drawImage(exportCanvas, 0, 0)'));
  assert(script.includes('track.requestFrame()'));
  assert(script.includes('await validateRenderedVideo(compressed, STATE.duration)'));
  console.log('Header-only export rejection, decoded-media validation and publication guards passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
