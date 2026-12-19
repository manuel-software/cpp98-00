// Collect the nine module repos into the hub: exercise sources and the cases
// recorded by each repo's tests/run.sh (checked in CI against the real binaries).
//
//   node hub/collect.mjs            reads ../cpp-module-0N (or $MODULES_DIR/CPP-Module-0N)
//
// Writes web/src/data.gen.json (the runner) and docs/module-NN.mdx (one page per module).
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const meta = JSON.parse(readFileSync(join(root, "hub/modules.json"), "utf8"));
const owner = "mlrcbsousa";
const dirs = (n) => {
  if (n === "00") return [root];
  const base = process.env.MODULES_DIR ?? join(root, "..");
  return [join(base, `CPP-Module-${n}`), join(base, `cpp-module-${n}`)];
};
const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
const lines = (s) => (s ?? "").split("\n").filter((l, i, a) => !(i === a.length - 1 && l === ""));
const nameOf = (mk) => (mk.match(/^NAME\s*:?=\s*(\S+)/m) ?? [])[1] ?? "a.out";
const SOURCE = /\.(cpp|hpp|tpp)$/;

const data = { modules: {} };
for (const [n, m] of Object.entries(meta)) {
  const dir = dirs(n).find((d) => existsSync(join(d, "ex00")));
  if (!dir) throw new Error(`module ${n}: no checkout found (${dirs(n).join(", ")})`);
  const repo = `${owner}/CPP-Module-${n}`;
  const exercises = {};
  for (const ex of readdirSync(dir).filter((e) => /^ex\d\d$/.test(e)).sort()) {
    const exDir = join(dir, ex);
    const files = {};
    for (const f of readdirSync(exDir).filter((f) => SOURCE.test(f) || f === "Makefile").sort((a, b) => order(a) - order(b) || a.localeCompare(b)))
      files[f] = stripHeader(readFileSync(join(exDir, f), "utf8"));
    const cases = [];
    const casesDir = join(dir, "tests/cases", ex);
    if (existsSync(casesDir))
      for (const c of readdirSync(casesDir).sort()) {
        const cd = join(casesDir, c);
        if (!statSync(cd).isDirectory() || !existsSync(join(cd, "stdout"))) continue;
        const produced = existsSync(join(cd, "produces")) ? Object.fromEntries(readdirSync(join(cd, "produces")).map((f) => [f, readFileSync(join(cd, "produces", f), "utf8")])) : undefined;
        const given = existsSync(join(cd, "files")) ? Object.fromEntries(readdirSync(join(cd, "files")).map((f) => [f, readFileSync(join(cd, "files", f), "utf8")])) : undefined;
        cases.push({
          name: c,
          args: read(join(cd, "args")) === null ? [] : lines(read(join(cd, "args"))),
          stdin: read(join(cd, "stdin")) ?? undefined,
          stdout: read(join(cd, "stdout")),
          stderr: read(join(cd, "stderr.expected")) ?? "",
          status: Number(read(join(cd, "status")) ?? 0),
          filtered: existsSync(join(cd, "filter")) || undefined,
          // For the live run in the browser (WebAssembly, built by hub/wasm.mjs):
          // the sed filter its output goes through, and the output expected from
          // clang++ with libc++ where that differs from the g++ recording.
          filter: read(join(cd, "filter")) ?? undefined,
          wasm: read(join(cd, "stdout.libc++")) ?? read(join(cd, "stdout.clang++")) ?? undefined,
          files: given, produces: produced,
        });
      }
    const info = m.exercises[ex] ?? { title: ex, about: "" };
    exercises[ex] = { ...info, bin: nameOf(files.Makefile ?? ""), files, cases };
  }
  data.modules[n] = { title: m.title, summary: m.summary, repo, exercises };
}
// The school's file header (11 lines of ASCII art, author and dates) is noise
// in the runner: drop it from what is shown.
function stripHeader(src) {
  return src
    .replace(/^\/\* \*{60,} \*\/\n(?:\/\*.*\*\/\n)*?\/\* \*{60,} \*\/\n\n?/, "")
    .replace(/^# \*{60,} #\n(?:#.*#\n)*?# \*{60,} #\n\n?/, "");
}
function order(f) { return f === "main.cpp" ? 0 : f.endsWith(".hpp") ? 1 : f.endsWith(".tpp") ? 2 : f.endsWith(".cpp") ? 3 : 4; }

writeFileSync(join(root, "web/src/data.gen.json"), JSON.stringify(data));

// ---- docs pages ----------------------------------------------------------
const esc = (s) => s.replace(/[<>{}]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "{": "&#123;", "}": "&#125;" })[c]);
const q = (a) => (a === "" ? "''" : /^[\w./,+-]+$/.test(a) ? a : `"${a.replace(/(["\\$`])/g, "\\$1")}"`);
const fence = (s) => "```text\n" + s.replace(/\n$/, "") + "\n```";
let total = 0;
for (const [n, m] of Object.entries(data.modules)) {
  const out = [];
  out.push("---", `title: "Module ${n}: ${m.title}"`, `description: "${m.summary.replace(/"/g, "'")}"`, "---", "");
  out.push(esc(m.summary), "");
  out.push(`Source: [${m.repo}](https://github.com/${m.repo}). Every exercise builds on its own with \`make\` in its folder; \`tests/run.sh\` builds each one with sanitizers and checks the runs below.`, "");
  out.push("```bash", `git clone https://github.com/${m.repo}.git && cd CPP-Module-${n}`, "make            # every exercise", "make test       # recorded runs, under AddressSanitizer and UBSan", "```", "");
  for (const [ex, e] of Object.entries(m.exercises)) {
    total++;
    out.push(`## ${ex} · ${esc(e.title)}`, "", esc(e.about), "");
    const src = Object.keys(e.files).filter((f) => f !== "Makefile");
    out.push(`Files: ${src.map((f) => `[\`${f}\`](https://github.com/${m.repo}/blob/main/${ex}/${f})`).join(", ")}. [Open in the runner](/demo/#${n}/${ex}).`, "");
    for (const c of e.cases.slice(0, 2)) {
      let shown = `$ ./${e.bin}${c.args.map((a) => " " + q(a)).join("")}${c.stdin ? " < input" : ""}\n` + c.stdout + c.stderr;
      const ls = shown.split("\n");
      if (ls.length > 40) shown = ls.slice(0, 36).join("\n") + `\n… ${ls.length - 36} more lines in the runner`;
      if (e.cases.length > 1) out.push(`**${c.name}**`, "");
      out.push(fence(shown), "");
    }
    if (e.cases.length > 2) out.push(`${e.cases.length - 2} more recorded runs in the [runner](/demo/#${n}/${ex}).`, "");
  }
  writeFileSync(join(root, `docs/module-${n}.mdx`), out.join("\n"));
}
console.log(`collected ${Object.keys(data.modules).length} modules, ${total} exercises`);
