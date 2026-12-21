/**
 * Validates the emitted artifacts/pitch-deck/pitchDeck.json with the website's own
 * authoritative validator (readPitchDeck, fetched at a pinned commit and digest by
 * scripts/fetch-schemas.ts), then requests every absolute address in the deck.
 * It validates the serialized bytes, not the YAML, because those are what visitors fetch.
 * Size, UTF-8, BOM, JSON and shape rules all belong to readPitchDeck and are not repeated here.
 *
 * Until the validator pin is set (website slice S29 unmerged) nothing can validate the deck, so the
 * emitted pitch artifact is deleted and the Pages upload carries no pitch file at all. An unvalidated
 * deck is therefore never published. Once the pin is set, every failure below is fatal.
 *
 * Run with: node --conditions=import --import tsx validate-pitch.ts [file]
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { PITCH_DECK } from './scripts/fetch-schemas';

export type PitchFault = { readonly path: string; readonly message: string };
export type PitchResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly errors: readonly PitchFault[] };
export type ReadPitchDeck = (bytes: Uint8Array) => PitchResult;

export const PITCH_FILE = path.join(__dirname, 'artifacts', 'pitch-deck', 'pitchDeck.json');

export function validatePitchBytes(file: string, read: ReadPitchDeck): string[] {
  if (!fs.existsSync(file)) {
    return [`pitchDeck.json: missing (${file})`];
  }

  const bytes = new Uint8Array(fs.readFileSync(file));

  if (bytes.length === 0) {
    return ['pitchDeck.json: empty'];
  }

  const result = read(bytes);

  if (result.ok) {
    return [];
  }

  return result.errors.map(e => `pitchDeck.json${e.path ? ` ${e.path}` : ''}: ${e.message}`);
}

/** Every absolute https address in a parsed deck, section links and item links alike. */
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

/** Removes the emitted pitch artifact so it cannot be uploaded unvalidated. */
export function withholdPitch(file: string): boolean {
  const dir = path.dirname(file);
  const existed = fs.existsSync(dir);

  fs.rmSync(dir, { recursive: true, force: true });

  return existed;
}

async function main(): Promise<void> {
  const file = process.argv[2] ?? PITCH_FILE;

  if (!PITCH_DECK) {
    withholdPitch(file);
    console.warn('[WARN] No pitch-deck validator pin is set (website S29 not merged): the pitch deck was NOT validated and is withheld from the Pages artifact');

    return;
  }

  const validatorFile = path.join(__dirname, 'vendor', 'subzerodev-com', 'pitch-deck.ts');

  if (!fs.existsSync(validatorFile)) {
    throw new Error(
      `The pinned pitch-deck validator is not present at ${validatorFile}. ` +
        'Set PITCH_DECK in scripts/fetch-schemas.ts to the merged S29 commit and digest, then run fetch:schemas.'
    );
  }

  const { readPitchDeck } = (await import('./vendor/subzerodev-com/pitch-deck')) as { readPitchDeck: ReadPitchDeck };
  const errors = validatePitchBytes(file, readPitchDeck);

  if (errors.length === 0) {
    const bytes = fs.readFileSync(file);
    const result = readPitchDeck(new Uint8Array(bytes));

    if (result.ok) {
      errors.push(...(await checkLinks(absoluteLinks(result.value))));
    }

    console.log(`[INFO] pitchDeck.json ${bytes.length} bytes, sha256 ${crypto.createHash('sha256').update(bytes).digest('hex')}`);
  }

  if (errors.length > 0) {
    errors.forEach(e => console.error(`[ERROR] ${e}`));
    console.error(`[ERROR] Pitch Validation Failed: ${errors.length} problem(s) in ${file}`);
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
