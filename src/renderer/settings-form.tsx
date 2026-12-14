import { useEffect, useRef, useState } from 'react';
import { FormField, FormWrapper, SelectField, useFormFull, type SelectOption } from 'b-ui-tiful';
import { HotkeyField } from './hotkey-field';
import { setSnapshot } from './snapshot';
import type { Mic, SettingsUpdate, Snapshot } from './bing-bong';

/** The panel's form. The seconds field holds what's typed (a string) until it's a valid number. */
export type SettingsForm = {
  hotkey: string;
  micDeviceId: string;
  sleepTimerSeconds: string;
};

const MAX_SLEEP_SECONDS = 86400;

function sleepErrors(value: unknown): string[] | undefined {
  const text = String(value ?? '').trim();
  const secs = Number(text);
  if (text === '' || !Number.isInteger(secs)) return ['Enter a whole number of seconds.'];
  if (secs < 0 || secs > MAX_SLEEP_SECONDS) return [`Between 0 and ${MAX_SLEEP_SECONDS} seconds.`];
  return undefined;
}

/** The saved mic, matched by id, else by label (ids can change between launches); '' for the system default. */
function selectedMic(snap: Snapshot): string {
  const { micDeviceId, micLabel } = snap.settings;
  const mics = snap.mics ?? [];
  const match = mics.find((m) => m.deviceId === micDeviceId) ?? (micLabel ? mics.find((m) => m.label === micLabel) : undefined);
  // An unplugged choice stays selected (shown as "not connected") rather than silently switching
  return match ? match.deviceId : micDeviceId;
}

function micOptions(snap: Snapshot): SelectOption[] {
  const { micDeviceId, micLabel } = snap.settings;
  const mics = snap.mics ?? [];
  const options: SelectOption[] = [{ label: 'System default', value: '' }];
  mics.forEach((m, i) => options.push({ label: m.label || `Microphone ${i + 1}`, value: m.deviceId }));
  if (micDeviceId && !options.some((o) => o.value === selectedMic(snap))) {
    options.push({ label: `${micLabel || 'Selected microphone'} (not connected)`, value: micDeviceId });
  }
  return options;
}

/**
 * Saves the form as it changes: the panel has no Save button. Watches the form through
 * `useFormFull` and sends main only what changed since the last save. The seconds field waits
 * for a short pause in typing and for a valid number.
 */
function AutoSave({ mics }: { mics: Mic[] }) {
  const { form } = useFormFull<SettingsForm>();
  const saved = useRef(form);

  useEffect(() => {
    const base = saved.current;
    const update: SettingsUpdate = {};
    if (form.hotkey !== base.hotkey) update.hotkey = form.hotkey;
    if (form.micDeviceId !== base.micDeviceId) {
      const mic = mics.find((m) => m.deviceId === form.micDeviceId);
      update.micDeviceId = form.micDeviceId;
      update.micLabel = mic ? mic.label : '';
    }
    const sleepChanged = form.sleepTimerSeconds !== base.sleepTimerSeconds && !sleepErrors(form.sleepTimerSeconds);
    if (sleepChanged) update.sleepTimerSeconds = Number(form.sleepTimerSeconds);
    if (Object.keys(update).length === 0) return;

    const timer = setTimeout(async () => {
      saved.current = form;
      setSnapshot(await window.bingBong.updateSettings(update));
    }, sleepChanged ? 500 : 0);
    return () => clearTimeout(timer);
  }, [form, mics]);

  return null;
}

export function SettingsPanel({ snap }: { snap: Snapshot }) {
  // The form starts from the first snapshot and is the source of truth after that: main only
  // changes these settings when this form asks it to
  const [initial] = useState<SettingsForm>(() => ({
    hotkey: snap.settings.hotkey,
    micDeviceId: selectedMic(snap),
    sleepTimerSeconds: String(snap.settings.sleepTimerSeconds),
  }));

  return (
    <FormWrapper initial={initial} className="flex flex-col gap-4">
      <AutoSave mics={snap.mics ?? []} />

      <HotkeyField error={snap.hotkeyError} />

      <div className="flex flex-col gap-1">
        <SelectField<SettingsForm> fieldName="micDeviceId" label="Microphone" options={micOptions(snap)} />
        {snap.micNotice && <p className="text-xs text-text-muted">{snap.micNotice}</p>}
      </div>

      <div className="flex flex-col gap-1">
        <FormField<SettingsForm>
          fieldName="sleepTimerSeconds"
          label="Auto-off timer (seconds)"
          type="number"
          min={0}
          max={MAX_SLEEP_SECONDS}
          step={5}
          inputMode="numeric"
          validation={sleepErrors}
        />
        <p className="text-xs text-text-muted">
          After this long without speech it turns off; press the hotkey to turn it back on. 0 = never.
        </p>
      </div>
    </FormWrapper>
  );
}
