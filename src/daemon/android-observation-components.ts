import type {
  AndroidObservationAccessibilityFacts,
  AndroidObservationAccessibilityValue,
  AndroidObservationActionableAccessibility,
  AndroidObservationCaptureFailureReason,
  AndroidObservationDiagnosticAccessibility,
  AndroidObservationDiagnosticAccessibilityAvailable,
  AndroidObservationDiagnosticElement,
  AndroidObservationFailure,
  AndroidObservationForegroundApp,
  AndroidObservationKeyboard,
  AndroidObservationKeyboardValue,
  AndroidObservationProbeFailureReason,
} from '../contracts/android-observation.ts';
import { MAX_ANDROID_OBSERVATION_WARNINGS } from '../contracts/android-observation.ts';
import { stripAndroidSystemChromeProvenance } from '../contracts/android-system-chrome.ts';
import { uniqueStrings } from '../kernel/collections.ts';
import { AppError, normalizeError, type NormalizedError } from '../kernel/errors.ts';
import type { SnapshotNode, SnapshotState } from '../kernel/snapshot.ts';
import type { AndroidForegroundApp } from '../platforms/android/app-parsers.ts';
import type { AndroidKeyboardObservationState } from '../platforms/android/device-input-state.ts';
import type { AndroidObservationAccessibilityCapture } from '../platforms/android/observation-capture.ts';
import { buildSnapshotState } from './handlers/snapshot-capture.ts';

export type AndroidObservationOperationOutcome<Value> =
  | { kind: 'success'; value: Value; durationMs: number }
  | { kind: 'failure'; error: unknown; durationMs: number }
  | { kind: 'timeout'; durationMs: number }
  | { kind: 'canceled'; durationMs: number };

type RawAccessibilityComponent =
  | { status: 'available'; value: AndroidObservationAccessibilityCapture }
  | {
      status: 'degraded';
      facts: AndroidObservationAccessibilityFacts & {
        elements?: AndroidObservationAccessibilityCapture['elements'];
      };
      failure: AndroidObservationFailure<AndroidObservationCaptureFailureReason>;
      sourceWarnings: string[];
    }
  | {
      status: 'unavailable';
      failure: AndroidObservationFailure<AndroidObservationCaptureFailureReason>;
    };

export function buildAndroidObservationComponents(params: {
  accessibility: AndroidObservationOperationOutcome<AndroidObservationAccessibilityCapture>;
  foregroundApp: AndroidObservationOperationOutcome<AndroidForegroundApp>;
  keyboard: AndroidObservationOperationOutcome<AndroidKeyboardObservationState>;
  timeoutMs: number;
}) {
  const accessibility = accessibilityComponent(params.accessibility, params.timeoutMs);
  const foregroundApp = foregroundAppComponent(params.foregroundApp, params.timeoutMs);
  const keyboard = keyboardComponent(params.keyboard, params.timeoutMs);
  return {
    accessibility,
    foregroundApp,
    keyboard,
    snapshot: buildObservationSnapshot(accessibility),
    warnings: observationWarnings(accessibility, foregroundApp, keyboard),
  };
}

export function buildActionableAccessibility(
  capture: AndroidObservationAccessibilityCapture,
  snapshot: SnapshotState,
): AndroidObservationActionableAccessibility {
  return {
    status: 'available',
    value: projectedAccessibilityValue(capture, publicSnapshotNodes(snapshot)),
  };
}

export function buildDiagnosticAccessibility(
  component: Extract<RawAccessibilityComponent, { status: 'available' }>,
  snapshot: SnapshotState,
): AndroidObservationDiagnosticAccessibilityAvailable;
export function buildDiagnosticAccessibility(
  component: RawAccessibilityComponent,
  snapshot: SnapshotState | undefined,
): AndroidObservationDiagnosticAccessibility;
export function buildDiagnosticAccessibility(
  component: RawAccessibilityComponent,
  snapshot: SnapshotState | undefined,
): AndroidObservationDiagnosticAccessibility {
  if (component.status === 'unavailable') return component;
  const elements = snapshot ? diagnosticSnapshotNodes(snapshot) : [];
  if (component.status === 'available') {
    return {
      status: 'available',
      value: projectedAccessibilityValue(component.value, elements),
    };
  }
  return {
    status: 'degraded',
    facts: {
      ...component.facts,
      ...(component.facts.elements ? { elements } : {}),
    },
    failure: component.failure,
  };
}

function accessibilityComponent(
  outcome: AndroidObservationOperationOutcome<AndroidObservationAccessibilityCapture>,
  timeoutMs: number,
): RawAccessibilityComponent {
  if (outcome.kind === 'timeout') {
    return {
      status: 'unavailable',
      failure: timeoutFailure(
        'capture_timed_out',
        'Android accessibility capture timed out',
        timeoutMs,
      ),
    };
  }
  if (outcome.kind !== 'success') {
    return {
      status: 'unavailable',
      failure: operationFailure(
        readCaptureReason(outcome.kind === 'failure' ? outcome.error : undefined),
        'Android accessibility capture failed',
        outcome.kind === 'failure' ? outcome.error : undefined,
      ),
    };
  }
  if (!outcome.value.truncated) return { status: 'available', value: outcome.value };
  const failure = operationFailure(
    'capture_truncated',
    'Android accessibility capture was truncated',
  );
  return {
    status: 'degraded',
    facts: {
      root: outcome.value.root,
      viewport: outcome.value.viewport,
      elements: outcome.value.elements,
      alert: outcome.value.alert
        ? { status: 'available', value: outcome.value.alert }
        : { status: 'unavailable', failure },
      truncated: true,
      androidSnapshot: outcome.value.androidSnapshot,
    },
    failure,
    sourceWarnings: outcome.value.warnings,
  };
}

