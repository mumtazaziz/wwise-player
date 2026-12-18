import { Data, Effect } from "effect";

/** Something about a file that the user should know. The message is shown as it is. */
export class WwiseError extends Data.TaggedError("WwiseError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** Anything else that a parser throws comes from reading outside a damaged file. */
export const toWwiseError = (cause: unknown): WwiseError =>
  cause instanceof WwiseError
    ? cause
    : new WwiseError({ message: `This file could not be read. ${String(cause)}`, cause });

/**
 * Runs a parser as an effect. The parsers themselves are plain functions that throw, because they
 * read bit by bit.
 */
export const attempt = <A>(parse: () => A): Effect.Effect<A, WwiseError> =>
  Effect.try({ try: parse, catch: toWwiseError });
