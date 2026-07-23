import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'vitest';
import {
  ANDROID_EMULATOR,
  ANDROID_SNAPSHOT_HELPER_FIXTURE_ARTIFACT,
  createAndroidSnapshotHelperExecutor,
} from '../../../__tests__/test-utils/index.ts';
import type { AndroidAdbExecutor } from '../adb-executor.ts';
import { captureAndroidObservationAccessibility } from '../observation-capture.ts';
import { resetAndroidSnapshotHelperInstallCache } from '../snapshot-helper-install.ts';

beforeEach(() => resetAndroidSnapshotHelperInstallCache());
afterEach(() => resetAndroidSnapshotHelperInstallCache());

test('derives root, viewport, elements, alert, and backend from one full helper capture', async () => {
  const calls: string[][] = [];
  const helper = createAndroidSnapshotHelperExecutor({
    exec: async () => ({ stdout: '', stderr: '', exitCode: 0 }),
    captureXml: () => observationXml(),
  });
  const adb: AndroidAdbExecutor = async (args, options) => {
    calls.push([...args]);
    return await helper(args, options);
  };

  const result = await captureAndroidObservationAccessibility(ANDROID_EMULATOR, {
    helperAdb: adb,
    helperArtifact: ANDROID_SNAPSHOT_HELPER_FIXTURE_ARTIFACT,
  });

  assert.deepEqual(result.root, {
    rect: { x: 0, y: 0, width: 390, height: 600 },
    nodeCount: 2,
    systemSurfaceOnly: false,
  });
  assert.deepEqual(result.viewport, { width: 390, height: 600, orientation: 'portrait' });
  assert.deepEqual(
    result.elements.map((node) => node.label),
    ['Continue'],
  );
  assert.equal(result.alert, null);
  assert.equal(result.androidSnapshot.backend, 'android-helper');
  assert.equal(
    calls.filter((args) => args[0] === 'shell' && args[1] === 'am' && args[2] === 'instrument')
      .length,
    1,
  );
});

function observationXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<hierarchy rotation="0">',
    '  <node text="" resource-id="com.example:id/root" class="android.widget.FrameLayout" package="com.example" bounds="[0,0][390,600]" clickable="false" enabled="true">',
    '    <node text="Continue" resource-id="com.example:id/continue" class="android.widget.Button" package="com.example" bounds="[20,100][160,148]" clickable="true" enabled="true" focusable="true" />',
    '  </node>',
    '</hierarchy>',
  ].join('\n');
}
