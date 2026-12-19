// The runner: pick a module, an exercise and a recorded run; replay its output
// next to the source. Data comes from hub/collect.mjs (data.gen.json), which
// reads each module's sources and the cases its tests/run.sh checks in CI.
import raw from "./data.gen.json";
import { highlight } from "./highlight";

type Case = { name: string; args: string[]; stdin?: string; stdout: string; stderr: string; status: number; filtered?: boolean; files?: Record<string, string>; produces?: Record<string, string> };
type Exercise = { title: string; about: string; bin: string; files: Record<string, string>; cases: Case[] };
type Module = { title: string; summary: string; repo: string; exercises: Record<string, Exercise> };
const data = raw as { modules: Record<string, Module> };

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const el = (tag: string, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const quote = (a: string) => (a === "" ? "''" : /^[\w./,+-]+$/.test(a) ? a : `"${a.replace(/(["\\$`])/g, "\\$1")}"`);

const state = { mod: "00", ex: "ex00", run: 0, file: "" };
let timer = 0;

function chips(container: HTMLElement, items: [string, string, string?][], current: string, pick: (id: string) => void) {
  container.querySelectorAll("button").forEach((b) => b.remove());
  for (const [id, label, title] of items) {
    const b = el("button", "chip", label) as HTMLButtonElement;
    b.setAttribute("aria-pressed", String(id === current));
    b.dataset.id = id;
    if (title) b.title = title;
    b.addEventListener("click", () => pick(id));
    container.append(b);
  }
}

const mod = () => data.modules[state.mod];
const ex = () => mod().exercises[state.ex];
const run = () => ex().cases[state.run];

function render() {
  const m = mod(), e = ex();
  chips($("#modules"), Object.entries(data.modules).map(([n, mm]) => [n, n, mm.title]), state.mod, (n) => { state.mod = n; state.ex = Object.keys(data.modules[n].exercises)[0]; state.run = 0; state.file = ""; go(); });
  chips($("#exercises"), Object.entries(m.exercises).map(([id, x]) => [id, `${id} · ${x.title}`]), state.ex, (id) => { state.ex = id; state.run = 0; state.file = ""; go(); });
  chips($("#cases"), e.cases.map((c, i) => [String(i), c.name]), String(state.run), (i) => { state.run = Number(i); go(); });
  $("#about h2").textContent = `Module ${state.mod} · ${m.title}`;
  $("#about p").textContent = `${e.title}: ${e.about}`;
  renderFiles();
  replay(false);
}

function renderFiles() {
  const e = ex(), names = Object.keys(e.files);
  if (!names.includes(state.file)) state.file = names[0];
  const bar = $("#files");
  bar.replaceChildren();
  for (const f of names) {
    const b = el("button", "", f) as HTMLButtonElement;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(f === state.file));
    b.addEventListener("click", () => { state.file = f; renderFiles(); });
    bar.append(b);
  }
  const code = $("#code");
  code.replaceChildren(...highlight(e.files[state.file], state.file === "Makefile"));
  code.setAttribute("aria-label", `${state.file} source`);
}

// Terminal lines: command, input, output (one line at a time when animated).
function lines(): [string, string][] {
  const e = ex(), c = run();
  const out: [string, string][] = [];
  const given = c.files ? Object.keys(c.files) : [];
  for (const f of given) out.push(["dim", `$ cat ${f}`], ...c.files![f].replace(/\n$/, "").split("\n").map((l): [string, string] => ["dim", l]));
  out.push(["cmd", `$ ./${e.bin}${c.args.map((a) => " " + quote(a)).join("")}${c.stdin ? " <<'EOF'" : ""}`]);
  if (c.stdin) out.push(...c.stdin.replace(/\n$/, "").split("\n").map((l): [string, string] => ["in", l]), ["in", "EOF"]);
  if (c.stdout) out.push(...c.stdout.replace(/\n$/, "").split("\n").map((l): [string, string] => ["", l]));
  if (c.stderr) out.push(...c.stderr.replace(/\n$/, "").split("\n").map((l): [string, string] => ["err", l]));
  for (const [f, body] of Object.entries(c.produces ?? {})) out.push(["cmd", `$ cat ${f}`], ...body.replace(/\n$/, "").split("\n").map((l): [string, string] => ["", l]));
  out.push(["dim", `exit ${c.status}`]);
  return out;
}

function replay(animate: boolean) {
  clearTimeout(timer);
  const term = $("#term"), ls = lines(), c = run();
  term.replaceChildren();
  term.dataset.done = "no";
  const notes: string[] = [];
  if (c.filtered) notes.push("timestamps or random choices are normalised in the recording");
  if (/0xADDRESS/.test(c.stdout)) notes.push("addresses change every run, so they are recorded as 0xADDRESS");
  $("#note").textContent = notes.length ? `Note: ${notes.join("; ")}.` : "";
  let i = 0;
  const step = () => {
    const n = animate ? Math.max(1, Math.ceil(ls.length / 60)) : ls.length;
    for (let k = 0; k < n && i < ls.length; k++, i++) {
      const [cls, text] = ls[i];
      term.append(cls ? el("span", cls, text) : document.createTextNode(text), "\n");
    }
    term.scrollTop = term.scrollHeight;
    if (i < ls.length) timer = window.setTimeout(step, 30);
    else term.dataset.done = "yes";
  };
  step();
}

function go() {
  history.replaceState(null, "", `#${state.mod}/${state.ex}/${run()?.name ?? ""}`);
  render();
}

function fromHash() {
  const [m, e, c] = location.hash.slice(1).split("/");
  if (m && data.modules[m]) {
    state.mod = m;
    const exs = data.modules[m].exercises;
    state.ex = e && exs[e] ? e : Object.keys(exs)[0];
    const i = exs[state.ex].cases.findIndex((x) => x.name === c);
    state.run = i >= 0 ? i : 0;
  }
}

$("[data-run]").addEventListener("click", () => replay(true));
$("[data-all]").addEventListener("click", () => replay(false));
$("[data-share]").addEventListener("click", async () => {
  const url = location.href;
  try {
    if (navigator.share) await navigator.share({ title: document.title, url });
    else { await navigator.clipboard.writeText(url); ($("[data-share]") as HTMLButtonElement).textContent = "Copied"; }
  } catch { /* cancelled */ }
});
window.addEventListener("hashchange", () => { fromHash(); render(); });
fromHash();
render();

// Probe for the Playwright tests.
(globalThis as unknown as { runner: unknown }).runner = {
  modules: () => Object.keys(data.modules),
  count: () => Object.values(data.modules).reduce((n, m) => n + Object.keys(m.exercises).length, 0),
  text: () => $("#term").textContent ?? "",
  state: () => ({ ...state, case: run()?.name }),
};
