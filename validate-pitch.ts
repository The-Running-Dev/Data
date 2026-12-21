/**
 * Validates the emitted artifacts/pitch-deck/pitchDeck.json with the website's own
 * authoritative validator (readPitchDeck, fetched at a pinned commit and digest by
 * scripts/fetch-schemas.ts), then requests every absolute address in the deck.
 * It validates the serialized bytes, not the YAML, because those are what visitors fetch.
 * Size, UTF-8, BOM, JSON and shape rules all belong to readPitchDeck and are not repeated here.
 *
 * Every failure is fatal and nothing is ever deleted or modified: an unset or unfetchable
 * validator pin, a digest mismatch, a missing, empty or invalid artifact, and a failed link.
 *
 * Run with: node --conditions=import --import tsx validate-pitch.ts [file]
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { FilePin, PITCH_DECK } from './scripts/fetch-schemas';

export type PitchFault = { readonly path: string; readonly message: string };
export type PitchResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly errors: readonly PitchFault[] };
export type ReadPitchDeck = (bytes: Uint8Array) => PitchResult;
export type PitchOutcome = { readonly errors: string[]; readonly bytes: number; readonly sha256: string };

export const PITCH_FILE = path.join(__dirname, 'artifacts', 'pitch-deck', 'pitchDeck.json');

/**
 * Returns the pinned validator's readPitchDeck. Throws, and touches no file, when there is no pin,
 * the fetched file is absent, or its SHA-256 is not the pinned one.
 */
export async function loadPitchValidator(pin: FilePin | null): Promise<ReadPitchDeck> {
  if (!pin) {
    throw new Error('No pitch-deck validator pin is set (PITCH_DECK in scripts/fetch-schemas.ts)');
  }

  if (!fs.existsSync(pin.out)) {
    throw new Error(`The pinned pitch-deck validator is not present at ${pin.out}; run fetch:schemas`);
  }

  const actual = crypto.createHash('sha256').update(fs.readFileSync(pin.out)).digest('hex');

  if (actual !== pin.sha256) {
    throw new Error(`The pitch-deck validator at ${pin.out} has sha256 ${actual}, expected ${pin.sha256}`);
  }

  const module = (await import(pin.out)) as { readPitchDeck?: ReadPitchDeck };

  if (typeof module.readPitchDeck !== 'function') {
    throw new Error(`The pinned validator does not export readPitchDeck`);
  }

  return module.readPitchDeck;
}

/** Every absolute https address in a parsed deck, section links and item links alike, once each. */
export function absoluteLinks(deck: unknown): string[] {
  const found = new Set<string>();

  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (key === 'href' && typeof value === 'string' && value.startsWith('https://')) {
          found.add(value);
        } else {
          walk(value);
        }
      }
    }
  };

  walk(deck);

  return [...found].sort();
}

/** Requests each address unauthenticated; a non-2xx final answer after redirects fails it. */
export async function checkLinks(
  urls: readonly string[],
  fetchImpl: typeof fetch = fetch,
  attempts = 3
): Promise<string[]> {
  const errors: string[] = [];

  for (const url of urls) {
    let last = '';

    for (let i = 0; i < attempts; i++) {
      try {
        const res = await fetchImpl(url, {
          redirect: 'follow',
          credentials: 'omit',
          signal: AbortSignal.timeout(20000)
        });

        await res.body?.cancel();

        if (res.ok) {
          last = '';
          break;
        }

        last = `HTTP ${res.status}`;
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
    }

    if (last) {
      errors.push(`${url}: ${last}`);
    }
  }

  return errors;
}

/**
 * The producer gate. Reads the file once; the same bytes go to the validator, the digest and
 * (through the parsed result the validator returns) the link check.
 */
export async function validatePitchFile(
  file: string,
  read: ReadPitchDeck,
  links: (urls: readonly string[]) => Promise<string[]> = urls => checkLinks(urls)
): Promise<PitchOutcome> {
  if (!fs.existsSync(file)) {
    return { errors: [`pitchDeck.json: missing (${file})`], bytes: 0, sha256: '' };
  }

  const buffer = fs.readFileSync(file);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  if (buffer.length === 0) {
    return { errors: ['pitchDeck.json: empty'], bytes: 0, sha256 };
  }

  const result = read(new Uint8Array(buffer));

  if (!result.ok) {
    const errors = result.errors.map(e => `pitchDeck.json${e.path ? ` ${e.path}` : ''}: ${e.message}`);

    return { errors, bytes: buffer.length, sha256 };
  }

  return { errors: await links(absoluteLinks(result.value)), bytes: buffer.length, sha256 };
}

async function main(): Promise<void> {
  const file = process.argv[2] ?? PITCH_FILE;
  const read = await loadPitchValidator(PITCH_DECK);
  const outcome = await validatePitchFile(file, read);

  console.log(`[INFO] pitchDeck.json ${outcome.bytes} bytes, sha256 ${outcome.sha256}`);

  if (outcome.errors.length > 0) {
    outcome.errors.forEach(e => console.error(`[ERROR] ${e}`));
    console.error(`[ERROR] Pitch Validation Failed: ${outcome.errors.length} problem(s) in ${file}`);
    process.exit(1);
  }

  console.log('[INFO] Pitch Validation Passed');
}

if (process.argv[1] && /validate-pitch\.ts$/.test(process.argv[1])) {
  main().catch(error => {
    console.error(`[ERROR] Pitch Validation Failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
