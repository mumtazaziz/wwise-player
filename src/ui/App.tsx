import { lazy, Suspense, useState } from "react";

import type { Place } from "@/state";

import { FileChooser } from "./FileChooser";

/**
 * Everything that reads files: Effect, the parsers and the lists. The page needs none of it before
 * a file is chosen, so it starts loading only when the user is about to choose one.
 */
const loadOpenedFile = () => import("./OpenedFile");
const OpenedFile = lazy(loadOpenedFile);

export function App() {
  const [place, setPlace] = useState<Place | null>(null);
  return (
    <main className="mx-auto max-w-6xl px-5 pt-10 pb-16">
      <h1 className="text-3xl font-semibold">Wwise player</h1>
      <p className="mt-1 max-w-prose">
        Plays sounds from Wwise, and opens the SoundBanks and packages that games keep them in. Your
        files stay on this computer.
      </p>
      <FileChooser
        onIntent={() => void loadOpenedFile()}
        onChoose={(file) => setPlace({ file, bank: null, sound: null })}
      />
      {place && (
        <Suspense fallback={<p className="text-quiet">Reading…</p>}>
          <OpenedFile place={place} onPlace={setPlace} />
        </Suspense>
      )}
    </main>
  );
}
