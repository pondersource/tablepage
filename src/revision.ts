import { LoroLoader, encodeB64, type Commit } from '@tomic/lib';
import type { LoroDoc } from 'loro-crdt';

type Revision = { subject: string; snapshot: string } | { subject: string; destroy: true };

export function revisionFor(commit: Commit, doc?: LoroDoc): Revision {
  if (commit.destroy) return { subject: commit.subject, destroy: true };
  if (!commit.loroUpdate) throw new Error('The saved resource has no Loro update.');

  const bytes = commit.loroUpdate;
  const meta = LoroLoader.Loro.decodeImportBlobMeta(bytes, false);
  try {
    if (meta.mode === 'snapshot') return { subject: commit.subject, snapshot: encodeB64(bytes) };

    // Save the state included in the signed edit. The live document may already
    // contain the next keystroke or a concurrent change received during signing.
    if (!doc) throw new Error('The saved resource is missing from this tab.');
    const version = doc.frontiersToVV(meta.startFrontiers);
    try {
      for (const [peer, counter] of meta.partialEndVersionVector.toJSON()) {
        if (counter > (version.get(peer) ?? 0)) version.setEnd({ peer, counter });
      }
      const fork = doc.forkAt(doc.vvToFrontiers(version));
      try {
        return { subject: commit.subject, snapshot: encodeB64(fork.export({ mode: 'snapshot' })) };
      } finally {
        fork.free();
      }
    } finally {
      version.free();
    }
  } finally {
    meta.partialStartVersionVector.free();
    meta.partialEndVersionVector.free();
  }
}

export function parseRevision(data: unknown): Revision {
  if (typeof data !== 'object' || data === null || !('subject' in data) ||
      typeof data.subject !== 'string' || !data.subject.startsWith('atomic:')) {
    throw new Error('A saved TablePage revision has an invalid resource ID.');
  }
  if ('destroy' in data && data.destroy === true) return { subject: data.subject, destroy: true };
  if ('snapshot' in data && typeof data.snapshot === 'string') {
    return { subject: data.subject, snapshot: data.snapshot };
  }
  throw new Error('A saved TablePage revision is incomplete.');
}
