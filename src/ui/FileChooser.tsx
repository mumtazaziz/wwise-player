import { useEffect, useEffectEvent, useState } from "react";

export function FileChooser({
  onChoose,
  onIntent,
}: {
  onChoose: (file: File) => void;
  /** The user is about to choose a file: by pointing at the box, focusing it or dragging one */
  onIntent: () => void;
}) {
  const [isOver, setIsOver] = useState(false);
  const choose = useEffectEvent((file: File | undefined) => {
    if (file) onChoose(file);
  });
  const intend = useEffectEvent(onIntent);

  // The whole window takes drops: a file that misses the box would replace the page
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    window.addEventListener(
      "dragover",
      (event) => {
        event.preventDefault();
        setIsOver(true);
        intend();
      },
      { signal },
    );
    window.addEventListener(
      "dragleave",
      (event) => {
        if (event.relatedTarget === null) setIsOver(false);
      },
      { signal },
    );
    window.addEventListener(
      "drop",
      (event) => {
        event.preventDefault();
        setIsOver(false);
        choose(event.dataTransfer?.files[0]);
      },
      { signal },
    );
    return () => controller.abort();
  }, []);

  return (
    <label
      onPointerEnter={onIntent}
      onFocus={onIntent}
      className={`my-6 block cursor-pointer rounded-lg border-2 border-dashed bg-panel p-6 text-center focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-accent hover:border-accent ${isOver ? "border-accent" : "border-line"}`}
    >
      <input
        type="file"
        accept=".wem,.bnk,.pck"
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onChoose(file);
          event.target.value = ""; // So that choosing the same file again counts as a change
        }}
      />
      <b className="font-semibold text-accent">Choose a .wem, .bnk or .pck file</b> or drop one here
    </label>
  );
}
