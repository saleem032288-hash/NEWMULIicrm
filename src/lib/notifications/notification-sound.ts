/**
 * Device-scoped notification sound preference plus a tiny Web Audio
 * player. No audio assets are shipped: each preset is synthesized from
 * oscillators, so it works offline and adds no binary files.
 *
 * The setting lives in localStorage (like the browser-notifications
 * opt-in) because a sound is a property of this device/browser, not the
 * account. The hook in use-browser-notifications.ts plays the selected
 * preset for new inbound customer messages when the tab is open.
 */

/** localStorage key for the selected notification sound. */
export const NOTIFICATION_SOUND_STORAGE_KEY = "wacrm:notification-sound";

/**
 * Same-tab change signal. `storage` events only fire in *other* tabs,
 * so the settings picker and the listener hook (both in this tab) sync
 * through this window event instead.
 */
export const NOTIFICATION_SOUND_CHANGE_EVENT =
  "wacrm:notification-sound-change";

export const NOTIFICATION_SOUND_IDS = [
  "chime",
  "bell",
  "ringtone",
  "loud",
  "pop",
  "ding",
  "none",
] as const;

export type NotificationSoundId = (typeof NOTIFICATION_SOUND_IDS)[number];

export const DEFAULT_NOTIFICATION_SOUND: NotificationSoundId = "chime";

/** Coerce an arbitrary stored/selected value to a known preset. */
export function normalizeNotificationSound(
  value: string | null | undefined,
): NotificationSoundId {
  return (NOTIFICATION_SOUND_IDS as readonly string[]).includes(value ?? "")
    ? (value as NotificationSoundId)
    : DEFAULT_NOTIFICATION_SOUND;
}

// ---------------------------------------------------------------------
// Synthesis presets
// ---------------------------------------------------------------------

interface SoundNote {
  /** Starting frequency in Hz. */
  freq: number;
  /** Seconds from the start of the preset. */
  start: number;
  /** How long the note rings (seconds). */
  duration: number;
  type: OscillatorType;
  /** Peak gain; kept low so a burst of messages is not harsh. */
  gain: number;
  /** Optional frequency glide (Hz) reached at the end of the note. */
  glideTo?: number;
}

const SOUND_PRESETS: Record<Exclude<NotificationSoundId, "none">, SoundNote[]> = {
  // Two-note rising chime (the default).
  chime: [
    { freq: 880, start: 0, duration: 0.45, type: "sine", gain: 0.14 },
    { freq: 1174.66, start: 0.11, duration: 0.55, type: "sine", gain: 0.12 },
  ],
  // Single bright bell with a short harmonic.
  bell: [
    { freq: 1046.5, start: 0, duration: 0.9, type: "triangle", gain: 0.15 },
    { freq: 2093, start: 0, duration: 0.45, type: "sine", gain: 0.04 },
  ],
  // Classic phone-style double ring (440 Hz + 480 Hz, the standard
  // dual-tone pair), repeated twice with a short pause.
  ringtone: [
    { freq: 440, start: 0, duration: 0.3, type: "sine", gain: 0.1 },
    { freq: 480, start: 0.05, duration: 0.3, type: "sine", gain: 0.1 },
    { freq: 440, start: 0.35, duration: 0.3, type: "sine", gain: 0.1 },
    { freq: 480, start: 0.4, duration: 0.3, type: "sine", gain: 0.1 },
    { freq: 440, start: 0.9, duration: 0.45, type: "sine", gain: 0.1 },
    { freq: 480, start: 0.95, duration: 0.45, type: "sine", gain: 0.1 },
  ],
  // Noticeably louder three-beep alert for busy environments. Uses a
  // brighter triangle wave and roughly double the gain of the others.
  loud: [
    { freq: 1568, start: 0, duration: 0.18, type: "triangle", gain: 0.32 },
    { freq: 1568, start: 0.24, duration: 0.18, type: "triangle", gain: 0.32 },
    { freq: 1568, start: 0.48, duration: 0.26, type: "triangle", gain: 0.32 },
    { freq: 784, start: 0, duration: 0.74, type: "sine", gain: 0.12 },
  ],
  // Fast upward blip.
  pop: [
    {
      freq: 420,
      start: 0,
      duration: 0.12,
      type: "sine",
      gain: 0.18,
      glideTo: 900,
    },
  ],
  // Small "ding" with a long decay.
  ding: [
    { freq: 1318.5, start: 0, duration: 1.1, type: "sine", gain: 0.14 },
    { freq: 2637, start: 0, duration: 0.5, type: "sine", gain: 0.03 },
  ],
};

