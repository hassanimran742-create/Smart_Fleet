/**
 * b1208 (change 8): what the cylinder-identity suites share (cylinders.md §5, §12.2): the calls to the new routes
 * (makers, register, stamps, the office list) and to the history with `?makerId`, typed on the shared schemas, and a
 * world of the standard data with makers ALP and BET (always there) and, on request, the stamped cylinders ALP 240225,
 * BET 240225 and ALP 240226 in Ahmed Gas Store, each with its REGISTERED event.
 *
 * Every call returns supertest's request: chain `.expect(…)` and read the body as the shared DTOs.
 */
import { randomUUID } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import { CustodyType, CylinderState, type PrismaClient } from '@prisma/client';
import { ERROR_MESSAGE_EN, type ErrorCode } from '@smartfleet/shared-types';
import { renderMessage } from '@smartfleet/shared-utils';
import { SettingsService } from '../../../src/modules/settings/settings.service';
import { authHeader, type TestActor } from '../../helpers/auth';
import { getTestPrisma, resetDb, walletMismatches } from '../../helpers/db';
import { createStampedCylinder, type TestMaker } from '../../helpers/factories';
import { http, type TestRequest } from '../../helpers/http';
import { registerCylinders, type TestCylinder } from '../../helpers/runs';
import type { Caller } from '../../helpers/scan-calls';
import { createStandardData, type StandardData } from '../../helpers/standard-data';

export const API = '/api/v1';

function actorOf(caller: Caller): TestActor {
  return 'actor' in caller ? caller.actor : caller;
}

/** The catalogue's English for a code, filled from its details: what the API's `message` must be. */
export function messageOf(code: ErrorCode, details?: Record<string, unknown>): string {
  return renderMessage(ERROR_MESSAGE_EN[code], details);
}

/** One cylinder of a `POST /cylinders/register` batch. */
export interface RegisterItem {
  serial: string;
  tareKg: number;
  testDate?: string;
  entryMethod?: 'QR' | 'TYPED';
}

/** A `POST /cylinders/register` body. */
export interface RegisterBody {
  distributorId?: string;
  makerId: string;
  cylinderTypeId: string;
  testDate: string;
  state?: 'FULL' | 'EMPTY';
  cylinders: RegisterItem[];
}

export function cylinderCalls(app: INestApplication) {
  const api = http(app);
  const as = (req: TestRequest, caller: Caller) => req.set(authHeader(actorOf(caller)));
  return {
    /** `GET /cylinder-makers[?includeArchived=true]`. */
    makers(caller: Caller, query: Record<string, unknown> = {}): TestRequest {
      return as(api.get(`${API}/cylinder-makers`).query(query), caller);
    },
    /** `POST /cylinder-makers` (office). */
    createMaker(caller: Caller, body: Record<string, unknown>): TestRequest {
      return as(api.post(`${API}/cylinder-makers`), caller).send(body);
    },
    /** `PATCH /cylinder-makers/:id` (office). */
    updateMaker(caller: Caller, id: string, body: Record<string, unknown>): TestRequest {
      return as(api.patch(`${API}/cylinder-makers/${id}`), caller).send(body);
    },
    /** `POST /cylinders/register` (the shop, or the office with `distributorId`). */
    register(caller: Caller, body: RegisterBody | Record<string, unknown>): TestRequest {
      return as(api.post(`${API}/cylinders/register`), caller).send(body);
    },
    /** `PATCH /cylinders/:id/stamps`. */
    stamps(caller: Caller, id: string, body: Record<string, unknown>): TestRequest {
      return as(api.patch(`${API}/cylinders/${id}/stamps`), caller).send(body);
    },
    /** `GET /admin/cylinders` (office). */
    adminList(caller: Caller, query: Record<string, unknown>): TestRequest {
      return as(api.get(`${API}/admin/cylinders`).query(query), caller);
    },
    /** `GET /cylinders/:code/history[?makerId=]`. */
    history(caller: Caller, code: string, makerId?: string): TestRequest {
      const req = api.get(`${API}/cylinders/${encodeURIComponent(code)}/history`);
      return as(makerId ? req.query({ makerId }) : req, caller);
    },
    /** Any route, as a caller. */
    get(caller: Caller, url: string): TestRequest {
      return as(api.get(`${API}${url}`), caller);
    },
    post(caller: Caller, url: string, body?: unknown): TestRequest {
      const req = as(api.post(`${API}${url}`), caller);
      return body === undefined ? req : req.send(body);
    },
    patch(caller: Caller, url: string, body?: unknown): TestRequest {
      const req = as(api.patch(`${API}${url}`), caller);
      return body === undefined ? req : req.send(body);
    },
  };
}

