// View Back is the PC host shared by the *-view apps (a private sibling repo, ../view-back, or
// VIEW_BACK_DIR). It is loaded only when a PC tool runs, so tests and CI never need it.
//   node scripts/view-back.mjs <view-back command>   e.g. register . | dev health-view
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const base = () => process.env.VIEW_BACK_DIR ? pathToFileURL(resolve(process.env.VIEW_BACK_DIR) + '/') : new URL('../../view-back/', import.meta.url);
const load = async file => {
  try { return await import(new URL(file, base()).href); } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') throw new Error('View Back is not installed: clone it next to health-view (../view-back) or set VIEW_BACK_DIR.');
    throw error;
  }
};
export const viewBack = () => load('lib/index.mjs');

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  load('bin/view-back.mjs').then(cli => cli.main(process.argv.slice(2))).catch(error => { console.error(error.message); process.exitCode = 1; });
}
