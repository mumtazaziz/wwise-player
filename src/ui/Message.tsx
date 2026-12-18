import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { ReactNode } from "react";
import type { WwiseError } from "../wwise/errors.ts";

/** Something that went wrong, or is missing from the file. */
export function Message({ children, isError = false }: { children: ReactNode; isError?: boolean }) {
  return (
    <p role={isError ? "alert" : undefined} className="border-l-3 border-bad pl-3 wrap-anywhere">
      {children}
    </p>
  );
}

/** Shows what an atom has read, or why it couldn't. */
export function Loaded<A>({
  result,
  children,
}: {
  result: AsyncResult.AsyncResult<A, WwiseError>;
  children: (value: A) => ReactNode;
}) {
  return AsyncResult.matchWithError(result, {
    onInitial: () => <p className="text-quiet">Reading…</p>,
    onError: (error) => <Message isError>{error.message}</Message>,
    onDefect: (defect) => <Message isError>Something went wrong. {String(defect)}</Message>,
    onSuccess: ({ value }) => children(value),
  });
}
