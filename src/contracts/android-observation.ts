import type { AlertInfo } from '../alert-contract.ts';
import type { AndroidInputOwner } from './android-input-ownership.ts';
import type { Rect, SnapshotNode, SnapshotQualityVerdict } from '../kernel/snapshot.ts';
import type { AndroidSnapshotBackendMetadata } from '../platforms/android/snapshot-types.ts';

export const DEFAULT_ANDROID_OBSERVATION_TIMEOUT_MS = 10_000;
export const MAX_ANDROID_OBSERVATION_WARNINGS = 20;

export type AndroidObservationCaptureFailureReason =
  | 'capture_failed'
  | 'capture_timed_out'
  | 'capture_empty'
  | 'capture_unusable'
  | 'capture_truncated'
  | 'facts_incomplete';

export type AndroidObservationProbeFailureReason =
  | 'probe_failed'
  | 'probe_timed_out'
  | 'facts_incomplete';

export type AndroidObservationFailureReason =
  | AndroidObservationCaptureFailureReason
  | AndroidObservationProbeFailureReason;

export type AndroidObservationFailure<
  Reason extends AndroidObservationFailureReason = AndroidObservationFailureReason,
> = {
  reason: Reason;
  code: string;
  message: string;
  hint?: string;
  diagnosticId?: string;
  logPath?: string;
  details?: { timeoutMs?: number };
};

export type AndroidObservationAvailable<T> = {
  status: 'available';
  value: T;
  facts?: never;
  failure?: never;
};

export type AndroidObservationDegraded<
  Facts,
  Reason extends AndroidObservationFailureReason = AndroidObservationFailureReason,
> = {
  status: 'degraded';
  facts: Facts;
  failure: AndroidObservationFailure<Reason>;
  value?: never;
};

export type AndroidObservationUnavailable<
  Reason extends AndroidObservationFailureReason = AndroidObservationFailureReason,
> = {
  status: 'unavailable';
  failure: AndroidObservationFailure<Reason>;
  value?: never;
  facts?: never;
};

export type AndroidObservationRoot = {
  rect: Rect;
  nodeCount: number;
  windowCount?: number;
  systemSurfaceOnly: boolean;
};

export type AndroidObservationViewport = {
  width: number;
  height: number;
  orientation: 'portrait' | 'landscape';
};

export type AndroidObservationDiagnosticElement = Omit<SnapshotNode, 'ref'> & {
  ref?: never;
};

export type AndroidObservationAlert =
  | AndroidObservationAvailable<AlertInfo | null>
  | AndroidObservationUnavailable<AndroidObservationCaptureFailureReason>;

export type AndroidObservationAccessibilityValue<Element> = {
  root: AndroidObservationRoot;
  viewport: AndroidObservationViewport;
  elements: Element[];
  alert: AndroidObservationAvailable<AlertInfo | null>;
  truncated: false;
  snapshotQuality?: SnapshotQualityVerdict;
  androidSnapshot: AndroidSnapshotBackendMetadata;
};

export type AndroidObservationAccessibilityFacts = Partial<
  Omit<
    AndroidObservationAccessibilityValue<AndroidObservationDiagnosticElement>,
    'alert' | 'truncated'
  >
> & {
  alert?: AndroidObservationAlert;
  truncated?: boolean;
};

export type AndroidObservationActionableAccessibility = AndroidObservationAvailable<
  AndroidObservationAccessibilityValue<SnapshotNode>
>;

export type AndroidObservationDiagnosticAccessibilityAvailable = AndroidObservationAvailable<
  AndroidObservationAccessibilityValue<AndroidObservationDiagnosticElement>
>;

export type AndroidObservationAccessibilityUnavailable =
  | AndroidObservationDegraded<
      AndroidObservationAccessibilityFacts,
      AndroidObservationCaptureFailureReason
    >
  | AndroidObservationUnavailable<AndroidObservationCaptureFailureReason>;

export type AndroidObservationDiagnosticAccessibility =
  | AndroidObservationDiagnosticAccessibilityAvailable
  | AndroidObservationAccessibilityUnavailable;

