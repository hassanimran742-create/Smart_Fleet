/**
 * The pilot apps by name or id, only where a phone is told to delete them, or as history.
 *
 * The 1.0.0 apps are new apps: Smart Fleet Shop (com.smartfleetpk.shop) and Smart Fleet Driver
 * (com.smartfleetpk.driver). The pilot apps, "LPG Management" and "LPG Management Driver"
 * (com.smartfleet.distributor / .driver), stay on a phone until someone deletes them. Text that names them
 * anywhere else sends an installer or a tester to an app every phone deletes: a battery or permission
 * setting set on the wrong app, an adb check on a package that isn't there. Text written before the rename
 * and merged after it brings the old names back without a conflict, so this test counts every line that
 * names them, in the repo's tracked files, against the known places below. Tests are left out: they check
 * what they read, and a test that names the wrong app fails by itself.
 */
import { spawnSync } from 'child_process';
import * as path from 'path';

const REPO = path.resolve(__dirname, '..', '..', '..', '..');

/** The pilot apps' names, and any com.smartfleet.<…> id (the new ids are com.smartfleetpk.*). */
const PILOT_APPS = 'LPG Management|com\\.smartfleet\\.';

/**
 * The files that may name the pilot apps, with how many lines do. Anything new names Smart Fleet Shop or
 * Smart Fleet Driver (com.smartfleetpk.shop / .driver). A line that has to name the old app (telling a phone
 * to delete it) changes the count here.
 */
const KNOWN: Readonly<Record<string, number>> = {
  // Why the Android ids changed, and the iOS bundle ids (the apps are Android only for now).
  'apps/mobile/app.config.ts': 2,
  // The build box: why the ids never change, and the id check's comment.
  'apps/mobile/scripts/android/README.md': 1,
  'apps/mobile/scripts/android/build-apk.sh': 1,
  // Each phone deletes the old app: the download page (Step 1 and "How to delete the old app"), the
  // runbook (the phones, step 8) and the account setup.
  'infrastructure/aws/site/app/index.html': 3,
  'docs/pilot/DEPLOY_RUNBOOK.md': 2,
  'infrastructure/aws/NEW_ACCOUNT_SETUP.md': 1,
  // History: the audit row on the office website's old sidebar, and the rename in the phone apps' list.
  'docs/pilot/UX_ADMIN.md': 1,
  'docs/pilot/UX_MOBILE.md': 1,
};

const TEST_FILE = /(^|\/)(test|__tests__)\/|\.(spec|e2e-spec|test)\.tsx?$/;

/**
 * Each tracked file's lines that name a pilot app, tests left out: git grep reads the working tree, text
 * files only. Null when git can't search here (no git, or not a checkout).
 */
function pilotAppLines(): Map<string, string[]> | null {
  const result = spawnSync('git', ['grep', '--no-color', '-n', '-I', '-E', PILOT_APPS, '--', '.'], {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  // 0: some lines found, 1: none.
  if (result.error || (result.status !== 0 && result.status !== 1)) return null;
  const found = new Map<string, string[]>();
  for (const line of result.stdout.split('\n')) {
    const match = /^([^:]+):(\d+):(.*)$/.exec(line.replace(/\r$/, ''));
    if (!match || TEST_FILE.test(match[1])) continue;
    found.set(match[1], [...(found.get(match[1]) ?? []), `${match[2]}: ${match[3].trim().slice(0, 200)}`]);
  }
  return found;
}

const FOUND = pilotAppLines();
const withGit = FOUND ? it : it.skip;

describe('The pilot apps ("LPG Management", com.smartfleet.*): named only where a phone deletes them, or as history', () => {
  withGit('no tracked file names them anywhere else, or on more lines than known', () => {
    const found = FOUND as Map<string, string[]>;
    const files = [...new Set([...found.keys(), ...Object.keys(KNOWN)])].sort();
    const wrong = files
      .filter((file) => (found.get(file)?.length ?? 0) !== (KNOWN[file] ?? 0))
      .map((file) => ({ file, known: KNOWN[file] ?? 0, lines: found.get(file) ?? [] }));
    expect(wrong).toEqual([]);
  });

  it('the pattern finds both names and the old ids, never the new ids', () => {
    const pattern = new RegExp(PILOT_APPS);
    for (const text of ['LPG Management', 'LPG Management Driver', 'com.smartfleet.distributor', 'com.smartfleet.driver']) {
      expect({ text, found: pattern.test(text) }).toEqual({ text, found: true });
    }
    for (const text of ['Smart Fleet Shop', 'Smart Fleet Driver', 'com.smartfleetpk.shop', 'com.smartfleetpk.driver']) {
      expect({ text, found: pattern.test(text) }).toEqual({ text, found: false });
    }
  });
});
