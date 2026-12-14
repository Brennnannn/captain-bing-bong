// Electron accelerators: showing them, and building one from a key or mouse event while the
// user records a new hotkey. Mouse names use libuiohook's numbering, as main expects.

const MOUSE_NAMES: Record<string, string> = { Mouse3: 'Middle click', Mouse4: 'Mouse 4 (Back)', Mouse5: 'Mouse 5 (Forward)' };

export function formatAccelerator(accel: string | null | undefined): string {
  if (!accel) return 'None';
  const parts = accel.split('+');
  const mouse = MOUSE_NAMES[parts[parts.length - 1] ?? ''];
  if (mouse) parts.pop();
  const text = parts.map((p) => (p === 'CommandOrControl' ? 'Ctrl' : p === 'Super' ? 'Win' : p)).join(' + ');
  if (!mouse) return text;
  return text ? `${text} + ${mouse}` : mouse;
}

const NAMED_KEYS: Record<string, string> = {
  Space: 'Space', Enter: 'Return', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete',
  Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`',
};

// KeyboardEvent.code → Electron accelerator key name
function keyFromCode(code: string): string | null {
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1] ?? null;
  if ((m = /^Digit(\d)$/.exec(code))) return m[1] ?? null;
  if ((m = /^Numpad(\d)$/.exec(code))) return 'num' + m[1];
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  return NAMED_KEYS[code] ?? null;
}

type Modifiers = Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

export function modifiersOf(e: Modifiers): string[] {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push('CommandOrControl');
  if (e.metaKey) mods.push('Super');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  return mods;
}

/** The accelerator for a key press, or null while it isn't a full combo yet. */
export function acceleratorFromKey(e: Modifiers & Pick<KeyboardEvent, 'code'>): string | null {
  const key = keyFromCode(e.code);
  if (!key) return null; // a lone modifier, or a key we don't map
  const mods = modifiersOf(e);
  // Require a modifier unless it's a function key, so a bare letter can't hijack typing system-wide
  if (!mods.length && !/^F\d+$/.test(key)) return null;
  return [...mods, key].join('+');
}

/** MouseEvent.button → binding name. Left (0) and right (2) are never bindable. */
export const MOUSE_BUTTONS: Record<number, string> = { 1: 'Mouse3', 3: 'Mouse4', 4: 'Mouse5' };
