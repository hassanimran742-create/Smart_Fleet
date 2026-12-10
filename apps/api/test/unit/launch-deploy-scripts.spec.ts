/**
 * The server scripts added for the launch (infrastructure/aws). The scripts run on the server as root,
 * so these tests read them, and run the small pure parts that decide something in bash: on Linux (CI)
 * and macOS the system bash, on a Windows PC Git for Windows' bash; skipped when neither is there.
 * - C-S2: deploy.sh refuses a live deploy unless .env.prod has exactly one line APP_ENV=production.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(REPO, ...parts), 'utf8').replace(/\r\n/g, '\n');

/** bash: the system's on Linux and macOS, Git for Windows' on Windows (never WSL's); null when none. */
function findBash(): string | null {
  if (process.platform !== 'win32') return 'bash';
  const candidates = [process.env.ProgramFiles, process.env.PROGRAMFILES, 'C:\\Program Files']
    .filter((dir): dir is string => !!dir)
    .map((dir) => path.join(dir, 'Git', 'bin', 'bash.exe'));
  return candidates.find((file) => fs.existsSync(file)) ?? null;
}
const BASH = findBash();
const withBash = BASH ? it : it.skip;

/** Runs a bash script; values reach it as environment variables, never pasted into the script. */
function bash(script: string, env: Record<string, string> = {}): { code: number; out: string } {
  const result = spawnSync(BASH as string, ['-c', script], { encoding: 'utf8', env: { ...process.env, ...env } });
  return { code: result.status ?? -1, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

/** The text of one shell function, `name() {` to its closing `}` at the start of a line. */
function shellFunction(script: string, name: string): string {
  const start = script.indexOf(`${name}() {`);
  expect(start).toBeGreaterThan(-1);
  return script.slice(start, script.indexOf('\n}\n', start) + 3);
}

/** A scratch folder, removed by the caller. A path bash reads on every OS (forward slashes). */
function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sf-launch-')).replace(/\\/g, '/');
}

describe('launch C-S2 deploy.sh refuses a live env file that does not say APP_ENV=production', () => {
  const deploy = read('infrastructure', 'aws', 'deploy.sh');

  it('C-S2 the check runs for prod, before the image is built, the env file is preflighted or anything changes', () => {
    const check = deploy.indexOf('if [ "$ENV" = prod ] && ! live_app_env_ok "$ENV_FILE"; then');
    expect(check).toBeGreaterThan(-1);
    expect(deploy.slice(check)).toMatch(/^if \[ "\$ENV" = prod \] && ! live_app_env_ok "\$ENV_FILE"; then\n\s+echo "==> \[\$ENV\] REFUSED: [^\n]*APP_ENV=production"\n\s+exit 1\nfi/);
    for (const later of ['git fetch --quiet origin', 'docker build -f apps/api/Dockerfile', 'node dist/common/bootstrap/boot-preflight.js', 'sh prisma/scripts/migrate.sh']) {
      expect({ later, after: deploy.indexOf(later) > check }).toEqual({ later, after: true });
    }
  });

  withBash('C-S2 only exactly one line APP_ENV=production passes', () => {
    const fn = shellFunction(deploy, 'live_app_env_ok');
    const dir = scratch();
    try {
      const cases: Array<[string, string, boolean]> = [
        ['the template line', 'NODE_ENV=production\n# Deployment name\nAPP_ENV=production\nAPI_PORT=3001\n', true],
        ['a comment naming another value', '# APP_ENV=staging\nAPP_ENV=production\n', true],
        ['no newline at the end', 'API_PORT=3001\nAPP_ENV=production', true],
        ['staging', 'APP_ENV=staging\n', false],
        ['missing', 'NODE_ENV=production\n', false],
        ['quoted', 'APP_ENV="production"\n', false],
        ['saved on Windows', 'APP_ENV=production\r\nAPI_PORT=3001\r\n', false],
        ['a second line', 'APP_ENV=production\nAPP_ENV=staging\n', false],
        ['the same line twice', 'APP_ENV=production\nAPP_ENV=production\n', false],
        ['spaces', 'APP_ENV = production\n', false],
        ['indented', '  APP_ENV=production\n', false],
        ['upper case', 'APP_ENV=PRODUCTION\n', false],
      ];
      for (const [name, text, ok] of cases) {
        const file = `${dir}/${name.replace(/\W+/g, '-')}.env`;
        fs.writeFileSync(file, text);
        const result = bash(`${fn}\nlive_app_env_ok "$ENV_FILE"`, { ENV_FILE: file });
        expect({ name, ok: result.code === 0 }).toEqual({ name, ok });
      }
      expect(bash(`${fn}\nlive_app_env_ok "$ENV_FILE"`, { ENV_FILE: `${dir}/no-such-file` }).code).not.toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
