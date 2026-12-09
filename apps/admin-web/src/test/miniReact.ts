/**
 * A tiny hook runtime for the website's page tests (b1208 review; adapted from the review's probe helper). The test
 * environment is node, with no DOM: a test calls a page or dialog as a function, reads the element tree it returns,
 * presses its buttons (calls their props) and renders it again. The page's child components are jest stand-ins
 * (`stub`), so they never run: the tree holds their elements with their props.
 *
 * It runs only the hooks those pages use: useState, useRef, useMemo, useCallback, useEffect (effects run after each
 * pass; a state change in an effect renders again) and useSyncExternalStore (a store change renders again). Swap it
 * in with:
 *
 * ```ts
 * jest.mock('react', () => {
 *   const helper = jest.requireActual<typeof import('../../../test/miniReact')>('../../../test/miniReact');
 *   return helper.reactWithRuntime(jest.requireActual<Record<string, unknown>>('react'));
 * });
 * ```
 *
 * Never imported by the app.
 */

type Setter<T> = (next: T | ((prev: T) => T)) => void;

interface Slot {
  value?: unknown;
  deps?: readonly unknown[];
  current?: unknown;
  unsubscribe?: () => void;
}

function sameDeps(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return a.every((value, index) => Object.is(value, b[index]));
}

export class MiniRuntime {
  private slots: Slot[] = [];
  private index = 0;
  private dirty = false;
  private effects: Array<() => unknown> = [];

  /** A new component: forgets every hook (and leaves the stores it listened to), as an unmount does. */
  reset(): void {
    for (const slot of this.slots) slot?.unsubscribe?.();
    this.slots = [];
    this.index = 0;
    this.dirty = false;
    this.effects = [];
  }

  /** Renders until the state settles (at most 25 passes), and answers the last element tree. */
  render<P>(component: (props: P) => unknown, props: P): unknown {
    for (let pass = 0; pass < 25; pass += 1) {
      this.dirty = false;
      this.index = 0;
      this.effects = [];
      const out = component(props);
      for (const effect of this.effects) effect();
      if (!this.dirty) return out;
    }
    throw new Error('MiniRuntime: the component keeps changing its state');
  }

  useState<T>(init: T | (() => T)): [T, Setter<T>] {
    const i = this.index++;
    if (this.slots.length <= i) this.slots[i] = { value: typeof init === 'function' ? (init as () => T)() : init };
    const slot = this.slots[i] as Slot;
    const set: Setter<T> = (next) => {
      const value = typeof next === 'function' ? (next as (prev: T) => T)(slot.value as T) : next;
      if (!Object.is(value, slot.value)) {
        slot.value = value;
        this.dirty = true;
      }
    };
    return [slot.value as T, set];
  }

  useRef<T>(init: T): { current: T } {
    const i = this.index++;
    if (this.slots.length <= i) this.slots[i] = { current: init };
    return this.slots[i] as { current: T };
  }

  useMemo<T>(fn: () => T, deps?: readonly unknown[]): T {
    const i = this.index++;
    const prev = this.slots[i];
    if (prev && sameDeps(prev.deps, deps)) return prev.value as T;
    const value = fn();
    this.slots[i] = { value, deps };
    return value;
  }

  useCallback<T>(fn: T, deps?: readonly unknown[]): T {
    return this.useMemo(() => fn, deps);
  }

  useEffect(fn: () => unknown, deps?: readonly unknown[]): void {
    const i = this.index++;
    const prev = this.slots[i];
    if (prev && sameDeps(prev.deps, deps)) return;
    this.slots[i] = { deps };
    this.effects.push(fn);
  }

  useSyncExternalStore<T>(subscribe: (onChange: () => void) => () => void, getSnapshot: () => T): T {
    const i = this.index++;
    if (this.slots.length <= i) {
      this.slots[i] = {
        unsubscribe: subscribe(() => {
          this.dirty = true;
        }),
      };
    }
    return getSnapshot();
  }
}

export const runtime = new MiniRuntime();

/** The 'react' module with the runtime's hooks in place of React's (for `jest.mock('react', …)`). */
export function reactWithRuntime(actual: Record<string, unknown>): Record<string, unknown> {
  return {
    ...actual,
    __esModule: true,
    default: actual,
    useState: (init: unknown) => runtime.useState(init),
    useRef: (init: unknown) => runtime.useRef(init),
    useMemo: (fn: () => unknown, deps?: unknown[]) => runtime.useMemo(fn, deps),
    useCallback: (fn: unknown, deps?: unknown[]) => runtime.useCallback(fn, deps),
    useEffect: (fn: () => unknown, deps?: unknown[]) => runtime.useEffect(fn, deps),
    useSyncExternalStore: (subscribe: (onChange: () => void) => () => void, getSnapshot: () => unknown) =>
      runtime.useSyncExternalStore(subscribe, getSnapshot),
  };
}

// ---------- the element tree ----------

/** A React element as the tree holds it. */
export interface El {
  type: unknown;
  key: string | null;
  props: Record<string, unknown> & { children?: unknown };
}

function isElement(node: unknown): node is El {
  return typeof node === 'object' && node !== null && 'type' in node && 'props' in node;
}

/** Every element of a tree, its children and element-valued props (a Modal's `footer`, a card's `label`) included. */
export function walk(node: unknown, visit: (el: El) => void): void {
  if (node === null || node === undefined || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  if (!isElement(node)) return;
  visit(node);
  for (const [key, value] of Object.entries(node.props ?? {})) {
    if (key === 'children' || isElement(value) || Array.isArray(value)) walk(value, visit);
  }
}

export function findAll(tree: unknown, match: (el: El) => boolean): El[] {
  const out: El[] = [];
  walk(tree, (el) => {
    if (match(el)) out.push(el);
  });
  return out;
}

export function findOne(tree: unknown, match: (el: El) => boolean): El {
  const all = findAll(tree, match);
  if (all.length !== 1) throw new Error(`expected one element, found ${all.length}`);
  return all[0] as El;
}

/** The text of a node: its strings and numbers, children first. */
export function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isElement(node)) return textOf(node.props.children);
  return '';
}

/** A named stand-in component (the runtime never calls it: its element keeps the props). */
export function stub(name: string): (props: unknown) => null {
  const component = () => null;
  Object.defineProperty(component, 'name', { value: name });
  return component;
}
