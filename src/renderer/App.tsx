import { useEffect } from 'react';
import { Button, Card, Frame, Scroll } from 'b-ui-tiful';
import logo from '../../assets/logo.png';
import { formatAccelerator } from './accelerator';
import { SettingsPanel } from './settings-form';
import { setSnapshot, useSnapshot } from './snapshot';
import type { Snapshot } from './bing-bong';

function SpeechStatus({ speech }: { speech: Snapshot['speech'] }) {
  if (!speech.label) return null;
  const downloading = speech.phase === 'downloading' && speech.total;
  return (
    <div className={`flex flex-col gap-1 text-xs ${speech.phase === 'error' ? 'text-error' : 'text-text-muted'}`}>
      <p>{speech.label}</p>
      {downloading && <progress className="h-1 w-full accent-primary" max={1} value={(speech.received ?? 0) / (speech.total ?? 1)} />}
    </div>
  );
}

export function App() {
  const snap = useSnapshot();

  // Esc closes the popover, like a native tray menu (the hotkey field takes Esc while recording)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') window.bingBong.hide();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!snap) return null;
  const awake = snap.state === 'awake';

  return (
    <Frame mode="fit" className="p-4 gap-4">
      <header className="flex items-center gap-3">
        <img src={logo} alt="" className="h-9 w-9" />
        <div>
          <h1 className="text-base font-semibold">Captain Bing Bong</h1>
          <p className="flex items-center gap-1.5 text-xs text-text-muted">
            <span className={`h-2 w-2 rounded-full ${awake ? 'bg-awake ring-3 ring-awake/30' : 'bg-off'}`} />
            {snap.stateLabel}
          </p>
        </div>
      </header>

      {snap.firstRun && (
        <Card className="flex flex-col gap-1 p-3 text-xs">
          <p className="font-semibold">Ahoy! I live in your tray now.</p>
          <p>
            Press <kbd className="rounded border px-1 font-mono">{formatAccelerator(snap.settings.hotkey)}</kbd> or
            click <strong>Activate</strong>, then talk: I type what you say into whatever app you're in. Everything
            stays on this computer.
          </p>
        </Card>
      )}

      <SpeechStatus speech={snap.speech} />

      <Scroll>
        <SettingsPanel snap={snap} />
      </Scroll>

      <footer className="flex items-center justify-between">
        <Button scheme={awake ? 'anti' : 'primary'} onClick={async () => setSnapshot(await window.bingBong.toggle())}>
          {awake ? 'Deactivate' : 'Activate'}
        </Button>
        <Button onClick={() => window.bingBong.quit()}>Quit</Button>
      </footer>
    </Frame>
  );
}
