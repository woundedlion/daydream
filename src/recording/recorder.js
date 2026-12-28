/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * Records the WebGL canvas to a video using MediaRecorder.
 * Uses captureStream(0) (manual frame-request mode) so frames are locked
 * to simulation ticks. MediaRecorder timestamps the session in wall-clock time.
 *
 * Codec priority: MP4/H.264 > WebM/VP9 > WebM/VP8.
 *
 * Capture goes through an offscreen canvas pinned to the session's start-time
 * size (or target resolution), so the encoded track dimensions stay fixed.
 *
 * Only canvas pixels reach the file; the CSS2D axis labels are not recorded.
 */

import { FPS } from "../renderer/frame_constants.js";
import { downloadBlob } from "../shared/download_file.js";

// Chunk-delivery interval for MediaRecorder.start(); bounds encoder buffering.
const RECORDER_TIMESLICE_MS = 1000;
const FIRST_CHUNK_WAIT_MS = 2_000;

// Encoder bitrate a session falls back to when the host leaves bitrateMbps unset
// or non-positive.
export const DEFAULT_BITRATE_MBPS = 16;

// Seconds of video the streaming sink may hold pending file open or writes.
export const WRITE_BACKLOG_SECONDS = 120;

// Bytes the in-memory fallback sink may accumulate before it ends the session.
export const MEMORY_BUFFER_LIMIT_BYTES = 512_000_000;

// MediaRecorder container MIME type to file extension.
const CONTAINER_EXTENSIONS = new Map([
  ['video/mp4', 'mp4'], ['video/webm', 'webm'], ['video/x-matroska', 'mkv'],
  ['video/ogg', 'ogv'], ['video/quicktime', 'mov'],
]);

/** @param {MediaRecorder|null} recorder */
function containerType(recorder) {
  return recorder?.mimeType.split(';')[0].trim().toLowerCase() || 'application/octet-stream';
}

/** @param {() => void} callback - Host notification to deliver. */
function notifyHost(callback) {
  try {
    callback();
  } catch (err) {
    console.error('VideoRecorder: host notification failed.', err);
  }
}

/**
 * Pick the best-supported MIME type for the requested output format. Codec
 * priority: MP4/H.264 > WebM/VP9 > WebM/VP8. Returns '' if nothing in the
 * candidate list is supported (MediaRecorder then falls back to its default).
 * @param {'auto'|'mp4'|'webm'} format - Requested output container/codec family.
 * @param {(mimeType: string) => boolean} isTypeSupported - Probe returning whether
 *   a MIME type is supported by MediaRecorder.
 * @returns {string} The best-supported MIME type, or '' if none of the candidates match.
 */
export function selectMimeType(
  format,
  isTypeSupported = (mt) => MediaRecorder.isTypeSupported(mt)) {
  const allMimeTypes = {
    mp4:  ['video/mp4;codecs=avc1', 'video/mp4;codecs=avc1.42E01E', 'video/mp4'],
    webm: ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'],
  };
  const candidates = format === 'mp4'  ? allMimeTypes.mp4
                   : format === 'webm' ? allMimeTypes.webm
                   : [...allMimeTypes.mp4, ...allMimeTypes.webm]; // 'auto'
  for (const mt of candidates) {
    if (isTypeSupported(mt)) return mt;
  }
  return '';
}

/**
 * A canvas capture track, with requestFrame() when the browser supports it.
 * @typedef {MediaStreamTrack & {requestFrame?: () => void}} CaptureTrack
 */

/**
 * Where a session's chunks go. The streaming variant's finish() returns a
 * promise that settles after the save or finalization attempt.
 * @typedef {{
 *   write: (data: Blob) => void,
 *   finish: (reportEmpty?: boolean) => (void|Promise<void>),
 *   ready?: Promise<void>,
 *   holdsFile?: () => boolean,
 * }} VideoSink
 */

/**
 * @typedef {object} StreamingSession
 * @property {MediaRecorder} recorder
 * @property {string} effectName
 * @property {Blob[]} chunks
 * @property {number} bitrateMbps
 * @property {string} filename
 * @property {string} ext
 * @property {FileSystemFileHandle|null} handle
 * @property {FileSystemWritableFileStream|null} writable
 * @property {boolean} failed
 * @property {number} backlogBytes
 * @property {boolean} overflowed
 * @property {number} maxBacklogBytes
 * @property {(data: Blob) => void} hold
 * @property {Promise<void>} opened
 * @property {Promise<void>} chain
 */

