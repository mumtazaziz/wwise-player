import { useAtom, useAtomValue } from "@effect/atom-react";
import { containerAtom, type Place, placeAtom } from "../state.ts";
import { ContainerView } from "./ContainerView.tsx";
import { FileChooser } from "./FileChooser.tsx";
import { Loaded } from "./Message.tsx";
import { SoundView } from "./SoundView.tsx";

export function App() {
  const [place, setPlace] = useAtom(placeAtom);
  return (
    <main className="mx-auto max-w-6xl px-5 pt-10 pb-16">
      <h1 className="text-3xl font-semibold">Wwise player</h1>
      <p className="mt-1 max-w-prose">
        Plays sounds from Wwise, and opens the SoundBanks and packages that games keep them in. Your
        files stay on this computer.
      </p>
      <FileChooser onChoose={(file) => setPlace({ file, bank: null, sound: null })} />
      {place && <OpenedFile place={place} />}
    </main>
  );
}

function OpenedFile({ place }: { place: Place }) {
  const result = useAtomValue(containerAtom(place.file));
  return (
    <Loaded result={result}>
      {(container) =>
        container ? (
          <ContainerView place={place} container={container} />
        ) : (
          <div className="max-w-3xl">
            <SoundView file={place.file} name={place.file.name} />
          </div>
        )
      }
    </Loaded>
  );
}
