import { activity } from './en/activity';
import { auth } from './en/auth';
import { common } from './en/common';
import { cylinders } from './en/cylinders';
import { dayend } from './en/dayend';
import { distributors } from './en/distributors';
import { errors } from './en/errors';
import { expenses } from './en/expenses';
import { legacy } from './en/legacy';
import { nav } from './en/nav';
import { orders } from './en/orders';
import { prices } from './en/prices';
import { problems } from './en/problems';
import { refills } from './en/refills';
import { settings } from './en/settings';
import { status } from './en/status';
import { today } from './en/today';
import { topups } from './en/topups';
import { validation } from './en/validation';
import { wallets } from './en/wallets';

/**
 * The bundled English resources of the office website (UX_ADMIN §1.6), apart from `index.ts` so the unit
 * tests can load them: `index.ts` reads `import.meta`, which jest's CommonJS transform can't run
 * (b1208 U3, `testing.ts`). Register a new namespace here and nowhere else.
 */
export const defaultNS = 'common';

export const resources = {
  en: {
    common,
    nav,
    status,
    errors,
    validation,
    today,
    orders,
    distributors,
    auth,
    topups,
    wallets,
    prices,
    settings,
    activity,
    expenses,
    legacy,
    problems,
    cylinders,
    refills,
    dayend,
  },
} as const;

export type AppNamespace = keyof (typeof resources)['en'];
export const NAMESPACES = Object.keys(resources.en) as AppNamespace[];
