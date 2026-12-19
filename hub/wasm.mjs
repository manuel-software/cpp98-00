// Compile every exercise of the nine modules to WebAssembly with emscripten, so
// the runner can run the real programs in the browser, then check that each
// recorded case (tests/cases in each module repo) gives the same output.
//
//   node hub/wasm.mjs           build into web/bin/ and check every case
//   node hub/wasm.mjs --check   check only (needs a previous build)
//
// Needs em++ on PATH (emsdk). Module checkouts are found like collect.mjs does:
// ../cpp-module-0N, or $MODULES_DIR/CPP-Module-0N.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { normalise, applyFilter } from "../web/src/compare.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "web/bin");
const dirs = (n) => {
  if (n === "00") return [root];
  const base = process.env.MODULES_DIR ?? join(root, "..");
  return [join(base, `CPP-Module-${n}`), join(base, `cpp-module-${n}`)];
};
// Same warnings as the repos' Makefiles. -fwasm-exceptions: native WebAssembly
// exceptions (smaller and faster than the JavaScript fallback).
const FLAGS = ["-std=c++98", "-Wall", "-Wextra", "-Werror", "-Oz", "-fwasm-exceptions"];
const LINK = ["-sMODULARIZE=1", "-sEXPORT_NAME=Program", "-sINVOKE_RUN=0", "-sEXIT_RUNTIME=1",
  "-sFORCE_FILESYSTEM=1", "-sENVIRONMENT=worker,node", "-sALLOW_MEMORY_GROWTH=1",
  "-sEXPORTED_RUNTIME_METHODS=callMain,FS",
  // Data and stack from 1 MiB up, so addresses have 6+ hex digits and become
  // 0xADDRESS like the native recordings do.
  "-sGLOBAL_BASE=1048576"];

const checkOnly = process.argv.includes("--check");
mkdirSync(out, { recursive: true });
const require = createRequire(import.meta.url);
const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
const lines = (s) => (s ?? "").split("\n").filter((l, i, a) => !(i === a.length - 1 && l === ""));

// Run one program like the browser worker does (web/src/program.worker.ts).
async function run(js, c) {
  const Program = require(js);
  const outB = [], errB = [];
  let status = 0;
  const input = new TextEncoder().encode(c.stdin ?? "");
  let at = 0;
  const m = await Program({
    // Byte streams, not print(): print() adds a newline to an unfinished last line.
    preRun: [(mod) => mod.FS.init(() => (at < input.length ? input[at++] : null), (b) => { if (b !== null) outB.push(b); }, (b) => { if (b !== null) errB.push(b); })],
    onExit: (code) => { status = code; }, quit: (code) => { status = code; },
  });
  const text = (a) => new TextDecoder().decode(new Uint8Array(a));
  m.FS.mkdir("/work"); m.FS.chdir("/work");
  for (const [f, text] of Object.entries(c.files ?? {})) m.FS.writeFile(f, text);
  let crash = "";
  try { m.callMain(c.args); } catch (e) { if (!(e && e.name === "ExitStatus")) { crash = String(e) + "\n"; status = 134; } }
  const stdout = text(outB), stderr = text(errB) + crash;
  const produced = {};
  for (const f of Object.keys(c.produces ?? {})) try { produced[f] = m.FS.readFile(f, { encoding: "utf8" }); } catch { produced[f] = null; }
  return { stdout, stderr, status, produced };
}

let built = 0, checked = 0;
const bad = [];
for (const n of ["00", "01", "02", "03", "04", "05", "06", "07", "08"]) {
  const dir = dirs(n).find((d) => existsSync(join(d, "ex00")));
  if (!dir) throw new Error(`module ${n}: no checkout found`);
  for (const ex of readdirSync(dir).filter((e) => /^ex\d\d$/.test(e)).sort()) {
    const exDir = join(dir, ex), name = `m${n}-${ex}`, js = join(out, `${name}.js`);
    if (!checkOnly) {
      const srcs = readdirSync(exDir).filter((f) => f.endsWith(".cpp")).map((f) => join(exDir, f));
      execFileSync("em++", [...FLAGS, ...srcs, "-o", js, ...LINK], { stdio: "inherit" });
      writeFileSync(js.replace(/\.js$/, ".cjs"), readFileSync(js)); // node needs .cjs in this ESM package
      built++;
    }
    const casesDir = join(dir, "tests/cases", ex);
    if (!existsSync(casesDir)) continue;
    for (const cname of readdirSync(casesDir).sort()) {
      const cd = join(casesDir, cname);
      if (!statSync(cd).isDirectory() || !existsSync(join(cd, "stdout"))) continue;
      const files = existsSync(join(cd, "files")) ? Object.fromEntries(readdirSync(join(cd, "files")).map((f) => [f, readFileSync(join(cd, "files", f), "utf8")])) : undefined;
      const produces = existsSync(join(cd, "produces")) ? Object.fromEntries(readdirSync(join(cd, "produces")).map((f) => [f, readFileSync(join(cd, "produces", f), "utf8")])) : undefined;
      const c = { args: read(join(cd, "args")) === null ? [] : lines(read(join(cd, "args"))), stdin: read(join(cd, "stdin")) ?? undefined, files, produces };
      const r = await run(js.replace(/\.js$/, ".cjs"), c);
      const filter = read(join(cd, "filter"));
      // Emscripten is clang++ with libc++. clang++ may order unsequenced calls
      // differently from g++ (recorded as stdout.clang++), and libc++ destroys a
      // vector's elements last to first where libstdc++ goes first to last
      // (stdout.libc++). Both orders are allowed by the standard.
      const want = read(join(cd, "stdout.libc++")) ?? read(join(cd, "stdout.clang++")) ?? read(join(cd, "stdout"));
      const got = applyFilter(normalise(r.stdout), filter);
      if (process.env.RECORD_LIBCXX && got !== want) writeFileSync(join(cd, "stdout.libc++"), got);
      const why = [];
      if (got !== want) why.push("stdout");
      if (r.stderr !== (read(join(cd, "stderr.expected")) ?? "")) why.push("stderr");
      if (r.status !== Number(read(join(cd, "status")) ?? 0)) why.push(`status ${r.status}`);
      for (const [f, text] of Object.entries(produces ?? {})) if (r.produced[f] !== text) why.push(`file ${f}`);
      checked++;
      if (why.length) { bad.push(`${name}/${cname}: ${why.join(", ")}`); if (process.env.VERBOSE) console.log({ got, want, stderr: r.stderr }); }
    }
  }
}
console.log(`${built} programs built, ${checked} cases checked, ${bad.length} differ`);
for (const b of bad) console.log("  differs:", b);
process.exit(bad.length ? 1 : 0);
