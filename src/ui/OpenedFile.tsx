import { RegistryProvider, useAtomValue } from "@effect/atom-react";

import { containerAtom, type Place } from "../state";
import { ContainerView } from "./ContainerView";
import { Loaded } from "./Message";
import { SoundView } from "./SoundView";

interface Props {
  readonly place: Place;
  readonly onPlace: (place: Place) => void;
}

/** The file that was chosen. Loaded on its own: see App. */
export default function OpenedFile(props: Props) {
  return (
    <RegistryProvider>
      <Contents {...props} />
    </RegistryProvider>
  );
}

function Contents({ place, onPlace }: Props) {
  const result = useAtomValue(containerAtom(place.file));
  return (
    <Loaded result={result}>
      {(container) =>
        container ? (
          <ContainerView place={place} container={container} onPlace={onPlace} />
        ) : (
          <div className="max-w-3xl">
            <SoundView file={place.file} name={place.file.name} />
          </div>
        )
      }
    </Loaded>
  );
}
