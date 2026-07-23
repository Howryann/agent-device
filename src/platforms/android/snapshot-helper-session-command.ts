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
): Promise<string> {
  if (session.commandTransport === 'adb-relay') {
    return await sendAdbRelayCommand(session, command, timeoutMs);
  }

  const startedAtMs = Date.now();
  try {
    return await sendForwardSocketCommand(session.port, command, timeoutMs);
  } catch (error) {
    if (!isConnectionRefused(error)) throw error;
    // CONSERVATIVE: a remote ADB server owns its forward listener on another host.
    // Only relay after a structured local refusal so local ADB keeps the direct socket path.
    const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAtMs));
    const response = await sendAdbRelayCommand(session, command, remainingMs);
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
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      socket.destroy();
      reject(
        new AppError('COMMAND_FAILED', 'Android snapshot helper session request timed out', {
          command,
          timeoutMs,
          port,
        }),
      );
    }, timeoutMs);
    socket.on('connect', () => {
      socket.write(`${command}\n`);
    });
    socket.on('data', (chunk) => {
      chunks.push(Buffer.from(chunk));
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on('close', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

async function sendAdbRelayCommand(
  session: AndroidSnapshotHelperCommandSession,
  command: string,
  timeoutMs: number,
): Promise<string> {
  const result = await session.adb(['shell', 'nc', '-q', '1', '127.0.0.1', String(session.port)], {
    allowFailure: true,
    binaryStdout: true,
    stdin: `${command}\n`,
    timeoutMs,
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