function foregroundAppComponent(
  outcome: AndroidObservationOperationOutcome<AndroidForegroundApp>,
  timeoutMs: number,
): AndroidObservationForegroundApp {
  if (outcome.kind === 'timeout') {
    return {
      status: 'unavailable',
      failure: timeoutFailure(
        'probe_timed_out',
        'Android foreground app probe timed out',
        timeoutMs,
      ),
    };
  }
  if (outcome.kind !== 'success') {
    return {
      status: 'unavailable',
      failure: operationFailure(
        'probe_failed',
        'Android foreground app probe failed',
        outcome.kind === 'failure' ? outcome.error : undefined,
      ),
    };
  }
  const packageName = nonEmpty(outcome.value.package);
  const activity = nonEmpty(outcome.value.activity);
  if (packageName && activity) {
    return { status: 'available', value: { package: packageName, activity } };
  }
  return {
    status: 'degraded',
    facts: { ...(packageName ? { package: packageName } : {}), ...(activity ? { activity } : {}) },
    failure: operationFailure('facts_incomplete', 'Android foreground app facts were incomplete'),
  };
}

function keyboardComponent(
  outcome: AndroidObservationOperationOutcome<AndroidKeyboardObservationState>,
  timeoutMs: number,
): AndroidObservationKeyboard {
  if (outcome.kind === 'timeout') {
    return {
      status: 'unavailable',
      failure: timeoutFailure('probe_timed_out', 'Android keyboard probe timed out', timeoutMs),
    };
  }
  if (outcome.kind !== 'success') {
    return {
      status: 'unavailable',
      failure: operationFailure(
        'probe_failed',
        'Android keyboard probe failed',
        outcome.kind === 'failure' ? outcome.error : undefined,
      ),
    };
  }
  if (typeof outcome.value.visible === 'boolean') {
    return { status: 'available', value: outcome.value as AndroidObservationKeyboardValue };
  }
  return {
    status: 'degraded',
    facts: outcome.value,
    failure: operationFailure('facts_incomplete', 'Android keyboard visibility was not observed'),
  };
}

function buildObservationSnapshot(component: RawAccessibilityComponent): SnapshotState | undefined {
  if (component.status === 'unavailable') return undefined;
  const source = component.status === 'available' ? component.value : component.facts;
  if (!source.elements) return undefined;
  return buildSnapshotState(
    { nodes: source.elements, truncated: source.truncated, backend: 'android' },
    { snapshotInteractiveOnly: true },
  );
}

function projectedAccessibilityValue<Element>(
  capture: AndroidObservationAccessibilityCapture,
  elements: Element[],
): AndroidObservationAccessibilityValue<Element> {
  return {
    root: capture.root,
    viewport: capture.viewport,
    elements,
    alert: { status: 'available', value: capture.alert },
    truncated: false,
    androidSnapshot: capture.androidSnapshot,
  };
}

function publicSnapshotNodes(snapshot: SnapshotState): SnapshotNode[] {
  return stripAndroidSystemChromeProvenance(snapshot.nodes);
}

function diagnosticSnapshotNodes(snapshot: SnapshotState): AndroidObservationDiagnosticElement[] {
  return publicSnapshotNodes(snapshot).map(({ ref: _ref, ...node }) => node);
}

function observationWarnings(
  accessibility: RawAccessibilityComponent,
  foregroundApp: AndroidObservationForegroundApp,
  keyboard: AndroidObservationKeyboard,
): string[] {
  const sourceWarnings =
    accessibility.status === 'available'
      ? accessibility.value.warnings
      : accessibility.status === 'degraded'
        ? accessibility.sourceWarnings
        : [];
  const failures = [accessibility, foregroundApp, keyboard]
    .filter((component) => component.status !== 'available')
    .map((component) => component.failure.message);
  return uniqueStrings([...sourceWarnings, ...failures]).slice(0, MAX_ANDROID_OBSERVATION_WARNINGS);
}

function timeoutFailure<Reason extends 'capture_timed_out' | 'probe_timed_out'>(
  reason: Reason,
  message: string,
  timeoutMs: number,
): AndroidObservationFailure<Reason> {
  return { reason, code: 'COMMAND_FAILED', message, details: { timeoutMs } };
}

function operationFailure<
  Reason extends AndroidObservationCaptureFailureReason | AndroidObservationProbeFailureReason,
>(reason: Reason, message: string, error?: unknown): AndroidObservationFailure<Reason> {
  const normalized = error === undefined ? undefined : normalizeError(error);
  return {
    reason,
    code: normalized?.code ?? 'COMMAND_FAILED',
    message,
    ...failureDiagnostics(normalized),
  };
}

function failureDiagnostics(
  normalized: NormalizedError | undefined,
): Pick<AndroidObservationFailure, 'hint' | 'diagnosticId' | 'logPath'> {
  return {
    ...(normalized?.hint ? { hint: normalized.hint } : {}),
    ...(normalized?.diagnosticId ? { diagnosticId: normalized.diagnosticId } : {}),
    ...(normalized?.logPath ? { logPath: normalized.logPath } : {}),
  };
}

function readCaptureReason(error: unknown): AndroidObservationCaptureFailureReason {
  if (!(error instanceof AppError)) return 'capture_failed';
  const reason = error.details?.observationFailureReason;
  return reason === 'capture_empty' ||
    reason === 'capture_unusable' ||
    reason === 'capture_truncated' ||
    reason === 'facts_incomplete'
    ? reason
    : 'capture_failed';
}

function nonEmpty(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized ? normalized : undefined;
}
