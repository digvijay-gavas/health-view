// Publishes a private Markdown history to the journal in health-data, signed in through View Back
// (the shared PC Google login).
//
//   npm run publish -- PRIVATE_HISTORY.md [--dry-run]
import {readFile, realpath} from 'node:fs/promises';
import {basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {JournalDrive} from '../src/journal-drive.js';
import {importedOperations, materialize} from '../src/journal.js';
import {privatePath} from './ingest.mjs';

export async function publishJournal(drive, operations) {
  const target = new Map(operations.map(op => [op.id, op]));
  const previous = await drive.sync(target);
  // Re-read through the same folder discovery and parsing used by the timeline.
  // Bypass the writer's batch cache to verify Drive actually returns the bytes.
  drive.cache.clear();
  for (let attempt = 0; attempt < 5; attempt++) {
    const remote = await drive.load();
    if ([...target.keys()].every(id => remote.has(id))) {
      return {verified: target.size, added: [...target.keys()].filter(id => !previous.has(id)).length};
    }
    await new Promise(resolve => setTimeout(resolve, 900 * (attempt + 1)));
  }
  throw new Error('Drive did not return every journal change after publishing. Retry safely to verify.');
}

// The PC's Google app cannot see the website's hidden app-data folder (ARC-0002, ARC-0003).
export const pcDrive = (token, fetcher) => new JournalDrive(token, null, fetcher, {appData: false});

// A fresh access token from the module's View Back context.
export async function pcAccount(ctx) {
  return {token: await ctx.google.accessToken()};
}

async function main() {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {'dry-run': {type: 'boolean'}, help: {type: 'boolean'}}});
  if (values.help || positionals.length !== 1) {
    console.log('Usage: npm run publish -- PRIVATE_HISTORY.md [--dry-run]');
    if (!values.help) process.exitCode = 1;
    return;
  }
  const input = privatePath(await realpath(privatePath(positionals[0])));
  const operations = await importedOperations(await readFile(input, 'utf8'), {name: basename(input), text: true});
  const facts = materialize(operations);
  console.log('Validated ' + facts.length + ' facts and ' + facts.reduce((count, fact) => count + fact.measurements.length, 0) + ' measurements.');
  if (values['dry-run']) return;
  const {viewBack} = await import('./view-back.mjs');
  const {token} = await pcAccount(await (await viewBack()).contextFor('health-view')).catch(error => {
    if (/GOOGLE_LOGIN_REQUIRED|DESKTOP_CLIENT_REQUIRED|MODULE_NOT_REGISTERED/.test(error.message)) {
      throw new Error('Open View Back Admin and connect Google first (' + error.message + ').');
    }
    throw error;
  });
  const result = await publishJournal(pcDrive(token, (url, options) => fetch(url, {...options, signal: AbortSignal.timeout(30_000)})), operations);
  console.log('Verified ' + result.verified + ' journal changes in health-data (' + result.added + ' new).');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
