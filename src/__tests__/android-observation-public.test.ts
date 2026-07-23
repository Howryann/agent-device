import assert from 'node:assert/strict';
import { test } from 'vitest';
import type {
  AndroidObservationBundle,
  AndroidObservationFailureReason,
  CaptureObservationOptions,
} from '../sdk/index.ts';

type IsAssignable<Source, Target> = [Source] extends [Target] ? true : false;
type IsEqual<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <Value>() => Value extends Right ? 1 : 2
    ? true
    : false;
type AssertFalse<Value extends false> = Value;
type AssertTrue<Value extends true> = Value;
type ActionableBranch = Extract<AndroidObservationBundle, { usability: 'actionable' }>;
type CompleteDiagnosticBranch = Extract<
  AndroidObservationBundle,
  { completeness: 'complete'; usability: 'diagnostic' }
>;

const timing = {
  durationMs: 20,
  accessibilityMs: 18,
  foregroundAppMs: 4,
  keyboardMs: 3,
};
const foregroundApp: ActionableBranch['foregroundApp'] = {
  status: 'available',
  value: { package: 'com.example', activity: 'com.example.MainActivity' },
};
const keyboard: ActionableBranch['keyboard'] = {
  status: 'available',
  value: { visible: false, inputOwner: 'app' },
};
const actionableAccessibility: ActionableBranch['accessibility'] = {
  status: 'available',
  value: {
    root: {
      rect: { x: 0, y: 0, width: 390, height: 844 },
      nodeCount: 1,
      systemSurfaceOnly: false,
    },
    viewport: { width: 390, height: 844, orientation: 'portrait' },
    elements: [{ index: 0, ref: 'e1', label: 'Continue', hittable: true }],
    alert: { status: 'available', value: null },
    truncated: false,
    androidSnapshot: { backend: 'android-helper' },
  },
};
const diagnosticAccessibility: CompleteDiagnosticBranch['accessibility'] = {
  status: 'available',
  value: {
    root: {
      rect: { x: 0, y: 0, width: 390, height: 844 },
      nodeCount: 1,
      systemSurfaceOnly: false,
    },
    viewport: { width: 390, height: 844, orientation: 'portrait' },
    elements: [{ index: 0, label: 'Continue', hittable: true }],
    alert: { status: 'available', value: null },
    truncated: false,
    androidSnapshot: { backend: 'android-helper' },
  },
};

const completeActionable = {
  schemaVersion: 1,
  platform: 'android',
  completeness: 'complete',
  usability: 'actionable',
  accessibility: actionableAccessibility,
  foregroundApp,
  keyboard,
  refsGeneration: 41,
  timing,
  warnings: [],
} satisfies AndroidObservationBundle;

const completeDiagnostic = {
  schemaVersion: 1,
  platform: 'android',
  completeness: 'complete',
  usability: 'diagnostic',
  usabilityReason: 'ref_publication_failed',
  accessibility: diagnosticAccessibility,
  foregroundApp,
  keyboard,
  timing,
  warnings: [],
} satisfies AndroidObservationBundle;

const partialDiagnostic = {
  schemaVersion: 1,
  platform: 'android',
  completeness: 'partial',
  usability: 'diagnostic',
  usabilityReason: 'bundle_partial',
  accessibility: diagnosticAccessibility,
  foregroundApp: {
    status: 'unavailable',
    failure: {
      reason: 'probe_failed',
      code: 'COMMAND_FAILED',
      message: 'Android foreground app probe failed',
    },
  },
  keyboard,
  timing,
  warnings: ['Android foreground app probe failed'],
} satisfies AndroidObservationBundle;

type MissingActionableGeneration = Omit<typeof completeActionable, 'refsGeneration'>;
type PartialActionable = Omit<typeof completeActionable, 'completeness'> & {
  completeness: 'partial';
};
type DiagnosticWithGeneration = typeof completeDiagnostic & { refsGeneration: number };
type DiagnosticElementWithRef = Omit<typeof completeDiagnostic, 'accessibility'> & {
  accessibility: typeof actionableAccessibility;
};
type CompleteWithFailedProbe = Omit<typeof completeDiagnostic, 'foregroundApp'> & {
  foregroundApp: typeof partialDiagnostic.foregroundApp;
};
type PartialWithAllComponentsAvailable = Omit<
  typeof completeDiagnostic,
  'completeness' | 'usabilityReason'
> & {
  completeness: 'partial';
  usabilityReason: 'bundle_partial';
};

const missingGenerationIsImpossible: AssertFalse<
  IsAssignable<MissingActionableGeneration, AndroidObservationBundle>
> = false;
const partialActionableIsImpossible: AssertFalse<
  IsAssignable<PartialActionable, AndroidObservationBundle>
> = false;
const diagnosticGenerationIsImpossible: AssertFalse<
  IsAssignable<DiagnosticWithGeneration, AndroidObservationBundle>
> = false;
const diagnosticRefIsImpossible: AssertFalse<
  IsAssignable<DiagnosticElementWithRef, AndroidObservationBundle>
> = false;
const completeFailureIsImpossible: AssertFalse<
  IsAssignable<CompleteWithFailedProbe, AndroidObservationBundle>
> = false;
const partialAllAvailableIsImpossible: AssertFalse<
  IsAssignable<PartialWithAllComponentsAvailable, AndroidObservationBundle>
> = false;
const failureReasonsAreClosed: AssertTrue<
  IsEqual<
    AndroidObservationFailureReason,
    | 'capture_failed'
    | 'capture_timed_out'
    | 'capture_empty'
    | 'capture_unusable'
    | 'capture_truncated'
    | 'probe_failed'
    | 'probe_timed_out'
    | 'facts_incomplete'
  >
> = true;

const options = {
  platform: 'android',
  serial: 'emulator-5554',
  session: 'observation',
  timeoutMs: 10_000,
} satisfies CaptureObservationOptions;

const invalidOptions = {
  // @ts-expect-error Observation does not accept screenshot coupling.
  screenshot: true,
} satisfies CaptureObservationOptions;

void invalidOptions;

test('package-root observation types expose only the three valid top-level branches', () => {
  assert.deepEqual(
    [
      completeActionable.usability,
      completeDiagnostic.usabilityReason,
      partialDiagnostic.usabilityReason,
      missingGenerationIsImpossible,
      partialActionableIsImpossible,
      diagnosticGenerationIsImpossible,
      diagnosticRefIsImpossible,
      completeFailureIsImpossible,
      partialAllAvailableIsImpossible,
      failureReasonsAreClosed,
      options.timeoutMs,
    ],
    [
      'actionable',
      'ref_publication_failed',
      'bundle_partial',
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      10_000,
    ],
  );
});
