import { createInstance, type i18n as I18nInstance } from 'i18next';
import { defaultNS, NAMESPACES, resources } from './resources';

/**
 * The website's i18n for unit tests (b1208 U3). `index.ts` reads `import.meta`, which jest's CommonJS transform
 * can't run, so a test that loads a model using `i18n.t` stands this in for it:
 *
 * ```ts
 * jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());
 * ```
 *
 * It is a real i18next with the bundled English resources, set up as `index.ts` sets up the app's (no escaping,
 * plurals by `count`, `$t(…)` nesting), so a test reads the words the office reads. Never imported by the app.
 */
export function i18nForTests() {
  const instance: I18nInstance = createInstance();
  void instance.init({
    resources,
    lng: 'en',
    fallbackLng: 'en',
    ns: NAMESPACES,
    defaultNS,
    initImmediate: false,
    interpolation: { escapeValue: false },
    returnNull: false,
  });
  type LooseT = (key: string, options?: Record<string, unknown>) => string;
  const translateDynamic = (key: string, params?: Record<string, unknown>): string | null =>
    instance.exists(key) ? (instance.t as unknown as LooseT)(key, params) : null;
  return {
    __esModule: true,
    default: instance,
    resources,
    defaultNS,
    NAMESPACES,
    PSEUDO_LANGUAGE: 'en-XA',
    pseudoLocalize: (value: string) => value,
    currentLanguage: () => 'en',
    translateDynamic,
  };
}
