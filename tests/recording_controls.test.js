import {test} from 'node:test';
import {getEventListeners} from 'node:events';
import assert from 'node:assert/strict';
import {MEMORY_BUFFER_LIMIT_BYTES, VideoRecorder} from '../src/recording/recorder.js';
import {drainSink, FakeMediaRecorder, installRecorderEnv, recordableCanvas} from './recorder/fixture.js';
import {installConsoleCapture} from './helpers/fake_console.js';
import {fakeElement, stashGlobals} from './helpers/fake_dom.js';
import {fakeGui} from './helpers/fake_gui.js';
import {fakeScheduler} from './helpers/fake_timers.js';
import {createRecordingControls} from '../src/recording/recording_controls.js';
import {createApplyNotice} from '../src/ui/apply_notice.js';

/**
 * Recorder double that fires the start and format-fallback hooks.
 * @param {?string} [refusedAs] - Container extension the browser substitutes,
 *   reported through onFormatFallback after the start toggle.
 * @param {boolean} [deferStart] - Waits for a simulated picker after toggling.
 * @returns {Object} The recorder double.
 */
function fakeRecorder(refusedAs = null, deferStart = false) {
  return {
    isRecording: false,
    starting: false,
    elapsedSeconds: 0,
    elapsedFormatted: '0:00',
    toggle() {
      this.isRecording = !this.isRecording;
      this.starting = this.isRecording && deferStart;
      if (this.isRecording && !this.starting) this.onStarted();
      if (this.isRecording && refusedAs) queueMicrotask(() => this.onFormatFallback(refusedAs));
      if (this.starting) this.onStarting('picker');
      return this.isRecording;
    },
  };
}

/**
 * The recording controls over fakes, with the pieces a case drives and reads.
 * @param {{labelAxes?: boolean, showNotice?: (message: string, gesture?: object) => void}}
 *   [options] - Driver label state and optional notice sink.
 * @returns {Object} The controls, the attach step, and the surfaces they write.
 */
function recordingRig({ labelAxes = false, showNotice } = {}) {
  const canvasEl = fakeElement('div');
  const doc = {
    defaultView: new EventTarget(),
    createElement: (tag) => fakeElement(tag),
    getElementById: (id) => (id === 'canvas-container' ? canvasEl : null),
  };
  const gui = fakeGui('view');
  const driver = {
    labelAxes, recorder: null, invalidations: 0, steps: 0,
    invalidate() { this.invalidations += 1; },
    stepOnce() { this.steps += 1; },
  };
  const notices = [];
  let recorder = null;
  const controls = createRecordingControls({
    doc,
    gui,
    driver,
    getRecorder: () => recorder,
    getEffect: () => 'IslamicStars',
    showNotice: showNotice ?? ((message) => notices.push(message)),
  });
  const folder = gui.folders.find((f) => f.namespace === 'Recording');
  return {
    controls,
    driver,
    notices,
    canvasEl,
    win: doc.defaultView,
    button: folder.ctrl('record'),
    resolution: folder.ctrl('recResolution'),
    settings: folder.ctrl('recQuality').object,
    attach(fake) {
      recorder = fake;
      controls.attach(fake);
      return fake;
    },
    disposeRecorder() {
      recorder.dispose();
      recorder = null;
    },
  };
}

for (const povFidelity of [false, true]) test(`recording discloses sweep sampling when POV fidelity is ${povFidelity}`, () => {
  const rig = recordingRig();
  rig.driver.povFidelity = povFidelity;
  rig.attach(fakeRecorder());
  rig.button.object.record();
  assert.equal(rig.notices.at(-1).includes('the sweep animation samples only the beginning'), povFidelity);
  rig.button.object.record();
  assert.equal(rig.notices.at(-1).includes('the sweep animation samples only the beginning'), false);
});

