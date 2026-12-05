import packageJson from "../../package.json" with { type: "json" };

// Defined by scripts/build.ts; absent when mdmem runs from source.
declare const MDMEM_COMMIT: string | undefined;
declare const MDMEM_BUILD_DATE: string | undefined;

/** A value the build defined, or `unknown` when this is not a build. */
const UNKNOWN = "unknown";

/** The line `--version` and `-V` print: `mdmem <semver> (<commit> <build date>)`. */
export function versionLine(): string {
  const commit = typeof MDMEM_COMMIT === "string" ? MDMEM_COMMIT : UNKNOWN;
  const date =
    typeof MDMEM_BUILD_DATE === "string" ? MDMEM_BUILD_DATE : UNKNOWN;
  return `mdmem ${packageJson.version} (${commit} ${date})`;
}
