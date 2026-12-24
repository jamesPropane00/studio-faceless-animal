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
probe.load = () => {};
let revoked = false;
const exportContext = vm.createContext({
  document: { createElement: () => probe },
  URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL: () => { revoked = true; } },
  setTimeout, clearTimeout,
});
vm.runInContext(script.slice(validateStart, validateEnd), exportContext);
(async () => {
  await assert.rejects(exportContext.validateRenderedVideo({size: 110}, 3), /incomplete video/);
  await assert.doesNotReject(exportContext.validateRenderedVideo({size: 12000}, 3));
  assert(revoked, 'temporary playback URL must be revoked');
  probe.duration = 0.1;
  await assert.rejects(exportContext.validateRenderedVideo({size: 12000}, 3), /ended before/);
  assert(script.indexOf('await validateRenderedVideo(videoBlob') < script.indexOf("rememberExport(videoBlob, 'video'"));
  assert(script.includes('captureContext.drawImage(exportCanvas, 0, 0)'));
  assert(script.includes('track.requestFrame()'));
  assert(script.includes('await validateRenderedVideo(compressed, STATE.duration)'));
  console.log('Header-only export rejection, decoded-media validation and publication guards passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
