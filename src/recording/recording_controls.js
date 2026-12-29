/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * The Recording panel: the folder and its settings, the record toggle, and the
 * duration overlay the frame loop writes.
 */

import { DEFAULT_BITRATE_MBPS, MEMORY_BUFFER_LIMIT_BYTES } from "./recorder.js";
import { createRecordingSettings } from "./recording_settings.js";
import { errorDetail } from "../shared/banner.js";

/**
 * @param {unknown} err - Value a recorder hook received.
 * @returns {string} The bare message for a plain `Error`, else `errorDetail`.
 */
function recorderReason(err) {
  return err instanceof Error && err.name === 'Error'
    ? err.message : errorDetail(err);
}

/**
 * Build the recording controls: the Recording folder and its settings, the
 * record toggle, and the duration overlay the frame loop writes. The recorder
 * does not exist yet; attach() hands it over once built.
 *
 * @param {Object} deps - Injected app collaborators.
 * @param {Document} deps.doc - Document the duration overlay mounts into.
 * @param {{addFolder: (title: string) => *}} deps.gui - The global GUI root the
 *   folder is added under.
 * @param {Pick<import('../renderer/driver.js').Daydream, 'labelAxes'|'povFidelity'|'paused'|'recorder'|'invalidate'>} deps.driver -
 *   Axis-label, POV-fidelity and playback state, recorder handle and preview invalidation.
 * @param {() => import("./recorder.js").VideoRecorder|null} deps.getRecorder - Reads the live recorder, null until
 *   the module load resolves.
 * @param {() => string} deps.getEffect - Names the effect a session records.
 * @param {(message: string, gesture?: object) => void} deps.showNotice -
 *   Owner-tagged sink for session, setting and fault notices.
 * @returns {{attach: (recorder: import("./recorder.js").VideoRecorder) => void, tick: () => void,
 *   removeOverlay: () => void}} The post-load hookup, the per-frame duration
 *   readout, and the overlay release.
 */
