import type { AlertInfo } from '../../alert-contract.ts';
import type {
  AndroidObservationRoot,
  AndroidObservationViewport,
} from '../../contracts/android-observation.ts';
import { AppError } from '../../kernel/errors.ts';
import type { DeviceInfo } from '../../kernel/device.ts';
import type { RawSnapshotNode, Rect } from '../../kernel/snapshot.ts';
import { findAndroidAlertCandidate } from './alert-detection.ts';
import {
  buildAndroidSnapshotFromSource,
  captureAndroidSnapshotSource,
  type AndroidSnapshotOptions,
} from './snapshot.ts';
import type { AndroidSnapshotBackendMetadata } from './snapshot-types.ts';
import type { AndroidUiHierarchy } from './ui-hierarchy.ts';

export type AndroidObservationAccessibilityCapture = {
  root: AndroidObservationRoot;
  viewport: AndroidObservationViewport;
  elements: RawSnapshotNode[];
  alert: AlertInfo | null;
  truncated: boolean;
  androidSnapshot: AndroidSnapshotBackendMetadata;
  warnings: string[];
};

export async function captureAndroidObservationAccessibility(
  device: DeviceInfo,
  options: AndroidSnapshotOptions,
): Promise<AndroidObservationAccessibilityCapture> {
  const source = await captureAndroidSnapshotSource(device, options);
  const full = buildAndroidSnapshotFromSource(source, {
    ...options,
    interactiveOnly: false,
  });
  const interactive = buildAndroidSnapshotFromSource(source, {
    ...options,
    interactiveOnly: true,
  });
  const treeNodes = flattenAndroidTree(source.tree);
  const rootRect = boundingRect(treeNodes.flatMap(observationRects));
  if (!rootRect || full.nodes.length === 0) {
    throw new AppError('COMMAND_FAILED', 'Android observation capture returned no usable nodes', {
      observationFailureReason: full.nodes.length === 0 ? 'capture_empty' : 'facts_incomplete',
    });
  }
  const viewportRect = chooseViewportRect(treeNodes) ?? rootRect;
  const truncated =
    full.truncated === true ||
    interactive.truncated === true ||
    source.metadata.helperTruncated === true;
  const alert = findAndroidAlertCandidate(full.nodes)?.alert ?? null;

  return {
    root: {
      rect: rootRect,
      nodeCount: source.metadata.nodeCount ?? full.analysis.rawNodeCount,
      ...(source.metadata.windowCount === undefined
        ? {}
        : { windowCount: source.metadata.windowCount }),
      systemSurfaceOnly: source.metadata.systemSurfaceOnly === true,
    },
    viewport: {
      width: viewportRect.width,
      height: viewportRect.height,
      orientation: viewportRect.width > viewportRect.height ? 'landscape' : 'portrait',
    },
    elements: interactive.nodes,
    alert,
    truncated,
    androidSnapshot: source.metadata,
    warnings: [],
  };
}

function flattenAndroidTree(root: AndroidUiHierarchy): AndroidUiHierarchy[] {
  const nodes: AndroidUiHierarchy[] = [];
  const pending = [...root.children];
  for (const node of pending) {
    nodes.push(node);
    pending.push(...node.children);
  }
  return nodes;
}

function observationRects(node: AndroidUiHierarchy): Rect[] {
  return [node.windowRect, node.rect].filter((rect): rect is Rect => rect !== undefined);
}

function chooseViewportRect(nodes: AndroidUiHierarchy[]): Rect | undefined {
  const candidates = [
    nodes.find((node) => node.windowType === 1 && node.windowFocused === true && node.windowRect),
    nodes.find((node) => node.windowType === 1 && node.windowActive === true && node.windowRect),
    nodes.find((node) => node.windowFocused === true && node.windowRect),
    nodes.find((node) => node.windowActive === true && node.windowRect),
    nodes.find((node) => node.windowType === 1 && node.windowRect),
    nodes.find((node) => node.windowRect),
    nodes.find((node) => node.rect),
  ];
  return (
    candidates.find((node) => node !== undefined)?.windowRect ??
    candidates.find((node) => node !== undefined)?.rect
  );
}

function boundingRect(rects: Rect[]): Rect | undefined {
  if (rects.length === 0) return undefined;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}
