/*
<MODULE_CONTRACT>
<purpose>RFC-0043 synchronous business-authority resolution for flow/runtime seams that cannot await manifest IO. The authority root is the nearest enclosing forge/business@1 control plane; managed products never become their own authority root.</purpose>
<non-goals>
  <item>No lifecycle mutation and no roster targeting — async manifest.ts owns validated IO.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";

import {
  businessManifestSchema,
  businessRosterSchema,
  managedProductManifestSchema,
  standaloneProjectManifestSchema,
} from "./types.ts";

/**
 * Best-effort synchronous business-root discovery for execution seams.
 * Validation remains fail-closed in async manifest loaders; this helper only
 * decides whether an already schema-shaped control-plane declaration exists.
 */
export interface BusinessDiscovery {
  root: string | null;
  /** True when a forge.yaml on the walk could not be parsed — discovery
   * cannot prove whether the path lies inside business territory, so
   * containment decisions must treat it as inside (fail closed). */
  uncertain: boolean;
}

/** Tri-state discovery: the root when proven, plus an uncertainty marker for unparseable intermediate declarations. */
/** Physical path normalization for containment decisions: realpath when the
 * path resolves, lexical resolve otherwise — never throws. */
export function physicalPath(input: string): string {
  const resolved = path.resolve(input);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Round-2 — root shadowing: a managed product can plant a nested directory
 * carrying its own valid control-plane manifest and roster. The nearest-first
 * walk honours that nested plane as the authority for everything beneath it,
 * and with no managed declarations below, no consistency check ever fires —
 * central policy is bypassed with product-controlled files alone. Authority
 * is singular per topology: a proven control plane with ANOTHER valid
 * control-plane declaration anywhere above it is nested authority —
 * contradictory evidence, never clean. Only strictly valid second proofs
 * count; malformed noise in ancestor directories is not proof of authority
 * and must not poison legitimate single-plane topologies.
 */
/**
 * Round-3 — symlink-escape consistency: the physical walk deliberately
 * classifies by resolved location, but a product-controlled symlink inside
 * the tree can redirect a lexically-contained workspace into an external
 * attacker-shaped control plane — the physical ancestor chain then never
 * passes the central plane and the nested-authority probe is blind. The
 * lexical chain is independent evidence: when it carries a valid control
 * plane whose physical identity differs from the physically proven root,
 * the two witnesses disagree about authority — uncertain, never clean.
 * An operator alias INTO the same plane resolves to the same physical root
 * and stays consistent; lexical absence of any plane is not contradictory.
 */
function lexicalControlPlaneChain(startInput: string): string[] {
  // Every strictly valid control plane on the lexical ancestor chain, as
  // deduplicated physical identities, nearest first. A symlinked escape
  // plane shadows the central plane on the physical chain but cannot hide
  // it here: the lexical path still passes through the central root, so a
  // second authority above the nearest one is nested authority evidence.
  const planes: string[] = [];
  let dir = path.resolve(startInput);
  for (;;) {
    const forgeYaml = path.join(dir, "forge.yaml");
    try {
      const parsed = parseYaml(readFileSync(forgeYaml, "utf8")) as Record<string, unknown> | null;
      const business = parsed?.["business"];
      if (
        typeof business === "object" &&
        business !== null &&
        (business as Record<string, unknown>)["schema"] === "forge/business@1" &&
        (business as Record<string, unknown>)["role"] === "business-control-plane" &&
        businessManifestSchema.safeParse(business).success
      ) {
        let physical: string | null = null;
        try {
          physical = realpathSync(dir);
        } catch {
          physical = null;
        }
        if (physical !== null && !planes.includes(physical)) planes.push(physical);
      }
    } catch {
      // absent or unreadable — not evidence of authority on this chain
    }
    const parent = path.dirname(dir);
    if (parent === dir) return planes;
    dir = parent;
  }
}

function hasControlPlaneAncestor(startDir: string): boolean {
  let dir = path.dirname(startDir);
  for (;;) {
    const forgeYaml = path.join(dir, "forge.yaml");
    try {
      const parsed = parseYaml(readFileSync(forgeYaml, "utf8")) as Record<string, unknown> | null;
      const business = parsed?.["business"];
      if (
        typeof business === "object" &&
        business !== null &&
        (business as Record<string, unknown>)["schema"] === "forge/business@1" &&
        (business as Record<string, unknown>)["role"] === "business-control-plane" &&
        businessManifestSchema.safeParse(business).success
      ) {
        return true;
      }
    } catch {
      // absent or unreadable — not evidence of a second authority
    }
    const parent = path.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

export function businessDiscoverySync(start: string): BusinessDiscovery {
  // Symlink containment: a path outside the business tree aliasing a nested
  // workspace must not escape containment — discovery walks physical parents.
  let dir = physicalPath(start);
  let uncertain = false;
  // A valid managed-product declaration is proven evidence only as part of a
  // proof chain: it ASSERTS an enclosing control plane. When the walk never
  // finds one, the declaration is orphaned — its business-shaped intent is
  // unproven rather than clean, otherwise the declaration alone would switch
  // off central authority over its own territory (self-authority escape).
  let orphanedManaged = false;
  // RFC-0045 item 9 surface 2 — declaration-vs-topology consistency: every
  // valid managed declaration the walk passes carries a businessRoot pointer
  // ASSERTING which control plane governs it. A pointer resolving anywhere
  // other than the control plane the walk actually proves is inconsistent
  // evidence — the two witnesses disagree — so containment fails closed
  // instead of letting either one classify alone.
  // RFC-0045 item 9 residue — roster-membership consistency: the declared
  // id is captured too, so the proven control plane's roster can vouch for
  // it. A valid manifest claiming an id the roster does not carry is
  // contradictory evidence about the topology — uncertain, never clean.
  const declaredBusinessRoots: Array<{ declaredAt: string; businessRoot: string; id: string }> = [];
  for (;;) {
    const forgeYaml = path.join(dir, "forge.yaml");
    // Dangling-symlink parity: existsSync follows links, so a symlinked
    // forge.yaml whose target is dead reads as absent — yet the directory
    // entry itself is business-relevant evidence that proves nothing. lstat
    // sees the entry without following it; present-but-unreadable is uncertain.
    let dangling = false;
    try {
      lstatSync(forgeYaml);
      if (!existsSync(forgeYaml)) dangling = true;
    } catch {
      // No directory entry at all — the clean absence case.
    }
    if (dangling) {
      uncertain = true;
    } else if (existsSync(forgeYaml)) {
      let parsed: Record<string, unknown> | null = null;
      let parseable = true;
      try {
        parsed = parseYaml(readFileSync(forgeYaml, "utf8")) as Record<string, unknown> | null;
      } catch {
        parseable = false;
      }
      const business = parseable ? parsed?.["business"] : undefined;
      if (
        typeof business === "object" &&
        business !== null &&
        (business as Record<string, unknown>)["schema"] === "forge/business@1" &&
        (business as Record<string, unknown>)["role"] === "business-control-plane"
      ) {
        // Proof requires the SAME validation the strict async loader applies:
        // a control-plane block matching schema+role but failing the full
        // manifest contract (wrong mode, missing forgeVersion, extra keys)
        // is rejected by findBusinessRoot downstream, so honouring it here
        // would split the two discovery implementations — business-shaped
        // but unprovable, therefore uncertain rather than proven.
        if (businessManifestSchema.safeParse(business).success) {
          // The proven root and the declarations beneath it must agree:
          // a managed declaration naming a different businessRoot (stale,
          // moved, or planted) is contradictory evidence about the very
          // topology containment depends on — uncertain, never clean.
          for (const entry of declaredBusinessRoots) {
            // Strict physical agreement: realpath must SUCCEED for the
            // declared pointer. The lexical fallback inside physicalPath
            // normalizes unresolvable paths (`<root>/missing/..` collapses
            // to the root itself), which would treat evidence that cannot
            // physically resolve as agreement — fail closed instead.
            // Kernel-order resolution, never lexical pre-normalization:
            // path.resolve would collapse `missing/..` textually before the
            // filesystem ever sees it. Concatenation preserves the written
            // component order for realpath — though note (round-1 review)
            // libc realpath implementations may themselves collapse `..`
            // lexically in userspace, so this does not prove every textual
            // intermediate exists; the fail-closed guarantee is narrower and
            // exact: any realpath FAILURE is uncertainty, never agreement,
            // and no lexical fallback path can masquerade as physical proof.
            const declaredInput = path.isAbsolute(entry.businessRoot)
              ? entry.businessRoot
              : `${entry.declaredAt}/${entry.businessRoot}`;
            let declaredPhysical: string | null = null;
            try {
              declaredPhysical = realpathSync(declaredInput);
            } catch {
              declaredPhysical = null;
            }
            if (declaredPhysical === null || declaredPhysical !== physicalPath(dir)) {
              uncertain = true;
              break;
            }
          }
          // Roster-membership cross-check (item 9 residue): every captured
          // declaration's id must be vouched for by the proven control
          // plane's own roster — a manifest claiming membership the roster
          // does not carry is contradictory evidence even when its
          // businessRoot pointer agrees. The roster itself failing to read
          // or validate means membership is unprovable — fail closed either
          // way. Extracted entries are not membership: extraction retired
          // the product from management, so a live declaration claiming the
          // id contradicts the roster rather than being vouched by it.
          if (!uncertain && declaredBusinessRoots.length > 0) {
            const rosterRel = (business as Record<string, unknown>)["roster"];
            const rosterPath = path.join(dir, typeof rosterRel === "string" ? rosterRel : "system/products.yaml");
            let vouchedIds: Set<string> | null = null;
            try {
              // Round-0 F1 — the roster is authority evidence: it must be
              // root-owned. The schema blocks lexical traversal, but a
              // symlinked roster file can resolve outside the root, and a
              // lexically valid path inside products/ is product-controlled
              // territory — either one would let product content vouch for
              // its own membership. Require the physical resolution to stay
              // inside the proven root and outside products/.
              const rosterPhysical = realpathSync(rosterPath);
              const rootPhysical = physicalPath(dir);
              // Round-1 F1 — strict physical equality: the roster must sit
              // exactly at its declared location with no symlink components
              // anywhere in the chain, otherwise an alias elsewhere in the
              // root can masquerade as the authority copy.
              const rosterExpected = path.join(rootPhysical, (typeof rosterRel === "string" ? rosterRel : "system/products.yaml").split("/").join(path.sep));
              const aliasFree = rosterPhysical === rosterExpected;
              // Product territory is physical, not lexical: a products/<id>
              // entry may itself resolve elsewhere inside the root, so the
              // exclusion must cover every entry's physical resolution —
              // product-controlled ground never vouches for membership.
              let insideProducts = false;
              try {
                const productsDir = path.join(rootPhysical, "products");
                for (const entry of readdirSync(productsDir)) {
                  let entryPhysical: string | null = null;
                  try {
                    entryPhysical = realpathSync(path.join(productsDir, entry));
                  } catch {
                    entryPhysical = null;
                  }
                  if (
                    entryPhysical !== null &&
                    (rosterPhysical === entryPhysical || rosterPhysical.startsWith(entryPhysical + path.sep))
                  ) {
                    insideProducts = true;
                    break;
                  }
                }
                if (!insideProducts && (rosterPhysical === productsDir || rosterPhysical.startsWith(productsDir + path.sep))) {
                  insideProducts = true;
                }
              } catch {
                // products/ unreadable — the lexical containment check still applies.
                if (rosterPhysical.startsWith(path.join(rootPhysical, "products") + path.sep)) insideProducts = true;
              }
              if (!aliasFree || insideProducts) {
                vouchedIds = null;
              } else {
                const rosterParsed = businessRosterSchema.safeParse(
                  parseYaml(readFileSync(rosterPath, "utf8")),
                );
                // Round-0 F2 — parity with loadBusinessRoster validation:
                // duplicate ids and escaping product paths invalidate the
                // whole roster here exactly as the async loader rejects
                // them, otherwise discovery would honour evidence the
                // authority path itself refuses to load.
                if (rosterParsed.success) {
                  let rosterSound = true;
                  const seen = new Set<string>();
                  for (const product of rosterParsed.data.products) {
                    if (seen.has(product.id)) rosterSound = false;
                    seen.add(product.id);
                    if (path.isAbsolute(product.path) || product.path.split(/[\\/]/).includes("..")) rosterSound = false;
                  }
                  if (rosterSound) {
                    vouchedIds = new Set(
                      rosterParsed.data.products
                        .filter((product) => product.status !== "extracted")
                        .map((product) => product.id),
                    );
                  }
                }
              }
            } catch {
              vouchedIds = null;
            }
            if (vouchedIds === null) {
              uncertain = true;
            } else {
              for (const entry of declaredBusinessRoots) {
                if (!vouchedIds.has(entry.id)) {
                  uncertain = true;
                  break;
                }
              }
            }
          }
          if (hasControlPlaneAncestor(dir)) {
            uncertain = true;
          }
          // Symlink-escape consistency: the lexical ancestry is independent
          // evidence about authority. A valid control plane on the lexical
          // chain whose physical identity is NOT the physically proven root
          // means the workspace reaches two different authorities depending
          // on which chain is read — contradictory evidence, never clean.
          const lexicalChain = lexicalControlPlaneChain(start);
          // (a) cross-chain disagreement: the nearest lexical authority is
          //     not the physically proven root — two witnesses, two planes.
          // (b) lexical nesting: a second distinct authority above the
          //     nearest lexical one — the escape cannot shadow it here.
          // Round-5 boundary honesty: the lexical chain is only as
          // trustworthy as its provenance. An honest operator deceived into
          // a planted escape symlink carries the true navigation path in
          // PWD — the scenario this hardens. A same-user process controlling
          // the invocation environment can forge PWD and blind the witness,
          // but every dual-chain check is monotonic — it can only SET
          // uncertainty, never clear it — so a forged lexical view degrades
          // to the pre-hardening physical baseline rather than below it.
          // Same-user environment control is the documented workflow
          // boundary; the guard never claimed it.
          if (
            (lexicalChain.length > 0 && lexicalChain[0] !== physicalPath(dir)) ||
            lexicalChain.length > 1
          ) {
            uncertain = true;
          }
          return { root: dir, uncertain };
        }
        uncertain = true;
      }
      // Fail-closed uncertainty, in strict parity with the async loader:
      // (a) an unparseable forge.yaml proves nothing in either direction;
      // (b) a parseable document that is not a YAML mapping (null/empty,
      // scalar, sequence) is rejected by the strict loader as malformed, so
      // it cannot count as a clean non-business signal either;
      // (c) a mapping carrying ANY business key that is not a valid
      // control-plane declaration is business-shaped but unprovable (a
      // managed-product declaration or a malformed control plane — the
      // operator intended business topology). All keep the walk going so an
      // enclosing valid control plane still surfaces, but containment must
      // not treat the path as proven outside territory. A mapping without
      // the business key is the only clean non-business signal.
      const isMapping =
        parsed !== null &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        (Object.getPrototypeOf(parsed) === Object.prototype || Object.getPrototypeOf(parsed) === null);
      const carriesBusinessKey = isMapping && "business" in (parsed as Record<string, unknown>);
      // Standalone parity: a VALID forge/standalone-project@1 declaration is
      // not business-shaped uncertainty — the strict async loader skips it
      // cleanly (no error, no control-plane misread), so extraction-restored
      // standalone projects must not fail closed. An INVALID standalone-ish
      // block stays uncertain like every other unprovable business shape.
      // Valid declarations are PROVEN topology evidence, in strict parity
      // with the async loader, which skips them cleanly while walking for a
      // control plane: a valid standalone-project or managed-product block
      // is not ambiguity — it states exactly what the topology is. Only
      // business-shaped content that FAILS validation is uncertain.
      const businessBlock = (parsed as Record<string, unknown>)?.["business"];
      const validManaged =
        carriesBusinessKey &&
        typeof businessBlock === "object" &&
        businessBlock !== null &&
        (businessBlock as Record<string, unknown>)["schema"] === "forge/managed-product@1" &&
        managedProductManifestSchema.safeParse(businessBlock).success;
      const standaloneClean =
        carriesBusinessKey &&
        typeof businessBlock === "object" &&
        businessBlock !== null &&
        (businessBlock as Record<string, unknown>)["schema"] === "forge/standalone-project@1" &&
        standaloneProjectManifestSchema.safeParse(businessBlock).success;
      if (validManaged) {
        orphanedManaged = true;
        const declared = (businessBlock as Record<string, unknown>)["businessRoot"];
        if (typeof declared === "string") {
          declaredBusinessRoots.push({
            declaredAt: dir,
            businessRoot: declared,
            id: (businessBlock as Record<string, unknown>)["id"] as string,
          });
        }
      }
      if (!parseable || !isMapping || (carriesBusinessKey && !standaloneClean && !validManaged)) {
        uncertain = true;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return { root: null, uncertain: uncertain || orphanedManaged };
    dir = parent;
  }
}

export function findBusinessRootSync(start: string): string | null {
  return businessDiscoverySync(start).root;
}

export interface AuthorityRootResolution {
  /** The authority-bearing root: the enclosing business control plane when
   * proven, otherwise the repository itself (legitimate for genuinely
   * standalone checkouts). */
  root: string;
  /** False when discovery is uncertain and no control plane is proven: the
   * self-fallback may still lie inside business territory behind a malformed
   * declaration, so trust-boundary execution (verifier binaries, hooks) MUST
   * refuse rather than fall back to product-local authority. */
  containmentProven: boolean;
}

/** The authority-bearing root for a repository path, with the containment proof state trust-boundary consumers must honor. */
export function authorityRootResolutionForSync(start: string): AuthorityRootResolution {
  const discovery = businessDiscoverySync(start);
  // Containment is proven only when the evidence chain is clean end to end:
  // a malformed intermediate beneath a valid root still leaves hooks,
  // verifier binaries and push policy standing on unproven ground.
  if (discovery.root !== null) return { root: discovery.root, containmentProven: !discovery.uncertain };
  return { root: path.resolve(start), containmentProven: !discovery.uncertain };
}


/** The root-owned npm Forge binary for a managed-product path, or null when the business runtime is absent. */
export function authoritativeForgeBinaryForSync(start: string): string | null {
  const businessRoot = findBusinessRootSync(start);
  if (businessRoot === null) return null;
  const bin = path.join(businessRoot, "node_modules", ".bin", "forge");
  return existsSync(bin) ? bin : null;
}
