/**
 * The server scripts added for the launch (infrastructure/aws). The scripts run on the server as root,
 * so these tests read them, and run the small pure parts that decide something in bash: on Linux (CI)
 * and macOS the system bash, on a Windows PC Git for Windows' bash; skipped when neither is there.
 * - C-S2: deploy.sh refuses a live deploy unless .env.prod has exactly one line APP_ENV=production.
 * - C-S4: offsite-dump.sh streams an encrypted pg_dump to the ops bucket, then its checksum.
 * Whole scripts run with stub `aws` and `docker` programs first on PATH, which record their arguments:
 * a test never reaches AWS or Docker (and even a real `aws` would find no credentials).
 */
import { spawnSync } from 'child_process';
import { createDecipheriv, createHash, pbkdf2Sync } from 'crypto';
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

/** Runs a bash script with exactly this environment. */
function bashWithEnv(script: string, env: Record<string, string>): { code: number; out: string; stdout: string } {
  const result = spawnSync(BASH as string, ['-c', script], { encoding: 'utf8', env });
  return { code: result.status ?? -1, out: `${result.stdout ?? ''}${result.stderr ?? ''}`, stdout: result.stdout ?? '' };
}

/**
 * Stub programs in `<dir>/bin`, first on PATH, and an environment in which even a real AWS CLI would have
 * no credentials. Each stub is a bash script; it can read STUB_LOG and STUB_OUT.
 */
function stubbed(dir: string, stubs: Record<string, string>, extra: Record<string, string> = {}): Record<string, string> {
  fs.mkdirSync(`${dir}/bin`, { recursive: true });
  for (const [name, body] of Object.entries(stubs)) fs.writeFileSync(`${dir}/bin/${name}`, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith('AWS_')) env[key] = value;
  env[pathKey] = `${dir}/bin${path.delimiter}${process.env[pathKey] ?? ''}`;
  Object.assign(env, {
    AWS_CONFIG_FILE: `${dir}/no-aws-config`,
    AWS_SHARED_CREDENTIALS_FILE: `${dir}/no-aws-credentials`,
    AWS_PROFILE: 'sf-test-no-such-profile',
    AWS_EC2_METADATA_DISABLED: 'true',
    STUB_LOG: `${dir}/stub.log`,
    STUB_OUT: `${dir}/out`,
    ...extra,
  });
  fs.mkdirSync(`${dir}/out`, { recursive: true });
  // Every stub must be the program bash finds, before anything runs.
  for (const name of Object.keys(stubs)) {
    const found = bashWithEnv(`type -P ${name}`, env).stdout.trim();
    expect({ name, stub: found.endsWith(`${path.basename(dir)}/bin/${name}`) }).toEqual({ name, stub: true });
  }
  return env;
}

/** The stub log: one line per call, `<program> <arguments>`. */
function stubCalls(dir: string): string[] {
  return fs.existsSync(`${dir}/stub.log`) ? fs.readFileSync(`${dir}/stub.log`, 'utf8').split('\n').filter(Boolean) : [];
}

