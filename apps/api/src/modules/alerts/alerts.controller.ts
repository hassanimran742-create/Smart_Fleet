import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { CASE_KINDS, CASE_LIST_TYPES, type CaseKind, type CaseListType } from '@smartfleet/shared-types';
import {
  alertsQuerySchema,
  casesQuerySchema,
  myCasesQuerySchema,
  parseRequest,
  resolveCaseSchema,
  type ResolveCaseInput,
} from '@smartfleet/shared-validation';
import type { z } from 'zod';
import type { UserActor } from '../../common/auth/actor';
import { ownDistributorId } from '../../common/auth/own-driver-id';
import { CurrentActor } from '../../common/decorators/current-user.decorator';
import { ExactRoles } from '../../common/decorators/roles.decorator';
import { AppError } from '../../common/errors/app-error';
import { toFieldErrors, ZodBody } from '../../common/pipes/zod-body.pipe';
import { AlertRulesService } from './alert-rules.service';
import { AlertsService } from './alerts.service';
import { CasesService } from './cases.service';

/** A query parsed with a shared schema, refused like `ZodQuery` refuses it. */
function parsedQuery<S extends z.ZodTypeAny>(schema: S, raw: unknown): z.output<S> {
  const result = parseRequest(schema, raw);
  if (result.success) return result.data;
  throw new AppError(result.errorCode, { fields: toFieldErrors(result.fields) });
}

/** b1208 (U-20): a `type` that asks for cases: CASES or one case kind. */
function isCaseListType(value: unknown): value is CaseListType {
  return typeof value === 'string' && (CASE_LIST_TYPES as readonly string[]).includes(value);
}

/** The case kinds a list type names: CASES is every kind, a kind is itself. */
function kindsOf(type: CaseListType): CaseKind[] {
  return type === 'CASES' ? [...CASE_KINDS] : [type];
}

/**
 * The office alerts (API_CONTRACT §7.2: office exact) and, from Inc 2, the customer-problem cases
 * (§9.6). The legacy list, count, acknowledge and resolve never show or touch a case; a case is listed
 * with `?type=CUSTOMER_PROBLEM` and closes only through `POST /alerts/:id/resolve` with a note.
 * b1208 (U-20): cases have kinds (`CASE_KINDS`); `?type=CASES` lists every kind, `?type=<kind>` one.
 */
@Controller('alerts')
@ExactRoles(UserRole.SUPER_ADMIN)
export class AlertsController {
  constructor(
    private readonly alerts: AlertsService,
    private readonly rules: AlertRulesService,
    private readonly cases: CasesService,
  ) {}

  /**
   * `?type=CASES|<case kind>&status=OPEN|RESOLVED&cursor&limit`: the cases as `{ items, nextCursor }` (b1208:
   * CASES is every kind, a kind only that kind). Any other type, or none, is the legacy array (every case kind
   * left out), after re-evaluating the rules so the office always sees the current state (deduplicated).
   */
  @Get()
  async list(@Query() raw: Record<string, unknown>, @CurrentActor() actor: UserActor) {
    if (isCaseListType(raw?.type)) {
      const query = parsedQuery(casesQuerySchema, raw);
      return this.cases.list({ kinds: kindsOf(query.type), status: query.status, cursor: query.cursor, limit: query.limit }, actor);
    }
    const query = parsedQuery(alertsQuerySchema, raw);
    await this.rules.evaluateAll();
    return this.alerts.list(query);
  }

  @Get('unread-count')
  async unread() {
    return { count: await this.alerts.unreadCount() };
  }

  /**
   * `GET /alerts/mine[?type=CASES|<case kind>]` (the shop, exact): its own OPEN cases, oldest first, with no
   * actions. b1208 (U-20): without `type` only CUSTOMER_PROBLEM, so 0.1.1 shop builds see what they always saw;
   * an unknown `type` is 400 VALIDATION_FAILED.
   */
  @Get('mine')
  @ExactRoles(UserRole.DISTRIBUTOR)
  async mine(@Query() raw: Record<string, unknown>, @CurrentActor() actor: UserActor) {
    const query = parsedQuery(myCasesQuerySchema, raw);
    const kinds = kindsOf(query.type ?? 'CUSTOMER_PROBLEM');
    return this.cases.mine(ownDistributorId(actor), { kinds, cursor: query.cursor, limit: query.limit }, actor);
  }

  /** `POST /alerts/:id/resolve` (office) `{ note }`: closes a case of any kind once, audited; no money. */
  @Post(':id/resolve')
  @HttpCode(200)
  resolveCase(@Param('id') id: string, @Body(new ZodBody(resolveCaseSchema)) body: ResolveCaseInput, @CurrentActor() actor: UserActor) {
    return this.cases.resolve(id, body.note, actor);
  }

  @Patch(':id/acknowledge')
  ack(@Param('id') id: string) {
    return this.alerts.acknowledge(id);
  }

  @Patch(':id/resolve')
  resolve(@Param('id') id: string) {
    return this.alerts.resolve(id);
  }
}
