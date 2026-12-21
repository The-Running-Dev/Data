import { strict as assert } from 'assert';
import { execFileSync, spawnSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { test } from 'node:test';
import { absoluteLinks, checkLinks, loadPitchValidator, validatePitchFile, ReadPitchDeck } from '../validate-pitch';
import { fetchPinned, FilePin, PITCH_DECK } from '../scripts/fetch-schemas';

const ROOT = path.join(__dirname, '..');
const LIMIT = 262144;

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'data-pitch-'));
}

function tmpFile(content?: Uint8Array | string): string {
  const file = path.join(tmpDir(), 'pitchDeck.json');

  if (content !== undefined) {
    fs.writeFileSync(file, content);
  }

  return file;
}

/** Every file under a directory with its digest, to prove nothing was deleted or modified. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);

      if (entry.isDirectory()) {
        walk(full);
      } else {
        out[path.relative(dir, full)] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      }
    }
  };

  walk(dir);

  return out;
}

const noLinks = async (): Promise<string[]> => [];

// ---------------------------------------------------------------------------
// The gate's own behavior, observed with a recording stand-in for the validator.
// ---------------------------------------------------------------------------

const acceptAll: ReadPitchDeck = () => ({ ok: true, value: {} });

test('a missing pitch artifact fails', async () => {
  const outcome = await validatePitchFile(tmpFile(), acceptAll, noLinks);

  assert.match(outcome.errors[0], /missing/);
});

test('an empty pitch artifact fails without calling the validator', async () => {
  let called = false;
  const outcome = await validatePitchFile(tmpFile(new Uint8Array()), () => {
    called = true;
    return { ok: true, value: {} };
  }, noLinks);

  assert.match(outcome.errors[0], /empty/);
  assert.equal(called, false);
});

test('the validator receives the exact file bytes, including a BOM and malformed UTF-8', async () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0xff, 0x7d]);
  let seen: Uint8Array | undefined;

  await validatePitchFile(tmpFile(bytes), b => {
    seen = b;
    return { ok: true, value: {} };
  }, noLinks);

  assert.deepEqual([...(seen as Uint8Array)], [...bytes]);
});

test('validator faults are reported with their paths and links are not requested', async () => {
  let requested = false;
  const outcome = await validatePitchFile(tmpFile(new Uint8Array([1])), () => ({
    ok: false,
    errors: [{ path: 'sections[0].id', message: 'bad id' }, { path: '', message: 'too long' }]
  }), async () => {
    requested = true;
    return [];
  });

  assert.deepEqual(outcome.errors, ['pitchDeck.json sections[0].id: bad id', 'pitchDeck.json: too long']);
  assert.equal(requested, false);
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
  const out = path.join(tmpDir(), 'v', 'pitch-deck.ts');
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

// ---------------------------------------------------------------------------
// Pin handling: every failure is an error, and no file is deleted or modified.
// ---------------------------------------------------------------------------

test('the repository pins a full commit and a SHA-256, and the fetched file matches', () => {
  assert.match(PITCH_DECK.commit, /^[0-9a-f]{40}$/);
  assert.match(PITCH_DECK.sha256, /^[0-9a-f]{64}$/);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(PITCH_DECK.out)).digest('hex'), PITCH_DECK.sha256);
});

test('a missing validator pin is an error and leaves every file untouched', async () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'pitch-deck'));
  fs.writeFileSync(path.join(dir, 'pitch-deck', 'pitchDeck.json'), '{}');
  fs.writeFileSync(path.join(dir, 'other.txt'), 'keep');
  const before = snapshot(dir);

  await assert.rejects(loadPitchValidator(null), /No pitch-deck validator pin/);

  assert.deepEqual(snapshot(dir), before);
});

test('an unfetched validator is an error', async () => {
  const pin: FilePin = { ...PITCH_DECK, out: path.join(tmpDir(), 'absent', 'pitch-deck.ts') };

  await assert.rejects(loadPitchValidator(pin), /not present/);
});

test('a validator whose digest differs from the pin is an error and is not modified', async () => {
  const dir = tmpDir();
  const out = path.join(dir, 'pitch-deck.ts');

  fs.writeFileSync(out, 'export const readPitchDeck = () => ({ ok: true, value: {} });\n');
  const before = snapshot(dir);

  await assert.rejects(loadPitchValidator({ ...PITCH_DECK, out }), /expected/);

  assert.deepEqual(snapshot(dir), before);
});

// ---------------------------------------------------------------------------
// The producer gate with the real, pinned S29 validator. The rules themselves are the website's;
// these show that each rejected document fails this repository's gate, and that links are only
// requested for a document the validator accepted.
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

function validDeck(): Json {
  return {
    schemaVersion: 1,
    title: 'Fixture deck',
    description: 'A deck used only by the producer gate tests.',
    reviewedOn: '2026-12-21',
    sections: [
      {
        id: 'introduction',
        layout: 'title',
        label: 'Introduction',
        heading: 'Fixture heading',
        links: [{ label: 'Portfolio', href: 'https://portfolio.subzerodev.com/' }, { label: 'Next', href: '#details' }]
      },
      {
        id: 'details',
        layout: 'cards',
        label: 'Details',
        heading: 'Fixture details',
        items: [
          { title: 'One', status: 'preview', text: 'Text', links: [{ label: 'Repo', href: 'https://github.com/The-Running-Dev/SubZeroDev.Platform' }] }
        ]
      }
    ]
  };
}

/** A valid deck padded with filler paragraphs to exactly `bytes` UTF-8 bytes (or at least that many). */
function deckOfBytes(bytes: number, filler: string, exact: boolean): string {
  const deck = validDeck();
  const sections = deck.sections as Json[];
  const fillerSections: Json[] = [];
  const unit = filler.repeat(1200);
  let count = 0;

  const build = (lastLength: number): string => {
    fillerSections.length = 0;

    for (let i = 0, remaining = count; remaining > 0; i++) {
      const take = Math.min(24, remaining);
      const lead = Array.from({ length: take }, (_, j) => (i * 24 + j === count - 1 ? filler.repeat(lastLength) : unit));

      fillerSections.push({ id: `filler-${i}`, layout: 'statement', label: `Filler ${i}`, heading: 'Filler', lead });
      remaining -= take;
    }

    return JSON.stringify({ ...deck, sections: [...sections, ...fillerSections] });
  };

  while (Buffer.byteLength(build(1200)) < bytes) {
    count++;
  }

  if (!exact) {
    return build(1200);
  }

  for (let length = 1200; length >= 1; length--) {
    if (Buffer.byteLength(build(length)) === bytes) {
      return build(length);
    }

    if (Buffer.byteLength(build(length)) < bytes) {
      break;
    }
  }

  throw new Error(`could not build a deck of exactly ${bytes} bytes`);
}

