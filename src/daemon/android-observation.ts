import {
  MAX_ANDROID_OBSERVATION_WARNINGS,
  type AndroidObservationBundle,
  type AndroidObservationTiming,
  type AndroidPartialDiagnosticObservation,
} from '../contracts/android-observation.ts';
import { uniqueStrings } from '../kernel/collections.ts';
import type { DeviceInfo } from '../kernel/device.ts';
import type { SnapshotState } from '../kernel/snapshot.ts';
import type { AndroidForegroundApp } from '../platforms/android/app-parsers.ts';
import {
  resolveAndroidAdbExecutor,
  type AndroidAdbExecutor,
} from '../platforms/android/adb-executor.ts';
import { getAndroidAppStateWithAdb } from '../platforms/android/app-helpers.ts';
import {
  getAndroidKeyboardObservationWithAdb,
  type AndroidKeyboardObservationState,
} from '../platforms/android/device-input-state.ts';
import {
  captureAndroidObservationAccessibility,
  type AndroidObservationAccessibilityCapture,
} from '../platforms/android/observation-capture.ts';
import { createRequestCanceledError } from '../request/cancel.ts';
import {
  buildActionableAccessibility,
  buildAndroidObservationComponents,
  buildDiagnosticAccessibility,
  type AndroidObservationOperationOutcome,
} from './android-observation-components.ts';
import { buildSnapshotSession } from './handlers/snapshot-session.ts';
import { activateCompleteRefFrame, refFrameEpoch } from './ref-frame.ts';
import { setSessionSnapshot } from './session-snapshot.ts';
import type { SessionStore } from './session-store.ts';
import type { SessionState } from './types.ts';

type AndroidObservationParams = {
  device: DeviceInfo;
  session: SessionState | undefined;
  sessionName: string;
  sessionStore: SessionStore;
  androidAdbExecutor?: AndroidAdbExecutor;
  timeoutMs: number;
  requestSignal?: AbortSignal;
};

type AndroidObservationDependencies = {
  now: () => number;
  createDeadlineSignal: (timeoutMs: number) => AbortSignal;
  captureAccessibility: (params: {
    device: DeviceInfo;
    appBundleId?: string;
    signal: AbortSignal;
  }) => Promise<AndroidObservationAccessibilityCapture>;
  probeForegroundApp: (params: {
    adb: AndroidAdbExecutor;
    signal: AbortSignal;
  }) => Promise<AndroidForegroundApp>;
  probeKeyboard: (params: {
    adb: AndroidAdbExecutor;
    signal: AbortSignal;
  }) => Promise<AndroidKeyboardObservationState>;
};

const DEFAULT_DEPENDENCIES: AndroidObservationDependencies = {
  now: Date.now,
  createDeadlineSignal: (timeoutMs) => AbortSignal.timeout(timeoutMs),
  captureAccessibility: async ({ device, appBundleId, signal }) =>
    await captureAndroidObservationAccessibility(device, {
      appBundleId,
      helperSessionScope: appBundleId ? 'daemon-session' : 'command',
      signal,
    }),
  probeForegroundApp: async ({ adb, signal }) => await getAndroidAppStateWithAdb(adb, { signal }),
  probeKeyboard: async ({ adb, signal }) =>
    await getAndroidKeyboardObservationWithAdb(adb, { signal }),
};

export const captureAndroidObservation = createAndroidObservationCapture(DEFAULT_DEPENDENCIES);

export function createAndroidObservationCapture(deps: AndroidObservationDependencies) {
  return async function capture(
    params: AndroidObservationParams,
  ): Promise<AndroidObservationBundle> {
    const startedAt = deps.now();
    const deadlineSignal = deps.createDeadlineSignal(params.timeoutMs);
    const signal = params.requestSignal
      ? AbortSignal.any([params.requestSignal, deadlineSignal])
      : deadlineSignal;
    const adb = resolveAndroidAdbExecutor(params.device, params.androidAdbExecutor);

    const accessibilityPromise = settleOperation(
      () =>
        deps.captureAccessibility({
          device: params.device,
          appBundleId: params.session?.appBundleId,
          signal,
        }),
      { signal, requestSignal: params.requestSignal, deadlineSignal, now: deps.now },
    );
    const foregroundAppPromise = settleOperation(() => deps.probeForegroundApp({ adb, signal }), {
      signal,
      requestSignal: params.requestSignal,
      deadlineSignal,
      now: deps.now,
    });
    const keyboardPromise = settleOperation(() => deps.probeKeyboard({ adb, signal }), {
      signal,
      requestSignal: params.requestSignal,
      deadlineSignal,
      now: deps.now,
    });

    const [accessibilityOutcome, foregroundAppOutcome, keyboardOutcome] = await Promise.all([
      accessibilityPromise,
      foregroundAppPromise,
      keyboardPromise,
    ]);
    if (
      accessibilityOutcome.kind === 'canceled' ||
      foregroundAppOutcome.kind === 'canceled' ||
      keyboardOutcome.kind === 'canceled'
    ) {
      throw createRequestCanceledError();
    }

    const components = buildAndroidObservationComponents({
      accessibility: accessibilityOutcome,
      foregroundApp: foregroundAppOutcome,
      keyboard: keyboardOutcome,
      timeoutMs: params.timeoutMs,
    });
    const timing = {
      durationMs: elapsed(deps.now(), startedAt),
      accessibilityMs: accessibilityOutcome.durationMs,
      foregroundAppMs: foregroundAppOutcome.durationMs,
      keyboardMs: keyboardOutcome.durationMs,
    };

    return finalizeAndroidObservation(params, components, timing);
  };
}

