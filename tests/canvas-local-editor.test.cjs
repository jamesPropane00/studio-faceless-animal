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