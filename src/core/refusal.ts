import type { ExitSlug } from "./exit-codes.ts";

/** What a refusal carries besides its cause. */
export interface RefusalOptions extends ErrorOptions {
  /** Why it exits non-zero, which sets the CLI's exit status (exit-codes.ts). Defaults to `refused`. */
  code?: ExitSlug;
  /** The fix, or the command to run: one imperative sentence. */
  hint?: string;
}

/**
 * A refusal: an operation core will not perform because it would damage the store
 * or lose someone's work, or because what it was given is wrong or does not exist
 * (ADR 0002, docs/adr/0002-refuse-or-degrade-never-crash.md). Its message is the
 * cause; its hint, when it has one, says what to do next. Each surface catches it
 * once: the CLI prints the cause and the hint on two lines and exits with its
 * code's status, MCP returns `refusalText` as an error result.
 */
export class RefusalError extends Error {
  readonly code: ExitSlug;
  readonly hint: string | undefined;

  constructor(message: string, options: RefusalOptions = {}) {
    const { code = "refused", hint, ...errorOptions } = options;
    super(message, errorOptions);
    this.name = "RefusalError";
    this.code = code;
    this.hint = hint;
  }
}

/** A refusal as one text, the cause then the hint: what MCP returns. */
export function refusalText({ message, hint }: RefusalError): string {
  return hint === undefined ? message : `${message}. ${hint}`;
}

/** `clause` as the start of a sentence. */
export function capitalize(clause: string): string {
  return clause.charAt(0).toUpperCase() + clause.slice(1);
}

/**
 * The refusal of writing mdmem's value at `key` in `file`, which already holds a
 * value that is not mdmem's: overwriting it would lose the user's entry. `fix`
 * says how to make room for mdmem's.
 */
export function heldKeyRefusal(
  file: string,
  key: string,
  fix: string
): RefusalError {
  return new RefusalError(
    `${file}: ${key} holds a value that is not mdmem's, so mdmem will not overwrite it`,
    { hint: `${capitalize(fix)}, then run the command again.` }
  );
}
