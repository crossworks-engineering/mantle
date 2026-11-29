/**
 * Every answer of each access oracle, pinned by a hash (oracle-answers.ts),
 * so an oracle that answers differently anywhere fails here, not only where
 * a guide sentence test or a grid cell happens to look. A change on purpose:
 * see which inputs moved, then take the new hash.
 *
 *   git stash push -- packages/db/src/matrix   # or check out the base
 *   pnpm -C packages/db -s oracle:answers a8 > /tmp/a8-before.txt
 *   git stash pop
 *   pnpm -C packages/db -s oracle:answers a8 --against /tmp/a8-before.txt
 *   pnpm -C packages/db -s oracle:answers      # the new hashes
 */
import { describe, expect, it } from 'vitest';
import { ORACLES, oracleAnswerDiff, oracleAnswerHash } from './oracle-answers';

const PINNED: Readonly<Record<(typeof ORACLES)[number], { inputs: number; sha256: string }>> = {
  // Present (a new workspace kind): its inputs added, every earlier answer
  // unchanged (checked with --against before taking the hashes).
  // Shared items (0383, owner's rule 2026-11-18): 60 inputs moved, all a
  // create in the folder: readGrant (a Moderator of R, which holds it, Write
  // off) deny to allow, writeGrant (a user of W, Write on) allow to deny,
  // and the deny's words of the others ("may not add to the folder"). No
  // other answer moved (checked with --against).
  // Secrets (0400, a workspace kind): 24 inputs added, every earlier
  // answer unchanged (checked with --against: no line removed or moved).
  a1: { inputs: 384, sha256: '72473557570407ba8ecd46af12b0214e7165dd49c528464cc9c6627815799b0e' },
  'a1-folders': {
    inputs: 18,
    sha256: 'b7cb517807e2bbd8f7fca9c4955ca46fbafc30ad8a1646c6507ec983c4b05461',
  },
  // A canvas's link is its home Moderators', as an app's (owner decision
  // 2026-11-02): 16 inputs moved, each allow to deny, a canvas's openLink,
  // closeLink or deleteLink by a writeGrant or adminWriteGrant login. No
  // other answer moved (checked with --against).
  // Contact shares gone (0378): the contact-ro and contact-rw actors and
  // the contact-share surface went, with their inputs; every other answer
  // the same (checked with --against on the base's lines without them).
  // Shared items (0383, owner page d7313c67): 153 inputs moved allow or
  // deny. readGrant (a Moderator of R, Write off) deny to allow on every
  // edit-rule write of a kind that is not an app (edit, rank, a link but a
  // canvas's, a Recall card, a history row), an app's rank in the folder
  // (the folder's order), and a create in the folder;
  // writeGrant and adminWriteGrant (users of W, Write on) allow to deny on a
  // create in the folder; the deny's words of others' folder creates. An
  // app's acts stay as they were. No other answer moved (--against).
  // An Admin user manages every item it reads (owner's word, 2026-11-18,
  // page d7313c67): 70 inputs moved, each deny to allow, all by
  // adminWriteGrant or adminReadGrant (Admin users who read the item through
  // W or R, no Moderator of H): both delete it and open an app's or a
  // canvas's link; adminWriteGrant, who edits it too, also deletes its
  // content row or an app's data row and writes an app's code (those ask
  // edit as well). No other answer moved (checked with --against).
  // Decision A (owner page d7313c67): an Admin user counts as a Moderator of
  // the home of any item it reads, so edit and add follow manage: 132 inputs
  // moved, each deny to allow, all a login's: adminReadGrant (an Admin user
  // who reads through R, Write off) on every edit-rule write (edit, rank, a
  // link, a content row's delete, history, a Recall card, an app's code,
  // data, switch and lowering, an app's create) and a create in the folder;
  // adminWriteGrant on a create in the folder (12). No other answer moved
  // (checked with --against). An Admin user who does not read the item gets
  // nothing more (the a8 grid's admin seat on H's items).
  // Secrets (0400): 2,208 inputs added, no earlier answer moved (--against).
  // T15 (2026-11-29): a denial says "memory core" for "brain"; no other
  // answer moved.
  a3a: {
    inputs: 35_328,
    sha256: 'e070655737cbe2418a90ed3e5c95d8380987aa18e4347e01a7c8bad4d4ce784c',
  },
  'a3a-detail': {
    inputs: 1_104,
    sha256: 'c071744094f49e02381d612ea5ee0de5549c70845fe5a87147504067684ea912',
  },
  // F6 (the guide names the rule now): 54 inputs moved, each allow to deny
  // "a key or a peer may not change a page or a note others read": the
  // api-v1, mcp-key and peer ways in, actor login, a note's or a page's edit
  // and a page's draft edit, at root and in the folder (homeModerator,
  // writeGrant) and homed in Admin (owner, admin). No other answer moved.
  // The canvas link rule above: 288 inputs moved, all a canvas's link
  // action (an allow to a deny for a non-Moderator editor, and a deny's
  // words to "a canvas's link: Moderator of its home"). No other answer moved.
  // A history entry's delete (historyEntryDelete): one action more, 25,920
  // inputs added (one action's share of the grid). No earlier action's case
  // changed. Its name moved from historyDelete, which is the write grid's
  // (oracle.ts): every answer the same with the old name put back.
  // Only an app and a table have that history, and a snapshot copy has none:
  // 15,120 inputs moved, all that action's, each to not applicable. No earlier
  // action's answer moved (checked with --against).
  // Contact shares gone (0378): 48,720 inputs went with the two contact
  // actors and the contact-share surface; no other answer moved.
  // Shared items (0383, owner page d7313c67): 2,430 inputs moved allow or
  // deny, on every way in. readGrant (a Moderator of R, which holds the
  // item, Write off) deny to allow on edit, editDraft and link of a kind
  // that is not an app (a canvas's link stays its home's), and a create in
  // the folder (a key's or a peer's edit of a page or a note others read
  // stays denied, its words now the key rule's); writeGrant (a user of W,
  // Write on) allow to deny on a create in the folder; other roles' create
  // denials have new words. An app's acts stay as they were. No other
  // answer moved (checked with --against).
  // Secrets (0400): 20,944 inputs added, no earlier answer moved (--against).
  a8: {
    inputs: 335_104,
    sha256: '567045da7285e753767079c8c279470f1b618616170582de6caf5a76a3181989',
  },
};

describe('the access oracles’ answers', () => {
  for (const name of ORACLES) {
    it(`${name}: every answer as pinned (pnpm -C packages/db oracle:answers ${name})`, () => {
      expect(oracleAnswerHash(name)).toEqual(PINNED[name]);
    });
  }

  it('the diff names each input whose answer changed', () => {
    expect(oracleAnswerDiff(['a\t1', 'b\t2', 'c\t3'], ['a\t1', 'b\t9', 'd\t4'])).toEqual([
      '- b\t2',
      '+ b\t9',
      '- c\t3',
      '+ d\t4',
    ]);
  });
});