// ---------------------------------------------------------------------
// Browser-only helpers (SSR-guarded)
// ---------------------------------------------------------------------

type AudioContextCtor = new () => AudioContext;

let audioContext: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  const Ctor = win.AudioContext ?? win.webkitAudioContext;
  if (!Ctor) return null;
  if (!audioContext) {
    try {
      audioContext = new Ctor();
    } catch {
      // Construction can throw in locked-down browsers.
      return null;
    }
  }
  return audioContext;
}

/**
 * Browsers create an AudioContext in the `suspended` state until a user
 * gesture unlocks it. Call this from the first pointer/key interaction
 * so realtime alerts that arrive later can actually make a sound.
 */
export async function unlockNotificationAudio(): Promise<void> {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    if (ctx.state === "suspended") await ctx.resume();
  } catch {
    // Best-effort; the next gesture will try again.
  }
}

function scheduleNote(ctx: AudioContext, note: SoundNote, startAt: number): void {
  const start = startAt + note.start;
  const end = start + note.duration;
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();

  oscillator.type = note.type;
  oscillator.frequency.setValueAtTime(note.freq, start);
  if (note.glideTo !== undefined) {
    oscillator.frequency.exponentialRampToValueAtTime(note.glideTo, end);
  }

  // Ramp up quickly to avoid a click, then decay to silence.
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(note.gain, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, end);

  oscillator.connect(gain);
  gain.connect(ctx.destination);
  oscillator.start(start);
  oscillator.stop(end + 0.02);
}

/**
 * Play one of the built-in presets. `none` is a no-op. Safe to call
 * during SSR, in browsers without Web Audio, and after autoplay was
 * blocked — failures stay silent.
 */
export async function playNotificationSound(
  id: NotificationSoundId = readNotificationSound(),
): Promise<void> {
  if (id === "none") return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    if (ctx.state === "suspended") await ctx.resume();
  } catch {
    return;
  }

  const startAt = ctx.currentTime + 0.02;
  for (const note of SOUND_PRESETS[id]) {
    try {
      scheduleNote(ctx, note, startAt);
    } catch {
      // Non-fatal: one failed note should not break the others.
    }
  }
}

/** Selected preset. Defaults to `chime`; a bad/absent value reads as the default. */
export function readNotificationSound(): NotificationSoundId {
  if (typeof window === "undefined") return DEFAULT_NOTIFICATION_SOUND;
  try {
    return normalizeNotificationSound(
      window.localStorage.getItem(NOTIFICATION_SOUND_STORAGE_KEY),
    );
  } catch {
    // localStorage can throw in private-browsing / sandboxed contexts.
    return DEFAULT_NOTIFICATION_SOUND;
  }
}

export function writeNotificationSound(id: NotificationSoundId): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      NOTIFICATION_SOUND_STORAGE_KEY,
      normalizeNotificationSound(id),
    );
  } catch {
    // Best-effort; the choice still applies for this page's lifetime.
  }
  window.dispatchEvent(new Event(NOTIFICATION_SOUND_CHANGE_EVENT));
}

/**
 * Subscribe to preference changes from this tab (custom event) and other
 * tabs (`storage`). Shaped for `useSyncExternalStore`.
 */
export function subscribeNotificationSound(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === NOTIFICATION_SOUND_STORAGE_KEY) onChange();
  };
  window.addEventListener(NOTIFICATION_SOUND_CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(NOTIFICATION_SOUND_CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}
