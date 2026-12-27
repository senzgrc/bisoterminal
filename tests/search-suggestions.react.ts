/** A small React for components called without a DOM: state, refs, memo and effects with their
 * dependencies, like the real one. Outside `active`, React is untouched. No imports on purpose. */
/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Store {
  slots: any[];
  index: number;
  pending: Array<() => void>;
}

const state: { active: Store | null } = ((globalThis as any).__searchHooks ??= { active: null });

export function patchReact(actual: any) {
  const changed = (a: any[] | undefined, b: any[] | undefined) =>
    !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]));
  const slot = (init: () => any) => {
    const s = state.active!;
    const i = s.index++;
    if (!(i in s.slots)) s.slots[i] = init();
    return s.slots[i];
  };
  const memo = (make: () => any, deps: any[]) => {
    const cell = slot(() => ({ deps: undefined, value: undefined }));
    if (changed(cell.deps, deps)) Object.assign(cell, { deps, value: make() });
    return cell.value;
  };
  const patched = {
    useState: (initial: any) => {
      if (!state.active) return actual.useState(initial);
      const cell = slot(() => {
        const c: any = { value: typeof initial === 'function' ? initial() : initial };
        c.set = (next: any) => (c.value = typeof next === 'function' ? next(c.value) : next);
        return c;
      });
      return [cell.value, cell.set];
    },
    useRef: (initial: any) => (state.active ? slot(() => ({ current: initial })) : actual.useRef(initial)),
    useCallback: (fn: any, deps: any) => (state.active ? memo(() => fn, deps) : actual.useCallback(fn, deps)),
    useMemo: (fn: any, deps: any) => (state.active ? memo(fn, deps) : actual.useMemo(fn, deps)),
    // A component called as a plain function has no renderer: it gets the default of the context.
    useContext: (ctx: any) =>
      state.active || !actual.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE.H ? ctx._currentValue : actual.useContext(ctx),
    useEffect: (fn: any, deps: any) => {
      if (!state.active) return actual.useEffect(fn, deps);
      const cell = slot(() => ({ deps: undefined, cleanup: undefined, ran: false }));
      if (!cell.ran || changed(cell.deps, deps)) {
        state.active.pending.push(() => {
          cell.cleanup?.();
          Object.assign(cell, { deps, ran: true, cleanup: fn() });
        });
      }
    },
  };
  return { ...actual, ...patched, default: { ...actual, ...patched } };
}

export function runInStore<T>(store: Store, call: () => T): T {
  Object.assign(store, { index: 0, pending: [] });
  state.active = store;
  let out: T;
  try {
    out = call();
  } finally {
    state.active = null;
  }
  for (const effect of store.pending) effect();
  return out;
}