test('recording resolution sets the recorder target height', () => {
  const rig = recordingRig();
  const recorder = rig.attach(fakeRecorder());
  for (const [label, height] of [['720p', 720], ['1080p', 1080], ['Native', null]]) {
    assert.ok(rig.resolution.args[0].includes(label));
    rig.resolution.setValue(label);
    assert.equal(recorder.targetHeight, height);
  }
});

test('attaching a recorder enables the toggle and replays its selected format', () => {
  const rig = recordingRig({ labelAxes: true });
  assert.equal(rig.button.enabled, false,
    'there is no recorder to start until the module load builds one');
  rig.settings.recFormat = 'MP4';

  const recorder = rig.attach(fakeRecorder('webm'));

  assert.equal(rig.button.enabled, true);
  assert.equal(recorder.format, 'mp4',
    'a format chosen before the load must replay into the recorder it built');
  assert.equal(rig.driver.recorder, recorder,
    'the driver captures through the recorder, so it must be handed it');
});

async function fallbackRecordingRig() {
  const rig = recordingRig({labelAxes: true});
  rig.settings.recFormat = 'MP4';
  const recorder = rig.attach(fakeRecorder('webm'));
  const invalidationsBeforeStart = rig.driver.invalidations;
  rig.button.object.record();
  const starts = rig.notices.filter(text => text.startsWith('Recording started.')).length;
  await Promise.resolve();
  return {rig, recorder, starts, invalidationsBeforeStart};
}

for (const paused of [false, true]) test(`recording discloses idle capture when paused is ${paused}`, () => {
  const rig = recordingRig();
  rig.driver.paused = paused;
  rig.attach(fakeRecorder());
  rig.button.object.record();
  assert.match(rig.notices.at(-1), /^Recording started\./);
  assert.equal(rig.notices.at(-1).includes('Playback is paused'), paused);
});

test('recording start announces the settled container and overlay omissions', async () => {
  const {rig, starts, invalidationsBeforeStart} = await fallbackRecordingRig();
  assert.equal(starts, 1);
  assert.match(rig.notices.at(-1), /^Recording started\./,
    'the tint, the readout and the label are visual; the notice is what a '
    + 'screen-reader user gets');
  assert.match(rig.notices.at(-1), /MP4 is unsupported in this browser/,
    'on Firefox an MP4 request records WebM, which reaches the user as nothing '
    + 'at all without this');
  assert.match(rig.notices.at(-1), /Axis labels are page overlays/,
    'the labels are page overlays, not canvas pixels, so the file will not '
    + 'carry what the user can see');
  assert.equal(rig.canvasEl.classList.contains('recording'), true);
  assert.equal(rig.button.label, '\u25a0 Stop');
  assert.ok(rig.driver.invalidations > invalidationsBeforeStart,
    'a session suppresses the PiP, so the scene must be redrawn without it');
});

test('recording ticks refresh the whole-second duration overlay', async () => {
  const {rig, recorder} = await fallbackRecordingRig();
  const overlay = rig.canvasEl.children.find((el) => el.className === 'rec-duration');
  assert.equal(overlay.style.display, '');
  recorder.elapsedSeconds = 3.4;
  recorder.elapsedFormatted = '0:03';
  rig.controls.tick();
  assert.equal(overlay.textContent, '0:03');
  recorder.elapsedSeconds = 4.1;
  recorder.elapsedFormatted = '0:04';
  rig.controls.tick();
  assert.equal(overlay.textContent, '0:04');
  rig.button.object.record();
  assert.equal(overlay.style.display, 'none');
});

test('an unsolicited recorder stop clears the recording presentation', () => {
  const rig = recordingRig();
  const recorder = rig.attach(fakeRecorder());
  rig.button.object.record();
  recorder.isRecording = false;
  recorder.onStopped();
  assert.equal(rig.notices.at(-1), 'Recording stopped.');
  assert.equal(rig.canvasEl.classList.contains('recording'), false);
  assert.equal(rig.button.$button.getAttribute('aria-label'), 'Record (start recording)');
});

