import { useSyncExternalStore } from 'react';
import { addFormReducer, initialAddForm, type AddFormAction, type AddFormState } from './addForm';

/**
 * Where the "Add cylinders" form lives while the office works (b1208 review RV-WEB-5): outside the page, for the
 * browser tab's life. Switching to another tab of Cylinders & labels ("Manage makers" included), or following an
 * old label's "Open AG-C0042", unmounts the page; coming back shows the form as it was left: the batch, every typed
 * or pasted row and its red words. Nothing asks before leaving (UX_PRINCIPLES rule 7 adds no confirms), because
 * nothing is lost. A reload starts a new form, and so does a sign-out (`main.tsx` calls {@link resetAddForm}).
 */

let current: AddFormState = initialAddForm();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The form as it is now. */
export function addFormSnapshot(): AddFormState {
  return current;
}

/** Applies one change to the form (`addFormReducer`) and tells the page. */
export function dispatchAddForm(action: AddFormAction): void {
  const next = addFormReducer(current, action);
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

/** Forgets the form (after a sign-out; tests). */
export function resetAddForm(): void {
  dispatchAddForm({ type: 'reset' });
}

/** The form and its `dispatch`, for the page. */
export function useAddForm(): [AddFormState, (action: AddFormAction) => void] {
  const state = useSyncExternalStore(subscribe, addFormSnapshot, addFormSnapshot);
  return [state, dispatchAddForm];
}