async function realGate(content: Uint8Array | string, links: (u: readonly string[]) => Promise<string[]> = noLinks) {
  const read = await loadPitchValidator(PITCH_DECK);
  const file = tmpFile(content);

  return validatePitchFile(file, read, links);
}

function jsonWith(mutate: (deck: Json) => void): string {
  const deck = validDeck();

  mutate(deck);

  return JSON.stringify(deck);
}

test('a valid fixture passes the real gate and its absolute links are requested once each', async () => {
  let requested: readonly string[] = [];
  const outcome = await realGate(JSON.stringify(validDeck()), async urls => {
    requested = urls;
    return [];
  });

  assert.deepEqual(outcome.errors, []);
  assert.deepEqual(requested, ['https://github.com/The-Running-Dev/SubZeroDev.Platform', 'https://portfolio.subzerodev.com/']);
});

const rejected: Array<[string, () => Uint8Array | string]> = [
  ['an unsupported schema version', () => jsonWith(d => { d.schemaVersion = 2; })],
  ['an unknown field', () => jsonWith(d => { d.extra = 'x'; })],
  ['an invalid section id', () => jsonWith(d => { (d.sections as Json[])[1].id = 'Bad_ID'; })],
  ['a duplicate section id', () => jsonWith(d => { (d.sections as Json[])[1].id = 'introduction'; })],
  ['an unresolved anchor', () => jsonWith(d => { ((d.sections as Json[])[0].links as Json[])[1].href = '#nowhere'; })],
  ['an unapproved host', () => jsonWith(d => { ((d.sections as Json[])[0].links as Json[])[0].href = 'https://example.com/'; })],
  ['an http address', () => jsonWith(d => { ((d.sections as Json[])[0].links as Json[])[0].href = 'http://portfolio.subzerodev.com/'; })],
  ['a ported address', () => jsonWith(d => { ((d.sections as Json[])[0].links as Json[])[0].href = 'https://portfolio.subzerodev.com:443/'; })],
  ['a credentialed address', () => jsonWith(d => { ((d.sections as Json[])[0].links as Json[])[0].href = 'https://user@portfolio.subzerodev.com/'; })],
  ['a lookalike host', () => jsonWith(d => { ((d.sections as Json[])[0].links as Json[])[0].href = 'https://subzerodev.com.example.org/'; })],
  ['another GitHub account', () => jsonWith(d => { ((d.sections as Json[])[0].links as Json[])[0].href = 'https://github.com/someone-else/repo'; })],
  ['a missing required field', () => jsonWith(d => { delete d.title; })],
  ['malformed JSON', () => '{"schemaVersion":1,'],
  ['malformed UTF-8', () => Buffer.concat([Buffer.from('{"title":"'), Buffer.from([0xff]), Buffer.from('"}')])],
  ['a UTF-8 byte-order mark', () => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(validDeck()))])],
  ['an escaped unpaired surrogate', () => JSON.stringify(validDeck()).replace('Fixture deck', '\\ud800 Fixture')],
  ['a valid-shaped document one byte over the limit', () => deckOfBytes(LIMIT + 1, 'a', true)],
  ['a multibyte document over the byte limit and under the character limit', () => {
    const text = deckOfBytes(LIMIT + 1, 'é', false);

    assert.ok(Buffer.byteLength(text) > LIMIT);
    assert.ok(text.length < LIMIT);

    return text;
  }]
];

