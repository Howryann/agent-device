import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';
import { INTERNAL_COMMANDS } from '../../../command-catalog.ts';
import {
  ANDROID_EMULATOR,
  makeAndroidSession,
  makeSessionStore,
} from '../../../__tests__/test-utils/index.ts';
import {
  setActiveProviderDeviceRuntimes,
  type ProviderDeviceRuntime,
} from '../../../provider-device-runtime.ts';
import { handleAndroidObservationCommand } from '../snapshot-observation.ts';

afterEach(() => setActiveProviderDeviceRuntimes([]));

test('rejects a provider-owned Android device without an ADB execution seam', async () => {
  const sessionStore = makeSessionStore('agent-device-observation-provider-');
  const session = makeAndroidSession('observation-provider', {
    device: ANDROID_EMULATOR,
    appBundleId: 'com.example',
  });
  sessionStore.set(session.name, session);
  setActiveProviderDeviceRuntimes([
    {
      provider: 'webdriver-only',
      ownsDevice: (device) => device.id === ANDROID_EMULATOR.id,
    } as ProviderDeviceRuntime,
  ]);

  const response = await handleAndroidObservationCommand({
    req: {
      command: INTERNAL_COMMANDS.captureObservation,
      token: 'token',
      session: session.name,
      positionals: [],
      flags: {},
    },
    sessionName: session.name,
    sessionStore,
  });

  assert.equal(response.ok, false);
  if (response.ok) assert.fail('expected unsupported provider response');
  assert.equal(response.error.code, 'UNSUPPORTED_OPERATION');
  assert.equal(response.error.details?.supportedOn, 'android-adb');
  assert.equal(session.snapshot, undefined);
});
