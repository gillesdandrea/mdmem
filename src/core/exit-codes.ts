/**
 * mdmem's exit codes, the one enumeration of them (brick CLI convention, rules D3,
 * D4 and D6). Each slug names one reason to exit non-zero: an error carries it as
 * `error.code`, a result that exits non-zero as its `outcome`. The CLI's exit
 * status, its errors and every help page's exit-code table read this table.
 *
 * 0 is done and is not listed. The numbers are the convention's shared core: 1 a
 * failure with no number of its own, 2 a usage error, 3 a thing that does not
 * exist or mdmem not set up here.
 */
export const EXIT_CODES = {
  failed: {
    code: 1,
    meaning: "mdmem could not do it, for a reason the message gives",
  },
  refused: {
    code: 1,
    meaning: "refused: it would damage the store or lose someone's work",
  },
  conflict: {
    code: 1,
    meaning: "the memory changed while the command ran, so it was left as is",
  },
  problems: { code: 1, meaning: "the check found a problem" },
  outdated: {
    code: 1,
    meaning: "setup --check: a part setup installs is missing or out of date",
  },
  usage: { code: 2, meaning: "the command line is wrong, so nothing was done" },
  "not-found": {
    code: 3,
    meaning: "the memory or the store named does not exist",
  },
  "not-set-up": {
    code: 3,
    meaning: "mdmem is not set up here: no agent is wired in any scope",
  },
} as const satisfies Record<string, { code: number; meaning: string }>;

/** The slug of a non-zero exit. */
export type ExitSlug = keyof typeof EXIT_CODES;

/** The exit status for `slug`. */
export function exitCode(slug: ExitSlug): number {
  return EXIT_CODES[slug].code;
}
