/**
 * The server scripts added for the launch (infrastructure/aws). The scripts run on the server as root,
 * so these tests read them, and run the small pure parts that decide something in bash: on Linux (CI)
 * and macOS the system bash, on a Windows PC Git for Windows' bash; skipped when neither is there.
 * - C-S2: deploy.sh refuses a live deploy unless .env.prod has exactly one line APP_ENV=production.
 * - C-S4: offsite-dump.sh streams an encrypted pg_dump to the ops bucket, then its checksum.
 * - C-S5: rollback.sh puts one API back on an image still on the server; deploy.sh logs every switch.
 * - C-S6: web-check.sh checks each public name's certificate and HTTPS answer and sends WebCheckOK. It runs
 *   against a local `openssl s_server` with test certificates: on Linux and macOS only (Git for Windows' curl
 *   uses Windows' own TLS, which won't accept a test CA without a revocation list). Its company page step
 *   (no placeholder, no old email) also runs alone, with a stand-in curl, on every OS.
 * - C10: deploy.sh's fill_help_number puts the office help number in the company page from fake GET
 *   /app/config answers, refuses anything but +92 and ten digits, never runs a value, and keeps the number
 *   the served page shows when the answer can't be read (needs jq, as the server has: bootstrap.sh installs it).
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
const withPosixBash = BASH && process.platform !== 'win32' ? it : it.skip;
/** bash with jq on its PATH (the server has it, as do GitHub's runners). */
const withBashAndJq = BASH && spawnSync(BASH, ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0 ? it : it.skip;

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
 * no credentials. `stubs` maps a program to its stand-in in test/unit/launch-stubs (bash scripts that log
 * each call to $STUB_LOG and may write to $STUB_OUT).
 */
function stubbed(dir: string, stubs: Record<string, string>, extra: Record<string, string> = {}): Record<string, string> {
  fs.mkdirSync(`${dir}/bin`, { recursive: true });
  for (const [name, file] of Object.entries(stubs)) {
    const body = fs.readFileSync(path.join(__dirname, 'launch-stubs', file), 'utf8').replace(/\r\n/g, '\n');
    fs.writeFileSync(`${dir}/bin/${name}`, body, { mode: 0o755 });
  }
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
  /** A server folder with deploy.env and .env.prod, and the stubs. */
  function server(opts: { deployEnv?: string; envProd?: string; passphrase?: string; dockerExit?: number; pgReadyExit?: number; account?: string } = {}) {
    const dir = scratch();
    fs.mkdirSync(`${dir}/base`);
    fs.writeFileSync(`${dir}/base/deploy.env`, opts.deployEnv ?? `DOMAIN=smartfleetpk.com\nAWS_REGION=ap-southeast-1\nOPS_BUCKET=${BUCKET}\n`);
    fs.writeFileSync(
      `${dir}/base/.env.prod`,
      opts.envProd ?? 'NODE_ENV=production\nAPP_ENV=production\nDATABASE_URL=postgresql://smartfleet_admin:dbsecret123@db.example.internal:5432/smartfleet_prod?schema=public&sslmode=require\n',
    );
    const env = stubbed(dir, { aws: 'aws-offsite-dump.sh', docker: 'docker-offsite-dump.sh' }, {
      SMARTFLEET_BASE: `${dir}/base`,
      STUB_PASSPHRASE: opts.passphrase ?? PASSPHRASE,
      STUB_DOCKER_EXIT: String(opts.dockerExit ?? 0),
      STUB_PGREADY_EXIT: String(opts.pgReadyExit ?? 0),
      SF_DB_WAIT_TRIES: '2',
      SF_DB_WAIT_SECONDS: '0',
      STUB_ACCOUNT: opts.account ?? '123456789012',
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
      expect(calls[0]).toBe(
        'aws ssm get-parameter --region ap-southeast-1 --name /smartfleet/backup/PASSPHRASE --with-decryption --query Parameter.Value --output text',
      );
      // Then it waits until the database accepts connections (it starts after the server, after a pause).
      expect(calls[1]).toBe('docker run --rm --log-driver none -e PGREADY_URL postgres:16-alpine sh -c exec pg_isready -q -t 10 -d "$PGREADY_URL"');
      // pg_dump and the upload are two ends of one pipeline: they start together, so either logs first.
      expect(calls.slice(2, 4).sort()).toEqual(
        [
          // --log-driver none: Docker keeps no log file copy of the dump (unencrypted) on the server's disk.
          'docker run --rm --log-driver none -e PGDUMP_URL postgres:16-alpine sh -c exec pg_dump --format=custom --compress=6 --dbname="$PGDUMP_URL"',
          `aws s3 cp - s3://${BUCKET}/backups/${name} --region ap-southeast-1 --only-show-errors`,
        ].sort(),
      );
      // The checksum goes last, after the pipeline succeeded.
      expect(calls.slice(4)).toEqual([`aws s3 cp - s3://${BUCKET}/backups/${name}.sha256 --region ap-southeast-1 --only-show-errors`]);
      // Neither secret is ever an argument or in the output.
      for (const secret of [PASSPHRASE, 'dbsecret123']) {
        expect({ secret, inCalls: calls.join('\n').includes(secret), inOutput: result.out.includes(secret) }).toEqual({ secret, inCalls: false, inOutput: false });
      }
    } finally {
      fs.rmSync(s.dir, { recursive: true, force: true });
    }
  });

  withBash("C-S4 with deploy.env as the template has it (no OPS_BUCKET), the bucket is the account's ops bucket", () => {
    // The template, with only ACME_EMAIL filled in (the launch plan's server prep replaces just that line).
    const template = read('infrastructure', 'aws', 'deploy.env.example').replace(/^ACME_EMAIL=.*$/m, 'ACME_EMAIL=alerts@example.com');
    expect(template).not.toMatch(/^[^#]*REPLACE_/m);
    const s = server({ deployEnv: template, account: '210987654321' });
    try {
      const result = s.run();
      expect({ code: result.code, out: result.out }).toEqual({ code: 0, out: expect.stringContaining('done: s3://smartfleet-ops-210987654321-ap-southeast-1-an/backups/') });
      const calls = stubCalls(s.dir);
      expect(calls.slice(0, 2)).toEqual([
        'aws sts get-caller-identity --region ap-southeast-1 --query Account --output text',
        'aws ssm get-parameter --region ap-southeast-1 --name /smartfleet/backup/PASSPHRASE --with-decryption --query Parameter.Value --output text',
      ]);
      expect(calls.filter((call) => call.startsWith('aws s3 cp - s3://smartfleet-ops-210987654321-ap-southeast-1-an/backups/smartfleet_prod-'))).toHaveLength(2);
    } finally {
      fs.rmSync(s.dir, { recursive: true, force: true });
    }
  });

  withBash('C-S4 waits for the database, and refuses without dumping when it never answers', () => {
    const s = server({ pgReadyExit: 2 });
    try {
      const result = s.run();
      expect({ code: result.code, refused: result.out.includes('REFUSED: the database did not accept connections after 2 tries') }).toEqual({ code: 1, refused: true });
      expect(result.out).toContain('the database is not up yet (try 1 of 2)');
      const calls = stubCalls(s.dir);
      expect(calls.filter((call) => call.includes('pg_isready'))).toHaveLength(2);
      expect(calls.filter((call) => call.includes('pg_dump') || call.startsWith('aws s3 cp'))).toEqual([]);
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

  withBash('C-S4 refuses, before anything is dumped, a bad bucket or region, the wrong database, no account id or a short passphrase', () => {
    const cases: Array<[string, Parameters<typeof server>[0], string, string[]]> = [
      ['an old template value', { deployEnv: 'OPS_BUCKET=smartfleet-ops-REPLACE_ACCOUNT_ID-ap-southeast-1-an\n' }, 'is not a bucket name', []],
      ['a bucket name with capitals', { deployEnv: 'OPS_BUCKET=Smartfleet-Ops\n' }, 'is not a bucket name', []],
      ['a bad region', { deployEnv: 'AWS_REGION=AP-SOUTHEAST-1\n' }, 'is not a region name', []],
      ['the staging database', { envProd: 'DATABASE_URL=postgresql://u:p@h:5432/smartfleet_staging?schema=public&sslmode=require\n' }, "doesn't name the live database", []],
      ['a template DATABASE_URL', { envProd: 'DATABASE_URL=postgresql://smartfleet_admin:REPLACE_DB_PASSWORD@REPLACE_RDS_ENDPOINT:5432/smartfleet_prod?schema=public\n' }, 'not filled in', []],
      ['no account id', { deployEnv: 'AWS_REGION=ap-southeast-1\n', account: 'None' }, 'gave no account id', ['aws sts get-caller-identity']],
      ['a short passphrase', { passphrase: 'short' }, 'shorter than 32 characters', ['aws ssm get-parameter']],
    ];
    for (const [name, opts, why, expectedCalls] of cases) {
      const s = server(opts);
      try {
        const result = s.run();
        expect({ name, code: result.code, refused: result.out.includes(`REFUSED: `) && result.out.includes(why) }).toEqual({ name, code: 1, refused: true });
        expect({ name, calls: stubCalls(s.dir).map((call) => call.split(' ').slice(0, 3).join(' ')) }).toEqual({ name, calls: expectedCalls });
      } finally {
        fs.rmSync(s.dir, { recursive: true, force: true });
      }
    }
  });

  it('C-S4 the timer runs the installed script every Saturday at 18:30 UTC; the role may only write under backups/', () => {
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
    // deploy.env needs no account id: the only placeholder left is ACME_EMAIL, which the server prep fills in.
    const deployEnv = read('infrastructure', 'aws', 'deploy.env.example');
    expect(deployEnv.split('\n').filter((line) => /^[^#]*REPLACE_/.test(line))).toEqual(['ACME_EMAIL=REPLACE_WITH_A_REAL_MAILBOX']);
    expect(deployEnv).toMatch(/^# OPS_BUCKET=smartfleet-ops-<account id>-ap-southeast-1-an$/m);
  });
});

describe('launch C10 site/app is a link to the served APK folder site/apex/app', () => {
  const deploy = read('infrastructure', 'aws', 'deploy.sh');

  it('C10 publish_apex makes the link; bootstrap.sh makes it on a new server', () => {
    expect(shellFunction(deploy, 'publish_apex')).toMatch(/mkdir -p "\$work" "\$dest\/app" \|\| return 1\n\s+link_apk_folder \|\| true\n/);
    expect(read('infrastructure', 'aws', 'bootstrap.sh')).toMatch(
      /^\[ -e "\$BASE\/site\/app" \] \|\| \[ -L "\$BASE\/site\/app" \] \|\| ln -s apex\/app "\$BASE\/site\/app"$/m,
    );
  });

  withPosixBash('C10 no folder or an empty one becomes the link; files there or a link stay as they are', () => {
    const fn = shellFunction(deploy, 'link_apk_folder');
    const cases: Array<[string, (base: string) => void, 'link' | 'kept', string]> = [
      ['nothing there', () => undefined, 'link', 'now points to'],
      ['an empty folder (an older prep step made it)', (base) => fs.mkdirSync(`${base}/site/app`), 'link', 'now points to'],
      ['a folder with an APK', (base) => {
        fs.mkdirSync(`${base}/site/app`);
        fs.writeFileSync(`${base}/site/app/shop.apk`, 'apk');
      }, 'kept', 'has files Caddy never serves'],
      ['a file', (base) => fs.writeFileSync(`${base}/site/app`, 'x'), 'kept', 'is not a folder'],
      ['the link already', (base) => fs.symlinkSync('apex/app', `${base}/site/app`), 'link', ''],
    ];
    for (const [name, setup, outcome, said] of cases) {
      const dir = scratch();
      try {
        fs.mkdirSync(`${dir}/site/apex/app`, { recursive: true });
        setup(dir);
        const result = bash(`${fn}\nlink_apk_folder`, { BASE: dir, ENV: 'prod' });
        expect({ name, code: result.code, said: result.out.includes(said) }).toEqual({ name, code: 0, said: true });
        const isLink = fs.lstatSync(`${dir}/site/app`).isSymbolicLink();
        expect({ name, outcome: isLink ? 'link' : 'kept' }).toEqual({ name, outcome });
        if (isLink) {
          // A file written through the old path is in the folder Caddy serves.
          fs.writeFileSync(`${dir}/site/app/driver.apk`, 'apk');
          expect({ name, served: fs.existsSync(`${dir}/site/apex/app/driver.apk`) }).toEqual({ name, served: true });
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});

describe('launch C10 deploy.sh fills the office help number into the company page (owner, 2026-12-12)', () => {
  const deploy = read('infrastructure', 'aws', 'deploy.sh');
  const fns = `${shellFunction(deploy, 'plus92_number')}\n${shellFunction(deploy, 'fill_help_number')}`;
  const PAGE = read('infrastructure', 'aws', 'site', 'index.html');
  const DOWNLOAD = '    <p>Already working with us? <a href="/app/">Download the shop or driver app</a>.</p>';
  /** A GET /app/config answer as the API writes it, with these two values as JSON text. */
  const config = (phone: string, whatsApp: string) =>
    `{"environment":"production","training":false,"support":{"phone":${phone},"whatsApp":${whatsApp},"hours":"9am–9pm"},"features":{"support":true}}`;

  /**
   * Runs fill_help_number on a copy of the page, in a scratch folder; values reach bash as environment variables.
   * `served` is the company page Caddy serves now; without it the third argument names no file, as on a new server.
   */
  function fill(configText: string, page = PAGE, served?: string) {
    const dir = scratch();
    try {
      fs.writeFileSync(`${dir}/index.html`, page);
      if (served !== undefined) fs.writeFileSync(`${dir}/served.html`, served);
      const result = bash(`cd "$DIR" && {\n${fns}\n}\nfill_help_number "$DIR/index.html" "$CONFIG" "$DIR/served.html"`, { DIR: dir, CONFIG: configText, ENV: 'prod' });
      const html = fs.readFileSync(`${dir}/index.html`, 'utf8');
      const contact = html.split('\n').filter((line) => line.includes('For business enquiries'));
      return { ...result, html, contact, ran: fs.existsSync(`${dir}/pwned`), leftover: fs.existsSync(`${dir}/index.html.filled`) };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /** What every published page must be: no placeholder or marker, no email, the download line, no number in the output. */
  function published(name: string, run: ReturnType<typeof fill>) {
    expect({ name, code: run.code, placeholder: run.html.includes('{{'), marker: run.html.includes('data-help'), email: /hello@|mailto:/.test(run.html) }).toEqual({
      name,
      code: 0,
      placeholder: false,
      marker: false,
      email: false,
    });
    expect({ name, download: run.html.includes(DOWNLOAD), leftover: run.leftover }).toEqual({ name, download: true, leftover: false });
    // The deploy log's end goes to GitHub's run log, which is public: no number in it.
    expect({ name, numberInOutput: /3001234567|3009876543/.test(run.out) }).toEqual({ name, numberInOutput: false });
  }

  withBashAndJq('C10 one line for each case: the same number, no WhatsApp, two numbers; spaces are removed', () => {
    const cases: Array<[string, string, string, RegExp]> = [
      [
        'the same number',
        config('"+923001234567"', '"+923001234567"'),
        '    <p>For business enquiries, call or WhatsApp 0300 1234567. <a href="tel:+923001234567">Call</a> · <a href="https://wa.me/923001234567">WhatsApp</a></p>',
        /the company page shows the office help number \(Office phone and Office WhatsApp\), with Call and WhatsApp links/,
      ],
      [
        'no WhatsApp',
        config('"+923001234567"', 'null'),
        '    <p>For business enquiries, call 0300 1234567. <a href="tel:+923001234567">Call</a></p>',
        /the company page shows the office help number \(Office phone\), with a Call link/,
      ],
      [
        'two numbers',
        config('"+923001234567"', '"+923009876543"'),
        '    <p>For business enquiries, call 0300 1234567 or WhatsApp 0300 9876543. <a href="tel:+923001234567">Call</a> · <a href="https://wa.me/923009876543">WhatsApp</a></p>',
        /\(Office phone and Office WhatsApp\)/,
      ],
      [
        'typed with spaces',
        config('"+92 300 1234567"', '" +92 300 123 4567 "'),
        '    <p>For business enquiries, call or WhatsApp 0300 1234567. <a href="tel:+923001234567">Call</a> · <a href="https://wa.me/923001234567">WhatsApp</a></p>',
        /\(Office phone and Office WhatsApp\)/,
      ],
    ];
    for (const [name, configText, line, said] of cases) {
      const run = fill(configText);
      published(name, run);
      expect({ name, contact: run.contact }).toEqual({ name, contact: [line] });
      expect({ name, said: said.test(run.out), warned: run.out.includes('warning') }).toEqual({ name, said: true, warned: false });
    }
  });

  withBashAndJq('C10 no usable Office phone: the page goes out without a phone line, with a warning that says why', () => {
    // No page served yet (a new server), so settings that can't be read leave no number to keep either.
    const UNREAD = "the live API's settings (GET /api/v1/app/config) could not be read";
    const NOT_92 = 'Office phone (support.phone) on the live API is not +92 and 10 digits';
    const cases: Array<[string, string, string]> = [
      ['not set', config('null', '"+923001234567"'), 'Office phone (support.phone) is not set on the live API'],
      ['no answer from the API', '', UNREAD],
      ['a 502 page instead of JSON', '<html><body>502 Bad Gateway</body></html>', UNREAD],
      ['two JSON documents', `${config('"+923001234567"', 'null')} {}`, UNREAD],
      ['a raw line break inside the value (not JSON)', '{"support":{"phone":"+923001234567\n","whatsApp":null}}', UNREAD],
      ['an escaped line break after the number', config('"+923001234567\\n"', 'null'), NOT_92],
      ['the national form', config('"03001234567"', 'null'), NOT_92],
      ['dashes', config('"+92-300-1234567"', 'null'), NOT_92],
      ['eleven digits', config('"+9230012345678"', 'null'), NOT_92],
      ['another country', config('"+913001234567"', 'null'), NOT_92],
      ['markup', config('"+923001234567<script>alert(1)</script>"', 'null'), NOT_92],
      ['a quote', config('"+923001234567\\" onclick=\\"x"', 'null'), NOT_92],
    ];
    for (const [name, configText, why] of cases) {
      const run = fill(configText);
      published(name, run);
      expect({ name, contact: run.contact }).toEqual({ name, contact: [] });
      expect({ name, warned: run.out.includes(`warning: ${why}`) && run.out.includes('the company page goes out without a phone line') }).toEqual({ name, warned: true });
    }
  });

  withBashAndJq('C10 settings that cannot be read keep the number the served page shows; settings that can be read decide', () => {
    const UNREAD = "the live API's settings (GET /api/v1/app/config) could not be read";
    // The page as a deploy published it, with the number; then the API doesn't answer, or not with two JSON values.
    const served = fill(config('"+923001234567"', '"+923001234567"')).html;
    expect(served).toContain('<a href="tel:+923001234567">Call</a>');
    const unread: Array<[string, string]> = [
      ['no answer from the API', ''],
      ['a 502 page instead of JSON', '<html><body>502 Bad Gateway</body></html>'],
      ['two JSON documents', `${config('"+923001234567"', 'null')} {}`],
      ['a raw line break inside the value (not JSON)', '{"support":{"phone":"+923001234567\n","whatsApp":null}}'],
    ];
    for (const [name, configText] of unread) {
      const run = fill(configText, PAGE, served);
      published(name, run);
      expect({ name, servedAsItWas: run.html === served }).toEqual({ name, servedAsItWas: true });
      expect({ name, warned: run.out.includes(`warning: ${UNREAD}: the company page stays as it was`) }).toEqual({ name, warned: true });
    }
    // A served page with no Call link has no number to keep: the old page with its email, or one without a phone line.
    const withoutNumber = PAGE.split('\n').filter((line) => !line.includes(' data-help="')).join('\n');
    const oldPage = withoutNumber.replace(DOWNLOAD, `    <p>For business enquiries, write to <a href="mailto:hello@smartfleetpk.com">hello@smartfleetpk.com</a>.</p>\n${DOWNLOAD}`);
    const noNumber: Array<[string, string]> = [
      ['the old page with its email', oldPage],
      ['a page without a phone line', withoutNumber],
    ];
    for (const [name, page] of noNumber) {
      const run = fill('', PAGE, page);
      published(name, run);
      expect({ name, contact: run.contact, warned: run.out.includes(`warning: ${UNREAD}: the company page goes out without a phone line`) }).toEqual({ name, contact: [], warned: true });
    }
    // Settings that can be read decide, whatever the served page shows: a cleared or refused Office phone takes
    // the number off, a new one replaces it.
    const cases: Array<[string, string, string[]]> = [
      ['Office phone cleared', config('null', 'null'), []],
      ['Office phone not +92', config('"03001234567"', 'null'), []],
      ['a new number', config('"+923009876543"', 'null'), ['    <p>For business enquiries, call 0300 9876543. <a href="tel:+923009876543">Call</a></p>']],
    ];
    for (const [name, configText, contact] of cases) {
      const run = fill(configText, PAGE, served);
      published(name, run);
      expect({ name, contact: run.contact, stays: run.out.includes('stays as it was') }).toEqual({ name, contact, stays: false });
    }
  });

  withBashAndJq('C10 a value that tries to run something is refused and never run', () => {
    for (const payload of ['+92300$(touch pwned)', '+92300`touch pwned`', '+923001234567;touch pwned', '$(touch pwned)']) {
      const run = fill(config(JSON.stringify(payload), JSON.stringify(payload)));
      published(payload, run);
      expect({ payload, contact: run.contact, ran: run.ran, onPage: run.html.includes('touch') }).toEqual({ payload, contact: [], ran: false, onPage: false });
    }
    // A good phone with a bad WhatsApp value: a call only, with a warning; nothing ran.
    const run = fill(config('"+923001234567"', JSON.stringify('+92300$(touch pwned)')));
    published('a bad WhatsApp value', run);
    expect({ contact: run.contact, ran: run.ran }).toEqual({ contact: ['    <p>For business enquiries, call 0300 1234567. <a href="tel:+923001234567">Call</a></p>'], ran: false });
    expect(run.out).toContain('warning: Office WhatsApp (support.whatsApp) on the live API is not +92 and 10 digits: the company page offers a call only');
  });

  withBashAndJq('C10 a placeholder it does not know stops the page: status 1, the page as it was', () => {
    const page = PAGE.replace('<footer>', '<footer><p>{{SOMETHING_NEW}}</p>');
    const run = fill(config('"+923001234567"', '"+923001234567"'), page);
    expect({ code: run.code, unchanged: run.html === page, leftover: run.leftover }).toEqual({ code: 1, unchanged: true, leftover: false });
    expect(run.out).toContain('the company page would show a placeholder');
  });
});

describe('launch C-S5 rollback.sh and the images log', () => {
  const SCRIPT = path.join(REPO, 'infrastructure', 'aws', 'rollback.sh').replace(/\\/g, '/');
  function server(opts: { preflightExit?: number; noSha?: boolean } = {}) {
    const dir = scratch();
    fs.mkdirSync(`${dir}/base`);
    fs.writeFileSync(`${dir}/base/deploy.env`, 'DOMAIN=smartfleetpk.com\nAWS_REGION=ap-southeast-1\n');
    fs.writeFileSync(`${dir}/base/.env.prod`, 'APP_ENV=production\n');
    fs.writeFileSync(`${dir}/base/.env.staging`, 'APP_ENV=staging\n');
    fs.writeFileSync(`${dir}/base/images.env`, 'IMAGE_PROD=smartfleet-api:2222222\nIMAGE_STAGING=smartfleet-api:3333333\n');
    fs.writeFileSync(`${dir}/base/images.log`, '2026-12-10T19:00:00Z prod smartfleet-api:1111111 -> smartfleet-api:2222222\n');
    fs.writeFileSync(`${dir}/images`, 'smartfleet-api:1111111\nsmartfleet-api:2222222\nsmartfleet-api:3333333\n');
    const env = stubbed(dir, { docker: 'docker-rollback.sh' }, {
      SMARTFLEET_BASE: `${dir}/base`,
      // Run Command's ssm-run.sh holds the deploy lock; flock isn't on every PC.
      SMARTFLEET_DEPLOY_LOCK: 'held',
      STUB_IMAGES: `${dir}/images`,
      STUB_PREFLIGHT_EXIT: String(opts.preflightExit ?? 0),
      ...(opts.noSha ? { STUB_NO_SHA: '1' } : {}),
    });
    return {
      dir,
      run: (...args: string[]) => bashWithEnv(`bash "${SCRIPT}" ${args.map((arg) => `'${arg}'`).join(' ')}`, env),
      file: (name: string) => fs.readFileSync(`${dir}/base/${name}`, 'utf8'),
    };
  }

  withBash('C-S5 switches only that API to the image, logs the switch and waits for health to report its commit', () => {
    for (const asked of ['smartfleet-api:1111111', '1111111']) {
      const s = server();
      try {
        const result = s.run('prod', asked);
        expect({ asked, code: result.code }).toEqual({ asked, code: 0 });
        expect(result.out).toContain(`rolled back: healthy at commit 1111111${'0'.repeat(33)} (smartfleet-api:1111111)`);
        expect(s.file('images.env').split('\n').filter(Boolean).sort()).toEqual(['IMAGE_PROD=smartfleet-api:1111111', 'IMAGE_STAGING=smartfleet-api:3333333']);
        expect(s.file('images.log').split('\n').filter(Boolean)[1]).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ prod smartfleet-api:2222222 -> smartfleet-api:1111111 rollback$/);
        const calls = stubCalls(s.dir);
        // The boot guards of that image checked the live env file before the switch; only api-prod was recreated.
        const preflight = calls.findIndex((call) => call.includes('--env-file') && call.includes('boot-preflight.js'));
        const recreate = calls.findIndex((call) => call.includes('up -d --no-deps --force-recreate'));
        expect(calls[preflight]).toMatch(/docker run --rm --env-file .*\/base\/\.env\.prod -e NODE_ENV=production smartfleet-api:1111111 node dist\/common\/bootstrap\/boot-preflight\.js$/);
        expect(calls[recreate]).toMatch(/ up -d --no-deps --force-recreate api-prod$/);
        expect(preflight).toBeLessThan(recreate);
        expect(calls.filter((call) => call.includes('--force-recreate'))).toHaveLength(1);
      } finally {
        fs.rmSync(s.dir, { recursive: true, force: true });
      }
    }
  });

  withBash('C-S5 refuses, changing nothing, an image not on the server, one without its commit, a failing env check or bad arguments', () => {
    const cases: Array<[string, string[], Parameters<typeof server>[0], number, string]> = [
      ['not on the server', ['prod', 'smartfleet-api:4444444'], {}, 1, 'is not on this server'],
      ['no commit in it', ['prod', '1111111'], { noSha: true }, 1, 'has no commit in it'],
      ['the env file fails its boot guards', ['prod', '1111111'], { preflightExit: 1 }, 1, 'checking'],
      ['another image name', ['prod', 'postgres:16-alpine'], {}, 2, 'usage'],
      ['no image', ['prod'], {}, 2, 'usage'],
      ['an unknown environment', ['live', '1111111'], {}, 2, 'usage'],
    ];
    for (const [name, args, opts, code, says] of cases) {
      const s = server(opts);
      try {
        const result = s.run(...args);
        expect({ name, code: result.code, says: result.out.includes(says) }).toEqual({ name, code, says: true });
        expect({ name, images: s.file('images.env') }).toEqual({ name, images: 'IMAGE_PROD=smartfleet-api:2222222\nIMAGE_STAGING=smartfleet-api:3333333\n' });
        expect({ name, log: s.file('images.log').split('\n').filter(Boolean).length }).toEqual({ name, log: 1 });
        expect({ name, recreated: stubCalls(s.dir).some((call) => call.includes('--force-recreate')) }).toEqual({ name, recreated: false });
      } finally {
        fs.rmSync(s.dir, { recursive: true, force: true });
      }
    }
  });

  it('C-S5 deploy.sh logs "<time> <env> <previous> -> <new>" as it switches the image, before it recreates the API', () => {
    const deploy = read('infrastructure', 'aws', 'deploy.sh');
    expect(deploy).toMatch(/^IMAGES_LOG=\$BASE\/images\.log$/m);
    expect(deploy).toMatch(
      /PREVIOUS_IMAGE=\$\(grep "\^\$IMAGE_VAR=" "\$IMAGES_FILE" \| cut -d= -f2 \|\| true\)\nset_image "\$IMAGE_VAR" "\$IMAGE"\necho "\$\(date -u \+%Y-%m-%dT%H:%M:%SZ\) \$ENV \$\{PREVIOUS_IMAGE:-none\} -> \$IMAGE" >> "\$IMAGES_LOG"\ndocker compose --env-file "\$IMAGES_FILE" -f "\$COMPOSE_FILE" up -d --no-deps --force-recreate "\$SERVICE"/,
    );
  });
});

describe('launch C-S6 web-check.sh: certificates and HTTPS answers of the five public names', () => {
  const SCRIPT = path.join(REPO, 'infrastructure', 'aws', 'web-check.sh').replace(/\\/g, '/');
  const NAMES = ['api.smartfleetpk.com', 'staging.smartfleetpk.com', 'admin.smartfleetpk.com', 'admin-staging.smartfleetpk.com', 'smartfleetpk.com'];
  const CHECKED = [
    'api.smartfleetpk.com/api/v1/health',
    'staging.smartfleetpk.com/api/v1/health',
    'admin.smartfleetpk.com/',
    'admin-staging.smartfleetpk.com/',
    'smartfleetpk.com/app/',
  ];

  /** A test CA, a second CA nobody trusts, and certificates for the five names valid 30 and 10 days. */
  function certificates(dir: string): void {
    const san = `subjectAltName=${NAMES.map((name) => `DNS:${name}`).join(',')}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\n`;
    fs.writeFileSync(`${dir}/leaf.ext`, san);
    const made = bashWithEnv(
      [
        'set -e',
        'cd "$DIR"',
        'for ca in ca other-ca; do',
        '  openssl req -x509 -newkey rsa:2048 -nodes -keyout $ca.key -out $ca.pem -days 60 -subj "/CN=SF $ca" -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign 2>/dev/null',
        'done',
        'for days in 30 10; do',
        '  openssl req -newkey rsa:2048 -nodes -keyout leaf$days.key -out leaf$days.csr -subj /CN=smartfleetpk.com 2>/dev/null',
        '  openssl x509 -req -in leaf$days.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out leaf$days.pem -days $days -extfile leaf.ext 2>/dev/null',
        'done',
      ].join('\n'),
      { ...(process.env as Record<string, string>), DIR: dir },
    );
    expect({ code: made.code, out: made.out }).toEqual({ code: 0, out: '' });
  }

  /** Serves one certificate on a free local port (openssl s_server -www answers 200 to any GET), runs the check. */
  function check(dir: string, opts: { days?: 30 | 10; trust?: 'ca' | 'other-ca'; serve?: boolean }) {
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    fs.writeFileSync(`${dir}/base/deploy.env`, 'DOMAIN=smartfleetpk.com\nAWS_REGION=ap-southeast-1\n');
    fs.rmSync(`${dir}/stub.log`, { force: true });
    const env = stubbed(dir, { aws: 'aws-web-check.sh' }, {
      SMARTFLEET_BASE: `${dir}/base`,
      WEB_CHECK_PORT: String(port),
      CURL_CA_BUNDLE: `${dir}/${opts.trust ?? 'ca'}.pem`,
      DIR: dir,
      LEAF: `leaf${opts.days ?? 30}`,
      SERVE: opts.serve === false ? '' : 'yes',
    });
    const result = bashWithEnv(
      [
        'cd "$DIR"',
        'if [ -n "$SERVE" ]; then',
        '  openssl s_server -accept "127.0.0.1:$WEB_CHECK_PORT" -cert "$LEAF.pem" -key "$LEAF.key" -www -quiet >/dev/null 2>&1 &',
        '  server=$!',
        '  for _ in $(seq 1 50); do (exec 3<>"/dev/tcp/127.0.0.1/$WEB_CHECK_PORT") 2>/dev/null && break; sleep 0.1; done',
        'fi',
        `bash "${SCRIPT}"`,
        'code=$?',
        'if [ -n "$SERVE" ]; then kill "$server"; fi',
        'exit $code',
      ].join('\n'),
      env,
    );
    const lines = result.stdout.split('\n').filter(Boolean);
    return { code: result.code, lines, out: result.out, calls: stubCalls(dir) };
  }

  const metric = (value: 0 | 1) =>
    `aws cloudwatch put-metric-data --region ap-southeast-1 --namespace Smartfleet/Web --metric-name WebCheckOK --value ${value} --unit Count`;

  withPosixBash('C-S6 every name with a certificate of 14+ days and an HTTPS 200: WebCheckOK 1', () => {
    const dir = scratch();
    fs.mkdirSync(`${dir}/base`);
    try {
      certificates(dir);
      const run = check(dir, {});
      expect({ code: run.code, out: run.out }).toEqual({ code: 0, out: expect.stringContaining('WebCheckOK=1 (0 failed)') });
      for (const name of NAMES) expect(run.lines).toContainEqual(expect.stringMatching(new RegExp(`^ok   ${name.replace(/\./g, '\\.')}: certificate has (29|30) days left`)));
      for (const url of CHECKED) expect(run.lines).toContain(`ok   ${url}: HTTP 200`);
      // s_server's status page stands in for the company page: no placeholder, no old email.
      expect(run.lines).toContain('ok   smartfleetpk.com/: the company page shows no placeholder and no old email');
      expect(run.calls).toEqual([metric(1)]);

      // A certificate with 10 days left: every name fails its certificate check, and the value is 0.
      const expiring = check(dir, { days: 10 });
      expect(expiring.code).toBe(1);
      expect(expiring.lines.filter((line) => /^FAIL .*: certificate has (9|10) days left .*fewer than 14/.test(line))).toHaveLength(5);
      expect(expiring.calls).toEqual([metric(0)]);

      // A certificate curl doesn't trust: the HTTP checks fail (curl checks the chain), the value is 0.
      const untrusted = check(dir, { trust: 'other-ca' });
      expect(untrusted.code).toBe(1);
      for (const url of CHECKED) expect(untrusted.lines).toContain(`FAIL ${url}: HTTP 000 (000: no answer or a certificate curl doesn't trust)`);
      const notLoaded = "FAIL smartfleetpk.com/: the company page didn't load (HTTP error, no answer or a certificate curl doesn't trust)";
      expect(untrusted.lines).toContain(notLoaded);
      expect(untrusted.calls).toEqual([metric(0)]);

      // Caddy not answering at all: no certificate, no answer, 0.
      const down = check(dir, { serve: false });
      expect(down.code).toBe(1);
      expect(down.lines.filter((line) => line.includes(': no certificate (TLS handshake on 127.0.0.1:'))).toHaveLength(5);
      expect(down.lines).toContain(notLoaded);
      expect(down.calls).toEqual([metric(0)]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  withBash('C-S6 the company page step fails on a placeholder ({{…}}) or the old email, and on a page that does not load', () => {
    const script = read('infrastructure', 'aws', 'web-check.sh');
    expect(script).toContain('EOF\ncheck_company_page "$DOMAIN"\n');
    const fn = shellFunction(script, 'check_company_page');
    const dir = scratch();
    try {
      // A stand-in curl: it logs its arguments, then prints $BODY, or fails as `curl -f` does on an HTTP error.
      const stub = 'curl() { printf \'%s\\n\' "$*" >> "$DIR/curl.log"; [ -z "$CURL_FAIL" ] || return 22; printf \'%s\' "$BODY"; }';
      const helpers = 'failures=0\nok() { echo "ok   $*"; }\nbad() { echo "FAIL $*"; failures=$((failures + 1)); }';
      const cases: Array<[string, string, string, string]> = [
        ['the published page', '<p>For business enquiries, call 0300 1234567. <a href="tel:+923001234567">Call</a></p>', '', 'ok   smartfleetpk.com/: the company page shows no placeholder and no old email'],
        ['a placeholder left', '<p data-help="call">For business enquiries, call {{PHONE}}.</p>', '', 'FAIL smartfleetpk.com/: the company page shows a placeholder ({{…}}): publish it again (deploy.sh prod <the live SHA> site)'],
        ['the old email', '<p>write to <a href="mailto:hello@smartfleetpk.com">hello@smartfleetpk.com</a></p>', '', 'FAIL smartfleetpk.com/: the company page shows the old email address (hello@…)'],
        ['an HTTP error', '', '1', "FAIL smartfleetpk.com/: the company page didn't load (HTTP error, no answer or a certificate curl doesn't trust)"],
      ];
      for (const [name, body, curlFail, line] of cases) {
        fs.rmSync(`${dir}/curl.log`, { force: true });
        const run = bash(`${helpers}\n${stub}\n${fn}\nPORT=443\ncheck_company_page smartfleetpk.com\necho "failures=$failures"`, { DIR: dir, BODY: body, CURL_FAIL: curlFail });
        expect({ name, lines: run.out.trim().split('\n') }).toEqual({ name, lines: [line, `failures=${line.startsWith('ok') ? 0 : 1}`] });
        // This server's Caddy, by name, with the certificate checked and HTTP errors failing.
        expect({ name, curl: fs.readFileSync(`${dir}/curl.log`, 'utf8').trim() }).toEqual({
          name,
          curl: '-sf --max-time 20 --resolve smartfleetpk.com:443:127.0.0.1 https://smartfleetpk.com/',
        });
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('C-S6 the five names and paths, the 14 days, the hourly timer and the metric the alarm reads', () => {
    const script = read('infrastructure', 'aws', 'web-check.sh');
    expect(script).toContain('api.$DOMAIN /api/v1/health\nstaging.$DOMAIN /api/v1/health\nadmin.$DOMAIN /\nadmin-staging.$DOMAIN /\n$DOMAIN /app/\n');
    expect(script).toMatch(/^MIN_DAYS=14$/m);
    expect(script).toMatch(/openssl s_client -connect "127\.0\.0\.1:\$PORT" -servername "\$host"/);
    expect(script).toMatch(/^PORT="\$\{WEB_CHECK_PORT:-443\}"$/m);
    expect(script).toMatch(/^NAMESPACE=Smartfleet\/Web$/m);
    expect(script).toMatch(/^METRIC=WebCheckOK$/m);
    // curl checks the chain: never -k or --insecure.
    expect(script).not.toMatch(/curl[^\n]*(\s-k\b|--insecure)/);
    const service = read('infrastructure', 'aws', 'systemd', 'sf-web-check.service');
    const timer = read('infrastructure', 'aws', 'systemd', 'sf-web-check.timer');
    expect(service).toMatch(/^ExecStart=\/usr\/local\/sbin\/sf-web-check$/m);
    expect(service).toMatch(/^Type=oneshot$/m);
    expect(timer).toMatch(/^OnCalendar=\*-\*-\* \*:05:00$/m);
    expect(timer).toMatch(/^WantedBy=timers\.target$/m);
  });
});
