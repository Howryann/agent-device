import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { AndroidAdbExecutor } from '../adb-executor.ts';
import { sendAndroidSnapshotHelperSessionCommand } from '../snapshot-helper-session-command.ts';

test('propagates caller cancellation through an active adb relay', async () => {
  const request = new AbortController();
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const adb: AndroidAdbExecutor = async (_args, options) => {
    assert.equal(options?.signal, request.signal);
    markStarted();
    return await new Promise<never>((_resolve, reject) => {
      const signal = options?.signal;
      assert.ok(signal);
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  };

  const pending = sendAndroidSnapshotHelperSessionCommand(
    {
      deviceKey: 'android:remote-device',
      port: 37_223,
      adb,
      commandTransport: 'adb-relay',
    },
    'snapshot request-1',
    5_000,
    request.signal,
  );
  await started;
  request.abort(new Error('request canceled'));

  await assert.rejects(pending, { message: 'request canceled' });
});
