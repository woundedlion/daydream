/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/** @param {import('./driver.js').Daydream} driver @param {boolean} captureDue */
export function captureDisplayFrame(driver, captureDue) {
  // Requests in one repaint share a timestamp, so drain the backlog one frame per repaint.
  const recorder = driver.recorder;
  const owed = recorder?.isRecording ? (captureDue ? 1 : 0) + driver.heldCaptures : 0;
  driver.heldCaptures = Math.max(0, owed - 1);
  if (driver.heldCaptures > 0) driver.needsRender = true;
  else driver.heldCaptureSession = null;
  if (owed > 0) recorder?.captureFrame();
}