for (const [name, make] of rejected) {
  test(`the real gate fails ${name} and requests no link`, async () => {
    let requested = false;
    const outcome = await realGate(make(), async () => {
      requested = true;
      return [];
    });

    assert.ok(outcome.errors.length > 0, `${name} was accepted`);
    assert.equal(requested, false);
  });
}

test('the real gate accepts a valid document of exactly 262,144 UTF-8 bytes', async () => {
  const text = deckOfBytes(LIMIT, 'a', true);

  assert.equal(Buffer.byteLength(text), LIMIT);
  assert.deepEqual((await realGate(text)).errors, []);
});

test('the real gate fails a document whose link check fails', async () => {
  const outcome = await realGate(JSON.stringify(validDeck()), urls =>
    checkLinks(urls, (async () => new Response('no', { status: 404 })) as unknown as typeof fetch, 1)
  );

  assert.equal(outcome.errors.length, 2);
  assert.match(outcome.errors[0], /HTTP 404/);
});

test('the command exits nonzero for a missing, empty or invalid artifact and changes nothing', () => {
  const dir = tmpDir();
  const missing = path.join(dir, 'pitch-deck', 'pitchDeck.json');
  const empty = path.join(dir, 'empty.json');
  const invalid = path.join(dir, 'invalid.json');

  fs.writeFileSync(empty, '');
  fs.writeFileSync(invalid, '{"schemaVersion":2}');
  fs.mkdirSync(path.join(dir, 'pitch-deck'));
  fs.rmSync(path.join(dir, 'pitch-deck'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep');
  const before = snapshot(dir);

  for (const file of [missing, empty, invalid]) {
    const result = spawnSync('node', ['--conditions=import', '--import', 'tsx', 'validate-pitch.ts', file], { cwd: ROOT, encoding: 'utf-8' });

    assert.notEqual(result.status, 0, file);
  }

  assert.deepEqual(snapshot(dir), before);
});

test('the production converter output for the candidate deck passes the real gate', async () => {
  const out = tmpDir();

  execFileSync('npx', ['data-json-yaml', path.join(ROOT, 'config', 'pitch-deck'), out], { cwd: ROOT, stdio: 'pipe' });

  const read = await loadPitchValidator(PITCH_DECK);
  const outcome = await validatePitchFile(path.join(out, 'pitchDeck.json'), read, noLinks);

  assert.deepEqual(outcome.errors, []);
});
