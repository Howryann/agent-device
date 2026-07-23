import assert from 'node:assert/strict';
import { test } from 'vitest';
import { buildAndroidObservationComponents } from './android-observation-components.ts';

test('classifies timed-out capture and unknown keyboard facts without inventing negatives', () => {
  const components = buildAndroidObservationComponents({
    accessibility: { kind: 'timeout', durationMs: 50 },
    foregroundApp: {
      kind: 'success',
      durationMs: 5,
      value: { package: 'com.example', activity: 'com.example.MainActivity' },
    },
    keyboard: {
      kind: 'success',
      durationMs: 6,
      value: { inputType: '0x1', inputOwner: 'app' },
    },
    timeoutMs: 50,
  });

  assert.equal(components.accessibility.status, 'unavailable');
  assert.equal(components.accessibility.failure.reason, 'capture_timed_out');
  assert.equal(components.keyboard.status, 'degraded');
  if (components.keyboard.status !== 'degraded') assert.fail('expected unknown keyboard facts');
  assert.equal('visible' in components.keyboard.facts, false);
  assert.equal(components.snapshot, undefined);
  assert.deepEqual(components.warnings, [
    'Android accessibility capture timed out',
    'Android keyboard visibility was not observed',
  ]);
});
