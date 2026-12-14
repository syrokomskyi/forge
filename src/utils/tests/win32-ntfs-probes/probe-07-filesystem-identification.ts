/*
<MODULE_CONTRACT>
<purpose>RFC-0075 probe: what pure Node can observe to enforce the filesystem
support policy (statfs fields, path shapes, junction/UNC handling) plus
external-tool cross-checks labeling the certification-baseline volume.
node-api findings are binding-grade; external-tool findings are cross-check
only.</purpose>
<non-goals><item>No verifier code — research evidence only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0075: initial</item></CHANGE_SUMMARY>
*/
import { execFileSync } from "node:child_process";
import { statfsSync } from "node:fs";
import os from "node:os";
import { emit, makeResult, tryOp } from "./probe-kit.ts";

function external(cmd: string, args: string[]): Record<string, unknown> {
  try {
    const out = execFileSync(cmd, args, { timeout: 10_000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { available: true, output: out.slice(0, 2000) };
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    return { available: false, code: e?.code ?? null, message: String(e?.message ?? error).slice(0, 200) };
  }
}

const tmp = os.tmpdir();
const findings: Record<string, unknown> = {
  statfsTmpdir: tryOp(() => {
    const st = statfsSync(tmp);
    return { type: st.type, bsize: st.bsize, blocks: st.blocks, bfree: st.bfree, files: st.files, ffree: st.ffree };
  }),
  statfsCwd: tryOp(() => {
    const st = statfsSync(process.cwd());
    return { type: st.type, bsize: st.bsize };
  }),
  tmpdirPath: tmp,
  cwdPath: process.cwd(),
  pathShape: {
    tmpdirIsDriveLetter: /^[A-Za-z]:[\\/]/.test(tmp),
    tmpdirIsUNC: tmp.startsWith("\\\\"),
    platformSep: process.platform === "win32" ? "\\" : "/",
  },
  channelNote: "node-api findings above are binding-grade; external-tool findings below are cross-check only",
};

if (process.platform === "win32") {
  findings["ext-fsutil-volumeinfo"] = external("fsutil", ["fsinfo", "volumeinfo", tmp.slice(0, 2)]);
  findings["ext-fsinfo-ntfsinfo"] = external("fsutil", ["fsinfo", "ntfsinfo", tmp.slice(0, 2)]);
  findings["ext-getvolume"] = external("powershell.exe", [
    "-NoProfile",
    "-Command",
    `Get-Volume -DriveLetter ${tmp[0]} | Select-Object FileSystemType,FileSystemLabel,DriveType | ConvertTo-Json`,
  ]);
} else {
  findings["ext-stat-f"] = external("stat", ["-f", "-c", "%T", tmp]);
}

emit(makeResult("probe-07-filesystem-identification", 1, findings, []));
