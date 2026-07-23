import assert from 'node:assert/strict';
import { describe, test } from 'vitest';
import { AppError } from '../kernel/errors.ts';
import { admitRefMutation, activateCompleteRefFrame, refFrameEpoch } from './ref-frame.ts';
import { setSessionSnapshot } from './session-snapshot.ts';
import {
  makeAndroidSession,
  makeSessionStore,
  makeSnapshotState,
} from '../__tests__/test-utils/index.ts';
import type { AndroidObservationAccessibilityCapture } from '../platforms/android/observation-capture.ts';
import type { AndroidKeyboardObservationState } from '../platforms/android/device-input-state.ts';
import type { AndroidForegroundApp } from '../platforms/android/app-parsers.ts';
import { createAndroidObservationCapture } from './android-observation.ts';

const ACCESSIBILITY: AndroidObservationAccessibilityCapture = {
  root: {
    rect: { x: 0, y: 0, width: 390, height: 600 },
    nodeCount: 1,
    windowCount: 1,
    systemSurfaceOnly: false,
  },
  viewport: { width: 390, height: 600, orientation: 'portrait' },
  elements: [
    {
      index: 0,
      type: 'android.widget.Button',
      label: 'Continue',
      identifier: 'com.example:id/continue',
      rect: { x: 20, y: 100, width: 120, height: 48 },
      hittable: true,
      enabled: true,
    },
  ],
  alert: null,
  truncated: false,
  androidSnapshot: {
    backend: 'android-helper',
    helperVersion: '0.20.0',
    helperApiVersion: '1',
    helperTransport: 'persistent-session',
    helperSessionReused: true,
    nodeCount: 1,
    windowCount: 1,
  },
  warnings: [],
};

const FOREGROUND_APP: AndroidForegroundApp = {
  package: 'com.example',
  activity: 'com.example.MainActivity',
};

const KEYBOARD: AndroidKeyboardObservationState = {
  visible: false,
  inputType: '0x1',
  type: 'text',
  inputOwner: 'app',
};

function observationContext() {
  const sessionStore = makeSessionStore('agent-device-observation-');
  const session = makeAndroidSession('observation', {
    appBundleId: 'com.example',
  });
  sessionStore.set(session.name, session);
  return {
    device: session.device,
    session,
    sessionName: session.name,
    sessionStore,
    timeoutMs: 1_234,
  };
}

function observationCapture(
  overrides: {
    deadline?: AbortController;
    accessibility?: () => Promise<AndroidObservationAccessibilityCapture>;
    foregroundApp?: () => Promise<AndroidForegroundApp>;
    keyboard?: () => Promise<AndroidKeyboardObservationState>;
  } = {},
) {
  const deadline = overrides.deadline ?? new AbortController();
  return createAndroidObservationCapture({
    now: () => 100,
    createDeadlineSignal: () => deadline.signal,
    captureAccessibility: async () =>
      await (overrides.accessibility?.() ?? Promise.resolve(ACCESSIBILITY)),
    probeForegroundApp: async () =>
      await (overrides.foregroundApp?.() ?? Promise.resolve(FOREGROUND_APP)),
    probeKeyboard: async () => await (overrides.keyboard?.() ?? Promise.resolve(KEYBOARD)),
  });
}

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('starts all components together and publishes one complete ref frame', async () => {
  const accessibility = deferred<AndroidObservationAccessibilityCapture>();
  const foregroundApp = deferred<AndroidForegroundApp>();
  const keyboard = deferred<AndroidKeyboardObservationState>();
  const started: string[] = [];
  const capture = observationCapture({
    accessibility: async () => {
      started.push('accessibility');
      return await accessibility.promise;
    },
    foregroundApp: async () => {
      started.push('foregroundApp');
      return await foregroundApp.promise;
    },
    keyboard: async () => {
      started.push('keyboard');
      return await keyboard.promise;
    },
  });
  const context = observationContext();

  const pending = capture(context);
  assert.deepEqual(started, ['accessibility', 'foregroundApp', 'keyboard']);
  accessibility.resolve(ACCESSIBILITY);
  foregroundApp.resolve(FOREGROUND_APP);
  keyboard.resolve(KEYBOARD);
  const result = await pending;

  assert.equal(result.completeness, 'complete');
  assert.equal(result.usability, 'actionable');
  if (result.usability !== 'actionable') assert.fail('expected actionable observation');
  assert.equal(result.accessibility.value.elements[0]?.ref, 'e1');
  const stored = context.sessionStore.get(context.sessionName);
  assert.ok(stored);
  assert.equal(result.refsGeneration, refFrameEpoch(stored));
  assert.equal(stored.refFrameTree, stored.snapshot);
  assert.deepEqual(
    admitRefMutation({ session: stored, refBody: 'e1', mintedGeneration: undefined }),
    { admitted: true },
  );
});

