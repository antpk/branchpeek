// Asks the server, relative to the folder's own address, which ends in a slash.

import {
  type Facts,
  type List,
  parseError,
  parseFacts,
  parseList,
  parseVersions,
  type Versions,
} from "./model.ts";

/** An error whose message is a sentence for the person looking. */
export class Failure extends Error {}

async function ask(route: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(route);
  } catch {
    throw new Failure(
      "The server does not answer. Run branchpeek in this folder again.",
    );
  }
  if (response.ok) return response.json();
  let message = "This folder is not open. Run branchpeek in it, then reload.";
  try {
    message = parseError(await response.json()).message;
  } catch {
    // Not one of the server's own errors: keep the sentence above.
  }
  throw new Failure(message);
}

export async function getFacts(): Promise<Facts> {
  return parseFacts(await ask("facts"));
}

export async function getList(route: string): Promise<List> {
  return parseList(await ask(route));
}

export async function getVersions(
  snapshot: number,
  number: number,
): Promise<Versions> {
  return parseVersions(await ask(`file/${snapshot}/${number}`));
}

export function sentenceFor(error: unknown): string {
  return error instanceof Failure
    ? error.message
    : "Something went wrong while reading the answer. Reload the page.";
}