for (const paused of [false, true]) test(`encoder startup prompts to resume when paused is ${paused}`, (t) => {
  t.after(installRecorderEnv());
  FakeMediaRecorder.deferStart = true;
  const rig = recordingRig();
  rig.driver.paused = paused;
  const rec = rig.attach(new VideoRecorder(recordableCanvas()));
  rig.button.object.record();
  if (paused) assert.match(rig.notices.at(-1), /resume/i);
  else assert.doesNotMatch(rig.notices.at(-1), /resume/i);
  rec.dispose();
});

for (const state of ['inactive', 'paused']) {
  test(`queued format fallback respects an encoder that is already ${state}`, async (t) => {
    t.after(installRecorderEnv());
    t.after(installConsoleCapture('warn').restore);
    FakeMediaRecorder.deferStart = true;
    FakeMediaRecorder.isTypeSupported = () => false;
    FakeMediaRecorder.defaultMimeType = 'video/webm';
    const rig = recordingRig();
    rig.settings.recFormat = 'MP4';
    const rec = rig.attach(new VideoRecorder(recordableCanvas()));
    rig.button.object.record();
    const encoder = rec.mediaRecorder;
    assert.equal(rig.notices.at(-1), 'Starting video encoder\u2026');
    if (state === 'inactive') rig.button.object.record();
    else encoder.pause();
    await Promise.resolve();
    encoder.fireStart();
    if (state === 'inactive') assert.match(rig.notices.at(-1), /encoder had not started.*nothing was saved/);
    else assert.match(rig.notices.at(-1), /MP4 is unsupported/);
    rec.dispose();
  });
}

test('stopping during encoder startup warns about the selected file without opening it', async (t) => {
  t.after(installRecorderEnv());
  FakeMediaRecorder.deferStart = true;
  FakeMediaRecorder.stopData = { size: 7 };
  let opened = false;
  globalThis.showSaveFilePicker = async () => ({
    createWritable() { opened = true; },
  });
  const rig = recordingRig();
  const rec = rig.attach(new VideoRecorder(recordableCanvas()));
  rig.button.object.record();
  assert.equal(rig.notices.at(-1), 'Choose a file to start recording.');
  await drainSink();
  assert.equal(rig.notices.at(-1), 'Starting video encoder\u2026');
  const encoder = rec.mediaRecorder;
  rec.captureFrame();
  rig.button.object.record();
  encoder.onstop();
  await drainSink();
  assert.equal(opened, false);
  assert.match(rig.notices.at(-1), /encoder had not started.*nothing was saved\. The selected file may be empty\.$/);
  assert.equal(rig.canvasEl.classList.contains('recording'), false);
});

for (const selected of [true, false]) test('aborting encoder startup '
  + (selected ? 'warns about the selected file' : 'omits the file warning after Downloads fallback'), async (t) => {
  t.after(installRecorderEnv());
  t.after(installConsoleCapture('error').restore);
  FakeMediaRecorder.deferStart = true;
  globalThis.showSaveFilePicker = async () => {
    if (!selected) throw new Error('picker unavailable');
    return {};
  };
  const rig = recordingRig();
  const rec = rig.attach(new VideoRecorder(recordableCanvas()));
  rig.button.object.record();
  await drainSink();
  const encoder = rec.mediaRecorder;
  rec.abort('WebGL context lost.');
  encoder.onstop();
  await drainSink();
  assert.equal(rig.notices.at(-1), 'Recording failed to start: WebGL context lost.'
    + (selected ? ' The selected file may be empty.' : ''));
});

test('the unload prompt lasts through recording and encoder flush', () => {
  const rig = recordingRig();
  const recorder = rig.attach(fakeRecorder());
  const listeners = () => getEventListeners(rig.win, 'beforeunload');
  assert.equal(listeners().length, 0);
  rig.button.object.record();
  assert.equal(listeners().length, 1);
  assert.equal(rig.win.dispatchEvent(new Event('beforeunload', {cancelable: true})), false);

  recorder.finishing = true;
  rig.button.object.record();
  assert.equal(listeners().length, 1);
  recorder.finishing = false;
  recorder.onStopped();
  assert.equal(listeners().length, 0);

  rig.button.object.record();
  rig.button.object.record();
  assert.equal(listeners().length, 0);
  rig.button.object.record();
  rig.controls.removeOverlay();
  assert.equal(listeners().length, 0);
});

