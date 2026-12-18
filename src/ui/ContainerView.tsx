import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { containerAtom, type Place, placeAtom } from "../state.ts";
import type { Container, Entry } from "../wwise/container.ts";
import { EntryList } from "./EntryList.tsx";
import { formatCount } from "./format.ts";
import { Loaded } from "./Message.tsx";
import { SoundView } from "./SoundView.tsx";

/** A package or bank: its contents on one side, and the sound that was picked on the other. */
export function ContainerView({ place, container }: { place: Place; container: Container }) {
  const setPlace = useAtomSet(placeAtom);
  const { file, bank, sound } = place;

  const open = (entry: Entry) =>
    setPlace(entry.type === "bank" ? { ...place, bank: entry } : { ...place, sound: entry });

  return (
    <div className="grid items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <section aria-label="Contents">
        <h2 className="mb-3 text-xl font-semibold wrap-anywhere">
          {bank ? (
            <>
              <button
                type="button"
                className="cursor-pointer text-accent hover:underline"
                onClick={() => setPlace({ ...place, bank: null })}
              >
                {file.name}
              </button>
              <span className="text-quiet"> › </span>
              Bank {bank.id}
            </>
          ) : (
            file.name
          )}
        </h2>
        {bank ? (
          <BankContents key={bank.id + bank.language} bank={bank} picked={sound} onOpen={open} />
        ) : (
          <Contents container={container} file={file} picked={sound} onOpen={open} />
        )}
      </section>
      {sound ? (
        <SoundView key={soundKey(sound)} file={sound.file} name={`${sound.id}.wem`} isEntry />
      ) : (
        <p className="text-quiet">Pick a sound from the list to play it.</p>
      )}
    </div>
  );
}

const soundKey = ({ id, language, file }: Entry) => `${id} ${language} ${file.size}`;

interface ListProps {
  readonly picked: Entry | null;
  readonly onOpen: (entry: Entry) => void;
}

function BankContents({ bank, ...props }: ListProps & { bank: Entry }) {
  const result = useAtomValue(containerAtom(bank.file));
  return (
    <Loaded result={result}>
      {(container) => container && <Contents container={container} file={bank.file} {...props} />}
    </Loaded>
  );
}

function Contents({
  container: { type, entries },
  file,
  ...props
}: ListProps & { container: Container; file: Blob }) {
  if (entries.length === 0) {
    return (
      <p>
        {type === "bank"
          ? "This bank has no sounds of its own. It only has events or settings, and any sounds that they play are in other files."
          : "This package is empty."}
      </p>
    );
  }
  const banks = entries.filter((entry) => entry.type === "bank").length;
  const counts = [
    ...(banks > 0 ? [formatCount(banks, "bank")] : []),
    ...(entries.length > banks ? [formatCount(entries.length - banks, "sound")] : []),
  ];
  return (
    <EntryList key={type} entries={entries} file={file} counts={counts.join(", ")} {...props} />
  );
}
