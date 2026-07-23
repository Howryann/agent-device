import assert from 'node:assert/strict';
import { test } from 'vitest';
import { INTERNAL_COMMANDS } from '../../command-catalog.ts';
import { withTargetDeviceResolutionScope } from '../../core/dispatch-resolve.ts';
import { ANDROID_EMULATOR, makeSessionStore } from '../../__tests__/test-utils/index.ts';
import { resolveRequestExecutionLockKeys } from '../request-binding.ts';

test('sessionless Android observation resolves and locks the selected default device', async () => {
  const sessionStore = makeSessionStore('agent-device-observation-lock-');
  const keys = await withTargetDeviceResolutionScope(
    async () => [ANDROID_EMULATOR],
    async () =>
      await resolveRequestExecutionLockKeys({
        req: {
          command: INTERNAL_COMMANDS.captureObservation,
          token: 'token',
          session: 'observation',
          positionals: [],
          flags: {},
        },
        sessionName: 'observation',
        sessionStore,
      }),
  );

  assert.deepEqual(keys, [`session:observation`, `device:${ANDROID_EMULATOR.id}`]);
});
