// The bridge preload.js exposes as `window.bingBong`, and the snapshot main sends through it
// (main.js `snapshot()`).

export type AppState = 'off' | 'awake';

export type Settings = {
  hotkey: string;
  micDeviceId: string;
  micLabel: string;
  sleepTimerSeconds: number;
};

export type Mic = { deviceId: string; label: string };

export type SpeechStatus = {
  phase: 'idle' | 'downloading' | 'loading' | 'ready' | 'error';
  label: string;
  received?: number;
  total?: number;
};

export type Snapshot = {
  state: AppState;
  stateLabel: string;
  settings: Settings;
  hotkeyError: string | null;
  firstRun: boolean;
  mics: Mic[] | null;
  micNotice: string | null;
  speech: SpeechStatus;
};

export type SettingsUpdate = Partial<Omit<Settings, 'sleepTimerSeconds'> & { sleepTimerSeconds: number | string }>;

declare global {
  interface Window {
    bingBong: {
      get: () => Promise<Snapshot>;
      toggle: () => Promise<Snapshot>;
      updateSettings: (partial: SettingsUpdate) => Promise<Snapshot>;
      setCapturingHotkey: (capturing: boolean) => void;
      onUpdate: (fn: (snap: Snapshot) => void) => void;
      hide: () => void;
      quit: () => void;
    };
  }
}