export class VideoRecorder {
  /**
   * Constructs a recorder bound to a source canvas.
   * @param {HTMLCanvasElement} canvas - Source canvas to record.
   * @param {object} [options] - Capture timing and document.
   * @param {number} [options.frameInterval] - Seconds per frame for timed capture fallback
   *   (defaults to the simulation rate, 1/FPS).
   * @param {() => number} [options.now] - Monotonic clock returning milliseconds.
   * @param {Document} [options.doc] - Document the capture canvas and download anchor are
   *   created in; defaults to the global `document`.
   */
  constructor(canvas, {
    frameInterval = 1 / FPS, now = () => performance.now(), doc = globalThis.document,
  } = {}) {
    this.canvas = canvas;
    this.doc = doc;
    this.visibilityChanged = () => {
      const recorder = this.mediaRecorder;
      if (!recorder || this.finishing) return;
      if (this.doc.hidden && recorder.state === 'recording') {
        this.freezeElapsed();
        recorder.pause();
      } else if (!this.doc.hidden && recorder.state === 'paused') {
        recorder.resume();
        if (!this.starting) this.recordingStartedAtMs = this.now();
      }
    };
    this.doc?.addEventListener?.('visibilitychange', this.visibilityChanged);
    /** @type {MediaRecorder|null} */
    this.mediaRecorder = null;
    /** @type {VideoSink|null} */
    this.sink = null;
    /** @type {MediaRecorder|null} */
    this.lastRecorder = null;
    /** @type {WeakSet<MediaRecorder>} */
    this.pendingOverflow = new WeakSet();
    /** @type {MediaStream|null} */
    this.stream = null;
    /** @type {CaptureTrack|null} */
    this.track = null;
    this.frameInterval = frameInterval;
    this.now = now;
    this.recordingStartedAtMs = null;
    this.starting = false;
    this.capturedFrame = false;
    this.receivedData = false;
    /** @type {ReturnType<typeof setTimeout>|null} */
    this.stopTimer = null;
    this.elapsedBaseSeconds = 0;
    this.elapsedSeconds = 0;
    // bitrateMbps, format, and targetHeight are latched at start().
    this.bitrateMbps = DEFAULT_BITRATE_MBPS;
    /** @type {'auto'|'mp4'|'webm'} */
    this.format = 'auto';
    /** @type {number|null} */
    this.targetHeight = null;
    /** @type {HTMLCanvasElement|null} */
    this.offscreen = null;
    /** @type {CanvasRenderingContext2D|null} */
    this.offCtx = null;
    // Host hook fired whenever a session fails or ends early, at start or
    // mid-recording; a partial recording may still be saved.
    /** @type {((err: Error) => void)|null} */
    this.onError = null;
    /** @type {(() => void)|null} */
    this.onEmptySession = null;
    /** @type {(() => void)|null} */
    this.onStopped = null;
    // Sessions that have started and whose save has not settled.
    this.unsavedSessions = 0;
    /** @type {(() => void)|null} */
    this.onSavesSettled = null;
    /** @type {((stage: 'picker'|'encoder') => void)|null} */
    this.onStarting = null;
    /** @type {(() => void)|null} */
    this.onStarted = null;
    /** @type {((err: Error, filename: string) => void)|null} Save failure for a completed session. */
    this.onSaveError = null;
    /** @type {((err: Error, previousFile?: string) => void)|null} Streaming save switched to Downloads. */
    this.onSaveFallback = null;
    // Host hook fired when an explicit format falls back to the browser's
    // default container. Receives the actual file extension.
    /** @type {((ext: string) => void)|null} */
    this.onFormatFallback = null;
  }

  /**
   * Reports whether the host supports canvas recording. A non-browser host,
   * where the DOM globals are absent, answers false.
   * @returns {boolean} True if both captureStream and MediaRecorder are available.
   */
  static isSupported() {
    return typeof HTMLCanvasElement !== 'undefined'
      && typeof HTMLCanvasElement.prototype?.captureStream === 'function'
      && typeof MediaRecorder !== 'undefined';
  }

  /**
   * Whether a session exists: starting (Save dialog or encoder), recording, or
   * paused in a background tab.
   * @returns {boolean} True while starting, recording, or paused.
   */
  get isRecording() {
    return this.starting || (!this.finishing && this.mediaRecorder !== null && this.mediaRecorder.state !== 'inactive');
  }

  /** Whether a stopped capture is waiting for the encoder to finish. */
  get finishing() {
    return this.stopTimer !== null;
  }

  /** Identity of the current capture session. */
  get captureSession() {
    return this.mediaRecorder;
  }

  /**
   * Starts recording if idle, or stops it if active.
   * @param {string} effectName - Base name used for the downloaded file when starting.
   * @returns {boolean} True if a recording session is now active.
   */
  toggle(effectName) {
    if (this.isRecording) {
      this.stop();
      return false;
    } else {
      this.start(effectName);
      return this.isRecording;
    }
  }

