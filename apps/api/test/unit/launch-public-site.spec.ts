/**
 * The public site on the bare domain (launch C10; static: the server can't run here). The live checks
 * are in infrastructure/aws/check-caddy-site.sh, which serves the site in a local Caddy.
 * - "/" is the company page, "/app/" the Android download page; "/app" redirects there.
 * - Any path ending in .apk gets the APK content type through a NAMED matcher (`header *.apk` would set
 *   a header called "*.apk", and `/*.apk` never matches /app/shop.apk).
 * - Both pages get a strict Content-Security-Policy, a Permissions-Policy and no Server header. The download
 *   page's one script (the app's update screen links ?app=shop or ?app=driver: that button goes first) runs
 *   by its sha256 alone.
 * - deploy.sh copies the pages on live deploys only and never deletes or overwrites an APK.
 * - Old phones are sent to https://smartfleetpk.com/app/ (APP_UPDATE_URL).
 */
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(REPO, ...parts), 'utf8').replace(/\r\n/g, '\n');

/** The inline scripts of a page (each `<script>…</script>` on one line, with no attribute). */
function inlineScripts(html: string): string[] {
  return [...html.matchAll(/<script>([^<]*)<\/script>/g)].map((match) => match[1]);
}

/** A CSP source for a script: 'sha256-<base64 of its UTF-8 bytes' digest>'. */
function hashSource(script: string): string {
  return `'sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}'`;
}

/** The body of one top-level site block of the Caddyfile. */
function siteBlock(caddyfile: string, host: string): string {
  const start = caddyfile.indexOf(`\n${host} {\n`);
  expect(start).toBeGreaterThan(-1);
  const end = caddyfile.indexOf('\n}\n', start + 1);
  return caddyfile.slice(start, end + 2);
}

