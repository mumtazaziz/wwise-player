import { useAtom, useAtomValue } from "@effect/atom-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMemo, useRef } from "react";
import { descriptionAtom, listAtom } from "../state.ts";
import type { Description, Entry } from "../wwise/container.ts";
import { getIds } from "../wwise/names.ts";
import { formatCount, formatNumber, formatTime } from "./format.ts";

const ROW_HEIGHT = 40;

/** Finds entries by a part of their ID or language, or by their whole name. */
function findEntries(entries: readonly Entry[], filter: string): readonly Entry[] {
  const text = filter.trim().toLowerCase();
  if (text === "") return entries;
  // Files don't have their names in them, but an ID is the hash of one
  const ids = getIds(text);
  return entries.filter(
    ({ id, type, language }) =>
      id.includes(text) ||
      ids.includes(id) ||
      type === text ||
      language.toLowerCase().includes(text),
  );
}

export function EntryList({
  entries,
  file,
  counts,
  picked,
  onOpen,
}: {
  entries: readonly Entry[];
  /** The package or bank, for keeping the place in its list */
  file: Blob;
  counts: string;
  picked: Entry | null;
  onOpen: (entry: Entry) => void;
}) {
  const [{ filter, scroll }, setList] = useAtom(listAtom(file));
  const found = useMemo(() => findEntries(entries, filter), [entries, filter]);
  const scroller = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: found.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    initialOffset: scroll,
    overscan: 5,
  });

  return (
    <>
      <label className="block">
        <span className="mb-1 block text-sm text-quiet">Find by ID, name or language</span>
        <input
          type="search"
          value={filter}
          spellCheck={false}
          className="w-full rounded-md border border-line bg-panel px-3 py-2"
          onChange={(event) => {
            setList({ filter: event.target.value, scroll: 0 });
            virtualizer.scrollToOffset(0);
          }}
        />
      </label>
      <p className="my-2 text-sm text-quiet" aria-live="polite">
        {filter.trim() === ""
          ? counts
          : `${formatNumber(found.length)} of ${formatNumber(entries.length)} found`}
      </p>
      <div
        ref={scroller}
        className="max-h-[45dvh] overflow-y-auto rounded-md border border-line bg-panel lg:max-h-[70dvh]"
      >
        <ul className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map(({ index, key, start }) => {
            const entry = found[index];
            return (
              <li
                key={key}
                aria-setsize={found.length}
                aria-posinset={index + 1}
                className="absolute inset-x-0 top-0 border-b border-line last:border-0"
                style={{ height: ROW_HEIGHT, transform: `translateY(${start}px)` }}
              >
                <button
                  type="button"
                  aria-current={entry === picked || undefined}
                  className="flex size-full cursor-pointer items-center gap-3 px-3 text-left text-sm -outline-offset-3 hover:bg-page aria-[current]:bg-picked"
                  onClick={() => {
                    setList({ filter, scroll: scroller.current?.scrollTop ?? 0 });
                    onOpen(entry);
                  }}
                >
                  <span className="font-mono">{entry.id}</span>
                  <span className="truncate text-quiet">{entry.language}</span>
                  <EntryDescription entry={entry} />
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}

function EntryDescription({ entry }: { entry: Entry }) {
  const result = useAtomValue(descriptionAtom(entry.file));
  const text = AsyncResult.matchWithError(result, {
    onInitial: () => "",
    onError: () => "Not supported",
    onDefect: () => "Not supported",
    onSuccess: ({ value }) => getText(value),
  });
  return <span className="ml-auto shrink-0 text-quiet tabular-nums">{text}</span>;
}

function getText(description: Description): string {
  switch (description.type) {
    case "bank":
      return description.sounds === 0
        ? "Bank, no sounds"
        : `Bank, ${formatCount(description.sounds, "sound")}`;
    case "other":
      return description.name;
    case "sound": {
      const { codec, duration, truncated } = description;
      const length = duration === null ? "" : `, ${formatTime(duration, 1)}`;
      return truncated ? `${codec}, start only` : `${codec}${length}`;
    }
  }
}
