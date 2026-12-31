// Asks the server, relative to the folder's own address, which ends in a slash.

import type { Kind } from "./fresh.ts";
import {
  type Facts,
  type List,
  parseError,
  parseFacts,
  parseList,
  parseVersions,
  type Versions,
} from "./model.ts";

/** Above the server's own limits: 10 s of waiting for a turn, 30 s of git. */
export const ANSWER_TIME = 45_000;
/** How long after a `busy` answer the one further try is made. */
export const BUSY_WAIT = 1500;

const STOPPED =
  "Branchpeek is not running. Start it again with `branchpeek` in the folder and open the new address.";
const SLOW = "The server did not answer in time. Reload to try again.";
const MALFORMED =
  "The server's answer could not be understood. Reload; if that does not help, start Branchpeek again.";
const GONE =
  "This address no longer works. Run `branchpeek` in the folder again and open the new address.";

/** An error whose message is a sentence for the person looking. */
export class Failure extends Error {
  kind: Kind;
  constructor(kind: Kind, message: string) {
    super(message);
    this.kind = kind;
  }
}

async function once(route: string, signal?: AbortSignal): Promise<unknown> {
  const limit = AbortSignal.timeout(ANSWER_TIME);
  const lost = (otherwise: Failure) => {
    if (signal?.aborted) return new Failure("aborted", "");
    return limit.aborted ? new Failure("slow", SLOW) : otherwise;
  };
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(route, {
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
  } catch {
    throw lost(new Failure("unreachable", STOPPED));
  }
  // The server answers this only to an address it does not know.
  if (response.status === 404) throw new Failure("gone", GONE);
  try {
    body = await response.json();
  } catch {
    throw lost(new Failure("malformed", MALFORMED));
  }
  if (response.ok) return body;
  const error = understood(() => parseError(body));
  throw new Failure(error.error, error.message);
}

function understood<T>(parse: () => T): T {
  try {
    return parse();
  } catch {
    throw new Failure("malformed", MALFORMED);
  }
}

async function ask(route: string, signal?: AbortSignal): Promise<unknown> {
  try {
    return await once(route, signal);
  } catch (error) {
    if (!(error instanceof Failure) || error.kind !== "busy") throw error;
  }
  await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT));
  if (signal?.aborted) throw new Failure("aborted", "");
  return once(route, signal);
}

export async function getFacts(signal?: AbortSignal): Promise<Facts> {
  const answer = await ask("facts", signal);
  return understood(() => parseFacts(answer));
}

export async function getList(
  route: string,
  signal?: AbortSignal,
): Promise<List> {
  const answer = await ask(route, signal);
  return understood(() => parseList(answer));
}

export async function getVersions(
  snapshot: number,
  number: number,
  signal?: AbortSignal,
): Promise<Versions> {
  const answer = await ask(`file/${snapshot}/${number}`, signal);
  return understood(() => parseVersions(answer));
}

/**
 * Why the picture at `route` did not load. Throws when it is not a matter of
 * that picture.
 */
export async function whyNoPicture(
  route: string,
  signal: AbortSignal,
): Promise<"broken" | "too_large" | "too_complex" | "busy"> {
  const limit = AbortSignal.timeout(ANSWER_TIME);
  const lost = () => {
    if (signal.aborted) return new Failure("aborted", "");
    return limit.aborted
      ? new Failure("slow", SLOW)
      : new Failure("unreachable", STOPPED);
  };
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(route, {
      signal: AbortSignal.any([signal, limit]),
    });
    // The bytes came, or there is no picture there.
    if (response.ok || response.status === 404) {
      await response.body?.cancel();
      return "broken";
    }
    body = await response.json();
  } catch {
    throw lost();
  }
  const code = (body as { error?: unknown } | null)?.error;
  if (code === "too_large" || code === "too_complex") return code;
  const error = understood(() => parseError(body));
  if (error.error === "busy") return "busy";
  throw new Failure(error.error, error.message);
}

export function failureOf(error: unknown): Failure {
  return error instanceof Failure
    ? error
    : new Failure(
        "failed",
        "Something went wrong while showing the answer. Reload the page.",
      );
}
