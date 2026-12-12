/*
<MODULE_CONTRACT>
<purpose>Observe accessible Linux processes rooted in a worktree before destructive cleanup starts.</purpose>
<non-goals><item>No process killing, complete census, or exclusive ownership guarantee.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0300: retain worktrees containing observable resident processes and report scan limitations.</item></CHANGE_SUMMARY>
*/
import {readFile, readdir, readlink, realpath, stat} from "node:fs/promises";
import {join, sep} from "node:path";

export interface ResidentProcessScan {
  completeCensus: false;
  scope: "accessible-same-uid-current-proc-namespace";
  status: "observed" | "incomplete" | "unsupported";
  residents: Array<{pid: number; command: string}>;
  inaccessible: number;
  /** The running invocation and its ancestors are excluded, not proven stopped. */
  excludedAncestors: number[];
}

/** Observations only: processes can start or change cwd after this snapshot. */
export async function inspectResidentProcesses(root: string, platform = process.platform): Promise<ResidentProcessScan> {
  const result: ResidentProcessScan = {completeCensus: false, scope: "accessible-same-uid-current-proc-namespace", status: "observed", residents: [], inaccessible: 0, excludedAncestors: []};
  if (platform !== "linux") return {...result, status: "unsupported"};
  let canonical: string;
  let names: string[];
  try { canonical = await realpath(root); names = await readdir("/proc"); }
  catch { return {...result, status: "incomplete", inaccessible: 1}; }
  // A command may legitimately be invoked from its own session shell. These
  // ancestors are not background workload ownership evidence.
  let ancestor = process.pid;
  while (ancestor > 0 && !result.excludedAncestors.includes(ancestor)) {
    result.excludedAncestors.push(ancestor);
    try {
      const source = await readFile(`/proc/${ancestor}/stat`, "utf8");
      ancestor = Number(source.slice(source.lastIndexOf(")") + 2).split(" ")[1]);
    } catch { result.inaccessible++; break; }
  }
  for (const name of names.filter((value) => /^\d+$/.test(value))) {
    const pid = Number(name);
    if (result.excludedAncestors.includes(pid)) continue;
    try {
      // Other users are outside this same-user observation surface.
      if ((await stat(`/proc/${name}`)).uid !== process.getuid?.()) continue;
      const cwd = await readlink(`/proc/${name}/cwd`);
      if (cwd !== canonical && !cwd.startsWith(`${canonical}${sep}`)) continue;
      let command = "unknown";
      try { command = (await readFile(join("/proc", name, "comm"), "utf8")).trim().replace(/[\x00-\x1f\x7f]/g, "?").slice(0, 100); } catch { /* PID may have exited */ }
      result.residents.push({pid, command});
    } catch (error) {
      if (!["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) result.inaccessible++;
    }
  }
  if (result.inaccessible) result.status = "incomplete";
  result.residents.sort((a, b) => a.pid - b.pid);
  return result;
}

export function residentProcessRefusal(scan: ResidentProcessScan): string | null {
  return scan.residents.length ? `resident processes observed: ${scan.residents.map((p) => `${p.pid} (${p.command})`).join(", ")}; inspect them and stop or move them if appropriate, then retry; scan status ${scan.status}, not an exclusive process census` : null;
}