export type CylinderCalls = ReturnType<typeof cylinderCalls>;

export interface CylinderWorld {
  app: INestApplication;
  db: PrismaClient;
  std: StandardData;
  calls: CylinderCalls;
  makers: { ALP: TestMaker; BET: TestMaker };
  /** AG-C0001…AG-C0005 (11.8 kg, FULL, Ahmed Gas Store), the old labels, when asked for. */
  old: TestCylinder[];
  /** The stamped cylinders by label, when asked for (each with its REGISTERED event, source REGISTRATION). */
  stamped: { ALP240225: string; BET240225: string; ALP240226: string };
  /** A register body for Ahmed Gas's batch of 11.8 kg, T.D 2025-12, Full (the shop's: no `distributorId`). */
  batch(makerId: string, cylinders: RegisterItem[], over?: Partial<RegisterBody>): RegisterBody;
  ledgerCount(): Promise<number>;
  walletClean(): Promise<void>;
}

/**
 * A clean database with the standard data (makers ALP and BET), optionally five old labels AG-C0001…AG-C0005 and
 * the three stamped cylinders of the standard data (registered: one REGISTERED event each, actor SA1).
 */
export async function cylinderWorld(app: INestApplication, opts: { old?: boolean; stamped?: boolean } = {}): Promise<CylinderWorld> {
  await resetDb();
  app.get(SettingsService).invalidate();
  const db = getTestPrisma();
  const std = await createStandardData();
  const old = opts.old ? await registerCylinders({ distributor: std.DA, cylinderTypeId: std.sizes.kg11_8, count: 5, actor: std.SA1 }, db) : [];
  const stampedOne = async (makerId: string, serial: string, tareKg: number) =>
    (
      await createStampedCylinder(db, {
        distributorId: std.DA.id,
        makerId,
        serial,
        cylinderTypeId: std.sizes.kg11_8,
        testDate: '2025-12',
        tareKg,
        state: CylinderState.FULL,
        holder: { type: CustodyType.STORE, id: std.DA.homeStoreId },
        registered: { actorUserId: std.SA1.id },
      })
    ).id;
  const stamped = opts.stamped
    ? {
        ALP240225: await stampedOne(std.makers.ALP.id, '240225', 13.5),
        BET240225: await stampedOne(std.makers.BET.id, '240225', 13.8),
        ALP240226: await stampedOne(std.makers.ALP.id, '240226', 13.6),
      }
    : { ALP240225: '', BET240225: '', ALP240226: '' };
  return {
    app,
    db,
    std,
    calls: cylinderCalls(app),
    makers: std.makers,
    old,
    stamped,
    batch: (makerId, cylinders, over = {}) => ({
      makerId,
      cylinderTypeId: std.sizes.kg11_8,
      testDate: '2025-12',
      state: 'FULL',
      cylinders,
      ...over,
    }),
    ledgerCount: () => db.ledgerEntry.count(),
    async walletClean() {
      expect(await walletMismatches()).toEqual([]);
    },
  };
}

/** A fresh scan id. */
export const scanId = (): string => randomUUID();

/** The fields of a 400 answer, as `path:code`. */
export function fieldCodes(body: { details?: { fields?: Array<{ path: string; code: string }> } }): string[] {
  return (body.details?.fields ?? []).map((field) => `${field.path}:${field.code}`);
}