  /**
   * Reports a failure that ends a session early (at start or mid-recording):
   * logs it and notifies onError.
   * @param {string} message - Failure description, logged with the class prefix.
   * @param {*} [cause] - Underlying error, when the failure came from a throw.
   * @returns {void}
   */
  reportFailure(message, cause) {
    if (cause === undefined) console.error(`VideoRecorder: ${message}`);
    else console.error(`VideoRecorder: ${message}`, cause);
    this.onError?.(cause instanceof Error ? cause : new Error(message));
  }

  /**
   * Releases an aborted capture and reports its failure.
   * @param {MediaStream|undefined} stream - Capture stream, if acquired.
   * @param {string} message - Failure description.
   * @param {*} [cause] - Underlying error.
   * @returns {void}
   */
  abandonStart(stream, message, cause) {
    stream?.getTracks().forEach(t => t.stop());
    this.cleanup();
    this.reportFailure(message, cause);
  }

  /**
   * Releases the capture canvas and its drawing context.
   * @returns {void}
   */
  releaseOffscreen() {
    if (this.offscreen) {
      this.offscreen.width = 0;
      this.offscreen.height = 0;
      this.offscreen = null;
      this.offCtx = null;
    }
  }

  /**
   * Begins a recording session. No-op while recording or finishing.
   * Unsupported browsers and setup failures are reported through onError.
   * @param {string} effectName - Base name used for the downloaded file.
   * @returns {void}
   */
  start(effectName = 'effect') {
    if (this.isRecording || this.finishing) return;

    if (!VideoRecorder.isSupported()) {
      this.reportFailure('captureStream or MediaRecorder is not supported in this browser.');
      return;
    }

    this.releaseOffscreen();

    const captureSource = this.ensureOffscreen();

    if (!captureSource || !this.offCtx) {
      this.abandonStart(undefined, 'failed to acquire a 2D drawing context for the capture canvas; recording aborted.');
      return;
    }

    const capture = this.createCaptureStream(captureSource);
    if (!capture) return;
    const {stream, track} = capture;

    // One latch for the encoder and the sink's backlog bound: a host may leave
    // the field unset or non-numeric, and both must read the same real number.
    const bitrateMbps = this.bitrateMbps > 0 ? this.bitrateMbps
      : DEFAULT_BITRATE_MBPS;

    const selected = this.createMediaRecorder(stream, bitrateMbps);
    if (!selected) return;
    const {recorder, notifyFallback} = selected;
    this.beginRecordingSession({recorder, stream, track, effectName, bitrateMbps, notifyFallback});
  }

  /** @param {HTMLCanvasElement} captureSource */
  createCaptureStream(captureSource) {
    // framerate 0: manual frame-request mode, frames are captured on
    // requestFrame(). Browsers without requestFrame would record an empty video
    // in that mode, so fall back to a timed captureStream at the frame rate.
    /** @type {MediaStream|undefined} */
    let stream;
    /** @type {CaptureTrack|undefined} */
    let track;
    try {
      stream = captureSource.captureStream(0);
      track = stream.getVideoTracks()[0];
      if (typeof track?.requestFrame !== 'function') {
        stream.getTracks().forEach(t => t.stop());
        const fps = Math.max(1, Math.round(1 / this.frameInterval));
        stream = captureSource.captureStream(fps);
        track = stream.getVideoTracks()[0];
      }
    } catch (err) {
      this.abandonStart(stream, 'captureStream failed; recording aborted.', err);
      return null;
    }

    if (!track) {
      this.abandonStart(stream, 'capture stream produced no video track; recording aborted.');
      return null;
    }

    return {stream, track};
  }

  /** @param {MediaStream} stream @param {number} bitrateMbps */
  createMediaRecorder(stream, bitrateMbps) {
    let mimeType;
    try {
      mimeType = selectMimeType(this.format);
    } catch (err) {
      this.abandonStart(stream, 'MediaRecorder format probing failed.', err);
      return null;
    }

    // An explicitly-chosen container with no supported codec falls back to the
    // browser default.
    const notifyFallback = !mimeType && this.format !== 'auto';
    if (notifyFallback) {
      console.warn(`VideoRecorder: requested format "${this.format}" is unsupported; using the browser default.`);
    }

    // Omit the mimeType key entirely when empty: some engines throw on an empty one.
    /** @type {MediaRecorderOptions} */
    const options = { videoBitsPerSecond: bitrateMbps * 1_000_000 };
    if (mimeType) options.mimeType = mimeType;
    let recorder;
    try {
      recorder = new MediaRecorder(stream, options);
    } catch (err) {
      this.abandonStart(stream, 'MediaRecorder construction failed.', err);
      return null;
    }
    return {recorder, notifyFallback};
  }

