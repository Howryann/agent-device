import assert from 'node:assert/strict';
import { test } from 'vitest';
import { STRUCTURED_BATCH_COMMAND_NAMES } from '../../../batch-policy.ts';
import { INTERNAL_COMMANDS, listCliCommandNames } from '../../../command-catalog.ts';
import {
  getDaemonCommandRoute,
  resolveRefFrameEffect,
  shouldLockSessionExecution,
} from '../../../daemon/daemon-command-registry.ts';
import {
  commandDescriptors,
  listMcpExposedCommandNames,
  resolveCommandRecordsSessionAction,
  resolveCommandTimeoutPolicy,
} from '../registry.ts';

test('Android observation is an explicitly timed internal read-only Node route', () => {
  const command = INTERNAL_COMMANDS.captureObservation;
  const descriptor = commandDescriptors.find((candidate) => candidate.name === command);

  assert.ok(descriptor);
  assert.equal(descriptor.catalog.group, 'internal');
  assert.deepEqual(descriptor.capability, {
    android: { emulator: true, device: true, unknown: true },
  });
  assert.equal(getDaemonCommandRoute(command), 'snapshot');
  assert.equal(
    resolveRefFrameEffect({ command, token: 'token', session: 'session', positionals: [] }),
    'preserve',
  );
  assert.equal(shouldLockSessionExecution(command), true);
  assert.equal(resolveCommandRecordsSessionAction(command), false);
  assert.equal((STRUCTURED_BATCH_COMMAND_NAMES as readonly string[]).includes(command), false);
  assert.equal((listMcpExposedCommandNames() as readonly string[]).includes(command), false);
  assert.equal((listCliCommandNames() as readonly string[]).includes(command), false);
  assert.equal('dispatch' in descriptor, false);
  assert.deepEqual(resolveCommandTimeoutPolicy(command), {
    budget: { source: 'flag', envelope: 'widen', defaultBudgetMs: 10_000 },
    envelopeMs: 90_000,
    onTimeout: 'preserve-daemon',
  });
});
