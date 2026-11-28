/**
 * A file's compact status, for the icon badge in Files (docs/files.md,
 * "Status and processing"): was its content read into the brain, is a read
 * in the queue now, and the state of its database. Derived live, from what
 * the file row and the queue already say: no new state to keep in step.
 *
 *  - `ingest` comes from the one rule of a file's read (extractionOf):
 *    indexed is `done`, partial `partial`, failed `failed`, not read yet
 *    `waiting`; a file kept to its name or with nothing to read is `none`.
 *    A file not read yet whose read spent its retries (it lies in the dead
 *    letters, with no job left) is `failed`: withFileStatus gives the rule
 *    its word from the same read of the queue (extractionWithQueue).
 *  - `job` is an extract job in the queue for the file now (ONE read for a
 *    whole list: fileJobsFor in @mantle/db). A file read before can
 *    have one too: it is being read again. `waiting`: the job waits for
 *    the model provider (or an Agent's run for the day cap of paid asks).
 *  - `db` is the state of the file's own database, for a file that has a
 *    Data view (withDataView); absent for every other file.
 *  - `stale` is sent only when true: a stamp of the file is below the
 *    version in force (./read-stamp.ts, staleOf). A file with no stamp is
 *    not stale (unknown).
 *  - `pipeline` is the name of the Reader pipeline that built the file's
 *    database (its `pipeline_read` stamp); absent with no stamp.
 *
 * The same shape is `FileStatus` in @mantle/client-types (dto/file-status),
 * the contract the client reads.
 *
 * Pure, with no imports but types: the lists, the tree and the tests share it.
 */
import type { ExtractionState } from './extraction-status';
import type { DataFileState } from './file-db-list';

export type FileIngest = 'done' | 'partial' | 'waiting' | 'failed' | 'none';
/** `waiting`: a job held by the model provider's "not now" or the Agents'
 *  day cap, sent again when it is due (the processing answer's `wait` says
 *  why and when). */
export type FileJob = 'queued' | 'running' | 'waiting';

export type FileStatus = {
  ingest: FileIngest;
  job?: FileJob;
  db?: DataFileState;
  /** Read by an older reader or pipeline than the one in force. Sent only
   *  when true. */
  stale?: boolean;
  /** The name of the Reader pipeline that built the file's database. */
  pipeline?: string;
};

/** The ingest word of an extraction state. */
export function ingestOf(state: ExtractionState): FileIngest {
  switch (state) {
    case 'indexed':
      return 'done';
    case 'partial':
      return 'partial';
    case 'failed':
      return 'failed';
    case 'pending':
      return 'waiting';
    case 'skipped':
    case 'name_only':
      return 'none';
  }
}

/** A file's status from its extraction state, its job and its database. */
export function fileStatusOf(args: {
  extraction: ExtractionState;
  job?: FileJob;
  db?: DataFileState;
  stale?: boolean | null;
  pipeline?: string;
}): FileStatus {
  return {
    ingest: ingestOf(args.extraction),
    ...(args.job ? { job: args.job } : {}),
    ...(args.db ? { db: args.db } : {}),
    ...(args.stale ? { stale: true } : {}),
    ...(args.pipeline ? { pipeline: args.pipeline } : {}),
  };
}
