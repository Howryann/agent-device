import net from 'node:net';
import { AppError } from '../../kernel/errors.ts';
import { emitDiagnostic } from '../../utils/diagnostics.ts';
import type { AndroidAdbExecutor } from './adb-executor.ts';

export type AndroidSnapshotHelperSessionCommandTransport = 'forward-socket' | 'adb-relay';

export type AndroidSnapshotHelperCommandSession = {
  deviceKey: string;
  port: number;
  adb: AndroidAdbExecutor;
  commandTransport: AndroidSnapshotHelperSessionCommandTransport;
};

export async function sendAndroidSnapshotHelperSessionCommand(
  session: AndroidSnapshotHelperCommandSession,
  command: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string> {
  if (session.commandTransport === 'adb-relay') {
    return await sendAdbRelayCommand(session, command, timeoutMs, signal);
  }

  const startedAtMs = Date.now();
  try {
    return await sendForwardSocketCommand(session.port, command, timeoutMs, signal);
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error;
    if (!isConnectionRefused(error)) throw error;
    // CONSERVATIVE: a remote ADB server owns its forward listener on another host.
    // Only relay after a structured local refusal so local ADB keeps the direct socket path.
    const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAtMs));
    const response = await sendAdbRelayCommand(session, command, remainingMs, signal);
    session.commandTransport = 'adb-relay';
    emitDiagnostic({
      phase: 'android_snapshot_helper_session_adb_relay',
      data: {
        deviceKey: session.deviceKey,
        port: session.port,
        reason: 'host-forward-unreachable',
      },
    });
    return response;
  }
}

function sendForwardSocketCommand(
  port: number,
  command: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (result: { value: string } | { error: unknown }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if ('error' in result) reject(result.error);
      else resolve(result.value);
    };
    const onAbort = () => {
      socket.destroy();
      finish({
        error:
          signal?.reason ??
          new AppError('COMMAND_FAILED', 'Android snapshot helper session request canceled'),
      });
    };
    const timer = setTimeout(() => {
      socket.destroy();
      finish({
        error: new AppError('COMMAND_FAILED', 'Android snapshot helper session request timed out', {
          command,
          timeoutMs,
          port,
        }),
      });
    }, timeoutMs);
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    socket.on('connect', () => {
      socket.write(`${command}\n`);
    });
    socket.on('data', (chunk) => {
      chunks.push(Buffer.from(chunk));
    });
    socket.on('error', (error) => {
      finish({ error });
    });
    socket.on('close', () => {
      finish({ value: Buffer.concat(chunks).toString('utf8') });
    });
  });
}

async function sendAdbRelayCommand(
  session: AndroidSnapshotHelperCommandSession,
  command: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string> {
  const result = await session.adb(['shell', 'nc', '-q', '1', '127.0.0.1', String(session.port)], {
    allowFailure: true,
    binaryStdout: true,
    stdin: `${command}\n`,
    timeoutMs,
    signal,
  });
  if (result.exitCode !== 0) {
    throw new AppError('COMMAND_FAILED', 'Android snapshot helper ADB relay failed', {
      command,
      timeoutMs,
      port: session.port,
      exitCode: result.exitCode,
      stderr: result.stderr,
    });
  }
  return result.stdoutBuffer?.toString('utf8') ?? result.stdout;
}

function isConnectionRefused(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === 'ECONNREFUSED';
}
