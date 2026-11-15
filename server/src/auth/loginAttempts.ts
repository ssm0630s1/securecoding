const MAX_FAILURES = 5;
const LOCK_MS = 5 * 60 * 1000;

type LoginState = { failures: number; lockedUntil: number };
const states = new Map<string, LoginState>();
const pending = new Map<string, Promise<void>>();

// bcrypt is asynchronous. Serialize attempts per account so concurrent
// requests see the latest failure count before checking the password.
export async function inLoginOrder<T>(key: string, attempt: () => Promise<T>): Promise<T> {
  const previous = pending.get(key);
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  pending.set(key, current);
  try {
    await previous;
    return await attempt();
  } finally {
    release();
    if (pending.get(key) === current) pending.delete(key);
  }
}

export function lockSecondsRemaining(key: string): number {
  const state = states.get(key);
  if (!state?.lockedUntil) return 0;

  const remaining = state.lockedUntil - Date.now();
  if (remaining > 0) return Math.ceil(remaining / 1000);
  states.delete(key);
  return 0;
}

export function recordLoginFailure(key: string): void {
  const failures = (states.get(key)?.failures ?? 0) + 1;
  const state = {
    failures,
    lockedUntil: failures === MAX_FAILURES ? Date.now() + LOCK_MS : 0,
  };
  states.set(key, state);

  if (state.lockedUntil) {
    setTimeout(() => {
      if (states.get(key) === state && state.lockedUntil <= Date.now()) states.delete(key);
    }, LOCK_MS).unref();
  }
}

export function clearLoginFailures(key: string): void {
  states.delete(key);
}
