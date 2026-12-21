import { strict as assert } from 'assert';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { test } from 'node:test';
import { absoluteLinks, checkLinks, validatePitchBytes, withholdPitch, ReadPitchDeck } from '../validate-pitch';
import { fetchPinned, FilePin } from '../scripts/fetch-schemas';

// These cover this repository's gate: missing and empty files, handing the exact bytes to the
// authoritative validator, link collection and requests, and the pin check. They use a recording
// stand-in for readPitchDeck only to observe what the gate passes it. The validator's own rules
// (byte limit, UTF-8, BOM, shape) are tested against the real file once S29 is pinned.

function tmpFile(content?: Uint8Array): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'data-pitch-')), 'pitchDeck.json');

  if (content) {
    fs.writeFileSync(file, content);
  }

  return file;
}

const acceptAll: ReadPitchDeck = () => ({ ok: true, value: {} });

test('a missing pitch artifact fails', () => {
  assert.match(validatePitchBytes(tmpFile(), acceptAll)[0], /missing/);
});

test('an empty pitch artifact fails without calling the validator', () => {
  let called = false;
  const errors = validatePitchBytes(tmpFile(new Uint8Array()), () => {
    called = true;
    return { ok: true, value: {} };
  });

  assert.match(errors[0], /empty/);
  assert.equal(called, false);
});

test('the validator receives the exact file bytes, including a BOM and malformed UTF-8', () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0xff, 0x7d]);
  let seen: Uint8Array | undefined;

  validatePitchBytes(tmpFile(bytes), b => {
    seen = b;
    return { ok: true, value: {} };
  });

  assert.deepEqual([...(seen as Uint8Array)], [...bytes]);
});

test('validator faults are reported with their paths', () => {
  const errors = validatePitchBytes(tmpFile(new Uint8Array([1])), () => ({
    ok: false,
    errors: [{ path: 'sections[0].id', message: 'bad id' }, { path: '', message: 'too long' }]
  }));

  assert.deepEqual(errors, ['pitchDeck.json sections[0].id: bad id', 'pitchDeck.json: too long']);
});

test('absoluteLinks collects section and item links once, and ignores fragments', () => {
  const deck = {
    sections: [
      { links: [{ href: '#a' }, { href: 'https://x.test/1' }], items: [{ links: [{ href: 'https://x.test/1' }, { href: 'https://x.test/2' }] }] }
    ]
  };

  assert.deepEqual(absoluteLinks(deck), ['https://x.test/1', 'https://x.test/2']);
});

test('checkLinks reports a non-2xx answer and a failed request, and passes a 200', async () => {
  const answers: Record<string, () => Response> = {
    'https://ok.test/': () => new Response('ok', { status: 200 }),
    'https://gone.test/': () => new Response('no', { status: 404 })
  };
  const fake = (async (url: string) => {
    if (url === 'https://down.test/') throw new Error('unreachable');
    return answers[url]();
  }) as unknown as typeof fetch;

  const errors = await checkLinks(['https://ok.test/', 'https://gone.test/', 'https://down.test/'], fake, 2);

  assert.deepEqual(errors, ['https://gone.test/: HTTP 404', 'https://down.test/: unreachable']);
});

test('fetchPinned refuses a body whose digest differs from the pin and writes nothing', async () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'data-pin-')), 'v', 'pitch-deck.ts');
  const body = 'export const x = 1;\n';
  const good = crypto.createHash('sha256').update(body).digest('hex');
  const pin: FilePin = { repo: 'o/r', filePath: 'f.ts', commit: 'c'.repeat(40), sha256: good, out };
  const fake = (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;

  await assert.rejects(fetchPinned({ ...pin, sha256: '0'.repeat(64) }, fake), /expected/);
  assert.equal(fs.existsSync(out), false);

  await fetchPinned(pin, fake);
  assert.equal(fs.readFileSync(out, 'utf-8'), body);
});

test('fetchPinned fails when the file cannot be retrieved', async () => {
  const pin: FilePin = { repo: 'o/r', filePath: 'f.ts', commit: 'c'.repeat(40), sha256: '0'.repeat(64), out: tmpFile() };
  const fake = (async () => new Response('', { status: 404 })) as unknown as typeof fetch;

  await assert.rejects(fetchPinned(pin, fake), /HTTP 404/);
});

test('withholdPitch deletes the emitted pitch artifact so it cannot be uploaded', () => {
  const file = tmpFile(new Uint8Array([123, 125]));

  assert.equal(withholdPitch(file), true);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(path.dirname(file)), false);
  assert.equal(withholdPitch(file), false);
});
