import packageJson from "../../package.json" with { type: "json" };

// Defined by scripts/build.ts; absent when mdmem runs from source.
declare const MDMEM_COMMIT: string | undefined;
declare const MDMEM_BUILD_DATE: string | undefined;

/** The version package.json declares, and the commit and date of the build: null when this is not a build. */
export interface VersionInfo {
  version: string;
  commit: string | null;
  built: string | null;
}

export function versionInfo(): VersionInfo {
  return {
    version: packageJson.version,
    commit: typeof MDMEM_COMMIT === "string" ? MDMEM_COMMIT : null,
    built: typeof MDMEM_BUILD_DATE === "string" ? MDMEM_BUILD_DATE : null,
  };
}

/** The line `--version` and `-V` print: `mdmem <semver> (<commit> <build date>)`, each `unknown` when this is not a build. */
export function versionLine(): string {
  const { version, commit, built } = versionInfo();
  return `mdmem ${version} (${commit ?? "unknown"} ${built ?? "unknown"})`;
}
