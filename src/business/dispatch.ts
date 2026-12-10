/*
<MODULE_CONTRACT>
<purpose>RFC-0043 synchronous control-plane dispatch enforcement — decide whether a CLI invocation is inside business authority territory and refuse commands whose declared topology is unsafe or unreviewed there.</purpose>
<non-goals>
  <item>No product target resolution — require-product commands own --product semantics after dispatch admits them.</item>
  <item>No operator approval policy — topology admission is separate from mutation review.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { existsSync, readFileSync, lstatSync} from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import type { ForgeCommandDefinition } from "../types.ts";
import { physicalPath, businessDiscoverySync } from "./runtime.ts";
import { resolveCommandTopology } from "./command-topology.ts";

export interface ControlPlaneDispatchDecision {
  enforced: boolean;
  admitted: boolean;
  ruleId?: "BIZ-DISPATCH-01" | "BIZ-DISPATCH-02" | "BIZ-DISPATCH-03";
  message?: string;
  fixHint?: string;
}

function isInside(parent: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** Parse a gitdir pointer file (`gitdir: <path>`) — the only content shape
 * a worktree .git file may carry for authentication purposes. */
function readGitdirPointer(filePath: string): string | null {
  try {
    const raw = readFileSync(filePath, "utf8").trim();
    const match = /^gitdir:\s*(.+)$/.exec(raw);
    if (match === null) return null;
    return match[1].trim();
  } catch {
    return null;
  }
}

/** RFC-0045 item 9 surface 1 — a `<id>@…` directory name is a CLAIM, not
 * evidence: anything planted inside products/ could wear it and switch off
 * enforcement exactly where unreviewed topology would then live. Session
 * territory requires the authenticated bidirectional git-worktree linkage:
 * the candidate's `.git` file points into the product's `.git/worktrees/`
 * metadata, and that metadata links BACK at the candidate. The back-link
 * half lives inside git-metadata authority, so a planted directory cannot
 * forge it without already owning the product's .git — at which point no
 * filesystem boundary was ever going to hold. The linkage is filesystem
 * evidence rather than a `git worktree list` registration query (the
 * classification path is synchronous), so a hand-crafted bidirectional pair
 * written directly into .git/worktrees would authenticate without git ever
 * registering the worktree — accepted, because writing there already
 * requires exactly the git-metadata ownership the threat model excludes. A full clone (`.git` directory)
 * is not a session worktree and never authenticates.
 *
 * Accepted residual (round-0 F3, scope limit): authentication is a point-in-
 * time filesystem read; a concurrent writer already able to rewrite the
 * candidate's `.git` between classification and command execution races any
 * read-based check, and no user-space re-read closes that window — the same
 * asymptotic class as the POSIX lock evidence in the decision-record design.
 * The enforcement model assumes the operator-controlled machine is not under
 * active concurrent attack within the products/ tree; the guarantee made
 * here is that STATIC planted evidence cannot authenticate. */
