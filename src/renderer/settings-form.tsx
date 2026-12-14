import { useState } from 'react';
import { Button, FormField, FormWrapper, Scroll, SelectField, useFormFull, type SelectOption } from 'b-ui-tiful';
import { HotkeyField } from './hotkey-field';
import { setSnapshot } from './snapshot';
import type { Snapshot } from './bing-bong';

/** The panel's form. The seconds field holds what's typed (a string) until it's saved. */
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

/** The form's values as saved in a snapshot. */
function formFrom(snap: Snapshot): SettingsForm {
  return {
    hotkey: snap.settings.hotkey,
    micDeviceId: selectedMic(snap),
    sleepTimerSeconds: String(snap.settings.sleepTimerSeconds),
  };
}

/** Save, enabled only when the form differs from what's saved. */
function SaveButton({ saved }: { saved: SettingsForm }) {
  const { form } = useFormFull<SettingsForm>();
  const changed = (Object.keys(saved) as (keyof SettingsForm)[]).some((key) => form[key] !== saved[key]);
  return (
    <Button type="submit" scheme="primary" disabled={!changed}>
      Save
    </Button>
  );
}

export function SettingsPanel({ snap }: { snap: Snapshot }) {
  // What's saved, as the form holds it. A save replaces it with main's answer, which also resets
  // the form to it (FormWrapper resets when `initial` changes), so a value main adjusted shows as saved
  const [saved, setSaved] = useState<SettingsForm>(() => formFrom(snap));

  const save = async (form: SettingsForm) => {
    const mic = (snap.mics ?? []).find((m) => m.deviceId === form.micDeviceId);
    const next = await window.bingBong.updateSettings({
      hotkey: form.hotkey,
      // The "(not connected)" choice keeps the saved mic as it was
      ...(form.micDeviceId === snap.settings.micDeviceId || mic
        ? { micDeviceId: form.micDeviceId, micLabel: mic ? mic.label : snap.settings.micLabel }
        : {}),
      sleepTimerSeconds: Number(form.sleepTimerSeconds),
    });
    setSnapshot(next);
    setSaved(formFrom(next));
  };

  return (
    <FormWrapper initial={saved} onSubmit={save}>
      <Scroll className="flex flex-col gap-4">
        <HotkeyField error={snap.hotkeyError} />

        <div className="flex flex-col gap-1">
          <SelectField<SettingsForm> fieldName="micDeviceId" label="Microphone" options={micOptions(snap)} />
          {snap.micNotice && <p className="text-xs text-text-muted">{snap.micNotice}</p>}
        </div>

        <div className="flex flex-col gap-1">
          <FormField<SettingsForm>
            fieldName="sleepTimerSeconds"
            label="Auto-off timer (seconds)"
            // Text, not number: no browser constraints, so the range check is sleepErrors' alone and
            // shows in the package's error style
            type="text"
            inputMode="numeric"
            validation={sleepErrors}
          />
          <p className="text-xs text-text-muted">
            After this long without speech it turns off; press the hotkey to turn it back on. 0 = never.
          </p>
        </div>
      </Scroll>

      <footer className="flex items-center justify-between">
        <SaveButton saved={saved} />
        <Button onClick={() => window.bingBong.quit()}>Quit</Button>
      </footer>
    </FormWrapper>
  );
}