function finalizeAndroidObservation(
  params: AndroidObservationParams,
  components: ReturnType<typeof buildAndroidObservationComponents>,
  timing: AndroidObservationTiming,
): AndroidObservationBundle {
  if (
    components.accessibility.status === 'available' &&
    components.foregroundApp.status === 'available' &&
    components.keyboard.status === 'available' &&
    components.snapshot
  ) {
    const publication = publishCompleteObservation(params, components.snapshot);
    if (publication.ok) {
      return {
        schemaVersion: 1,
        platform: 'android',
        completeness: 'complete',
        usability: 'actionable',
        accessibility: buildActionableAccessibility(
          components.accessibility.value,
          components.snapshot,
        ),
        foregroundApp: components.foregroundApp,
        keyboard: components.keyboard,
        refsGeneration: publication.refsGeneration,
        timing,
        warnings: components.warnings,
      };
    }
    return {
      schemaVersion: 1,
      platform: 'android',
      completeness: 'complete',
      usability: 'diagnostic',
      usabilityReason: 'ref_publication_failed',
      accessibility: buildDiagnosticAccessibility(components.accessibility, components.snapshot),
      foregroundApp: components.foregroundApp,
      keyboard: components.keyboard,
      timing,
      warnings: uniqueStrings([
        ...components.warnings,
        'Android observation ref publication failed',
      ]).slice(0, MAX_ANDROID_OBSERVATION_WARNINGS),
    };
  }

  return {
    schemaVersion: 1,
    platform: 'android',
    completeness: 'partial',
    usability: 'diagnostic',
    usabilityReason: 'bundle_partial',
    accessibility: buildDiagnosticAccessibility(components.accessibility, components.snapshot),
    foregroundApp: components.foregroundApp,
    keyboard: components.keyboard,
    timing,
    warnings: components.warnings,
  } as AndroidPartialDiagnosticObservation;
}

async function settleOperation<Value>(
  operation: () => Promise<Value>,
  context: {
    signal: AbortSignal;
    requestSignal?: AbortSignal;
    deadlineSignal: AbortSignal;
    now: () => number;
  },
): Promise<AndroidObservationOperationOutcome<Value>> {
  const startedAt = context.now();
  try {
    return {
      kind: 'success',
      value: await rejectOnAbort(operation(), context.signal),
      durationMs: elapsed(context.now(), startedAt),
    };
  } catch (error) {
    const durationMs = elapsed(context.now(), startedAt);
    if (context.requestSignal?.aborted) return { kind: 'canceled', durationMs };
    if (context.deadlineSignal.aborted) return { kind: 'timeout', durationMs };
    return { kind: 'failure', error, durationMs };
  }
}

function rejectOnAbort<Value>(operation: Promise<Value>, signal: AbortSignal): Promise<Value> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    void operation
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function publishCompleteObservation(
  params: AndroidObservationParams,
  snapshot: SnapshotState,
): { ok: true; refsGeneration: number } | { ok: false } {
  const nextSession = buildSnapshotSession({
    session: params.session,
    sessionName: params.sessionName,
    device: params.device,
    snapshot: params.session?.snapshot,
    appBundleId: params.session?.appBundleId,
  });
  try {
    setSessionSnapshot(nextSession, snapshot);
    activateCompleteRefFrame(nextSession);
    const refsGeneration = refFrameEpoch(nextSession);
    if (refsGeneration === undefined) return { ok: false };
    params.sessionStore.set(params.sessionName, nextSession);
    return { ok: true, refsGeneration };
  } catch {
    return { ok: false };
  }
}

function elapsed(now: number, startedAt: number): number {
  return Math.max(0, Math.round(now - startedAt));
}
