import { isReadySnapshotFor, type DaySnapshot } from "./day-snapshot";

export type CaptureTargetKind = "addNote" | "attachImage";

export interface CaptureTarget {
  targetDate: string;
  baseRevision: string | null;
}

/**
 * Derive the write target from an already validated day snapshot. Only a proven
 * `missing` snapshot may create a note without a base revision; image attaches
 * always require a ready snapshot with a 40-character blob SHA.
 */
export function captureTarget(
  snapshot: DaySnapshot,
  date: string,
  kind: CaptureTargetKind,
): CaptureTarget | null {
  if (snapshot.date !== date) return null;
  if (snapshot.status === "missing" && kind === "addNote") {
    return { targetDate: date, baseRevision: null };
  }
  if (!isReadySnapshotFor(snapshot, date) || !/^[a-f0-9]{40}$/i.test(snapshot.sha)) {
    return null;
  }
  return { targetDate: date, baseRevision: snapshot.sha };
}