function deferredSaveRig(t) {
  t.after(installRecorderEnv());
  const commits = [];
  globalThis.showSaveFilePicker = async () => ({
    name: 'take.mp4',
    createWritable: async () => ({
      write: async () => {},
      close: () => new Promise((resolve) => { commits.push(resolve); }),
    }),
  });
  const rig = recordingRig();
  const rec = rig.attach(new VideoRecorder(recordableCanvas()));
  const prompts = () => getEventListeners(rig.win, 'beforeunload').length;
  return { rig, rec, prompts, commits };
}

test('the unload prompt survives engine teardown until the file is committed', async (t) => {
  const { rig, rec, prompts, commits } = deferredSaveRig(t);
  rig.button.object.record();
  await drainSink();
  rec.captureFrame();
  const encoder = rec.mediaRecorder;
  encoder.ondataavailable({ data: { size: 10 } });
  rig.disposeRecorder();
  rig.controls.removeOverlay();
  assert.equal(prompts(), 1);
  encoder.onstop();
  await drainSink();
  assert.equal(commits.length, 1);
  assert.equal(prompts(), 1);
  commits[0]();
  await drainSink();
  assert.equal(prompts(), 0);
});

for (const flush of ['immediate', 'delayed']) {
  test(`the unload prompt outlasts a stop with ${flush} data until the file is committed`, async (t) => {
    const { rig, rec, prompts, commits } = deferredSaveRig(t);
    const recordTake = async () => {
      rig.button.object.record();
      await drainSink();
      rec.captureFrame();
      const encoder = rec.mediaRecorder;
      if (flush === 'immediate') encoder.ondataavailable({ data: { size: 10 } });
      rig.button.object.record();
      assert.equal(prompts(), 1);
      if (flush === 'delayed') encoder.ondataavailable({ data: { size: 10 } });
      encoder.onstop();
      await drainSink();
    };

    await recordTake();
    assert.equal(prompts(), 1);
    await recordTake();
    assert.equal(commits.length, 2);
    commits[0]();
    await drainSink();
    assert.equal(prompts(), 1);
    commits[1]();
    await drainSink();
    assert.equal(prompts(), 0);
  });
}

test('the unload prompt is released when a save throws', async (t) => {
  t.after(installRecorderEnv());
  const rig = recordingRig();
  const rec = rig.attach(new VideoRecorder(recordableCanvas()));
  rec.openSink = () => ({ write() {}, finish() { throw new Error('save refused'); } });
  rig.button.object.record();
  const encoder = rec.mediaRecorder;
  rig.button.object.record();
  assert.throws(() => encoder.onstop(), /save refused/);
  await drainSink();
  assert.equal(getEventListeners(rig.win, 'beforeunload').length, 0);
});

test('the record toggle keeps focus and refuses a restart until the encoder flushes', (t) => {
  t.after(installRecorderEnv());
  const rig = recordingRig();
  const button = rig.button.$button;
  const body = fakeElement('body', { connected: true });
  const doc = Object.assign(globalThis.document, { body, activeElement: body });
  body.appendChild(rig.button.domElement);
  const rec = rig.attach(new VideoRecorder(recordableCanvas()));
  rec.download = () => {};
  rig.button.object.record();
  rec.captureFrame();
  button.focus();
  rig.button.object.record();
  assert.equal(rig.notices.at(-1), 'Finishing recording\u2026');
  assert.equal(rig.button.label, 'Finishing\u2026');
  assert.equal(button.getAttribute('aria-label'), 'Finishing recording');
  assert.equal(button.getAttribute('aria-disabled'), 'true');
  assert.equal(doc.activeElement, button);
  assert.equal(rig.canvasEl.classList.contains('recording'), false);

  const notices = rig.notices.length;
  rig.button.object.record();
  assert.equal(rig.notices.length, notices);
  assert.equal(rec.finishing, true);
  assert.equal(rec.starting, false);
  rec.mediaRecorder.ondataavailable({ data: { size: 10 } });
  rec.mediaRecorder.onstop();
  assert.equal(rig.notices.at(-1), 'Recording stopped.');
  assert.equal(button.getAttribute('aria-disabled'), null);
  assert.equal(doc.activeElement, button);
  assert.equal(button.getAttribute('aria-label'), 'Record (start recording)');
});