test('publication failure returns complete diagnostics and preserves the prior frame', async () => {
  const context = observationContext();
  const previousSnapshot = makeSnapshotState([
    {
      index: 0,
      label: 'Old action',
      hittable: true,
      rect: { x: 0, y: 0, width: 20, height: 20 },
    },
  ]);
  setSessionSnapshot(context.session, previousSnapshot);
  activateCompleteRefFrame(context.session);
  const previousGeneration = refFrameEpoch(context.session);
  const previousFrame = context.session.refFrameTree;
  context.sessionStore.set = () => {
    throw new Error('store unavailable');
  };

  const result = await observationCapture()(context);

  assert.equal(result.completeness, 'complete');
  assert.equal(result.usability, 'diagnostic');
  if (result.usability !== 'diagnostic') assert.fail('expected diagnostic observation');
  assert.equal(result.usabilityReason, 'ref_publication_failed');
  assert.equal(
    result.accessibility.value.elements.some((node) => 'ref' in node),
    false,
  );
  assert.equal('refsGeneration' in result, false);
  assert.equal(context.session.snapshot, previousSnapshot);
  assert.equal(context.session.refFrameTree, previousFrame);
  assert.equal(refFrameEpoch(context.session), previousGeneration);
  assert.ok(result.warnings.includes('Android observation ref publication failed'));
});

test('a probe failure returns ref-free diagnostics and preserves the prior frame', async () => {
  const context = observationContext();
  const previousSnapshot = makeSnapshotState([
    { index: 0, label: 'Old action', hittable: true, rect: { x: 0, y: 0, width: 20, height: 20 } },
  ]);
  setSessionSnapshot(context.session, previousSnapshot);
  activateCompleteRefFrame(context.session);
  const previousGeneration = refFrameEpoch(context.session);
  const previousFrame = context.session.refFrameTree;
  const capture = observationCapture({
    foregroundApp: async () => {
      throw new AppError('COMMAND_FAILED', 'raw adb failure', {
        stdout: 'RAW-SUBPROCESS-OUTPUT',
        stderr: 'RAW-SUBPROCESS-ERROR',
      });
    },
  });

  const result = await capture(context);

  assert.equal(result.completeness, 'partial');
  assert.equal(result.usability, 'diagnostic');
  assert.equal(result.foregroundApp.status, 'unavailable');
  assert.equal('refsGeneration' in result, false);
  assert.equal(result.accessibility.status, 'available');
  if (result.accessibility.status !== 'available') assert.fail('expected accessibility facts');
  assert.equal(
    result.accessibility.value.elements.some((node) => 'ref' in node),
    false,
  );
  assert.equal(context.session.snapshot, previousSnapshot);
  assert.equal(context.session.refFrameTree, previousFrame);
  assert.equal(refFrameEpoch(context.session), previousGeneration);
  assert.doesNotMatch(JSON.stringify(result), /RAW-SUBPROCESS/);
});

describe.each([
  ['accessibility', 'capture_timed_out'],
  ['foregroundApp', 'probe_timed_out'],
  ['keyboard', 'probe_timed_out'],
] as const)('%s deadline', (component, expectedReason) => {
  test('preserves completed facts as a partial outcome', async () => {
    const deadline = new AbortController();
    const stalled = async () => await new Promise<never>(() => {});
    const capture = observationCapture({
      deadline,
      ...(component === 'accessibility' ? { accessibility: stalled } : {}),
      ...(component === 'foregroundApp' ? { foregroundApp: stalled } : {}),
      ...(component === 'keyboard' ? { keyboard: stalled } : {}),
    });
    const pending = capture(observationContext());

    deadline.abort(new DOMException('deadline', 'TimeoutError'));
    const result = await pending;

    assert.equal(result.completeness, 'partial');
    const outcome = result[component];
    assert.notEqual(outcome.status, 'available');
    if (outcome.status === 'available') assert.fail('expected timed out component');
    assert.equal(outcome.failure.reason, expectedReason);
    assert.deepEqual(outcome.failure.details, { timeoutMs: 1_234 });
    assert.equal('refsGeneration' in result, false);
  });
});

test('caller cancellation remains a normalized command error', async () => {
  const request = new AbortController();
  const stalled = async () => await new Promise<never>(() => {});
  const capture = observationCapture({
    accessibility: stalled,
    foregroundApp: stalled,
    keyboard: stalled,
  });
  const pending = capture({ ...observationContext(), requestSignal: request.signal });

  request.abort();

  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'COMMAND_FAILED');
    assert.equal(error.details?.reason, 'request_canceled');
    return true;
  });
});

test('deduplicates and caps composed warnings at twenty entries', async () => {
  const warnings = Array.from({ length: 25 }, (_, index) => `warning-${index}`);
  const capture = observationCapture({
    accessibility: async () => ({ ...ACCESSIBILITY, warnings: [...warnings, 'warning-0'] }),
  });

  const result = await capture(observationContext());

  assert.deepEqual(result.warnings, warnings.slice(0, 20));
});
