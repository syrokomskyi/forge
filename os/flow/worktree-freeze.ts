/*
<MODULE_CONTRACT>
<purpose>The worktree-freeze module captures a session content fingerprint before integration and destructive cleanup.</purpose>
<non-goals><item>No OS writer exclusion, hard lease, or atomic snapshot guarantee.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0013, F-0045: compare content before gates, merge and cleanup against the approved first-stage freeze.</item></CHANGE_SUMMARY>
*/
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import { gitEvidence } from "./git.ts";
import { isDisposableCachePath } from "./disposable-cache.ts";

/** Hash session contents, including ignored evidence; skip only Git metadata and disposable caches. */
export async function worktreeFreeze(root: string): Promise<string> {
  const hash = createHash("sha256");
  const add = (value: string | Buffer): void => {
    const bytes = typeof value === "string" ? Buffer.from(value) : value;
    hash.update(`${bytes.length}:`);
    hash.update(bytes);
  };
  const trackedResult = await gitEvidence(root, ["ls-files", "-z"]);
  if (trackedResult.exitCode !== 0) throw new Error(`tracked cache paths could not be enumerated: ${trackedResult.stderr}`);
  const trackedCaches = trackedResult.stdout.split("\0").filter((p) => isDisposableCachePath(p)).sort();
  const visitEntry = async (rel: string): Promise<void> => {
      const absolute = join(root, rel);
      const stat = await lstat(absolute);
      add(rel);
      add(String(stat.mode));
      if (stat.isSymbolicLink()) {
        add("link");
        add(await readlink(absolute));
      } else if (stat.isDirectory()) {
        add("directory");
        await visit(rel);
      } else if (stat.isFile()) {
        add("file");
        const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
          const current = await handle.stat();
          if (current.dev !== stat.dev || current.ino !== stat.ino) throw new Error(`file changed while freezing: ${rel}`);
          const content = createHash("sha256");
          for await (const chunk of handle.createReadStream({ autoClose: false })) content.update(chunk as Buffer);
          const after = await handle.stat();
          if (current.size !== after.size || current.mtimeMs !== after.mtimeMs || current.ctimeMs !== after.ctimeMs) throw new Error(`file changed while freezing: ${rel}`);
          add(content.digest());
        } finally {
          await handle.close();
        }
      } else {
        throw new Error(`unsupported filesystem entry while freezing: ${rel}`);
      }
  };
  const visit = async (relative: string): Promise<void> => {
    const dir = join(root, relative);
    const names = (await readdir(dir)).sort();
    for (const name of names) {
      const rel = relative ? `${relative}/${name}` : name;
      if ((!relative && name === ".git") || isDisposableCachePath(rel)) continue;
      await visitEntry(rel);
    }
  };
  await visit("");
  for (const rel of trackedCaches) {
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) {
      const parent = await lstat(join(root, ...parts.slice(0, i)));
      if (!parent.isDirectory() || parent.isSymbolicLink()) throw new Error(`tracked cache path has an indirect parent: ${rel}`);
    }
    await visitEntry(rel);
  }
  return hash.digest("hex");
}
