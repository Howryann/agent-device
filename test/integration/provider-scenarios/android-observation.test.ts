import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  ANDROID_SNAPSHOT_HELPER_FIXTURE_ARTIFACT,
  androidSnapshotHelperOutput,
  makeAndroidSession,
  makeIosSession,
  makeSnapshotState,
} from '../../../src/__tests__/test-utils/index.ts';
import {
  admitRefMutation,
  activateCompleteRefFrame,
  refFrameEpoch,
} from '../../../src/daemon/ref-frame.ts';
import { setSessionSnapshot } from '../../../src/daemon/session-snapshot.ts';
import { AppError } from '../../../src/kernel/errors.ts';
import type { AndroidAdbProvider } from '../../../src/platforms/android/adb-executor.ts';
import { resetAndroidSnapshotHelperInstallCache } from '../../../src/platforms/android/snapshot-helper-install.ts';
import { androidSettingsXml } from './android-world.ts';
import { PROVIDER_SCENARIO_ANDROID, PROVIDER_SCENARIO_IOS_SIMULATOR } from './fixtures.ts';
import { createProviderScenarioHarness } from './harness.ts';

test('public client captures one concurrent Android observation and publishes its complete frame', async () => {
  resetAndroidSnapshotHelperInstallCache();
  const adbCalls: string[][] = [];
  const started = new Set<'accessibility' | 'foregroundApp' | 'keyboard'>();
  let releaseOverlap!: () => void;
  const overlap = new Promise<void>((resolve) => {
    releaseOverlap = resolve;
  });
  const markStarted = async (component: 'accessibility' | 'foregroundApp' | 'keyboard') => {
    started.add(component);
    if (started.size === 3) releaseOverlap();
    await overlap;
  };
  const provider: AndroidAdbProvider = {
    snapshotHelperArtifact: ANDROID_SNAPSHOT_HELPER_FIXTURE_ARTIFACT,
    exec: async (args) => {
      adbCalls.push([...args]);
      const command = args.join(' ');
      if (args.includes('--show-versioncode')) {
        return {
          stdout: `package:${ANDROID_SNAPSHOT_HELPER_FIXTURE_ARTIFACT.manifest.packageName} versionCode:999999`,
          stderr: '',
          exitCode: 0,
        };
      }
      if (command === 'shell dumpsys window windows') {
        await markStarted('foregroundApp');
        return {
          stdout: 'mCurrentFocus=Window{42 u0 com.android.settings/.Settings}\n',
          stderr: '',
          exitCode: 0,
        };
      }
      if (command === 'shell dumpsys input_method') {
        await markStarted('keyboard');
        return {
          stdout: 'mInputShown=false inputType=0x1 packageName=com.android.settings\n',
          stderr: '',
          exitCode: 0,
        };
      }
      if (command.startsWith('shell am instrument ')) {
        await markStarted('accessibility');
        return {
          stdout: androidSnapshotHelperOutput(androidSettingsXml('')),
          stderr: '',
          exitCode: 0,
        };
      }
      return { stdout: '', stderr: '', exitCode: 0 };
    },
  };
  const daemon = await createProviderScenarioHarness({
    deviceInventoryProvider: async () => [PROVIDER_SCENARIO_ANDROID],
    androidAdbProvider: () => provider,
  });
  const session = makeAndroidSession('observation', {
    device: PROVIDER_SCENARIO_ANDROID,
    appBundleId: 'com.android.settings',
  });
  daemon.setSession(session.name, session);

  try {
    const result = await daemon.client().capture.observation({ session: session.name });

    assert.deepEqual([...started].sort(), ['accessibility', 'foregroundApp', 'keyboard']);
    assert.equal(result.completeness, 'complete');
    assert.equal(result.usability, 'actionable');
    if (result.usability !== 'actionable') assert.fail('expected actionable observation');
    assert.equal(result.accessibility.value.root.rect.width, 390);
    assert.equal(result.accessibility.value.viewport.height, 600);
    assert.equal(result.accessibility.value.alert.status, 'available');
    assert.equal(result.accessibility.value.alert.value, null);
    assert.deepEqual(Object.keys(result).sort(), [
      'accessibility',
      'completeness',
      'foregroundApp',
      'keyboard',
      'platform',
      'refsGeneration',
      'schemaVersion',
      'timing',
      'usability',
      'warnings',
    ]);
    assert.deepEqual(Object.keys(result.accessibility.value).sort(), [
      'alert',
      'androidSnapshot',
      'elements',
      'root',
      'truncated',
      'viewport',
    ]);
    assert.equal(result.accessibility.value.androidSnapshot.backend, 'android-helper');
    assert.equal(
      result.accessibility.value.androidSnapshot.helperVersion,
      ANDROID_SNAPSHOT_HELPER_FIXTURE_ARTIFACT.manifest.version,
    );
    assert.ok(result.accessibility.value.elements.every((element) => element.ref.length > 0));
    assert.equal(
      adbCalls.filter((args) => args.join(' ').startsWith('shell am instrument ')).length,
      1,
    );
    assert.equal(
      adbCalls.filter((args) => args.join(' ') === 'shell dumpsys input_method').length,
      1,
    );
    assert.equal(
      adbCalls.filter((args) => args.join(' ') === 'shell dumpsys window windows').length,
      1,
    );
    assert.doesNotMatch(JSON.stringify(result), /<hierarchy|systemChrome|RAW-SUBPROCESS/);

    const stored = daemon.session(session.name);
    assert.ok(stored);
    assert.equal(result.refsGeneration, refFrameEpoch(stored));
    const firstRef = result.accessibility.value.elements[0]?.ref;
    assert.ok(firstRef);
    assert.deepEqual(
      admitRefMutation({ session: stored, refBody: firstRef, mintedGeneration: undefined }),
      { admitted: true },
    );
  } finally {
    await daemon.close();
    resetAndroidSnapshotHelperInstallCache();
  }
});