export function createRecordingControls({
  doc,
  gui,
  driver,
  getRecorder,
  getEffect,
  showNotice,
}) {
  /** @type {Record<string, number|null>} */
  const REC_RESOLUTIONS = { 'Native': null, '720p': 720, '1080p': 1080 };
  /** @type {Record<string, "auto"|"mp4"|"webm">} */
  const REC_FORMATS = { 'Auto': 'auto', 'MP4': 'mp4', 'WebM': 'webm' };
  const recordingSettings = createRecordingSettings({ getRecorder, warn: showNotice });
  const recSettings = recordingSettings.settings;
  recordingSettings.define('recQuality', DEFAULT_BITRATE_MBPS, 'bitrate',
    (recorder, v) => { recorder.bitrateMbps = v; });
  recordingSettings.define('recResolution', 'Native', 'resolution',
    (recorder, v) => { recorder.targetHeight = REC_RESOLUTIONS[v]; });
  recordingSettings.define('recFormat', 'Auto', 'format',
    (recorder, v) => { recorder.format = REC_FORMATS[v]; });

  const durationEl = doc.createElement('div');
  durationEl.className = 'rec-duration';
  durationEl.style.display = 'none';
  doc.getElementById('canvas-container')?.appendChild(durationEl);

  /** @type {number|null} */
  let durationSecond = null;

  let recordingShown = false;
  let startPending = false;
  let stopRequested = false;
  let finishing = false;

  let startNotice = '';
  let saveFallbackNotice = '';
  let sessionQuality = DEFAULT_BITRATE_MBPS;
  let sessionFormat = 'Auto';
  let sessionError = false;
  let sessionEmpty = false;

  /** @type {import("./recorder.js").VideoRecorder|null} Saves can outlive the engine host. */
  let attachedRecorder = null;
  const confirmUnload = (/** @type {BeforeUnloadEvent} */ event) => event.preventDefault();
  const allowUnloadOnceSaved = () => {
    if (recordingShown || finishing || attachedRecorder?.unsavedSessions) return;
    doc.defaultView?.removeEventListener('beforeunload', confirmUnload);
  };

  /**
   * Reflects the session state in the canvas styling, duration readout, and record
   * button label.
   * @param {boolean} isRecording - Whether a recording session is now active.
   * @returns {void}
   */
  const showRecording = (isRecording) => {
    durationSecond = null;
    recordingShown = isRecording;
    const canvasEl = doc.getElementById('canvas-container');
    if (isRecording) {
      doc.defaultView?.addEventListener('beforeunload', confirmUnload);
      canvasEl?.classList.add('recording');
      durationEl.style.display = '';
      recordCtrl.name('\u25a0 Stop');
      recordCtrl.$button?.setAttribute('aria-label', 'Stop recording');
    } else {
      allowUnloadOnceSaved();
      startPending = false;
      canvasEl?.classList.remove('recording');
      durationEl.style.display = 'none';
      recordCtrl.name('\u25cf Record');
      recordCtrl.$button?.setAttribute('aria-label', 'Record (start recording)');
    }
    driver.invalidate();
  };

  const memoryLimitNotice = () =>
    ` Recordings saved to Downloads can be up to ${MEMORY_BUFFER_LIMIT_BYTES / 1_000_000} MB`
    + ` (about ${Math.floor(MEMORY_BUFFER_LIMIT_BYTES * 8 / (sessionQuality * 1_000_000))} seconds at this quality).`;

  const announceStarted = () => {
    startPending = false;
    const axisWarning = driver.labelAxes
      ? ' Axis labels are page overlays, not canvas pixels; the recording will not carry them.'
      : '';
    const sweepWarning = driver.povFidelity
      ? ' POV fidelity recordings capture simulation ticks; the sweep animation samples only the beginning of each sweep.'
      : '';
    const pausedWarning = driver.paused
      ? ' Playback is paused; frames are captured only while the effect advances.'
      : '';
    const memoryNotice = saveFallbackNotice || typeof globalThis.showSaveFilePicker !== 'function'
      ? memoryLimitNotice() : '';
    const fallbackNotice = saveFallbackNotice ? ` ${saveFallbackNotice}` : '';
    startNotice = 'Recording started.'
      + `${axisWarning}${sweepWarning}${pausedWarning}${fallbackNotice}${memoryNotice}`;
    showNotice(startNotice);
  };

  const recordState = { record: () => {
    const recorder = getRecorder();
    if (!recorder) {
      console.warn('Recording is unavailable until the rendering engine finishes loading.');
      return;
    }
    if (finishing) return;
    const wasRecording = recordingShown;
    stopRequested = wasRecording;
    if (!wasRecording) {
      sessionQuality = recSettings.recQuality;
      sessionFormat = recSettings.recFormat;
      sessionError = false;
      sessionEmpty = false;
      saveFallbackNotice = '';
    }
    const isRecording = recorder.toggle(getEffect());
    // A start that never began a session has already reported why through onError;
    // there was no session to stop, and the same owner tag would overwrite it.
    if (!wasRecording && !isRecording) return;
    if (!isRecording && (sessionError || sessionEmpty)) { showRecording(false); return; }
    if (recorder.finishing) {
      finishing = true;
      showRecording(false);
      // A natively disabled button drops focus to the page.
      recordCtrl.$button?.setAttribute('aria-disabled', 'true');
      recordCtrl.name('Finishing\u2026');
      recordCtrl.$button?.setAttribute('aria-label', 'Finishing recording');
      showNotice('Finishing recording\u2026');
      return;
    }
    if (!isRecording) showNotice('Recording stopped.');
    showRecording(isRecording);
  }};

  const recFolder = gui.addFolder('Recording');
  recFolder.close();
  recFolder.addSession(recSettings, 'recQuality', 1, 20, 1).name('Rec Quality (Mbps)');
  recFolder.addSession(recSettings, 'recResolution', Object.keys(REC_RESOLUTIONS)).name('Rec Resolution');
  recFolder.addSession(recSettings, 'recFormat', Object.keys(REC_FORMATS)).name('Rec Format');
  const recordCtrl = recFolder.add(recordState, 'record').name('\u25cf Record');
  recordCtrl.$button?.setAttribute('aria-label', 'Record (start recording)');
  recordCtrl.disable();

  return {
    /**
     * Hand the controls the recorder the module load built: push the settings
     * that accumulated while none existed, wire the fallback and fault hooks,
     * point the driver at it, and offer the Record button.
     * @param {import("./recorder.js").VideoRecorder} recorder - The freshly constructed VideoRecorder.
     * @returns {void}
     */
    attach(recorder) {
      attachedRecorder = recorder;
      recordingSettings.replay();
      recorder.onStarting = (stage) => {
        startPending = true;
        startNotice = stage === 'picker' ? 'Choose a file to start recording.'
          : driver.paused ? 'Resume playback to start recording.' : 'Starting video encoder\u2026';
        showNotice(startNotice);
      };
      recorder.onStarted = announceStarted;
      recorder.onFormatFallback = (extension) => {
        const label = Object.keys(REC_FORMATS)
          .find(key => REC_FORMATS[key] === extension) ?? extension.toUpperCase();
        const filenameNote = typeof globalThis.showSaveFilePicker === 'function'
          ? ` If the saved filename ends in .video, rename it to .${extension}.` : '';
        showNotice(`${startNotice} ${sessionFormat} is unsupported in this`
          + ` browser; recording as ${label}.${filenameNote}`);
      };
      recorder.onStopped = () => {
        if (getRecorder() !== recorder || (!recordingShown && !finishing)) return;
        if (!sessionError && !sessionEmpty && (!stopRequested || finishing)) showNotice('Recording stopped.');
        if (finishing) {
          finishing = false;
          recordCtrl.$button?.removeAttribute('aria-disabled');
        }
        showRecording(false);
      };
      recorder.onSavesSettled = allowUnloadOnceSaved;
      recorder.onEmptySession = () => {
        sessionEmpty = true;
        if (!sessionError) showNotice('Recording stopped: the encoder produced no data, so nothing was saved.');
      };
      // Recording faults can end a session without a stop request.
      recorder.onError = (err) => {
        sessionError = true;
        const detail = recorderReason(err);
        showNotice((recordingShown && !startPending) || stopRequested
          ? `Recording stopped: ${detail}`
          : `Recording failed to start: ${detail}`);
        showRecording(false);
      };
      recorder.onSaveFallback = (err, previousFile) => {
        if (previousFile) {
          const active = recordingShown ? startNotice + ' ' : '';
          showNotice(`${active}Previous recording (${previousFile}): ${recorderReason(err)}`);
          return;
        }
        saveFallbackNotice = recorderReason(err);
        showNotice(saveFallbackNotice + (recordingShown && !startPending ? memoryLimitNotice() : ''));
      };
      recorder.onSaveError = (err, filename) => {
        showNotice(`Recording save failed for ${filename}: ${recorderReason(err)}`);
      };
      driver.recorder = recorder;
      recordCtrl.enable();
    },
    /**
     * Advance the duration readout, which changes once a second rather than
     * once a frame.
     * @returns {void}
     */
    tick() {
      const recorder = getRecorder();
      if (!recorder?.isRecording) return;
      const elapsedSecond = Math.floor(recorder.elapsedSeconds);
      if (elapsedSecond !== durationSecond) {
        durationSecond = elapsedSecond;
        durationEl.textContent = recorder.elapsedFormatted;
      }
    },
    /** Drop the duration overlay the controls mounted. @returns {void} */
    removeOverlay() {
      recordingShown = false;
      finishing = false;
      allowUnloadOnceSaved();
      doc.getElementById('canvas-container')?.classList.remove('recording');
      durationEl.remove();
    },
  };
}
