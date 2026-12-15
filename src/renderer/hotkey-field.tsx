import { useEffect, useState } from 'react';
import { useFormFull } from 'b-ui-tiful';
import { acceleratorFromKey, formatAccelerator, modifiersOf, MOUSE_BUTTONS } from './accelerator';
import type { SettingsForm } from './settings-form';

type HotkeyFieldProps = {
  /** Main's error for the saved hotkey (it couldn't be registered), if any. */
  error: string | null;
};

/**
 * The activation hotkey: click, then press a key combo or a side mouse button. Not a package
 * field: it records a shortcut rather than typing a value, and writes it into the form with
 * `setFormField`, so it's saved with the form's Save like the other settings.
 */
export function HotkeyField({ error }: HotkeyFieldProps) {
  const { form, setFormField } = useFormFull<SettingsForm>();
  const [capturing, setCapturing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const start = () => {
    setNotice(null);
    setCapturing(true);
    // Release the current hotkey so pressing it reaches this window instead of toggling the app
    window.bingBong.setCapturingHotkey(true);
  };

  const cancel = () => {
    setCapturing(false);
    window.bingBong.setCapturingHotkey(false);
  };

  // While recording, take keys and mouse buttons before anything else in the window sees them
  useEffect(() => {
    if (!capturing) return;

    const commit = (accel: string) => {
      setCapturing(false);
      // The saved hotkey works again until Save registers the new one
      window.bingBong.setCapturingHotkey(false);
      setFormField('hotkey', accel);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') return cancel();
      const accel = acceleratorFromKey(e);
      if (accel) commit(accel); // otherwise keep waiting for a full combo
    };

    const onMouseDown = (e: MouseEvent) => {
      const name = MOUSE_BUTTONS[e.button];
      if (!name) return; // left click still works (clicking the field again cancels)
      e.preventDefault();
      const mods = modifiersOf(e);
      // A bare middle click is too common (pasting, opening links in tabs)
      if (name === 'Mouse3' && !mods.length) {
        setNotice('Middle click needs a modifier: hold Ctrl, Alt or Shift too.');
        return;
      }
      commit([...mods, name].join('+'));
    };

    // Stop side buttons from navigating back/forward while recording
    const onMouseUp = (e: MouseEvent) => {
      if (MOUSE_BUTTONS[e.button]) e.preventDefault();
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('mouseup', onMouseUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('mouseup', onMouseUp, true);
    };
  }, [capturing, setFormField]);

  const hint = capturing
    ? notice ?? 'Press a key combo (with a modifier, or an F-key) or a side mouse button. Esc cancels.'
    : error ?? 'Click, then press a new shortcut or mouse button.';

  return (
    <div className="stack gap-1">
      <label htmlFor="hotkey" className="text-sm font-medium">Activation hotkey</label>
      <button
        id="hotkey"
        type="button"
        onClick={() => (capturing ? cancel() : start())}
        // The package's field look (FormField's input), so it lines up with the fields below it
        className={`block w-full rounded-lg border bg-background px-1 text-left cursor-pointer ${capturing ? 'border-primary text-text-muted' : ''}`}
      >
        {capturing ? 'Press a shortcut…' : formatAccelerator(form.hotkey)}
      </button>
      <p className={`text-xs ${!capturing && error ? 'text-error' : 'text-text-muted'}`}>{hint}</p>
    </div>
  );
}
