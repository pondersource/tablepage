import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LoroLoader, decodeB64, enableLoro } from '@tomic/lib';
import { parseRevision, revisionFor } from '../src/revision.ts';

await enableLoro();
const { LoroDoc } = LoroLoader.Loro;

test('a saved revision includes its base but excludes later unacknowledged edits', () => {
  const subject = 'atomic:fixture';
  const doc = new LoroDoc();
  const values = doc.getMap('properties');
  values.set('name', 'First');
  doc.commit();
  const base = doc.oplogVersion();

  values.set('name', 'Second');
  doc.commit();
  const update = doc.export({ mode: 'update', from: base });
  values.set('name', 'Third');
  doc.commit();

  const revision = revisionFor({ subject, loroUpdate: update }, doc);
  const reopened = new LoroDoc();
  const result = reopened.import(decodeB64(revision.snapshot));
  assert.equal(result.pending, null);
  assert.equal(reopened.getMap('properties').get('name'), 'Second');
  reopened.free();
  base.free();
  doc.free();
});

test('independently saved snapshots merge when another browser reads them back', () => {
  const subject = 'atomic:fixture';
  const first = new LoroDoc();
  first.getMap('properties').set('name', 'Before');
  const base = first.export({ mode: 'snapshot' });
  const second = new LoroDoc();
  second.import(base);

  first.getMap('properties').set('name', 'After');
  second.getMap('properties').set('checked', true);
  const reopened = new LoroDoc();
  for (const doc of [second, first]) {
    const revision = revisionFor({ subject, loroUpdate: doc.export({ mode: 'snapshot' }) });
    reopened.import(decodeB64(revision.snapshot));
  }

  assert.deepEqual(reopened.getMap('properties').toJSON(), { name: 'After', checked: true });
  assert.deepEqual(parseRevision(revisionFor({ subject, destroy: true })), { subject, destroy: true });
  assert.throws(() => parseRevision({ subject: 'https://outside.example/resource' }), /invalid resource ID/);
  first.free();
  second.free();
  reopened.free();
});