  /** @param {{recorder: MediaRecorder, stream: MediaStream, track: CaptureTrack,
   * effectName: string, bitrateMbps: number, notifyFallback: boolean}} session */
  beginRecordingSession({recorder, stream, track, effectName, bitrateMbps, notifyFallback}) {
    // ondataavailable/onstop/onerror fire after a fast stop→start may have installed
    // a new session, so the closures bind the per-session chunks/stream/recorder/sink
    // rather than read this.*.
    /** @type {Blob[]} */
    const chunks = [];
    /** @type {VideoSink|null} */
    let sink = null;
    let started = false;
    let startFailed = false;
    let ended = false;

    // Finishes the output and releases the session's unsaved count once it settles.
    const saveSession = () => {
      /** @type {void|Promise<void>} */
      let save = undefined;
      try {
        save = sink?.finish();
      } finally {
        Promise.resolve(save).finally(() => {
          this.unsavedSessions -= 1;
          if (this.unsavedSessions === 0) notifyHost(() => this.onSavesSettled?.());
        });
      }
    };

    // Releases the capture tracks and finalizes the output; runs once per session
    // whether it ended normally or on an encoder fault.
    const endSession = () => {
      if (ended) return;
      ended = true;
      try {
        recorder.onstart = null;
        recorder.ondataavailable = null;
        recorder.onerror = null;
        recorder.onstop = null;
        stream.getTracks().forEach(t => t.stop());
        // Only clean up if a rapid stop→start hasn't already replaced this session.
        if (this.mediaRecorder === recorder) {
          this.cleanup();
          this.onStopped?.();
        }
      } finally {
        // Last, so a save failure is reported after the stop.
        if (started) saveSession();
        else if (startFailed) sink?.finish(false);
      }
    };

    this.capturedFrame = false;
    this.receivedData = false;
    this.mediaRecorder = recorder;
    this.lastRecorder = recorder;
    this.stream = stream;
    this.track = track;

    recorder.onstart = () => {
      if (started || ended || this.mediaRecorder !== recorder || recorder.state === 'inactive') return;
      started = true;
      this.unsavedSessions += 1;
      this.starting = false;
      if (recorder.state === 'recording') this.recordingStartedAtMs = this.now();
      notifyHost(() => this.onStarted?.());
      if (notifyFallback) this.onFormatFallback?.(this.extension(recorder));
    };
    recorder.onstop = endSession;

    recorder.onerror = (e) => {
      const live = this.mediaRecorder === recorder;
      if (live && !started) startFailed = true;
      const cause = e?.error ?? e;
      const error = cause instanceof Error
        ? cause
        : new Error('recording failed; the saved file may be truncated or incomplete.');
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
      console.error('VideoRecorder: recording failed; the saved file may be truncated or incomplete.',
        cause);
      if (live) this.onError?.(error);
    };

    try {
      sink = this.openSink(recorder, effectName, chunks, bitrateMbps);
      this.sink = sink;
    } catch (err) {
      recorder.onstop = null;
      recorder.onerror = null;
      this.cleanup();
      this.reportFailure('output setup failed.', err);
      return;
    }

    recorder.ondataavailable = (e) => {
      if (!started || !e.data.size) return;
      if (this.mediaRecorder === recorder) this.receivedData = true;
      sink.write(e.data);
      if (this.mediaRecorder === recorder && this.finishing && recorder.state !== 'inactive') {
        recorder.stop();
      }
    };

    const begin = () => {
      if (this.mediaRecorder !== recorder) return;
      try {
        recorder.start(RECORDER_TIMESLICE_MS);
      } catch (err) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
        sink.finish(false);
        this.cleanup();
        this.reportFailure('MediaRecorder start failed.', err);
        return;
      }
      this.visibilityChanged();
      if (this.starting) notifyHost(() => this.onStarting?.('encoder'));
    };