test('public diagnostic observation preserves a pre-existing frame and omits all refs', async () => {
  resetAndroidSnapshotHelperInstallCache();
  const adbCalls: string[][] = [];
  const provider: AndroidAdbProvider = {
    snapshotHelperArtifact: ANDROID_SNAPSHOT_HELPER_FIXTURE_ARTIFACT,
    exec: async (args) => {
      adbCalls.push([...args]);
      const command = args.join(' ');
      if (args.includes('--show-versioncode')) {
        return {
          stdout: `package:${ANDROID_SNAPSHOT_HELPER_FIXTURE_ARTIFACT.manifest.packageName} versionCode:999999`,
          stderr: '',
          exitCode: 0,
        };
      }
      if (command === 'shell dumpsys window windows') {
        return {
          stdout: 'mCurrentFocus=Window{42 u0 com.android.settings/.Settings}\n',
          stderr: '',
          exitCode: 0,
        };
      }
      if (command === 'shell dumpsys input_method') {
        return { stdout: 'RAW-KEYBOARD-STDOUT', stderr: 'RAW-KEYBOARD-STDERR', exitCode: 17 };
      }
      if (command.startsWith('shell am instrument ')) {
        return {
          stdout: androidSnapshotHelperOutput(androidSettingsXml('')),
          stderr: '',
          exitCode: 0,
        };
      }
      return { stdout: '', stderr: '', exitCode: 0 };
    },
  };
  const daemon = await createProviderScenarioHarness({
    deviceInventoryProvider: async () => [PROVIDER_SCENARIO_ANDROID],
    androidAdbProvider: () => provider,
  });
  const session = makeAndroidSession('diagnostic-observation', {
    device: PROVIDER_SCENARIO_ANDROID,
    appBundleId: 'com.android.settings',
  });
  const previousSnapshot = makeSnapshotState([
    {
      index: 0,
      label: 'Previously issued',
      rect: { x: 0, y: 0, width: 20, height: 20 },
      hittable: true,
    },
  ]);
  setSessionSnapshot(session, previousSnapshot);
  activateCompleteRefFrame(session);
  const previousFrame = session.refFrameTree;
  const previousGeneration = refFrameEpoch(session);
  daemon.setSession(session.name, session);

  try {
    const result = await daemon.client().capture.observation({ session: session.name });

    assert.equal(result.completeness, 'partial');
    assert.equal(result.usability, 'diagnostic');
    assert.equal(result.keyboard.status, 'unavailable');
    assert.equal(result.accessibility.status, 'available');
    if (result.accessibility.status !== 'available') assert.fail('expected accessibility facts');
    assert.equal(
      result.accessibility.value.elements.some((element) => 'ref' in element),
      false,
    );
    assert.equal('refsGeneration' in result, false);
    assert.doesNotMatch(JSON.stringify(result), /RAW-KEYBOARD/);
    assert.equal(
      adbCalls.filter((args) => args.join(' ').startsWith('shell am instrument ')).length,
      1,
    );

    const stored = daemon.session(session.name);
    assert.ok(stored);
    assert.equal(stored.snapshot, previousSnapshot);
    assert.equal(stored.refFrameTree, previousFrame);
    assert.equal(refFrameEpoch(stored), previousGeneration);
  } finally {
    await daemon.close();
    resetAndroidSnapshotHelperInstallCache();
  }
});

test('public observation rejects non-Android sessions through capability admission', async () => {
  const daemon = await createProviderScenarioHarness({
    deviceInventoryProvider: async () => [PROVIDER_SCENARIO_IOS_SIMULATOR],
  });
  const session = makeIosSession('ios-observation', {
    device: PROVIDER_SCENARIO_IOS_SIMULATOR,
    appBundleId: 'com.example.ios',
  });
  daemon.setSession(session.name, session);

  try {
    await assert.rejects(
      daemon.client().capture.observation({ session: session.name }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.code, 'UNSUPPORTED_OPERATION');
        assert.equal(error.details?.supportedOn, 'android');
        return true;
      },
    );
  } finally {
    await daemon.close();
  }
});
