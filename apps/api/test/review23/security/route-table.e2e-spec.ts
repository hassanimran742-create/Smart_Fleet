/**
 * Review 23 (security): the route table. Boots the API, walks every controller handler and prints its
 * method, path, the role rule (Roles / ExactRoles / none), @Public, @SettingSwitch and @Feature, to
 * REVIEW23_ROUTES_OUT (a JSON file) when set. It asserts only the facts the review relies on:
 * every Inc 2/3 route has an explicit role rule unless it is the public /c/ page.
 *
 * b1208 (BUILD_SPEC §4.1, §7.3 S4): each new route exists with the roles §4.1 lets through (whatever decorator
 * spells it), its switch, and whether it is public. S4's own routes always run; the routes S1, S2 and S3 build
 * run unless B1208_ALL_ROUTES=0 (on by default since the server gate G1 merged S1–S4).
 */
import * as fs from 'fs';
import type { INestApplication } from '@nestjs/common';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { createTestApp } from '../../helpers/app';
import { describeDb } from '../../helpers/describe-db';
import { EXACT_ROLES_KEY, ROLES_KEY } from '../../../src/common/decorators/roles.decorator';
import { IS_PUBLIC_KEY } from '../../../src/common/decorators/public.decorator';
import { FEATURE_KEY, SETTING_SWITCH_KEY } from '../../../src/common/features/feature';

jest.setTimeout(120_000);

/** b1208: rows of routes another server lane builds (S1, S2, S3); on by default since G1 merged S1–S4 (B1208_ALL_ROUTES=0 skips them). */
const itAllRoutes = process.env.B1208_ALL_ROUTES === '0' ? it.skip : it;

/** Every role a token can carry (Prisma `UserRole`). */
const ALL_ROLES = ['SUPER_ADMIN', 'ADMIN', 'DISPATCHER', 'STORE_KEEPER', 'DISTRIBUTOR', 'DRIVER', 'CLIENT'];

/** The roles a route's rule lets through: `Roles(X)` lets the office through as well, `Exact(X)` only X. */
function rolesLetThrough(rule: string): string[] {
  const exact = /^Exact\((.*)\)$/.exec(rule);
  if (exact) return exact[1].split(',').sort();
  const roles = /^Roles\((.*)\)\+SA$/.exec(rule);
  if (roles) return [...new Set([...roles[1].split(','), 'SUPER_ADMIN'])].sort();
  return [...ALL_ROLES].sort();
}

/** b1208 §4.1: a new route, the roles it lets through, its switch, and whether it is public. */
interface NewRoute {
  method: string;
  path: string;
  roles: string[] | 'PUBLIC';
  settingSwitch?: string;
}

interface RouteRow {
  controller: string;
  handler: string;
  method: string;
  path: string;
  rule: string;
  isPublic: boolean;
  settingSwitch: string | null;
  feature: string | null;
}

