// EXAMPLE app: when the home app offers to be added to the home screen. No DOM here, so the tests in
// ../test can check it; main.ts shows the offer and the line in the footer.
import { install } from '@housekey/client';

/** True where this browser can add the app: with its own dialog, or by hand (iPhone and iPad). */
export function installable(): boolean {
  const state = install.can();
  return state === 'prompt' || state === 'instructions';
}

export const onDesktop = (): boolean => install.platform() === 'desktop';

/** Must run straight from a tap: the browser's own dialog refuses to open otherwise. */
export async function addToHomeScreen(): Promise<void> {
  if (install.can() === 'prompt') await install.prompt();
  else await install.showSteps();
}

/** Calls `show` with whether the app can be added now, and again whenever that changes. Returns a function that stops it. */
export function whileInstallable(show: (installable: boolean) => void): () => void {
  show(installable());
  return install.onChange(() => show(installable()));
}

type Memory = Pick<Storage, 'getItem' | 'setItem'>;

/** Remembers per browser that the offer was shown, so it never comes back, whichever way it was closed. */
export const OFFERED = 'home.installOffer';

function storage(): Memory | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether to show the full-screen offer now, and if so remembers that it was shown. Only once per
 * browser, and not on computers: the app is meant to live on a phone's home screen, and a computer
 * gets the quiet line in the footer only.
 */
export function offerNow(memory: Memory | null = storage()): boolean {
  if (!memory || onDesktop() || !installable()) return false;
  try {
    if (memory.getItem(OFFERED) !== null) return false;
    memory.setItem(OFFERED, new Date().toISOString());
    return true;
  } catch {
    // Without storage it can't be remembered, so it isn't shown at all rather than on every start.
    return false;
  }
}