    this.starting = true;
    this.elapsedSeconds = 0;
    if (sink.ready) {
      notifyHost(() => this.onStarting?.('picker'));
      sink.ready.then(begin);
    } else {
      begin();
    }
  }

  /** Warning for a file selected before the encoder starts. */
  get startupFileWarning() {
    return this.starting && this.sink?.holdsFile?.() ? ' The selected file may be empty.' : '';
  }

  /**
   * Stops the active session; download and cleanup happen in the onstop handler.
   * A session still waiting on the Save dialog or encoder is discarded.
   * @param {boolean} [waitForData] - Allow a running encoder to deliver its first chunk.
   * @returns {void}
   */
  stop(waitForData = true) {
    const recorder = this.mediaRecorder;
    if (!recorder) return;
    if (this.starting) {
      const warmingUp = recorder.state !== 'inactive';
      const warning = this.startupFileWarning;
      if (warmingUp) recorder.stop();
      this.cleanup();
      if (warmingUp && waitForData) {
        notifyHost(() => this.onError?.(new Error('the encoder had not started, so nothing was saved.' + warning)));
      }
      return;
    }
    if (recorder.state === 'inactive') return;
    this.freezeElapsed();
    if (waitForData && this.capturedFrame && !this.receivedData) {
      if (this.finishing) return;
      this.armStopTimer(recorder);
      if (recorder.state === 'paused') recorder.resume();
      return;
    }
    recorder.stop();
  }

  /** @param {MediaRecorder} recorder - Encoder awaiting its first chunk. */
  armStopTimer(recorder) {
    this.stopTimer = setTimeout(() => {
      if (this.mediaRecorder === recorder && recorder.state !== 'inactive') recorder.stop();
    }, FIRST_CHUNK_WAIT_MS);
  }

  /** @param {MediaRecorder} recorder @returns {boolean} Whether the session owned the recorder. */
  stopLive(recorder) {
    if (this.mediaRecorder !== recorder) return false;
    this.stop();
    return true;
  }

  /** Stops the elapsed clock at its current value. */
  freezeElapsed() {
    if (this.recordingStartedAtMs === null) return;
    this.elapsedBaseSeconds = this.elapsedSeconds;
    this.recordingStartedAtMs = null;
  }

  /**
   * Ends an active session on an external fault (e.g. a lost WebGL context): the
   * onstop handler still flushes the partial file, and the host hook fires.
   * @param {string} message - Failure description, logged and sent to the host hook.
   * @returns {void}
   */
  abort(message) {
    if (!this.isRecording) return;
    const warning = this.startupFileWarning;
    this.stop(false);
    this.reportFailure(message + warning);
  }

  /**
   * Requests a single video frame; call once per simulation frame, from the same
   * task that rendered it — the source is a WebGL canvas without
   * preserveDrawingBuffer, so a blit after compositing reads transparent black.
   * Blits the source canvas into the pinned offscreen capture canvas,
   * letterboxed to its fixed size, before requesting the frame.
   * @returns {void}
   */
  captureFrame() {
    if (this.finishing || this.mediaRecorder?.state !== 'recording' || !this.track) return;
    this.blitToOffscreen();
    this.capturedFrame = true;
    // Without requestFrame(), the timed stream samples on its own.
    if (typeof this.track.requestFrame === 'function') this.track.requestFrame();
  }

  /**
   * Letterbox/pillarbox-blits the source canvas into the pinned offscreen. No-op
   * at a transient 0x0 source (mid-resize): drawImage from a zero-sized source
   * throws, so the offscreen keeps its prior good frame.
   * @returns {void}
   */
  blitToOffscreen() {
    if (!this.offscreen || !this.offCtx ||
        this.canvas.width <= 0 || this.canvas.height <= 0) return;
    const offW = this.offscreen.width, offH = this.offscreen.height;
    const padW = offW - this.canvas.width, padH = offH - this.canvas.height;
    this.offCtx.clearRect(0, 0, offW, offH);
    if (padW >= 0 && padW <= 1 && padH >= 0 && padH <= 1) {
      this.offCtx.drawImage(this.canvas, 0, 0, this.canvas.width, this.canvas.height);
      return;
    }
    const srcAspect = this.canvas.width / this.canvas.height;
    const offAspect = offW / offH;
    let destW, destH;
    if (srcAspect > offAspect) {
      destW = offW;
      destH = Math.round(offW / srcAspect);
    } else {
      destH = offH;
      destW = Math.round(offH * srcAspect);
    }
    const destX = Math.round((offW - destW) / 2);
    const destY = Math.round((offH - destH) / 2);
    this.offCtx.drawImage(this.canvas, destX, destY, destW, destH);
  }

  /**
   * Elapsed recording time as a formatted string, measured on the same
   * wall-clock lifecycle as the encoded file.
   * @returns {string} The elapsed time in M:SS form (seconds zero-padded).
   */
  get elapsedFormatted() {
    const total = Math.floor(this.elapsedSeconds);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  /** @returns {number} Elapsed unpaused seconds in the current or last session. */
  get elapsedSeconds() {
    if (this.recordingStartedAtMs === null) return this.elapsedBaseSeconds;
    return this.elapsedBaseSeconds
      + Math.max(0, this.now() - this.recordingStartedAtMs) / 1000;
  }

  /** @param {number} value - Elapsed seconds to retain while idle. */
  set elapsedSeconds(value) {
    this.elapsedBaseSeconds = value;
    if (this.recordingStartedAtMs !== null) {
      this.recordingStartedAtMs = this.now();
    }
  }

  /**
   * Creates the offscreen capture canvas, at the target height and the source
   * canvas's start-time aspect ratio when a targetHeight is set, otherwise at the
   * source's start-time native size; both dimensions round up to even values
   * (required by video codecs). Sized only on creation; a later source resize
   * scales into this fixed buffer.
   * @returns {HTMLCanvasElement|null} The offscreen canvas pinned to its
   *   start-time size, or null when no 2D context could be acquired for it.
   */
  ensureOffscreen() {
    if (!this.offscreen) {
      let w, h;
      if (this.targetHeight) {
        // Clamp a non-finite aspect (0 → Infinity, 0/0 → NaN) from a zero-size source.
        const rawAspect = this.canvas.width / this.canvas.height;
        const aspect = Number.isFinite(rawAspect) && rawAspect > 0 ? rawAspect : 1;
        w = Math.round(this.targetHeight * aspect);
        h = this.targetHeight;
      } else {
        w = this.canvas.width > 0 ? this.canvas.width : 1;
        h = this.canvas.height > 0 ? this.canvas.height : 1;
      }
      this.offscreen = this.doc.createElement('canvas');
      this.offCtx = this.offscreen.getContext('2d', { alpha: false });
      // A null 2d context must not latch the canvas; a later start() retries.
      if (!this.offCtx) {
        this.offscreen = null;
        return null;
      }
      this.offscreen.width = w % 2 === 0 ? w : w + 1;
      this.offscreen.height = h % 2 === 0 ? h : h + 1;
    }
    return this.offscreen;
  }

  /**
   * A blob-download buffer bounded at MEMORY_BUFFER_LIMIT_BYTES. Past the bound
   * the session stops and reports.
   * @param {MediaRecorder} recorder - Session recorder; a superseded one never
   *   stops the live session.
   * @param {Blob[]} chunks - Per-session buffer to fill.
   * @param {string} cause - Why the video is held in memory, for the report.
   * @returns {(data: Blob) => void} The bounded chunk sink.
   */
  boundedBuffer(recorder, chunks, cause) {
    let bufferedBytes = 0;
    let full = false;
    return (data) => {
      if (full) return;
      bufferedBytes += data.size;
      if (bufferedBytes > MEMORY_BUFFER_LIMIT_BYTES) {
        full = true;
        this.overflow(recorder,
          `${cause}, so the whole video is held in memory and reached `
          + `${Math.round(MEMORY_BUFFER_LIMIT_BYTES / 1_000_000)} MB. `
          + 'What was captured up to that point is saved.');
        return;
      }
      chunks.push(data);
    };
  }

  /**
   * Builds the per-session data sink. With the File System Access API present,
   * streams each chunk to a user-chosen file; chunks awaiting file opening or
   * writes are bounded at WRITE_BACKLOG_SECONDS of video at the
   * latched bitrate, past which the session stops and reports. Otherwise it
   * accumulates chunks for a single blob download at stop, bounded at
   * MEMORY_BUFFER_LIMIT_BYTES. The save dialog is raised here, under start()'s
   * user gesture.
   * @param {MediaRecorder} recorder - Session recorder, queried for its container type.
   * @param {string} effectName - Base name for the suggested file.
   * @param {Blob[]} chunks - Per-session buffer; the fallback path fills it, the
   *   streaming path leaves it empty while a file handle holds (each chunk is
   *   released after its disk write) and falls back to filling it otherwise.
   * @param {number} [bitrateMbps=DEFAULT_BITRATE_MBPS] - The session bitrate
   *   start() latched, bounding the outstanding write backlog.
   * @returns {VideoSink} The session sink.
   */
  openSink(recorder, effectName, chunks, bitrateMbps = DEFAULT_BITRATE_MBPS) {
    if (typeof globalThis.showSaveFilePicker === 'function') {
      return this.streamingSink(recorder, effectName, chunks, bitrateMbps);
    }
    return {
      write: this.boundedBuffer(recorder, chunks, 'this browser has no streaming save'),
      finish: (reportEmpty) => this.finishBuffered(recorder, effectName, chunks, reportEmpty),
    };
  }

  /**
   * Ends a session whose buffered data exceeded its bound: stops and reports a
   * live session, or marks a superseded one for a truncation notice at save.
   * @param {MediaRecorder} recorder - Session recorder that overflowed.
   * @param {string} message - Failure description for a live session.
   * @returns {void}
   */
  overflow(recorder, message) {
    if (this.stopLive(recorder)) notifyHost(() => this.reportFailure(message));
    else this.pendingOverflow.add(recorder);
  }

  /** @param {MediaRecorder} recorder @param {string} filename */
  reportPendingOverflow(recorder, filename) {
    if (!this.pendingOverflow.delete(recorder)) return;
    const error = new Error('the recording exceeded the buffer limit and was truncated.');
    notifyHost(() => this.onSaveError?.(error, filename));
  }

  /**
   * @param {MediaRecorder} recorder @param {string} effectName @param {Blob[]} chunks
   * @param {boolean} [reportEmpty]
   * @returns {void}
   */
  finishBuffered(recorder, effectName, chunks, reportEmpty = true) {
    const filename = this.timestampedName(effectName, this.extension(recorder));
    this.reportPendingOverflow(recorder, filename);
    if (chunks.length === 0) {
      if (!reportEmpty || this.lastRecorder !== recorder) return;
      console.warn('VideoRecorder: session produced no data; nothing to download');
      notifyHost(() => this.onEmptySession?.());
      return;
    }
    try {
      this.download(recorder, chunks, effectName, filename);
    } catch (cause) {
      const message = 'buffered video could not be saved.';
      console.error(`VideoRecorder: ${message}`, cause);
      notifyHost(() => this.onSaveError?.(new Error(message, { cause }), filename));
    }
  }

  /**
   * @param {MediaRecorder} recorder @param {string} effectName @param {Blob[]} chunks
   * @param {number} bitrateMbps @returns {VideoSink} The file sink with a bounded download fallback.
   */
  streamingSink(recorder, effectName, chunks, bitrateMbps) {
    const session = this.openStreamingSession(recorder, effectName, chunks, bitrateMbps);
    return {ready: session.opened,
      holdsFile: () => session.handle !== null,
      write: (data) => this.writeStreamingChunk(session, data),
      finish: (reportEmpty) => this.finishStreamingSession(session, reportEmpty)};
  }

  /** @param {MediaRecorder} recorder @param {string} effectName @param {Blob[]} chunks @param {number} bitrateMbps */
  openStreamingSession(recorder, effectName, chunks, bitrateMbps) {
    // The picker needs the user gesture.
    const ext = this.extension(recorder);
    const filename = this.timestampedName(effectName, ext);

    /** @type {StreamingSession} */
    const session = {
      recorder, effectName, chunks, bitrateMbps, filename, ext,
      handle: null, writable: null, failed: false, backlogBytes: 0, overflowed: false,
      maxBacklogBytes: (bitrateMbps * 1_000_000 / 8) * WRITE_BACKLOG_SECONDS,
      hold: this.boundedBuffer(recorder, chunks, 'the streaming save was unavailable'),
      opened: Promise.resolve(), chain: Promise.resolve(),
    };
    session.opened = globalThis.showSaveFilePicker({
      suggestedName: session.filename,
      ...(session.recorder.mimeType ? { types: [{ description: 'Video',
        accept: { [containerType(recorder)]: [`.${session.ext}`] } }] } : {}),
    })
      .then((handle) => {
        if (this.mediaRecorder === recorder) {
          session.handle = handle;
          return;
        }
        if (this.lastRecorder === recorder && !this.mediaRecorder) {
          notifyHost(() => this.reportFailure(
            'the recording was cancelled, so nothing was saved. The selected file may be empty.'));
        }
      })
      .catch((err) => {
        if (err?.name === 'AbortError') {
          // Stop and notify the host only if this recorder still owns the cancelled session.
          if (this.stopLive(session.recorder)) {
            notifyHost(() => this.reportFailure('the Save dialog was cancelled, so nothing was saved.'));
          }
        } else if (this.mediaRecorder === session.recorder) {
          notifyHost(() => this.onSaveFallback?.(
            new Error('Streaming save unavailable; saving to Downloads instead.', { cause: err })));
        }
      });
    return session;
  }

  /** @param {StreamingSession} session @param {Blob} data */
  writeStreamingChunk(session, data) {
    if (session.overflowed || session.failed) return;
    if (!session.handle && session.backlogBytes === 0) { session.hold(data); return; }
    if (session.backlogBytes + data.size > session.maxBacklogBytes) {
      session.overflowed = true;
      this.overflow(session.recorder,
        'the streaming save could not keep up '
        + `while ${Math.round(session.maxBacklogBytes / 1_000_000)} MB of video `
        + `(${WRITE_BACKLOG_SECONDS}s at ${session.bitrateMbps} Mbps) piled up in memory. `
        + 'Queued video will be saved if writing completes.');
      return;
    }
    session.backlogBytes += data.size;
    session.chain = session.chain.then(async () => {
      // createWritable failed on an earlier chunk: buffer for the blob-download fallback.
      if (!session.handle) { session.hold(data); return; }
      // A prior write errored the writable; stop feeding it.
      if (session.failed) return;
      if (!session.writable) {
        try {
          session.writable = await session.handle.createWritable();
        } catch (err) {
          const previousFile = session.handle.name ?? session.filename;
          session.handle = null;
          session.hold(data);
          notifyHost(() => this.onSaveFallback?.(
            new Error('The selected file could not be opened; saving to Downloads instead.', { cause: err }),
            this.mediaRecorder === session.recorder ? undefined : previousFile));
          return;
        }
      }
      try {
        await session.writable.write(data);
      } catch (err) {
        session.failed = true;
        if (this.stopLive(session.recorder)) {
          notifyHost(() => this.reportFailure('streaming write failed mid-session; recording stopped.', err));
        }
      }
    }).catch((err) => {
      // Isolate errors in this link from subsequent chunks.
      console.error(
        'VideoRecorder: a streaming write link failed; the recording continues.',
        err);
    }).finally(() => { session.backlogBytes -= data.size; });
  }

  /** @param {StreamingSession} session @param {boolean} [reportEmpty] @returns {Promise<void>} */
  finishStreamingSession(session, reportEmpty = true) {
    return session.chain
      .then(async () => {
        if (!session.handle) {
          this.finishBuffered(session.recorder, session.effectName, session.chunks, reportEmpty);
          return;
        }
        const filename = session.handle.name ?? session.filename;
        this.reportPendingOverflow(session.recorder, filename);
        if (!session.writable) {
          if (!reportEmpty) {
            if (this.lastRecorder === session.recorder && !this.mediaRecorder) {
              const error = new Error('the encoder failed to start. The selected file may be empty.');
              notifyHost(() => this.onSaveError?.(error, filename));
            }
            return;
          }
          if (this.lastRecorder !== session.recorder) return;
          const message = 'the encoder produced no data. The selected file may be empty.';
          console.warn(`VideoRecorder: ${message}`);
          notifyHost(() => this.onSaveError?.(new Error(message), filename));
          return;
        }
        if (session.failed) {
          let message = 'streaming write failed; the saved file is truncated.';
          try {
            await session.writable.close();
          } catch {
            message = 'the recording could not be saved; the chosen file was not updated.';
          }
          console.error(`VideoRecorder: ${message}`);
          notifyHost(() => this.onSaveError?.(new Error(message), filename));
          return;
        }
        // A close() failure can still leave the file unflushed or truncated.
        try {
          await session.writable.close();
        } catch (err) {
          console.error('VideoRecorder: finalizing the streamed file failed; it may be truncated or incomplete.', err);
          notifyHost(() => this.onSaveError?.(new Error(
            'finalizing the file failed; it may be truncated or incomplete.',
            { cause: err }), filename));
        }
      })
      .catch((cause) => {
        const message = 'streaming save failed; any buffered video will be saved to Downloads.';
        console.warn(`VideoRecorder: ${message}`, cause);
        notifyHost(() => this.onSaveError?.(new Error(message, { cause }), session.filename));
        if (session.chunks.length) this.finishBuffered(session.recorder, session.effectName, session.chunks);
      });
  }

  /**
   * Determines the output file extension from the recorder's MIME type, so the
   * filename matches the real container the browser chose.
   * @param {MediaRecorder|null} [recorder] - Recorder whose mimeType is
   *   inspected; defaults to the active recorder, which is null when idle.
   * @returns {string} The container extension (e.g. 'mp4', 'webm', 'mkv'),
   *   falling back to 'video' for an empty or unknown type.
   */
  extension(recorder = this.mediaRecorder) {
    return CONTAINER_EXTENSIONS.get(containerType(recorder)) ?? 'video';
  }

  /**
   * Builds the download file name from the effect name, a local-time timestamp,
   * and the container extension.
   * @param {string} effectName - Base name for the file.
   * @param {string} ext - Container extension without the dot.
   * @returns {string} A name of the form `effect_YYYYMMDD_HHMMSS.ext`.
   */
  timestampedName(effectName, ext) {
    const now = new Date();
    const ts = now.getFullYear().toString()
      + String(now.getMonth() + 1).padStart(2, '0')
      + String(now.getDate()).padStart(2, '0')
      + '_'
      + String(now.getHours()).padStart(2, '0')
      + String(now.getMinutes()).padStart(2, '0')
      + String(now.getSeconds()).padStart(2, '0');
    return `${effectName}_${ts}.${ext}`;
  }

  /**
   * Buffered fallback save: assembles captured chunks into a blob and downloads
   * it under a timestamped name via an anchor click.
   * @param {MediaRecorder} recorder - Recorder used to derive the extension.
   * @param {Blob[]} chunks - Captured data chunks.
   * @param {string} effectName - Base name for the file.
   * @param {string} [filename] - Filename shared with save notifications.
   * @returns {void}
   */
  download(recorder, chunks, effectName, filename = this.timestampedName(effectName, this.extension(recorder))) {
    const blob = new Blob(chunks, { type: containerType(recorder) });
    downloadBlob(this.doc, blob, filename);
  }

  /**
   * Releases the active session's recorder, stream tracks, and offscreen canvas.
   * @returns {void}
   */
  cleanup() {
    if (this.stopTimer !== null) clearTimeout(this.stopTimer);
    this.stopTimer = null;
    this.freezeElapsed();
    this.starting = false;
    this.mediaRecorder = null;
    this.sink = null;
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }
    this.track = null;
    this.releaseOffscreen();
  }

  /**
   * Stop any active recording and release the stream tracks and offscreen canvas.
   * Idempotent. On a live page, onstop finalizes and saves an active recording.
   * A synchronous page discard cannot complete that callback.
   * @returns {void}
   */
  dispose() {
    this.doc?.removeEventListener?.('visibilitychange', this.visibilityChanged);
    this.lastRecorder = null;
    this.stop(false);
    this.cleanup();
  }
}