export type AndroidObservationForegroundAppValue = {
  package: string;
  activity: string;
};

export type AndroidObservationForegroundAppFacts = Partial<AndroidObservationForegroundAppValue>;

export type AndroidObservationForegroundAppAvailable =
  AndroidObservationAvailable<AndroidObservationForegroundAppValue>;

export type AndroidObservationForegroundAppUnavailable =
  | AndroidObservationDegraded<
      AndroidObservationForegroundAppFacts,
      AndroidObservationProbeFailureReason
    >
  | AndroidObservationUnavailable<AndroidObservationProbeFailureReason>;

export type AndroidObservationForegroundApp =
  | AndroidObservationForegroundAppAvailable
  | AndroidObservationForegroundAppUnavailable;

export type AndroidObservationKeyboardType =
  | 'text'
  | 'number'
  | 'email'
  | 'phone'
  | 'password'
  | 'datetime'
  | 'unknown';

export type AndroidObservationKeyboardValue = {
  visible: boolean;
  inputType?: string;
  type?: AndroidObservationKeyboardType;
  inputMethodPackage?: string;
  focusedPackage?: string;
  focusedResourceId?: string;
  inputOwner: AndroidInputOwner;
};

export type AndroidObservationKeyboardFacts = Partial<AndroidObservationKeyboardValue>;

export type AndroidObservationKeyboardAvailable =
  AndroidObservationAvailable<AndroidObservationKeyboardValue>;

export type AndroidObservationKeyboardUnavailable =
  | AndroidObservationDegraded<
      AndroidObservationKeyboardFacts,
      AndroidObservationProbeFailureReason
    >
  | AndroidObservationUnavailable<AndroidObservationProbeFailureReason>;

export type AndroidObservationKeyboard =
  | AndroidObservationKeyboardAvailable
  | AndroidObservationKeyboardUnavailable;

export type AndroidObservationTiming = {
  durationMs: number;
  accessibilityMs: number;
  foregroundAppMs: number;
  keyboardMs: number;
};

type AndroidObservationBase = {
  schemaVersion: 1;
  platform: 'android';
  timing: AndroidObservationTiming;
  warnings: string[];
};

export type AndroidCompleteActionableObservation = AndroidObservationBase & {
  completeness: 'complete';
  usability: 'actionable';
  accessibility: AndroidObservationActionableAccessibility;
  foregroundApp: AndroidObservationForegroundAppAvailable;
  keyboard: AndroidObservationKeyboardAvailable;
  refsGeneration: number;
  usabilityReason?: never;
};

export type AndroidCompleteDiagnosticObservation = AndroidObservationBase & {
  completeness: 'complete';
  usability: 'diagnostic';
  accessibility: AndroidObservationDiagnosticAccessibilityAvailable;
  foregroundApp: AndroidObservationForegroundAppAvailable;
  keyboard: AndroidObservationKeyboardAvailable;
  usabilityReason: 'not_settled' | 'ref_publication_failed';
  refsGeneration?: never;
};

type AndroidPartialObservationComponents =
  | {
      accessibility: AndroidObservationAccessibilityUnavailable;
      foregroundApp: AndroidObservationForegroundApp;
      keyboard: AndroidObservationKeyboard;
    }
  | {
      accessibility: AndroidObservationDiagnosticAccessibilityAvailable;
      foregroundApp: AndroidObservationForegroundAppUnavailable;
      keyboard: AndroidObservationKeyboard;
    }
  | {
      accessibility: AndroidObservationDiagnosticAccessibilityAvailable;
      foregroundApp: AndroidObservationForegroundAppAvailable;
      keyboard: AndroidObservationKeyboardUnavailable;
    };

export type AndroidPartialDiagnosticObservation = AndroidObservationBase &
  AndroidPartialObservationComponents & {
    completeness: 'partial';
    usability: 'diagnostic';
    usabilityReason: 'bundle_partial';
    refsGeneration?: never;
  };

export type AndroidObservationBundle =
  | AndroidCompleteActionableObservation
  | AndroidCompleteDiagnosticObservation
  | AndroidPartialDiagnosticObservation;