describe('launch C10 the public site on the bare domain', () => {
  const caddyfile = read('infrastructure', 'aws', 'Caddyfile');
  const apex = siteBlock(caddyfile, 'smartfleetpk.com');

  it('C10 Caddy serves /srv/site/apex: / as is, /app redirected to /app/, the APK type by a named matcher', () => {
    expect(apex).toMatch(/^\troot \* \/srv\/site\/apex$/m);
    expect(apex).toMatch(/^\tredir \/app \/app\/ 308$/m);
    // "/" is the company page: never redirected.
    expect(apex).not.toMatch(/^\tredir \/ /m);
    expect(apex).toMatch(/^\theader \/app\/\* Cache-Control "no-cache"$/m);
    expect(apex).toMatch(/^\t@apk path \*\.apk$/m);
    expect(apex).toMatch(/^\theader @apk Content-Type application\/vnd\.android\.package-archive$/m);
    expect(apex).not.toMatch(/header \/?\*\.apk/);
    expect(apex).toMatch(/Strict-Transport-Security "max-age=31536000"/);
    expect(apex).toMatch(/^\tfile_server$/m);
  });

  it('C10 the bare domain sends a strict policy: only its own inline styles and images load, no framing, no Server header', () => {
    expect(apex).toMatch(/^\t\tPermissions-Policy "camera=\(\), microphone=\(\), geolocation=\(\), payment=\(\), usb=\(\)"$/m);
    const csp = apex.match(/^\t\tContent-Security-Policy "([^"]*)"$/m)?.[1];
    const [script] = inlineScripts(read('infrastructure', 'aws', 'site', 'app', 'index.html'));
    expect(csp?.split('; ')).toEqual([
      "default-src 'none'",
      `script-src ${hashSource(script)}`,
      "style-src 'unsafe-inline'",
      "img-src 'self' data:",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ]);
    expect(apex).toMatch(/^\t\t-Server$/m);
    // check-caddy-site.sh asks the running Caddy for the same policy on / and /app/.
    expect(read('infrastructure', 'aws', 'check-caddy-site.sh')).toMatch(/page_headers \/app\/ "\$csp" "\$perms" "\$server"/);
  });

  it('C10 compose mounts the site folder read-only into Caddy; the server makes the folder for the APKs', () => {
    expect(read('infrastructure', 'aws', 'docker-compose.aws.yml')).toMatch(/^\s+- \/srv\/smartfleet\/site\/apex:\/srv\/site\/apex:ro$/m);
    expect(read('infrastructure', 'aws', 'bootstrap.sh')).toMatch(/mkdir -p .*"\$BASE\/site\/apex\/app"/);
  });

  it('C10 old phones are sent to the download page', () => {
    for (const file of ['.env.prod.example', '.env.staging.example']) {
      expect({ file, line: read('infrastructure', 'aws', file).match(/^APP_UPDATE_URL=.*$/m)?.[0] }).toEqual({
        file,
        line: 'APP_UPDATE_URL=https://smartfleetpk.com/app/',
      });
    }
  });

  it('C10 the pages: the company page links to /app/ with the contact email; the download page lists both APKs and the install steps', () => {
    const home = read('infrastructure', 'aws', 'site', 'index.html');
    const app = read('infrastructure', 'aws', 'site', 'app', 'index.html');
    expect(home).toContain('href="/app/"');
    expect(home).toContain('mailto:hello@smartfleetpk.com');
    expect(home).toMatch(/LPG cylinder/);
    expect(app).toContain('href="/app/shop.apk"');
    expect(app).toContain('href="/app/driver.apk"');
    expect(app).toMatch(/Android 8 or newer/);
    expect(app).toMatch(/Allow from this source/);
    // It names the version app.config.ts builds, and what to do if Chrome warns about the file.
    const built = /\bversion:\s*'(\d+\.\d+\.\d+)'/.exec(read('apps', 'mobile', 'app.config.ts'))?.[1];
    expect(built).toMatch(/^\d+\.\d+\.\d+$/);
    expect(app).toContain(`For Android phones (Android 8 or newer). Version ${built}.`);
    expect(app).toContain('If Chrome says the file might be harmful, download it anyway.');
    for (const [name, html, scripts] of [
      ['index.html', home, 0],
      ['app/index.html', app, 1],
    ] as const) {
      // Self-contained: nothing loaded from elsewhere (no src, no outside link); only one-line inline scripts.
      expect({ name, tags: html.match(/<script/gi)?.length ?? 0, inline: inlineScripts(html).length, src: /\ssrc=/i.test(html) }).toEqual({
        name,
        tags: scripts,
        inline: scripts,
        src: false,
      });
      const links = [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
      for (const link of links) {
        expect({ name, link, ok: link.startsWith('/') || link.startsWith('mailto:') || link === 'data:,' }).toEqual({ name, link, ok: true });
      }
      expect(html).toMatch(/<meta name="viewport" content="width=device-width, initial-scale=1">/);
      // No personal phone numbers on a public page.
      expect({ name, phone: /\b03\d{2}[\s-]?\d{7}\b|\+92\d{10}\b/.test(html) }).toEqual({ name, phone: false });
    }
  });

  it('C10 the download page: Step 1 deletes the old "LPG Management" app if the phone has it (the new app does not replace it); updates install over the new app', () => {
    const app = read('infrastructure', 'aws', 'site', 'app', 'index.html');
    const step1 = app.slice(app.indexOf('<div class="first"'), app.indexOf('</div>', app.indexOf('<div class="first"')));
    // The 1.0.0 apps have new Android ids (com.smartfleetpk.shop / .driver): they install next to the pilot
    // apps instead of over them, so a phone that has the old one deletes it by its name. Every new shop and
    // driver installs from this page too, and has nothing to delete: the heading says "if".
    expect(step1).toContain('<strong>Step 1: if your phone has the old "LPG Management" app, delete it</strong>');
    expect(step1).toMatch(/The new app is a different app\. It does not replace "LPG Management" \(or "LPG Management Driver"\)/);
    expect(step1).toMatch(/install\s+"Smart Fleet Shop" or "Smart Fleet Driver"/);
    expect(step1).toMatch(/Already have Smart Fleet Shop or Smart Fleet Driver\? Don't delete it: a new version installs over it\./);
    const howTo = app.slice(app.indexOf('<h2>How to delete the old app</h2>'), app.indexOf('</ol>', app.indexOf('<h2>How to delete the old app</h2>')));
    expect(howTo).toContain('<li>Tap <strong>LPG Management</strong> (drivers: <strong>LPG Management Driver</strong>).</li>');
    expect(howTo).not.toMatch(/Only when Android said/);
    // The buttons carry the names the phone shows, the ones app.config.ts gives the two apps.
    expect(app).toMatch(/<a class="app" id="shop-app" href="\/app\/shop\.apk" download>Smart Fleet Shop<span>/);
    expect(app).toMatch(/<a class="app" id="driver-app" href="\/app\/driver\.apk" download>Smart Fleet Driver<span>/);
    const appConfig = read('apps', 'mobile', 'app.config.ts');
    expect(appConfig).toContain("{ name: 'Smart Fleet Shop', package: 'com.smartfleetpk.shop' }");
    expect(appConfig).toContain("{ name: 'Smart Fleet Driver', package: 'com.smartfleetpk.driver' }");
  });

  it('C10 the download page has no "Your data" section and no mailto link (owner, 2026-12-11: no privacy note)', () => {
    const app = read('infrastructure', 'aws', 'site', 'app', 'index.html');
    // The draft privacy notice and its contact are gone; the page has no other draft.
    for (const gone of [/Your data/i, /DRAFT/i, /hello@/i, /mailto:/i]) {
      expect({ gone: String(gone), found: gone.test(app) }).toEqual({ gone: String(gone), found: false });
    }
    // Step 3 is followed straight by "How to delete the old app".
    const step3 = app.indexOf('<h2>Step 3: install it</h2>');
    const howTo = app.indexOf('<h2>How to delete the old app</h2>');
    expect(step3).toBeGreaterThan(-1);
    expect(howTo).toBeGreaterThan(step3);
    expect(app.slice(step3 + 1, howTo)).not.toContain('<h2');
    // The company page keeps its contact (the test of both pages above checks its mailto).
  });

  it("C10 the update screen's ?app= puts that app's button first; the page works the same without it", () => {
    const app = read('infrastructure', 'aws', 'site', 'app', 'index.html');
    const [script] = inlineScripts(app);
    // The page as the browser holds it: the two buttons in the .apps box, shop first.
    const run = (search: string): string[] => {
      const box = {
        children: [] as Array<{ id: string; parentNode: unknown }>,
        get firstElementChild() {
          return this.children[0] ?? null;
        },
        insertBefore(node: { id: string }, before: { id: string } | null) {
          this.children = this.children.filter((child) => child !== node);
          const at = before ? this.children.indexOf(before as never) : this.children.length;
          this.children.splice(at, 0, node as never);
        },
      };
      for (const id of ['shop-app', 'driver-app']) box.children.push({ id, parentNode: box });
      const document = { getElementById: (id: string) => box.children.find((child) => child.id === id) ?? null };
      vm.runInNewContext(script, { document, location: { search }, URLSearchParams });
      return box.children.map((child) => child.id);
    };
    expect(app).toMatch(/<a class="app" id="shop-app" href="\/app\/shop\.apk" download>/);
    expect(app).toMatch(/<a class="app" id="driver-app" href="\/app\/driver\.apk" download>/);
    expect(run('?app=driver')).toEqual(['driver-app', 'shop-app']);
    expect(run('?app=shop')).toEqual(['shop-app', 'driver-app']);
    for (const search of ['', '?app=', '?app=office', '?x=1']) expect({ search, order: run(search) }).toEqual({ search, order: ['shop-app', 'driver-app'] });
    // The phone apps link it that way (appInfo.ts appDownloadUrl).
    const appInfo = read('apps', 'mobile', 'src', 'api', 'appInfo.ts');
    expect(appInfo).toMatch(/const app = variant === 'driver' \? 'driver' : 'shop';/);
    expect(appInfo).toContain("'?'}app=${app}");
    // The script runs only by its hash, which check-caddy-site.sh also checks against the running Caddy's policy.
    expect(apex).toContain(`script-src ${hashSource(script)}`);
  });

  it('C10 deploy.sh publishes the pages on live deploys only, and never deletes or overwrites an APK', () => {
    const deploy = read('infrastructure', 'aws', 'deploy.sh');
    const fn = deploy.slice(deploy.indexOf('publish_apex() {'), deploy.indexOf('\n}\n', deploy.indexOf('publish_apex() {')));
    expect(fn).toMatch(/git -C "\$REPO_DIR" archive "\$FULL_SHA" infrastructure\/aws\/site/);
    expect(fn).toMatch(/find \. -type f ! -name '\*\.apk' -print0/);
    expect(fn).not.toMatch(/rm -rf "\$dest|rm -rf "\$\{?BASE\}?\/site\/apex|--delete/);
    const calls = deploy.split('\n').filter((line) => /publish_apex \|\|/.test(line));
    expect(calls).toHaveLength(2);
    for (const line of calls) expect(line).toMatch(/^\s+if \[ "\$ENV" = prod \]; then publish_apex \|\| echo /);
  });
});