test('a failed buffered save is the last notice after a finishing stop', (t) => {
  t.after(installRecorderEnv());
  const errors = installConsoleCapture('error');
  t.after(() => errors.restore());
  const rig = recordingRig();
  const rec = rig.attach(new VideoRecorder(recordableCanvas()));
  rec.download = () => { throw new Error('object URL refused'); };
  rig.button.object.record();
  rec.captureFrame();
  rig.button.object.record();
  assert.equal(rec.finishing, true);
  const encoder = rec.mediaRecorder;
  encoder.ondataavailable({ data: { size: 10 } });
  encoder.onstop();
  assert.match(rig.notices.at(-1), /^Recording save failed for IslamicStars_.*could not be saved/);
  assert.equal(rig.button.$button.getAttribute('aria-disabled'), null);
});

test('stopping a session clears its recording presentation', async () => {
  const {rig} = await fallbackRecordingRig();
  const invalidationsBeforeStop = rig.driver.invalidations;
  rig.button.object.record();

  assert.equal(rig.notices.at(-1), 'Recording stopped.',
    'a stale fallback detail must not be appended to the stop of a session '
    + 'that encoded fine');
  assert.equal(rig.canvasEl.classList.contains('recording'), false);
  assert.equal(rig.button.label, '\u25cf Record');
  assert.ok(rig.driver.invalidations > invalidationsBeforeStop, 'the stop brings the PiP back');
  assert.equal(rig.driver.steps, 0, 'recording controls redraw without advancing the effect');
});

test('overlay teardown clears a restarted recording presentation', async () => {
  const {rig} = await fallbackRecordingRig();
  rig.button.object.record();
  rig.button.object.record();
  assert.equal(rig.canvasEl.classList.contains('recording'), true);
  rig.controls.removeOverlay();
  assert.equal(rig.canvasEl.classList.contains('recording'), false);
  assert.equal(rig.canvasEl.children.length, 0,
    'the overlay belongs to the controls, so the page teardown drops it');
});

for (const failure of ['error', 'empty']) test(`synchronous stop ${failure} notice survives the toggle`, () => {
  const rig = recordingRig();
  const recorder = rig.attach(fakeRecorder());
  rig.button.object.record();
  recorder.toggle = () => {
    if (failure === 'error') recorder.onError(new Error('encoder died'));
    else recorder.onEmptySession();
    return false;
  };
  rig.button.object.record();
  assert.match(rig.notices.at(-1), failure === 'error' ? /encoder died/ : /the encoder produced no data/);
  assert.equal(rig.canvasEl.classList.contains('recording'), false);
});

test('Save dialog notices wait for the encoder before announcing recording', () => {
  const rig = recordingRig({labelAxes: true});
  const recorder = rig.attach(fakeRecorder(null, true));
  rig.button.object.record();
  assert.equal(rig.notices.at(-1), 'Choose a file to start recording.');
  recorder.starting = false;
  recorder.onStarted();
  assert.match(rig.notices.at(-1), /^Recording started\./);
  assert.match(rig.notices.at(-1), /Axis labels are page overlays/);
  recorder.onFormatFallback('webm');
  assert.match(rig.notices.at(-1), /^Recording started\./);
  assert.doesNotMatch(rig.notices.at(-1), /rename it/);
});

