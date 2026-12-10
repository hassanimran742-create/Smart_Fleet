/**
 * The public site on the bare domain (launch C10; static: the server can't run here). The live checks
 * are in infrastructure/aws/check-caddy-site.sh, which serves the site in a local Caddy.
 * - "/" is the company page, "/app/" the Android download page; "/app" redirects there.
 * - Any path ending in .apk gets the APK content type through a NAMED matcher (`header *.apk` would set
 *   a header called "*.apk", and `/*.apk` never matches /app/shop.apk).
 * - Both pages get a strict Content-Security-Policy, a Permissions-Policy and no Server header.
 * - deploy.sh copies the pages on live deploys only and never deletes or overwrites an APK.
 * - Old phones are sent to https://smartfleetpk.com/app/ (APP_UPDATE_URL).
 */
import * as fs from 'fs';
import * as path from 'path';

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(REPO, ...parts), 'utf8').replace(/\r\n/g, '\n');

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
    expect(csp?.split('; ')).toEqual([
      "default-src 'none'",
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
    expect(app).toMatch(/delete the old app first/i);
    expect(app).toMatch(/Allow from this source/);
    for (const [name, html] of [
      ['index.html', home],
      ['app/index.html', app],
    ]) {
      // Self-contained: no scripts and nothing loaded from elsewhere (no src, no outside link).
      expect({ name, script: /<script/i.test(html), src: /\ssrc=/i.test(html) }).toEqual({ name, script: false, src: false });
      const links = [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
      for (const link of links) {
        expect({ name, link, ok: link.startsWith('/') || link.startsWith('mailto:') || link === 'data:,' }).toEqual({ name, link, ok: true });
      }
      expect(html).toMatch(/<meta name="viewport" content="width=device-width, initial-scale=1">/);
      // No personal phone numbers on a public page.
      expect({ name, phone: /\b03\d{2}[\s-]?\d{7}\b|\+92\d{10}\b/.test(html) }).toEqual({ name, phone: false });
    }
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
