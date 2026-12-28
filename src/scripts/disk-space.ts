import { statfsSync } from "node:fs";

/**
 * Below this, the night says so (28 December 2026). The owner's limit for
 * looking at the old backups again (1 November 2026). A night itself needs
 * about 2 GB: a backup and a copy for the checks, each the size of the database.
 */
export const LOW_DISK_GB = 10;

/** null when the system does not say: the night must not stop for that. */
export function freeDiskGb(dir: string): number | null {
  try {
    const s = statfsSync(dir);
    return (s.bavail * s.bsize) / 1e9;
  } catch {
    return null;
  }
}

/** The night's line about the disk. It never stops the night. Pure. */
export function diskVerdict(freeGb: number | null): { ok: boolean; note: string } {
  if (freeGb === null) return { ok: false, note: "the free space could not be read" };
  const free = `${freeGb.toFixed(1)} GB free when the night began`;
  return freeGb >= LOW_DISK_GB ? { ok: true, note: free } : { ok: false, note: `only ${free}; below ${LOW_DISK_GB} GB, make room soon` };
}