function startWithPicker(t) {
  t.after(stashGlobals('showSaveFilePicker'));
  globalThis.showSaveFilePicker = () => {};
  const rig = recordingRig();
  const recorder = rig.attach(fakeRecorder(null, true));
  rig.button.object.record();
  return { recorder, notices: rig.notices };
}

test('format fallback tells picker users how to rename the .video file', (t) => {
  const { recorder, notices } = startWithPicker(t);
  recorder.starting = false;
  recorder.onStarted();
  recorder.onFormatFallback('webm');
  assert.match(notices.at(-1), /\.video, rename it to \.webm/);
});

test('recording start preserves the picker fallback and memory limit', (t) => {
  const { recorder, notices } = startWithPicker(t);
  recorder.onSaveFallback(new Error('Saving to Downloads instead.'));
  recorder.starting = false;
  recorder.onStarted();
  assert.match(notices.at(-1), /^Recording started.*Saving to Downloads instead/);
  assert.match(notices.at(-1), /Recordings saved to Downloads can be up to [\d.]+ MB/);
});

test('a previous file fallback leaves the new recording start notice alone', (t) => {
  const { recorder, notices } = startWithPicker(t);
  recorder.onSaveFallback(new Error('Saving to Downloads instead.'), 'first.mp4');
  assert.match(notices.at(-1), /Previous recording \(first\.mp4\): Saving to Downloads instead/);
  recorder.starting = false;
  recorder.onStarted();
  assert.match(notices.at(-1), /^Recording started\./);
  assert.doesNotMatch(notices.at(-1), /Downloads|MB/);
});

test('file-open fallback after recording starts announces the memory limit', () => {
  const rig = recordingRig();
  const recorder = rig.attach(fakeRecorder(null, true));
  rig.button.object.record();
  recorder.starting = false;
  recorder.onStarted();
  recorder.onSaveFallback(new Error('Saving to Downloads instead.'));
  assert.match(rig.notices.at(-1), /^Saving to Downloads instead\. .*up to [\d.]+ MB/);
});

test('a recorder fault reports its reason and stops offering to stop', () => {
  const rig = recordingRig();
  const recorder = rig.attach(fakeRecorder());

  recorder.onError(new Error('the encoder died'));
  assert.equal(rig.notices.at(-1), 'Recording failed to start: the encoder died',
    'the hook also fires for a start that never produced a session, where '
    + '"Recording stopped" names something that never happened');

  rig.button.object.record();
  recorder.onError(new Error('the encoder died'));

  assert.equal(rig.notices.at(-1), 'Recording stopped: the encoder died');
  assert.equal(rig.canvasEl.classList.contains('recording'), false,
    'the session is already gone: the button must stop offering to stop it');
  assert.equal(rig.button.label, '\u25cf Record');
});

test('an encoder fault after Stop is reported as a stopped recording', () => {
  const rig = recordingRig();
  const recorder = rig.attach(fakeRecorder());
  rig.button.object.record();
  rig.button.object.record();
  recorder.onError(new Error('the final chunk exceeded the limit'));
  assert.equal(rig.notices.at(-1), 'Recording stopped: the final chunk exceeded the limit');
});

test('a Save dialog start failure is reported before recording begins', () => {
  const rig = recordingRig();
  const recorder = rig.attach(fakeRecorder(null, true));
  rig.button.object.record();
  recorder.starting = false;
  recorder.onError(new Error('encoder could not start'));
  assert.equal(rig.notices.at(-1), 'Recording failed to start: encoder could not start');
  assert.equal(rig.canvasEl.classList.contains('recording'), false);
  assert.equal(rig.button.label, '\u25cf Record');
});

test('empty recording notices explain the missing file and preserve prior errors', () => {
  const rig = recordingRig();
  const recorder = rig.attach(fakeRecorder());
  rig.button.object.record();
  rig.button.object.record();
  recorder.onEmptySession();
  assert.equal(rig.notices.at(-1), 'Recording stopped: the encoder produced no data, so nothing was saved.');
  rig.button.object.record();
  recorder.onError(new Error('encoder died'));
  const error = rig.notices.at(-1);
  recorder.onEmptySession();
  assert.equal(rig.notices.at(-1), error);
});

