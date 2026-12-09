import type { PublicAppConfig } from '@smartfleet/shared-types';
import { useAppConfig } from '../hooks/useAppConfig';

/**
 * Modules the owner can switch on and off (`features.*` settings, ADR-04). A module that is off hides
 * its navigation and its routes show "{{module}} is switched off" (UX_ADMIN §1.2, §2.8); the server
 * refuses its writes either way.
 */
export const MODULES = {
  transfers: { feature: 'transfers', labelKey: 'modules.transfers' },
  fuelRefills: { feature: 'fuelRefills', labelKey: 'modules.fuelRefills' },
  accessories: { feature: 'accessories', labelKey: 'modules.accessories' },
  support: { feature: 'support', labelKey: 'modules.support' },
  clientApp: { feature: 'clientApp', labelKey: 'modules.clientApp' },
  /** [Inc 2] The customer's confirmation link (`confirmation.enabled`): the shop card and the office's answer section. */
  confirmations: { feature: 'confirmations', labelKey: 'modules.confirmations' },
  /** [Inc 3] The day-end sheet (`dayEnd.enabled`): the Day-end menu item shows only while it is on. */
  dayEnd: { feature: 'dayEnd', labelKey: 'modules.dayEnd' },
  /** b1208: shops add new cylinders in the app (`cylinders.shopRegistration.enabled`); the office always can. */
  addCylinders: { feature: 'addCylinders', labelKey: 'modules.addCylinders' },
} as const satisfies Record<string, { feature: keyof PublicAppConfig['features']; labelKey: `modules.${string}` }>;

export type ModuleId = keyof typeof MODULES;

export interface ModuleState {
  enabled: boolean;
  /** True until `/app/config` first answers: don't flash "switched off" meanwhile. */
  loading: boolean;
}

/** Whether a module is on, from `GET /app/config`. Off when the config can't be read. */
export function useModule(id: ModuleId): ModuleState {
  const { config, isLoading } = useAppConfig();
  return { enabled: config.features[MODULES[id].feature] === true, loading: isLoading };
}
