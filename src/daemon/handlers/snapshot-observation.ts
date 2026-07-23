import { INTERNAL_COMMANDS } from '../../command-catalog.ts';
import { DEFAULT_ANDROID_OBSERVATION_TIMEOUT_MS } from '../../contracts/android-observation.ts';
import { isActiveProviderDevice } from '../../provider-device-runtime.ts';
import type { AndroidAdbExecutor } from '../../platforms/android/adb-executor.ts';
import { getRequestSignal } from '../../request/cancel.ts';
import { requireIntInRange } from '../../utils/validation.ts';
import { captureAndroidObservation } from '../android-observation.ts';
import type { SessionStore } from '../session-store.ts';
import type { DaemonRequest, DaemonResponse } from '../types.ts';
import { errorResponse, requireCommandSupported } from './response.ts';
import { resolveSessionDevice } from './snapshot-session.ts';

const MAX_OBSERVATION_TIMEOUT_MS = 2_147_483_647;

export async function handleAndroidObservationCommand(params: {
  req: DaemonRequest;
  sessionName: string;
  sessionStore: SessionStore;
  androidAdbExecutor?: AndroidAdbExecutor;
}): Promise<DaemonResponse> {
  const { req, sessionName, sessionStore } = params;
  const { session, device } = await resolveSessionDevice(sessionStore, sessionName, req.flags);
  const unsupported = requireCommandSupported(INTERNAL_COMMANDS.captureObservation, device, {
    message: 'Android observation is not supported on this device',
  });
  if (unsupported) return unsupported;
  if (isActiveProviderDevice(device) && !params.androidAdbExecutor) {
    return errorResponse(
      'UNSUPPORTED_OPERATION',
      'Android observation requires an ADB-backed device provider',
      { supportedOn: 'android-adb' },
    );
  }
  const timeoutMs = requireIntInRange(
    req.flags?.timeoutMs ?? DEFAULT_ANDROID_OBSERVATION_TIMEOUT_MS,
    'timeoutMs',
    1,
    MAX_OBSERVATION_TIMEOUT_MS,
  );
  const bundle = await captureAndroidObservation({
    device,
    session,
    sessionName,
    sessionStore,
    androidAdbExecutor: params.androidAdbExecutor,
    timeoutMs,
    requestSignal: getRequestSignal(req.meta?.requestId),
  });
  return { ok: true, data: { ...bundle } };
}
