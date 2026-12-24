/*
<MODULE_CONTRACT>
<purpose>RFC-1580: git reads the gate needs — files and blob ids at a
revision, last commit touching a path, changed paths in a range — through
the RFC-1330 origin git port (argv exec, DNA-89).</purpose>
<non-goals>
  <item>No writes, no checkout.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0094: per-run memoised git reads (show/commitBody/merge-base/lastTouchVerifier/rfcPath listing) with unreadable memoised as unreadable; checkTarget canonicalizes interior empty and dot segments</item>
  <item>RFC-1615: close RFC-1615 round-10 counterexamples (CX-56..60)</item>
  <item>RFC-1615: close RFC-1615 round-11 counterexamples (CX-61..67)</item>
  <item>RFC-1615: close RFC-1615 round-12 counterexamples (CX-68..72)</item>
  <item>RFC-1615: wire range derivation into unreadable-reads, blob-only path reads, suppress unsupported anchor-removed</item>
  <item>RFC-1615: close RFC-1615 round-14 counterexamples — binding adds, base-side rfc namespace, governed acceptance provenance, unreadable listings</item>
  <history>RFC-1580, RFC-1615</history>
</CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";

import {
  createOriginGit,
  hasVerifierTrailers,
  type OriginGit,
} from "../../rfc/verification-origin.ts";

export class GateRepo {
  readonly git: OriginGit;
  private readonly blobCache = new Map<string, string | null>();

  /**
   * RFC-0094: per-run memo for repeated git reads. Keys carry every input of
   * the read (`${op}\0${rev-or-argv}\0${rel}`); values are the settled
   * promise so concurrent callers share one attempt. An unreadable outcome
   * is memoised as unreadable — within one run a read is never retried into
   * a different answer. Nothing persists beyond the owning gate run: the
   * repo object itself is per-run. `memoEnabled` is the RFC-0094 parity
   * escape — when false the lookup is skipped and every call executes
   * (blobCache predates the RFC and is NOT governed by the flag).
   */
  private readonly memo = new Map<string, Promise<unknown>>();
  memoEnabled = true;
  /** RFC-0094: informational counters feeding the bundle cost record. */
  readonly memoAttempts: Record<string, number> = {};
  readonly memoHits: Record<string, number> = {};

  /**
   * Run `fn` once per unique key within this repo's lifetime. The unreadable
   * flag fires inside `fn` on the single actual attempt — a memo hit returns
   * before any flagging, extending the blobCache precedent.
   */
  memoRead<T>(op: string, key: string, fn: () => Promise<T>): Promise<T> {
    const full = `${op}\0${key}`;
    if (this.memoEnabled) {
      const hitv = this.memo.get(full);
      if (hitv !== undefined) {
        this.memoHits[op] = (this.memoHits[op] ?? 0) + 1;
        return hitv as Promise<T>;
      }
    }
    this.memoAttempts[op] = (this.memoAttempts[op] ?? 0) + 1;
    const p = fn();
    if (this.memoEnabled) this.memo.set(full, p as Promise<unknown>);
    return p;
  }

  /**
   * Listing reads that returned null (spawn failure, timeout, corrupt object).
   * A failed `ls-tree`/`diff`/`grep` is NOT an empty result — mapping it to
   * `[]` silently empties the frozen set or launders foreign files through
   * `--accept-weakening`; the gate must fail closed instead
   * (RFC-1615 review CX-59/CX-60).
   */
  readonly unreadableReads: string[] = [];

  readonly root: string;

  // No parameter properties: the forge CLI runs under node's strip-only TypeScript mode.
  constructor(root: string) {
    this.root = root;
    this.git = createOriginGit(root);
  }

  /**
   * A listing read that distinguishes "empty result" from "couldn't read":
   * `okCodes` beyond 0 are successes (git grep exits 1 on zero matches — a
   * legitimate empty listing, not a failure). Failures record in
   * `unreadableReads` and return null (CX-59/60/67).
   */
  async listing(
    args: string[],
    label: string,
    okCodes: readonly number[] = [0],
  ): Promise<string | null> {
    // Byte-level UTF-8 validity: a valid U+FFFD codepoint (EF BF BD — a legal
    // filename character) decodes fine, while bytes git emitted raw that are
    // NOT valid UTF-8 can never round-trip through argv pathspecs — every
    // later `:(literal)` read misses them (CX-64/CX-72). The decoded-string
    // fallback (run-only ports) keeps the U+FFFD heuristic.
    const flag = (out: string, bytes?: Buffer): string => {
      if (bytes !== undefined) {
        const decoder = new TextDecoder("utf-8", { fatal: true });
        let off = 0;
        while (off < bytes.length) {
          const nl = bytes.indexOf(0x00, off);
          const seg = bytes.subarray(off, nl === -1 ? bytes.length : nl);
          try {
            decoder.decode(seg);
          } catch {
            this.unreadableReads.push(
              `${label}: non-UTF-8 path ${seg.toString("utf8").slice(0, 40)}`,
            );
            break;
          }
          if (nl === -1) break;
          off = nl + 1;
        }
        return out;
      }
      const bad = out.split("\0").find((l) => l.includes("�"));
      if (bad) this.unreadableReads.push(`${label}: non-UTF-8 path ${bad.slice(0, 40)}`);
      return out;
    };
    if (this.git.runExit) {
      const res = await this.git.runExit(args);
      if (res !== null && okCodes.includes(res.code)) return flag(res.stdout, res.bytes);
      this.unreadableReads.push(label);
      return null;
    }
    const out = await this.git.run(args);
    if (out === null) {
      this.unreadableReads.push(label);
      return null;
    }
    return flag(out);
  }

  /**
   * Exit-code read for commands whose nonzero status IS the verdict
   * (`merge-base --is-ancestor`: 1 = not an ancestor). `okCodes` are the
   * legitimate verdict codes; spawn failure or any other code records in
   * `unreadableReads` and returns null.
   */
  async exitCode(
    args: string[],
    label: string,
    okCodes: readonly number[] = [0],
  ): Promise<number | null> {
    // RFC-0094: only the merge-base --is-ancestor verdict read is memoised —
    // its inputs are fully named by the argv and the okCodes set, and it is
    // the one exit-code read repeated per oracle reference inside a run.
    if (args[0] === "merge-base") {
      return this.memoRead("exitCode:merge-base", `${args.join("\x1f")}\0${okCodes.join(",")}`, () =>
        this.exitCodeRaw(args, label, okCodes),
      );
    }
    return this.exitCodeRaw(args, label, okCodes);
  }

  private async exitCodeRaw(
    args: string[],
    label: string,
    okCodes: readonly number[],
  ): Promise<number | null> {
    let code: number | null;
    if (this.git.runExit) {
      code = (await this.git.runExit(args))?.code ?? null;
    } else {
      code = (await this.git.run(args)) !== null ? 0 : null;
    }
    if (code === null || !okCodes.includes(code)) {
      this.unreadableReads.push(label);
      return null;
    }
    return code;
  }

  /**
   * File content at `rev`, or null when absent. "Absent" and "unreadable"
   * are not the same: `git show` fails on a corrupt blob exactly as on a
   * missing path, but `rev-parse` resolves the tree entry without reading
   * blob bytes — an entry that exists yet cannot be shown is a corrupt
   * object, and judging it "absent" would silently inert the surface it
   * carries (RFC-1615 review CX-61/62/63).
   */
  async show(rev: string, rel: string): Promise<string | null> {
    return this.memoRead("show", `${rev}\0${rel}`, async () => {
      const out = await this.git.run(["show", `${rev}:${rel}`]);
      if (out === null && (await this.blob(rev, rel)) !== null)
        this.unreadableReads.push(`show ${rev}:${rel}`);
      return out;
    });
  }

  /**
   * Blob id of `rel` at `rev`, null when absent — or not a file. `rev-parse
   * rev:path` resolves ANY object: a directory answers its tree sha and a
   * byte compare would read the tree as "the file existed", fabricating a
   * frozen-file edit on a dir→file flip (CX-74). `ls-tree` gives the entry
   * type: only `blob` entries are files.
   */
  async blob(rev: string, rel: string): Promise<string | null> {
    const key = `${rev}:${rel}`;
    if (this.blobCache.has(key)) {
      // RFC-0094: blob is one of the memoised reads the cost record counts —
      // instrumented here rather than through memoRead because this cache
      // predates the RFC and is not governed by the parity toggle.
      this.memoHits["blob"] = (this.memoHits["blob"] ?? 0) + 1;
      return this.blobCache.get(key)!;
    }
    this.memoAttempts["blob"] = (this.memoAttempts["blob"] ?? 0) + 1;
    const out = await this.listing(
      ["ls-tree", "-z", rev, "--", `:(literal)${rel}`],
      `ls-tree ${rev}:${rel}`,
    );
    let sha: string | null = null;
    for (const line of (out ?? "").split("\0")) {
      const tab = line.indexOf("\t");
      if (tab === -1 || line.slice(tab + 1) !== rel) continue;
      const [, type, id] = line.slice(0, tab).split(" ");
      if (type === "blob" && id) sha = id;
    }
    this.blobCache.set(key, sha);
    return sha;
  }

  async files(rev: string): Promise<string[]> {
    const out = await this.listing(["ls-tree", "-r", "-z", "--name-only", rev], `ls-tree ${rev}`);
    return (out ?? "").split("\0").filter((l) => l.length > 0);
  }

  async changedPaths(base: string, head: string): Promise<string[]> {
    // --no-renames: a rename emits delete+add — the old path must stay
    // visible or a `git mv`d anchor carrier reads as untouched (CX-65).
    const out = await this.listing(
      ["diff", "--name-only", "-z", "--no-renames", `${base}..${head}`],
      `diff ${base}..${head}`,
    );
    return (out ?? "").split("\0").filter((l) => l.length > 0);
  }

  /**
   * Files containing `pattern` (fixed string) at `rev` — `git grep -l`.
   * Exit 1 (zero matches) is a valid empty listing, not a failure (CX-67).
   */
  async grepList(rev: string, pattern: string): Promise<string[]> {
    const out = await this.listing(
      ["grep", "-l", "-z", "-F", pattern, rev, "--"],
      `grep ${pattern} ${rev}`,
      [0, 1],
    );
    return (out ?? "").split("\0").filter((l) => l.length > 0);
  }

  /** Body of the last commit (≤ head) touching `rel`, or null. */
  async lastCommitBody(head: string, rel: string): Promise<{ sha: string; body: string } | null> {
    return this.memoRead("lastCommitBody", `${head}\0${rel}`, () => this.lastCommitBodyRaw(head, rel));
  }

  private async lastCommitBodyRaw(head: string, rel: string): Promise<{ sha: string; body: string } | null> {
    // `:(literal)` — a glob-metachar filename (`x[1].sh`, `*.sh`) must not
    // match sibling paths and borrow their verifier commits (RFC-1615
    // review CX-26).
    const out = await this.git.run([
      "log",
      "-1",
      "--format=%H%x1f%B",
      head,
      "--",
      `:(literal)${rel}`,
    ]);
    if (out === null) {
      // A failed log is not "path never touched" — a corrupt mid-range
      // object makes `git log` exit 128, and reading it as an empty history
      // silently denies the verifier-trailer exemption (CX-71).
      this.unreadableReads.push(`log ${rel}`);
      return null;
    }
    if (!out.includes("\x1f")) return null;
    const [sha, body] = out.split("\x1f");
    return { sha: sha!.trim(), body: body ?? "" };
  }

  /** Body of an exact commit — a failed read flags (never "no trailers"). */
  async commitBody(sha: string): Promise<string | null> {
    return this.memoRead("commitBody", sha, async () => {
      const out = await this.git.run(["log", "-1", "--format=%B", sha]);
      if (out === null) {
        this.unreadableReads.push(`log -1 ${sha}`);
        return null;
      }
      return out;
    });
  }

  /**
   * Whether the last commit touching `rel` carries the RFC-1333 verifier
   * trailer pair. `"unreadable"` distinguishes a failed `git log` (flagged in
   * `unreadableReads`) from "no verifier commit" — callers that PROMOTE on a
   * yes must not read the failure as proof (CX-71).
   */
  async lastTouchVerifier(head: string, rel: string): Promise<"yes" | "no" | "unreadable"> {
    // RFC-0094: memoise the whole verdict, not just the underlying read —
    // the "unreadable" answer is derived from the unreadableReads flag
    // delta, and a memo hit does not re-flag, so caching only the read
    // would silently decay a repeated unreadable verdict to "no".
    return this.memoRead("lastTouchVerifier", `${head}\0${rel}`, async () => {
      const before = this.unreadableReads.length;
      const last = await this.lastCommitBody(head, rel);
      if (last === null && this.unreadableReads.length > before) return "unreadable";
      return last !== null && hasVerifierTrailers(last.body) ? "yes" : "no";
    });
  }

  /**
   * Exemption check for weakening reports: an unreadable history answers
   * true — the recorded flag already refuses (CORR-GATE-01), and emitting
   * "changed without the verifier trailer pair" would fabricate a claim the
   * failed read cannot support (CX-71). Promotion paths (deriveOrigin) must
   * use `lastTouchVerifier === "yes"` instead.
   */
  async lastTouchIsVerifier(head: string, rel: string): Promise<boolean> {
    return (await this.lastTouchVerifier(head, rel)) !== "no";
  }

  async revParse(ref: string): Promise<string | null> {
    const out = await this.git.run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    const sha = out?.trim() ?? "";
    return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
  }

  async commonDir(): Promise<string | null> {
    const out = await this.git.run(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (out === null) this.unreadableReads.push("rev-parse --git-common-dir");
    return out?.trim() || null;
  }
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Path part of an RFC-1390 binding reference (`test:a/b.ts` → `a/b.ts`); null for `lint:`. */
export function checkTarget(check: string): string | null {
  const idx = check.indexOf(":");
  if (idx === -1) return null;
  const kind = check.slice(0, idx).trim();
  if (kind !== "test" && kind !== "type" && kind !== "proof") return null;
  const raw = check
    .slice(idx + 1)
    .trim()
    .replace(/^\.\//, "");
  // RFC-0094: collapse ONLY interior empty and "." segments — `a//b` and
  // `a/./b` resolve to the same OS file as `a/b` in every filesystem because
  // symlink resolution is component-by-component and empty/dot interior
  // components never change the resolution context. Everything else is
  // preserved byte-exactly: leading empty segments (absolute spellings),
  // trailing empty or dot segments (require a directory in POSIX), ".."
  // components (lexical resolution is not OS-faithful through symlinks, and
  // git's own leading-"./" relative resolution of them is preserved
  // verbatim), backslashes and significant whitespace (ordinary POSIX
  // filename characters). Non-canonical spellings then keep failing git
  // resolution exactly as before and never reach execution — fail closed.
  const segments = raw.split("/");
  // An empty/dot segment collapses only when it is truly interior: some
  // ordinary (non-empty, non-dot) segment exists both before and after it.
  // Leading and trailing runs — absolute spellings, terminal slashes and
  // terminal dots — are preserved byte-exactly.
  const ordinary = segments.map((seg) => seg !== "" && seg !== ".");
  const collapsed = segments.filter((seg, i) => {
    if (seg !== "" && seg !== ".") return true;
    return !(ordinary.slice(0, i).some(Boolean) && ordinary.slice(i + 1).some(Boolean));
  });
  // Leading "." segments are OS-insignificant everywhere (a dot component
  // never changes resolution context), so `./x` and `x` are the same file
  // and MUST share one dedupe key — except when the path carries a ".."
  // component: there git's own cwd-relative resolution of the leading-./
  // form is verdict-significant (a pre-change behavior, however questionable),
  // so the spelling is preserved byte-exactly and never canonicalized at all.
  if (collapsed.includes("..")) return raw;
  const joined = collapsed.join("/");
  return joined.replace(/^(\.\/)*/, "");
}
