import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createAgentDeviceClient } from '../agent-device-client.ts';
import { INTERNAL_COMMANDS } from '../command-catalog.ts';
import type { AndroidObservationBundle } from '../contracts/android-observation.ts';
import type { DaemonRequest } from '../kernel/contracts.ts';

const FAILURE = {
  reason: 'capture_failed',
  code: 'COMMAND_FAILED',
  message: 'Android accessibility capture failed',
} as const;

const PARTIAL_BUNDLE = {
  schemaVersion: 1,
  platform: 'android',
  completeness: 'partial',
  usability: 'diagnostic',
  usabilityReason: 'bundle_partial',
  accessibility: { status: 'unavailable', failure: FAILURE },
  foregroundApp: {
    status: 'unavailable',
    failure: { ...FAILURE, reason: 'probe_failed' },
  },
  keyboard: {
    status: 'unavailable',
    failure: { ...FAILURE, reason: 'probe_failed' },
  },
  timing: { durationMs: 10, accessibilityMs: 10, foregroundAppMs: 2, keyboardMs: 3 },
  warnings: ['Android accessibility capture failed'],
} satisfies AndroidObservationBundle;

test('capture.observation invokes the internal daemon command with typed options', async () => {
  const calls: Array<Omit<DaemonRequest, 'token'>> = [];
  const client = createAgentDeviceClient(
    { session: 'configured-session' },
    {
      transport: async (request) => {
        calls.push(request);
        return { ok: true, data: { ...PARTIAL_BUNDLE } };
      },
    },
  );

  const result: AndroidObservationBundle = await client.capture.observation({
    session: 'observation-session',
    platform: 'android',
    serial: 'emulator-5554',
    timeoutMs: 4_321,
  });

  assert.deepEqual(result, PARTIAL_BUNDLE);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.command, INTERNAL_COMMANDS.captureObservation);
  assert.deepEqual(calls[0]?.positionals, []);
  assert.equal(calls[0]?.session, 'observation-session');
  assert.equal(calls[0]?.flags?.platform, 'android');
  assert.equal(calls[0]?.flags?.serial, 'emulator-5554');
  assert.equal(calls[0]?.flags?.timeoutMs, 4_321);
});