function authenticateSessionWorktree(productRootInput: string, candidateInput: string): boolean {
  const productRoot = physicalPath(productRootInput);
  const candidate = physicalPath(candidateInput);
  try {
    // The candidate's .git must be a regular FILE — a directory means full
    // clone, and a SYMLINK means borrowed identity: existsSync/readFileSync
    // follow links, so a symlinked .git would authenticate with the TARGET's
    // genuine linkage while the planted directory wears the session's name.
    // lstat sees the entry itself; parent-directory symlinks stay legitimate
    // (physicalPath canonicalizes them), the final component may not be one.
    const dotGit = path.join(candidate, ".git");
    let stat;
    try {
      stat = lstatSync(dotGit);
    } catch {
      return false;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    const forward = readGitdirPointer(dotGit);
    if (forward === null) return false;
    const metaDir = physicalPath(path.resolve(candidate, forward));
    // The metadata target must live inside the product's own .git/worktrees —
    // a pointer anywhere else is not this product's session machinery.
    const worktreesRoot = path.join(productRoot, ".git", "worktrees");
    if (!isInside(worktreesRoot, metaDir)) return false;
    // The authenticated half: the back-link inside git metadata must name
    // this candidate's .git — physically, or a symlinked alias misclassifies.
    // Format honesty: the metadata gitdir file is a BARE path (no `gitdir:`
    // prefix) — that is git's own layout, unlike the worktree's .git file.
    let backLink: string;
    try {
      backLink = readFileSync(path.join(metaDir, "gitdir"), "utf8").trim();
    } catch {
      return false;
    }
    if (backLink === "") return false;
    const backTarget = physicalPath(path.resolve(metaDir, backLink));
    return backTarget === physicalPath(dotGit);
  } catch {
    return false;
  }
}

/**
 * Return true when cwd belongs to a managed product checkout or one of its
 * governed `<id>@…` session worktrees. Session worktrees are siblings of the
 * primary product materialization, not children of its roster path.
 */
function insideManagedProductTerritory(businessRoot: string, cwdInput: string): boolean {
  // discovery roots are physical — classify against the physical cwd too,
  // or a symlinked alias of a product path misclassifies containment.
  const cwd = physicalPath(cwdInput);
  const forgeYaml = path.join(businessRoot, "forge.yaml");
  try {
    const doc = parseYaml(readFileSync(forgeYaml, "utf8")) as { business?: { roster?: unknown } } | null;
    const rosterRel = typeof doc?.business?.roster === "string" ? doc.business.roster : "system/products.yaml";
    const rosterPath = path.join(businessRoot, rosterRel);
    if (!existsSync(rosterPath)) return false;
    const roster = parseYaml(readFileSync(rosterPath, "utf8")) as {
      products?: Array<{ id?: unknown; path?: unknown; status?: unknown }>;
    } | null;
    for (const product of roster?.products ?? []) {
      if (product.status === "extracted" || typeof product.id !== "string" || typeof product.path !== "string") continue;
      // Roster paths are evidence, not instructions: an entry resolving to
      // the business root itself (".") or outside the products/ territory
      // would classify central ground as product territory and switch off
      // enforcement where it matters most. Malformed entries prove nothing
      // and never classify.
      const productRoot = path.resolve(businessRoot, product.path);
      const productsDir = path.resolve(businessRoot, "products");
      if (!isInside(productsDir, productRoot)) continue;
      if (isInside(productRoot, cwd)) return true;
      const rel = path.relative(path.resolve(businessRoot, "products"), path.resolve(cwd));
      const first = rel.split(path.sep)[0] ?? "";
      // The name is only the claim — authenticate the bidirectional worktree
      // linkage before any territory classification follows from it.
      if (!rel.startsWith("..") && first.startsWith(`${product.id}@`)) {
        const candidate = path.join(path.resolve(businessRoot, "products"), first);
        if (isInside(candidate, cwd) && authenticateSessionWorktree(productRoot, candidate)) return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Control-plane enforcement applies in the authority root and in root-owned
 * territory outside managed products. It deliberately does not apply inside
 * managed product checkouts or their session worktrees.
 */
export function controlPlaneEnforcementActive(cwd: string): boolean {
  // Fail-closed admission: uncertainty means the workspace may lie inside
  // business territory behind a malformed declaration — enforcement must
  // apply rather than admit unreviewed topology. A genuinely standalone
  // workspace carries no business-shaped evidence and stays unenforced.
  const discovery = businessDiscoverySync(cwd);
  // Any uncertainty — with or without a proven enclosing root — activates
  // enforcement: the managed-product classification itself is built on the
  // same workspace evidence that failed validation, so it cannot be trusted
  // to admit unreviewed or denied topology.
  if (discovery.uncertain) return true;
  if (discovery.root === null) return false;
  return !insideManagedProductTerritory(discovery.root, cwd);
}

/** Fail-closed topology admission for a command about to execute in business authority territory. */
export function admitControlPlaneCommand(
  command: ForgeCommandDefinition,
  flags: Record<string, unknown>,
  cwd: string,
): ControlPlaneDispatchDecision {
  if (!controlPlaneEnforcementActive(cwd)) return { enforced: false, admitted: true };
  const topology = resolveCommandTopology(command.name, command.topology);
  if (topology.controlPlane === "allow") return { enforced: true, admitted: true };
  if (topology.controlPlane === "require-product") {
    if (typeof flags["product"] === "string" && flags["product"].length > 0) {
      return { enforced: true, admitted: true };
    }
    return {
      enforced: true,
      admitted: false,
      ruleId: "BIZ-DISPATCH-01",
      message: `${command.name} requires --product <id> in business control-plane territory`,
      fixHint: topology.reason ?? "pass --product <id> naming an active product in system/products.yaml",
    };
  }
  if (topology.controlPlane === "deny") {
    return {
      enforced: true,
      admitted: false,
      ruleId: "BIZ-DISPATCH-02",
      message: `${command.name} is refused in business control-plane territory`,
      fixHint: topology.reason ?? "run the command inside the owning product workspace or repair its business topology first",
    };
  }
  return {
    enforced: true,
    admitted: false,
    ruleId: "BIZ-DISPATCH-03",
    message: `${command.name} has no reviewed business control-plane topology`,
    fixHint: topology.reason ?? "declare and review the command topology before running it at the authority root",
  };
}
