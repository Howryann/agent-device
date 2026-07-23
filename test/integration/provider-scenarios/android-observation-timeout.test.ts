import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  ANDROID_SNAPSHOT_HELPER_FIXTURE_ARTIFACT,
  androidSnapshotHelperOutput,
  makeAndroidSession,
} from '../../../src/__tests__/test-utils/index.ts';
import type {
  AndroidAdbExecutorResult,
  AndroidAdbProvider,
} from '../../../src/platforms/android/adb-executor.ts';
import { resetAndroidSnapshotHelperInstallCache } from '../../../src/platforms/android/snapshot-helper-install.ts';
import type { AndroidObservationBundle } from '../../../src/sdk/index.ts';
import { androidSettingsXml } from './android-world.ts';
import { PROVIDER_SCENARIO_ANDROID } from './fixtures.ts';
import { createProviderScenarioHarness } from './harness.ts';

type ObservationComponent = 'accessibility' | 'foregroundApp' | 'keyboard';

const TIMEOUT_CASES = [
  { component: 'accessibility', reason: 'capture_timed_out' },
  { component: 'foregroundApp', reason: 'probe_timed_out' },
  { component: 'keyboard', reason: 'probe_timed_out' },
] as const;
const COMPONENT_TIMEOUT_MS = 100;

for (const timeoutCase of TIMEOUT_CASES) {
  test(`public client through daemon classifies ${timeoutCase.component} deadline as diagnostic data`, async () => {
    resetAndroidSnapshotHelperInstallCache();
    const adbCalls: string[][] = [];
    const daemon = await createProviderScenarioHarness({
      deviceInventoryProvider: async () => [PROVIDER_SCENARIO_ANDROID],
      androidAdbProvider: () => timeoutProvider(timeoutCase.component, adbCalls),
    });
    const session = makeAndroidSession(`observation-timeout-${timeoutCase.component}`, {
      device: PROVIDER_SCENARIO_ANDROID,
      appBundleId: 'com.android.settings',
    });
    daemon.setSession(session.name, session);

    try {
      const result = await daemon.client().capture.observation({
        session: session.name,
        timeoutMs: COMPONENT_TIMEOUT_MS,
      });

      assert.equal(result.completeness, 'partial');
      assert.equal(result.usability, 'diagnostic');
      const timedOut = result[timeoutCase.component];
      assert.equal(timedOut.status, 'unavailable');
      assert.equal(timedOut.failure.reason, timeoutCase.reason);
      assert.deepEqual(timedOut.failure.details, { timeoutMs: COMPONENT_TIMEOUT_MS });
      assert.equal('refsGeneration' in result, false);
      assertRefFreeAccessibility(result.accessibility);
      assert.equal(
        adbCalls.filter((args) => args.join(' ').startsWith('shell am instrument ')).length,
        1,
      );
    } finally {
      await daemon.close();
      resetAndroidSnapshotHelperInstallCache();
    }
  });
}

function timeoutProvider(
  timedOutComponent: ObservationComponent,
  adbCalls: string[][],
): AndroidAdbProvider {
  return {
    snapshotHelperArtifact: ANDROID_SNAPSHOT_HELPER_FIXTURE_ARTIFACT,
    exec: async (args, options) => {
      adbCalls.push([...args]);
      return await timeoutCommandResult(timedOutComponent, args, options?.signal);
    },
  };
}

async function timeoutCommandResult(
  timedOutComponent: ObservationComponent,
  args: string[],
  signal: AbortSignal | undefined,
): Promise<AndroidAdbExecutorResult> {
  if (args.includes('--show-versioncode')) {
    return {
      stdout: `package:${ANDROID_SNAPSHOT_HELPER_FIXTURE_ARTIFACT.manifest.packageName} versionCode:999999`,
      stderr: '',
      exitCode: 0,
    };
  }
  const command = args.join(' ');
  if (command === 'shell dumpsys window windows') {
    return await foregroundAppResult(timedOutComponent, signal);
  }
  if (command === 'shell dumpsys input_method') {
    return await keyboardResult(timedOutComponent, signal);
  }
  if (command.startsWith('shell am instrument ')) {
    return await accessibilityResult(timedOutComponent, signal);
  }
  return { stdout: '', stderr: '', exitCode: 0 };
}

async function foregroundAppResult(
  timedOutComponent: ObservationComponent,
  signal: AbortSignal | undefined,
): Promise<AndroidAdbExecutorResult> {
  if (timedOutComponent === 'foregroundApp') return await rejectWhenAborted(signal);
  return {
    stdout: 'mCurrentFocus=Window{42 u0 com.android.settings/.Settings}\n',
    stderr: '',
    exitCode: 0,
  };
}

async function keyboardResult(
  timedOutComponent: ObservationComponent,
  signal: AbortSignal | undefined,
): Promise<AndroidAdbExecutorResult> {
  if (timedOutComponent === 'keyboard') return await rejectWhenAborted(signal);
  return {
    stdout: 'mInputShown=false inputType=0x1 packageName=com.android.settings\n',
    stderr: '',
    exitCode: 0,
  };
}

async function accessibilityResult(
  timedOutComponent: ObservationComponent,
  signal: AbortSignal | undefined,
): Promise<AndroidAdbExecutorResult> {
  if (timedOutComponent === 'accessibility') return await rejectWhenAborted(signal);
  return {
    stdout: androidSnapshotHelperOutput(androidSettingsXml('')),
    stderr: '',
    exitCode: 0,
  };
}

async function rejectWhenAborted(
  signal: AbortSignal | undefined,
): Promise<AndroidAdbExecutorResult> {
  if (!signal) throw new Error('Observation component did not receive the shared deadline signal');
  if (!signal.aborted) {
    await new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    );
  }
  throw signal.reason;
}

function assertRefFreeAccessibility(
  accessibility: AndroidObservationBundle['accessibility'],
): void {
  if (accessibility.status !== 'available') return;
  assert.equal(
    accessibility.value.elements.some((element) => 'ref' in element),
    false,
  );
}