/** Decrypts what `openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt` wrote (Salted__, the salt, the data). */
function opensslDecrypt(data: Buffer, passphrase: string): Buffer {
  expect(data.subarray(0, 8).toString('latin1')).toBe('Salted__');
  const salt = data.subarray(8, 16);
  const keyIv = pbkdf2Sync(passphrase, salt, 200_000, 48, 'sha256');
  const decipher = createDecipheriv('aes-256-cbc', keyIv.subarray(0, 32), keyIv.subarray(32, 48));
  return Buffer.concat([decipher.update(data.subarray(16)), decipher.final()]);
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

describe('launch C-S4 offsite-dump.sh: the weekly encrypted copy of the live database', () => {
  const SCRIPT = path.join(REPO, 'infrastructure', 'aws', 'offsite-dump.sh').replace(/\\/g, '/');
  const PASSPHRASE = 'f'.repeat(16) + '0123456789abcdef'.repeat(3);
  const BUCKET = 'smartfleet-ops-123456789012-ap-southeast-1-an';
  const AWS_STUB = [
    'echo "aws $*" >> "$STUB_LOG"',
    'case "$1 $2" in',
    '  "ssm get-parameter") printf \'%s\\n\' "$STUB_PASSPHRASE" ;;',
    '  "s3 cp") cat > "$STUB_OUT/${4##*/}" ;;',
    '  *) exit 9 ;;',
    'esac',
  ].join('\n');
  // pg_dump's stand-in: records the address it got (from its environment), writes some bytes.
  const DOCKER_STUB = ['echo "docker $*" >> "$STUB_LOG"', 'printf \'%s\' "$PGDUMP_URL" > "$STUB_OUT/pgdump-url"', "printf 'PGDMP fake custom-format dump'", 'exit "${STUB_DOCKER_EXIT:-0}"'].join('\n');

  /** A server folder with deploy.env and .env.prod, and the stubs. */
  function server(opts: { deployEnv?: string; envProd?: string; passphrase?: string; dockerExit?: number } = {}) {
    const dir = scratch();
    fs.mkdirSync(`${dir}/base`);
    fs.writeFileSync(`${dir}/base/deploy.env`, opts.deployEnv ?? `DOMAIN=smartfleetpk.com\nAWS_REGION=ap-southeast-1\nOPS_BUCKET=${BUCKET}\n`);
    fs.writeFileSync(
      `${dir}/base/.env.prod`,
      opts.envProd ?? 'NODE_ENV=production\nAPP_ENV=production\nDATABASE_URL=postgresql://smartfleet_admin:dbsecret123@db.example.internal:5432/smartfleet_prod?schema=public&sslmode=require\n',
    );
    const env = stubbed(dir, { aws: AWS_STUB, docker: DOCKER_STUB }, {
      SMARTFLEET_BASE: `${dir}/base`,
      STUB_PASSPHRASE: opts.passphrase ?? PASSPHRASE,
      STUB_DOCKER_EXIT: String(opts.dockerExit ?? 0),
    });
    return { dir, run: () => bashWithEnv(`bash "${SCRIPT}"`, env), outputs: () => fs.readdirSync(`${dir}/out`).sort() };
  }

  withBash('C-S4 dumps, encrypts with the passphrase, streams to backups/ and only then writes the checksum', () => {
    const s = server();
    try {
      const result = s.run();
      expect({ code: result.code, out: result.out }).toEqual({ code: 0, out: expect.stringContaining('done: s3://') });
      const files = s.outputs();
      expect(files).toHaveLength(3);
      const name = files.find((file) => file.endsWith('.dump.enc')) as string;
      expect(name).toMatch(/^smartfleet_prod-\d{8}T\d{6}Z\.dump\.enc$/);
      const encrypted = fs.readFileSync(`${s.dir}/out/${name}`);
      // The documented restore reads it with openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000.
      expect(opensslDecrypt(encrypted, PASSPHRASE).toString()).toBe('PGDMP fake custom-format dump');
      const sum = createHash('sha256').update(encrypted).digest('hex');
      expect(fs.readFileSync(`${s.dir}/out/${name}.sha256`, 'utf8')).toBe(`${sum}  ${name}\n`);
      // pg_dump gets the live address without Prisma's schema=public, through its environment.
      expect(fs.readFileSync(`${s.dir}/out/pgdump-url`, 'utf8')).toBe(
        'postgresql://smartfleet_admin:dbsecret123@db.example.internal:5432/smartfleet_prod?sslmode=require',
      );
      const calls = stubCalls(s.dir);
      expect(calls).toEqual([
        'aws ssm get-parameter --region ap-southeast-1 --name /smartfleet/backup/PASSPHRASE --with-decryption --query Parameter.Value --output text',
        'docker run --rm -e PGDUMP_URL postgres:16-alpine sh -c exec pg_dump --format=custom --compress=6 --dbname="$PGDUMP_URL"',
        `aws s3 cp - s3://${BUCKET}/backups/${name} --region ap-southeast-1 --only-show-errors`,
        `aws s3 cp - s3://${BUCKET}/backups/${name}.sha256 --region ap-southeast-1 --only-show-errors`,
      ]);
      // Neither secret is ever an argument or in the output.
      for (const secret of [PASSPHRASE, 'dbsecret123']) {
        expect({ secret, inCalls: calls.join('\n').includes(secret), inOutput: result.out.includes(secret) }).toEqual({ secret, inCalls: false, inOutput: false });
      }
    } finally {
      fs.rmSync(s.dir, { recursive: true, force: true });
    }
  });

  withBash('C-S4 a failed pg_dump fails the run, and no checksum marks the partial upload as good', () => {
    const s = server({ dockerExit: 1 });
    try {
      expect(s.run().code).not.toBe(0);
      expect(s.outputs().filter((file) => file.endsWith('.sha256'))).toEqual([]);
    } finally {
      fs.rmSync(s.dir, { recursive: true, force: true });
    }
  });

  withBash('C-S4 refuses, before any AWS call, without the ops bucket, the live database or a long passphrase', () => {
    const cases: Array<[string, Parameters<typeof server>[0], string, boolean]> = [
      ['no OPS_BUCKET', { deployEnv: 'AWS_REGION=ap-southeast-1\n' }, 'set OPS_BUCKET', false],
      ['the template value', { deployEnv: 'OPS_BUCKET=smartfleet-ops-REPLACE_ACCOUNT_ID-ap-southeast-1-an\n' }, 'set OPS_BUCKET', false],
      ['the staging database', { envProd: 'DATABASE_URL=postgresql://u:p@h:5432/smartfleet_staging?schema=public&sslmode=require\n' }, "doesn't name the live database", false],
      ['a template DATABASE_URL', { envProd: 'DATABASE_URL=postgresql://smartfleet_admin:REPLACE_DB_PASSWORD@REPLACE_RDS_ENDPOINT:5432/smartfleet_prod?schema=public\n' }, 'not filled in', false],
      ['a short passphrase', { passphrase: 'short' }, 'shorter than 32 characters', true],
    ];
    for (const [name, opts, why, askedForPassphrase] of cases) {
      const s = server(opts);
      try {
        const result = s.run();
        expect({ name, code: result.code, refused: result.out.includes(`REFUSED: `) && result.out.includes(why) }).toEqual({ name, code: 1, refused: true });
        expect({ name, calls: stubCalls(s.dir).map((call) => call.split(' ').slice(0, 3).join(' ')) }).toEqual({
          name,
          calls: askedForPassphrase ? ['aws ssm get-parameter'] : [],
        });
      } finally {
        fs.rmSync(s.dir, { recursive: true, force: true });
      }
    }
  });

  it('C-S4 the timer runs the installed script every Saturday at 18:30 UTC; the role may only add files under backups/', () => {
    const service = read('infrastructure', 'aws', 'systemd', 'sf-offsite-dump.service');
    const timer = read('infrastructure', 'aws', 'systemd', 'sf-offsite-dump.timer');
    expect(service).toMatch(/^Type=oneshot$/m);
    expect(service).toMatch(/^ExecStart=\/usr\/local\/sbin\/sf-offsite-dump$/m);
    expect(timer).toMatch(/^OnCalendar=Sat \*-\*-\* 18:30:00 UTC$/m);
    expect(timer).toMatch(/^WantedBy=timers\.target$/m);
    expect(read('infrastructure', 'aws', 'offsite-dump.sh')).toMatch(/install -m 0755 \/srv\/smartfleet\/src\/infrastructure\/aws\/offsite-dump\.sh \/usr\/local\/sbin\/sf-offsite-dump/);
    const policy = JSON.parse(read('infrastructure', 'aws', 'iam', 'server-offsite-dump-policy.json')) as { Statement: Array<{ Effect: string; Action: string; Resource: string }> };
    expect(policy.Statement).toEqual([
      { Sid: 'OffsiteDumpAddOnly', Effect: 'Allow', Action: 's3:PutObject', Resource: 'arn:aws:s3:::smartfleet-ops-<ACCOUNT_ID>-ap-southeast-1-an/backups/*' },
    ]);
    expect(read('infrastructure', 'aws', 'deploy.env.example')).toMatch(/^OPS_BUCKET=smartfleet-ops-REPLACE_ACCOUNT_ID-ap-southeast-1-an$/m);
  });
});