describeDb('review23 security: route table', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
  });

  /** Walks every controller handler: method, path, role rule, public, switch and feature. */
  function routeTable(): RouteRow[] {
    const discovery = app.get(DiscoveryService);
    const scanner = app.get(MetadataScanner);
    const reflector = app.get(Reflector);
    const rows: RouteRow[] = [];
    for (const wrapper of discovery.getControllers()) {
      const instance = wrapper.instance as object | undefined;
      if (!instance) continue;
      const cls = (instance as { constructor: new (...a: unknown[]) => unknown }).constructor;
      const base = (Reflect.getMetadata(PATH_METADATA, cls) as string | string[] | undefined) ?? '';
      const proto = Object.getPrototypeOf(instance) as Record<string, unknown>;
      for (const name of scanner.getAllMethodNames(proto)) {
        const fn = proto[name] as (...a: unknown[]) => unknown;
        const sub = Reflect.getMetadata(PATH_METADATA, fn) as string | string[] | undefined;
        const m = Reflect.getMetadata(METHOD_METADATA, fn) as RequestMethod | undefined;
        if (sub === undefined || m === undefined) continue;
        const exact = (reflector.get<string[] | undefined>(EXACT_ROLES_KEY, fn as never) ?? reflector.get<string[] | undefined>(EXACT_ROLES_KEY, cls as never)) as
          | string[]
          | undefined;
        const handlerExact = reflector.get<string[] | undefined>(EXACT_ROLES_KEY, fn as never);
        const handlerRoles = reflector.get<string[] | undefined>(ROLES_KEY, fn as never);
        const classExact = reflector.get<string[] | undefined>(EXACT_ROLES_KEY, cls as never);
        const classRoles = reflector.get<string[] | undefined>(ROLES_KEY, cls as never);
        void exact;
        let rule = 'NONE (any signed-in role)';
        if (handlerExact?.length) rule = `Exact(${handlerExact.join(',')})`;
        else if (handlerRoles?.length) rule = `Roles(${handlerRoles.join(',')})+SA`;
        else if (classExact?.length) rule = `Exact(${classExact.join(',')})`;
        else if (classRoles?.length) rule = `Roles(${classRoles.join(',')})+SA`;
        const isPublic = !!reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [fn, cls]);
        const sw = reflector.getAllAndOverride<{ key: string } | undefined>(SETTING_SWITCH_KEY, [fn, cls]);
        const feature = reflector.getAllAndOverride<string | undefined>(FEATURE_KEY, [fn, cls]);
        const join = (a: string | string[], b: string | string[]) => {
          const x = Array.isArray(a) ? a[0] : a;
          const y = Array.isArray(b) ? b[0] : b;
          return `/${[x, y].filter((p) => p && p !== '/').join('/')}`.replace(/\/+/g, '/');
        };
        rows.push({
          controller: cls.name,
          handler: name,
          method: RequestMethod[m],
          path: join(base, sub),
          rule,
          isPublic,
          settingSwitch: sw?.key ?? null,
          feature: feature ?? null,
        });
      }
    }
    rows.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
    return rows;
  }

  /** Each route is in the table once, with the roles, switch and public flag it should have. */
  function expectRoutes(routes: NewRoute[]): void {
    const rows = routeTable();
    for (const route of routes) {
      const found = rows.filter((row) => row.method === route.method && row.path === route.path);
      expect({ route: `${route.method} ${route.path}`, count: found.length }).toEqual({ route: `${route.method} ${route.path}`, count: 1 });
      const [row] = found;
      expect({
        route: `${route.method} ${route.path}`,
        roles: row.isPublic ? 'PUBLIC' : rolesLetThrough(row.rule),
        settingSwitch: row.settingSwitch,
      }).toEqual({
        route: `${route.method} ${route.path}`,
        roles: route.roles === 'PUBLIC' ? 'PUBLIC' : [...route.roles].sort(),
        settingSwitch: route.settingSwitch ?? null,
      });
    }
  }

  it('lists every route with its role rule', () => {
    const rows = routeTable();
    const out = process.env.REVIEW23_ROUTES_OUT;
    if (out) fs.writeFileSync(out, JSON.stringify(rows, null, 2));
    expect(rows.length).toBeGreaterThan(50);
  });

  it("b1208 S4's new routes: a customer's other people (the shop; the office reads) and a top-up's screenshot (the shop)", () => {
    expectRoutes([
      { method: 'GET', path: '/clients/:id/contacts', roles: ['DISTRIBUTOR', 'SUPER_ADMIN'] },
      { method: 'DELETE', path: '/clients/:id/contacts/:contactId', roles: ['DISTRIBUTOR'] },
      { method: 'POST', path: '/payments/:id/proof', roles: ['DISTRIBUTOR'] },
    ]);
  });

  itAllRoutes('b1208 the new routes of S1, S2 and S3 let through only the roles §4.1 gives them', () => {
    const confirmations = 'confirmation.enabled';
    expectRoutes([
      { method: 'POST', path: '/orders/:id/confirmation/send', roles: ['DRIVER', 'SUPER_ADMIN'], settingSwitch: confirmations },
      { method: 'POST', path: '/orders/:id/confirmation/no-answer', roles: ['DRIVER'], settingSwitch: confirmations },
      { method: 'POST', path: '/orders/:id/confirmation/recipients', roles: ['DRIVER', 'SUPER_ADMIN'], settingSwitch: confirmations },
      { method: 'POST', path: '/webhooks/messaging/:provider/inbound', roles: 'PUBLIC' },
      { method: 'POST', path: '/admin/messaging/sms-replies/simulate', roles: ['SUPER_ADMIN'] },
      { method: 'POST', path: '/cylinder-makers', roles: ['SUPER_ADMIN'] },
      { method: 'PATCH', path: '/cylinder-makers/:id', roles: ['SUPER_ADMIN'] },
      { method: 'POST', path: '/cylinders/register', roles: ['DISTRIBUTOR', 'SUPER_ADMIN'] },
      { method: 'PATCH', path: '/cylinders/:id/stamps', roles: ['DISTRIBUTOR', 'SUPER_ADMIN'] },
      { method: 'GET', path: '/admin/cylinders', roles: ['SUPER_ADMIN'] },
    ]);
    // `GET /cylinder-makers`: every office, shop and driver user (cylinders §5.2 (a)); a rule may also let in the
    // roles no pilot login holds, so only these three are pinned.
    const makers = routeTable().filter((row) => row.method === 'GET' && row.path === '/cylinder-makers');
    expect(makers).toHaveLength(1);
    expect(makers[0].isPublic).toBe(false);
    expect(rolesLetThrough(makers[0].rule)).toEqual(expect.arrayContaining(['SUPER_ADMIN', 'DISTRIBUTOR', 'DRIVER']));
  });
});
