// Tests for when the EXAMPLE home app offers to be added to the home screen, with a stand-in for the client's install API.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => {
  const listeners = new Set<(state: string) => void>();
  return {
    state: 'none' as string,
    platform: 'android' as string,
    listeners,
    install: {
      can: vi.fn(() => client.state),
      platform: vi.fn(() => client.platform),
      prompt: vi.fn(async () => 'dismissed'),
      showSteps: vi.fn(async () => {}),
      onChange: vi.fn((fn: (state: string) => void) => {
        listeners.add(fn);
        return () => void listeners.delete(fn);
      }),
    },
    change(state: string) {
      client.state = state;
      for (const fn of listeners) fn(state);
    },
  };
});

vi.mock('@housekey/client', () => ({ install: client.install }));

const { addToHomeScreen, installable, OFFERED, offerNow, whileInstallable } = await import('../src/install');

function memory(): Pick<Storage, 'getItem' | 'setItem'> {
  const values = new Map<string, string>();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) };
}

beforeEach(() => {
  client.state = 'none';
  client.platform = 'android';
  client.listeners.clear();
  vi.clearAllMocks();
});

describe('installing the home app', () => {
  it('can be added where the browser offers it or by hand, not otherwise', () => {
    for (const [state, expected] of [['prompt', true], ['instructions', true], ['none', false], ['installed', false]] as const) {
      client.state = state;
      expect(installable()).toBe(expected);
    }
  });

  it('offers it full screen once on a phone that can add it', () => {
    for (const [platform, state] of [['android', 'prompt'], ['ios-safari', 'instructions']]) {
      client.platform = platform!;
      client.state = state!;
      const store = memory();
      expect(offerNow(store)).toBe(true);
      expect(store.getItem(OFFERED)).not.toBeNull();
      // Closed with "Use in the browser" or any other way: the next start doesn't offer it again.
      expect(offerNow(store)).toBe(false);
    }
  });

  it('does not offer it where it cannot be added, once installed, on a computer, or without storage', () => {
    client.state = 'none';
    expect(offerNow(memory())).toBe(false);
    client.state = 'installed';
    expect(offerNow(memory())).toBe(false);
    client.platform = 'in-app-browser';
    expect(offerNow(memory())).toBe(false);
    client.platform = 'desktop';
    client.state = 'prompt';
    const store = memory();
    expect(offerNow(store)).toBe(false);
    expect(store.getItem(OFFERED)).toBeNull();
    client.platform = 'android';
    expect(offerNow(null)).toBe(false);
    const full = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
    expect(offerNow(full)).toBe(false);
  });

  it("opens the browser's own dialog where it offers one", async () => {
    client.state = 'prompt';
    await addToHomeScreen();
    expect(client.install.prompt).toHaveBeenCalledTimes(1);
    expect(client.install.showSteps).not.toHaveBeenCalled();
  });

  it('shows the steps on iPhone and iPad', async () => {
    client.platform = 'ios-safari';
    client.state = 'instructions';
    await addToHomeScreen();
    expect(client.install.showSteps).toHaveBeenCalledTimes(1);
    expect(client.install.prompt).not.toHaveBeenCalled();
  });

  it('shows the line while it can be added and hides it once installed', () => {
    client.state = 'instructions';
    const shown: boolean[] = [];
    const stop = whileInstallable((yes) => shown.push(yes));
    expect(shown).toEqual([true]);
    client.change('installed');
    expect(shown).toEqual([true, false]);
    stop();
    client.change('prompt');
    expect(shown).toEqual([true, false]);
  });

  it('hides the line from the start in the installed app and where it cannot be added', () => {
    for (const state of ['installed', 'none']) {
      client.state = state;
      const shown: boolean[] = [];
      whileInstallable((yes) => shown.push(yes));
      expect(shown).toEqual([false]);
    }
  });

  it('shows the line when the browser offers installing a little later', () => {
    const shown: boolean[] = [];
    whileInstallable((yes) => shown.push(yes));
    client.change('prompt');
    expect(shown).toEqual([false, true]);
  });
});
