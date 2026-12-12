/**
 * The public site on the bare domain (launch C10; static: the server can't run here). The live checks
 * are in infrastructure/aws/check-caddy-site.sh, which serves the site in a local Caddy.
 * - "/" is the company page, "/app/" the Android download page; "/app" redirects there. Both are no-cache.
 * - Any path ending in .apk gets the APK content type through a NAMED matcher (`header *.apk` would set
 *   a header called "*.apk", and `/*.apk` never matches /app/shop.apk).
 * - Both pages get a strict Content-Security-Policy, a Permissions-Policy and no Server header. The download
 *   page's one script (the app's update screen links ?app=shop or ?app=driver: that button goes first) runs
 *   by its sha256 alone.
 * - The company page's contact is the office help number (owner, 2026-12-12; the old email had no mailbox):
 *   placeholders that deploy.sh fills in from the live API when it publishes the page; never a number or an
 *   email in the repo, which is public.
 * - deploy.sh copies the pages on live deploys only and never deletes or overwrites an APK.
 * - Old phones are sent to https://smartfleetpk.com/app/ (APP_UPDATE_URL).
 * - Every site, Caddy's own errors included, carries its security headers and never a Server header; the
 *   office website keeps a file under /assets a year only when it is there (an outside check, 2026-12-12).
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
  // The bare domain's headers: a snippet, which the site imports twice (its answers and Caddy's errors).
  const publicHeaders = siteBlock(caddyfile, '(public_site_headers)');

  it('C10 Caddy serves /srv/site/apex: / as is, /app redirected to /app/, the APK type by a named matcher', () => {
    expect(apex).toMatch(/^\troot \* \/srv\/site\/apex$/m);
    expect(apex).toMatch(/^\tredir \/app \/app\/ 308$/m);
    // "/" is the company page: never redirected. no-cache, like /app/: a new help number shows at once.
    expect(apex).not.toMatch(/^\tredir \/ /m);
    expect(apex).toMatch(/^\t@companyPage path \/ \/index\.html$/m);
    expect(apex).toMatch(/^\theader @companyPage Cache-Control "no-cache"$/m);
    expect(apex).toMatch(/^\theader \/app\/\* Cache-Control "no-cache"$/m);
    expect(apex).toMatch(/^\t@apk path \*\.apk$/m);
    expect(apex).toMatch(/^\theader @apk Content-Type application\/vnd\.android\.package-archive$/m);
    expect(apex).not.toMatch(/header \/?\*\.apk/);
    expect(publicHeaders).toMatch(/^\t\tStrict-Transport-Security "max-age=31536000"$/m);
    expect(apex).toMatch(/^\tfile_server$/m);
  });

  it('C10 the bare domain sends a strict policy: only its own inline styles and images load, no framing, no Server header', () => {
    // Its answers and Caddy's own errors (a 404, a 405) get the same headers: the snippet is imported twice.
    expect(apex).toMatch(/\n\timport public_site_headers\n\tfile_server\n\thandle_errors \{\n\t\timport public_site_headers\n\t\}\n\}$/);
    expect(publicHeaders).toMatch(/^\t\tPermissions-Policy "camera=\(\), microphone=\(\), geolocation=\(\), payment=\(\), usb=\(\)"$/m);
    const csp = publicHeaders.match(/^\t\tContent-Security-Policy "([^"]*)"$/m)?.[1];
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
    expect(publicHeaders).toMatch(/^\t\t-Server$/m);
    // check-caddy-site.sh asks the running Caddy for the same policy on / and /app/, read from the snippet.
    const check = read('infrastructure', 'aws', 'check-caddy-site.sh');
    expect(check).toMatch(/page_headers \/app\/ "\$csp" "\$perms" "\$server"/);
    expect(check).toContain(`APEX_CSP=$(awk '$0 == "(public_site_headers) {" { inside = 1; next }`);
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

  it('C10 the pages: the company page links to /app/ and has the help number lines, no email; the download page lists both APKs and the install steps', () => {
    const home = read('infrastructure', 'aws', 'site', 'index.html');
    const app = read('infrastructure', 'aws', 'site', 'app', 'index.html');
    expect(home).toContain('href="/app/"');
    expect(home).toMatch(/LPG cylinder/);
    // The contact (owner, 2026-12-12): the office help number, never the old email (it had no mailbox). Three
    // ready lines; deploy.sh keeps the one that fits the live settings and fills in the numbers, or none.
    expect(home).not.toMatch(/hello@|mailto:/i);
    const help = home.split('\n').filter((line) => line.includes('data-help="'));
    expect(help).toEqual([
      '    <p data-help="call-or-whatsapp">For business enquiries, call or WhatsApp {{PHONE}}. <a href="tel:{{PHONE_PLUS92}}">Call</a> · <a href="https://wa.me/{{WHATSAPP_DIGITS}}">WhatsApp</a></p>',
      '    <p data-help="call-and-whatsapp">For business enquiries, call {{PHONE}} or WhatsApp {{WHATSAPP}}. <a href="tel:{{PHONE_PLUS92}}">Call</a> · <a href="https://wa.me/{{WHATSAPP_DIGITS}}">WhatsApp</a></p>',
      '    <p data-help="call">For business enquiries, call {{PHONE}}. <a href="tel:{{PHONE_PLUS92}}">Call</a></p>',
    ]);
    // Only those lines have placeholders (so a page without the phone line has none), and only the ones
    // deploy.sh fills in. The download line stays in every case.
    expect(home.split('\n').filter((line) => line.includes('{{') && !line.includes('data-help="'))).toEqual([]);
    const fill = read('infrastructure', 'aws', 'deploy.sh');
    for (const token of new Set(home.match(/\{\{[A-Z0-9_]+\}\}/g))) {
      expect({ token, filled: fill.includes(`line=\${line//'${token}'/`) }).toEqual({ token, filled: true });
    }
    expect(home).toContain('    <p>Already working with us? <a href="/app/">Download the shop or driver app</a>.</p>');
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
      // Self-contained: nothing loaded from elsewhere (no src); only one-line inline scripts. Links stay on the
      // site, but for the company page's Call (tel:) and WhatsApp (wa.me) links.
      expect({ name, tags: html.match(/<script/gi)?.length ?? 0, inline: inlineScripts(html).length, src: /\ssrc=/i.test(html) }).toEqual({
        name,
        tags: scripts,
        inline: scripts,
        src: false,
      });
      const outside = name === 'index.html' ? ['tel:{{PHONE_PLUS92}}', 'https://wa.me/{{WHATSAPP_DIGITS}}'] : [];
      const links = [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
      for (const link of links) {
        expect({ name, link, ok: link.startsWith('/') || link === 'data:,' || outside.includes(link) }).toEqual({ name, link, ok: true });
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
    // The company page has the contact: the office help number (the test of both pages above).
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
    expect(publicHeaders).toContain(`script-src ${hashSource(script)}`);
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

  it('C10 deploy.sh fills in the help number from the live API before it copies anything, and checks the page Caddy serves', () => {
    const deploy = read('infrastructure', 'aws', 'deploy.sh');
    const fn = deploy.slice(deploy.indexOf('publish_apex() {'), deploy.indexOf('\n}\n', deploy.indexOf('publish_apex() {')));
    // The live API's public settings, from inside its container (prod: smartfleet-api-prod on 3001).
    expect(fn).toContain('config=$(timeout 30 docker exec "$CONTAINER" wget -qO- "http://localhost:$PORT/api/v1/app/config" 2>/dev/null) || config=""');
    // The served page goes in too: when the settings can't be read, the number it shows stays.
    const fill = fn.indexOf('if ! fill_help_number "$work/infrastructure/aws/site/index.html" "$config" "$dest/index.html"; then\n    rm -rf "$work"\n    return 1\n  fi');
    const copy = fn.indexOf('install -D -m 0644');
    const served = fn.indexOf(`if grep -qF '{{' "$dest/index.html"; then`);
    expect(fill).toBeGreaterThan(-1);
    expect(fill).toBeLessThan(copy);
    expect(served).toBeGreaterThan(copy);
    // The copy keeps its atomic pattern: a .new file renamed over the old one.
    expect(fn).toContain('install -D -m 0644 "$work/infrastructure/aws/site/$rel" "$dest/$rel.new" || return 1\n    mv -f "$dest/$rel.new" "$dest/$rel" || return 1');
    // The number is accepted only as +92 and ten digits once its spaces are gone, as the JSON jq writes.
    expect(deploy).toContain(`local quoted='^"([^"]*)"$' number='^\\+92[0-9]{10}$' value`);
    expect(deploy).toContain("out=$(jq -c '.support.phone, .support.whatsApp' <<<\"$config\" 2>/dev/null) || out=\"\"");
    // Nothing from the API goes to sed or eval, and no number (or the settings' text) is printed.
    const fillFn = deploy.slice(deploy.indexOf('fill_help_number() {'), deploy.indexOf('\n}\n', deploy.indexOf('fill_help_number() {')));
    const code = fillFn.split('\n').filter((line) => !/^\s*#/.test(line));
    expect(code.filter((line) => /\bsed\b|\beval\b/.test(line))).toEqual([]);
    const echoes = code.filter((line) => /^\s*echo /.test(line));
    expect(echoes.length).toBeGreaterThan(4);
    for (const line of echoes) {
      expect({ line, value: /\$\{?(phone|whatsapp|shown_phone|shown_whatsapp|config|out|phone_json|whatsapp_json|line)\b/.test(line) }).toEqual({ line, value: false });
    }
  });
});

describe('outside check 2026-12-12: every site keeps its headers on errors, no Server header, assets cached only when there', () => {
  const caddyfile = read('infrastructure', 'aws', 'Caddyfile');
  const sites = ['api.smartfleetpk.com', 'staging.smartfleetpk.com', 'admin.smartfleetpk.com', 'admin-staging.smartfleetpk.com', 'smartfleetpk.com'];

  it('each HTTPS site imports its header snippet in the site and again in handle_errors; each snippet removes Server', () => {
    const office = siteBlock(caddyfile, '(office_website)');
    const imports: Array<[string, string, string]> = [
      ['api.smartfleetpk.com', siteBlock(caddyfile, 'api.smartfleetpk.com'), 'api_headers'],
      ['staging.smartfleetpk.com', siteBlock(caddyfile, 'staging.smartfleetpk.com'), 'api_headers'],
      ['(office_website)', office, 'office_headers'],
      ['smartfleetpk.com', siteBlock(caddyfile, 'smartfleetpk.com'), 'public_site_headers'],
    ];
    for (const [name, block, snippet] of imports) {
      expect({ name, inSite: block.includes(`\n\timport ${snippet}\n`) }).toEqual({ name, inSite: true });
      expect({ name, inErrors: new RegExp(`\\n\\thandle_errors \\{\\n\\t\\timport ${snippet}\\n`).test(block) }).toEqual({ name, inErrors: true });
      expect({ name, snippetRemovesServer: /^\t\t-Server$/m.test(siteBlock(caddyfile, `(${snippet})`)) }).toEqual({ name, snippetRemovesServer: true });
    }
    for (const host of ['admin.smartfleetpk.com', 'admin-staging.smartfleetpk.com']) expect(siteBlock(caddyfile, host)).toContain('\n\timport office_website\n');
    // The API hosts: the link page (/c/*) keeps its own headers; the matcher is the site's, defined once.
    const api = siteBlock(caddyfile, '(api_headers)');
    expect(api).toMatch(/^\theader @notLinkPage \{$/m);
    expect(api).not.toMatch(/^\t@notLinkPage /m);
    for (const host of ['api.smartfleetpk.com', 'staging.smartfleetpk.com']) {
      expect(siteBlock(caddyfile, host).match(/^\t@notLinkPage not path \/c \/c\/\*$/gm)).toHaveLength(1);
    }
    // No X-Powered-By (configure-app.ts turns it off; this strips it as well) and no Via on the API's answers.
    expect(api).toMatch(/^\theader \{\n\t\t-Server\n\t\t-X-Powered-By\n\t\t-Via\n\t\}$/m);
  });

  it('plain http:// on the five names redirects without a Server header; the catch-all :80 has none either', () => {
    const http = caddyfile.split('\n').find((line) => line.startsWith('http://')) ?? '';
    expect(http).toBe(`${sites.map((host) => `http://${host}`).join(', ')} {`);
    expect(siteBlock(caddyfile, http.slice(0, -2))).toMatch(/^\theader -Server\n\tredir https:\/\/\{host\}\{uri\} 308$/m);
    expect(siteBlock(caddyfile, ':80')).toMatch(/^\theader -Server$/m);
    // Every HTTPS site of the file is on that list.
    const https = [...caddyfile.matchAll(/^([a-z0-9.-]+\.[a-z]+) \{$/gm)].map((match) => match[1]);
    expect(https.sort()).toEqual([...sites].sort());
  });

  it('the office website keeps a file under /assets a year only when it is there; its errors are no-store', () => {
    const office = siteBlock(caddyfile, '(office_website)');
    expect(office).toContain('\thandle /assets/* {\n\t\t@asset file\n\t\theader @asset Cache-Control "public, max-age=31536000, immutable"\n\t\tfile_server\n\t}');
    expect(office.match(/immutable/g)).toHaveLength(1);
    expect(office).toMatch(/\n\thandle_errors \{\n\t\timport office_headers\n\t\theader Cache-Control "no-store"\n\t\}/);
  });

  it('check-caddy-site.sh asks a local Caddy for each of these', () => {
    const check = read('infrastructure', 'aws', 'check-caddy-site.sh');
    for (const asked of [
      'same_headers_as "smartfleetpk.com $request ($want)" "$error" "$APEX_PAGE"',
      'same_headers_as "admin. $missing (404)" "$error" "$OFFICE_PAGE"',
      'same_headers_as "staging. /api/v1/health (502)" "$error" "$api"',
      'for name in server x-powered-by via; do',
      'if [ "$cache" = no-cache ]; then pass "/ is no-cache"',
      'pass "/index.html is the company page too, no-cache"',
      'pass "admin. $missing (not a file there) is 404, no-store"',
      'pass "http://$host/x?y=1 is a 308 to https://$host/x?y=1, no Server header"',
      'pass "http://<IP>/health is 200, no Server header"',
    ]) {
      expect({ asked, found: check.includes(asked) }).toEqual({ asked, found: true });
    }
    // It never publishes a port: the container has no network at all.
    expect(check).toContain('docker create --name "$NAME" --network none');
    expect(check).not.toMatch(/docker (create|run)[^\n]*(\s-p\s|--publish)/);
  });
});