test('recorder notices name only typed causes', () => {
  const rig = recordingRig();
  const recorder = rig.attach(fakeRecorder());

  recorder.onSaveFallback(new Error('saving to Downloads instead.'));
  assert.equal(rig.notices.at(-1), 'saving to Downloads instead.');

  rig.button.object.record();
  recorder.onError(new DOMException('disk full', 'QuotaExceededError'));
  assert.equal(rig.notices.at(-1), 'Recording stopped: QuotaExceededError: disk full');
});

test('repeated edits to a recording setting keep the live-region text stable until expiry', () => {
  const body = fakeElement('div');
  body.matches = () => false;
  const text = fakeElement('span');
  body.append(text);
  const timer = fakeScheduler();
  const notice = createApplyNotice({
    doc: {
      getElementById: (id) => ({ 'apply-notice-body': body, 'apply-notice-text': text })[id],
    },
    schedule: timer.schedule,
    cancel: timer.cancel,
  });
  const rig = recordingRig({ showNotice: (message, gesture) => notice.show(message, 'record', gesture) });
  const recorder = rig.attach(fakeRecorder());
  rig.button.object.record();

  rig.settings.recQuality = 17;
  const bitrateNotice = text.textContent;
  assert.match(bitrateNotice, /bitrate change applies to the next recording/);
  rig.settings.recQuality = 18;
  assert.equal(text.textContent, bitrateNotice);
  rig.settings.recQuality = 19;
  assert.equal(recorder.bitrateMbps, 19);
  assert.equal(text.textContent, bitrateNotice);

  timer.fire();
  assert.equal(text.textContent, '');
  rig.settings.recQuality = 20;
  assert.equal(text.textContent, bitrateNotice);
  rig.settings.recFormat = 'MP4';
  assert.match(text.textContent, /format change applies to the next recording/);
});

test('deferred start notices use the bitrate and format selected at Record', () => {
  const rig = recordingRig();
  const recorder = rig.attach(fakeRecorder(null, true));
  rig.settings.recQuality = 10;
  rig.settings.recFormat = 'MP4';
  rig.button.object.record();
  rig.settings.recQuality = 2;
  rig.settings.recFormat = 'Auto';

  recorder.onStarted();
  const seconds = Math.floor(MEMORY_BUFFER_LIMIT_BYTES * 8 / 10_000_000);
  assert.ok(rig.notices.at(-1).includes(`about ${seconds} seconds`));
  recorder.onFormatFallback('webm');
  assert.match(rig.notices.at(-1), /MP4 is unsupported in this browser/);
});

test('recording memory notices follow the selected bitrate', () => {
  const rig = recordingRig();
  rig.attach(fakeRecorder());
  rig.settings.recQuality = 10;
  rig.button.object.record();
  const first = rig.notices.at(-1).match(/up to ([\d.]+) MB.*about (\d+) seconds/);
  assert.ok(first, rig.notices.at(-1));
  assert.ok(Number(first[1]) > 0);
  rig.button.object.record();
  rig.settings.recQuality = 20;
  rig.button.object.record();
  const second = rig.notices.at(-1).match(/up to ([\d.]+) MB.*about (\d+) seconds/);
  assert.ok(second, rig.notices.at(-1));
  assert.equal(second[1], first[1]);
  assert.equal(Number(second[2]), Math.floor(Number(first[2]) / 2));
});

test('a completed recording save failure preserves the current recording controls', () => {
  const rig = recordingRig();
  const recorder = rig.attach(fakeRecorder());
  rig.button.object.record();
  recorder.onSaveError(new Error('file commit failed'), 'previous.webm');
  assert.equal(rig.notices.at(-1), 'Recording save failed for previous.webm: file commit failed');
  assert.equal(recorder.isRecording, true);
  assert.equal(rig.canvasEl.classList.contains('recording'), true);
  assert.equal(rig.button.label, '\u25a0 Stop');
});
