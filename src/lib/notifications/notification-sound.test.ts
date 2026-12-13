import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_NOTIFICATION_SOUND,
  NOTIFICATION_SOUND_CHANGE_EVENT,
  NOTIFICATION_SOUND_IDS,
  NOTIFICATION_SOUND_STORAGE_KEY,
  normalizeNotificationSound,
  playNotificationSound,
  readNotificationSound,
  subscribeNotificationSound,
  unlockNotificationAudio,
  writeNotificationSound,
} from "./notification-sound";

describe("normalizeNotificationSound", () => {
  it("keeps every known preset", () => {
    for (const id of NOTIFICATION_SOUND_IDS) {
      expect(normalizeNotificationSound(id)).toBe(id);
    }
  });

  it("falls back to the default for unknown or missing values", () => {
    expect(normalizeNotificationSound(null)).toBe(DEFAULT_NOTIFICATION_SOUND);
    expect(normalizeNotificationSound(undefined)).toBe(DEFAULT_NOTIFICATION_SOUND);
    expect(normalizeNotificationSound("")).toBe(DEFAULT_NOTIFICATION_SOUND);
    expect(normalizeNotificationSound("airhorn")).toBe(DEFAULT_NOTIFICATION_SOUND);
  });
});

describe("notification sound storage without a window", () => {
  it("reads the default and never throws during SSR", async () => {
    expect(typeof window).toBe("undefined");
    expect(readNotificationSound()).toBe(DEFAULT_NOTIFICATION_SOUND);
    expect(() => writeNotificationSound("bell")).not.toThrow();
    expect(subscribeNotificationSound(() => {})).toBeInstanceOf(Function);
    await expect(playNotificationSound("chime")).resolves.toBeUndefined();
    await expect(unlockNotificationAudio()).resolves.toBeUndefined();
  });
});

describe("notification sound storage with a window", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("round-trips the preset through localStorage and signals changes", () => {
    const store = new Map<string, string>();
    const events: string[] = [];
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      dispatchEvent: (e: { type: string }) => {
        events.push(e.type);
        return true;
      },
    });
    vi.stubGlobal("Event", class { constructor(public type: string) {} });

    expect(readNotificationSound()).toBe(DEFAULT_NOTIFICATION_SOUND);
    writeNotificationSound("bell");
    expect(store.get(NOTIFICATION_SOUND_STORAGE_KEY)).toBe("bell");
    expect(readNotificationSound()).toBe("bell");
    writeNotificationSound("none");
    expect(readNotificationSound()).toBe("none");
    expect(events).toHaveLength(2);
    expect(events[0]).toBe(NOTIFICATION_SOUND_CHANGE_EVENT);
  });

  it("ignores a corrupted stored value", () => {
    const store = new Map<string, string>([
      [NOTIFICATION_SOUND_STORAGE_KEY, "not-a-sound"],
    ]);
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      dispatchEvent: () => true,
    });

    expect(readNotificationSound()).toBe(DEFAULT_NOTIFICATION_SOUND);
  });

  it("stays silent when localStorage throws", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("denied");
        },
        removeItem: () => {},
      },
      dispatchEvent: () => true,
    });

    expect(readNotificationSound()).toBe(DEFAULT_NOTIFICATION_SOUND);
    expect(() => writeNotificationSound("pop")).not.toThrow();
  });
});
