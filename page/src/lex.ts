// Asks the lexer's worker for the tokens of a document, one at a time, and
// within a time limit: no rule about the text foresees everything that is slow
// to lex. Ending the worker is the one way to stop it.

import type { Token } from "marked";
import { createQueue } from "./queue.ts";

/** The longest one document is lexed, the worker's start included. */
export const LEX_TIME = 3000;

/** What is used of a `Worker`. */
export type Lexing = {
  onmessage: ((event: MessageEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  onerror: ((event: never) => void) | null;
  postMessage(source: string | string[]): void;
  terminate(): void;
};

/**
 * Null when there are no tokens to be had: too slow, or the lexer or its worker
 * failed. An abort is thrown, and leaves no work behind.
 */
export function createLexer(start: () => Lexing, time: number) {
  const queue = createQueue(1);
  // Kept for the next document until it has to be ended.
  let worker: Lexing | null = null;
  const end = () => {
    worker?.terminate();
    worker = null;
  };
  const ask = <T>(source: string | string[], signal: AbortSignal) =>
    new Promise<T | null>((resolve, reject) => {
      signal.throwIfAborted();
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
      };
      const answer = (tokens: T | null) => {
        done();
        resolve(tokens);
      };
      const fail = () => {
        end();
        answer(null);
      };
      const stop = () => {
        done();
        end();
        reject(signal.reason);
      };
      const timer = setTimeout(fail, time);
      signal.addEventListener("abort", stop, { once: true });
      try {
        worker ??= start();
        worker.onmessage = ({ data }) => answer(data.tokens);
        worker.onmessageerror = fail;
        worker.onerror = fail;
        worker.postMessage(source);
      } catch {
        fail();
      }
    });
  /** A list of documents gives a list of their tokens. */
  function lex(source: string, signal: AbortSignal): Promise<Token[] | null>;
  function lex(
    sources: string[],
    signal: AbortSignal,
  ): Promise<Token[][] | null>;
  function lex(source: string | string[], signal: AbortSignal) {
    return queue(() => ask(source, signal), signal);
  }
  return lex;
}
