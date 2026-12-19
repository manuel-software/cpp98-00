import { expect, test, Page } from "@playwright/test";

// The live Run: the real programs, compiled to WebAssembly by hub/wasm.mjs,
// run in a worker. With the recorded arguments and input every run must give
// the recorded output (the same check as each module's tests/run.sh).
type Runner = { cases(): string[]; split(s: string): string[]; result(): { kind: string; text: string } };
const runner = (page: Page) => ({
  cases: () => page.evaluate(() => (globalThis as unknown as { runner: Runner }).runner.cases()),
  split: (s: string) => page.evaluate((s) => (globalThis as unknown as { runner: Runner }).runner.split(s), s),
});

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  (page as unknown as { errors: string[] }).errors = errors;
});
test.afterEach(async ({ page }) => { expect((page as unknown as { errors: string[] }).errors).toEqual([]); });

const result = (page: Page) => page.locator("#result");

test("every recorded run reproduces in the browser", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto("demo/");
  const cases = await runner(page).cases();
  expect(cases.length).toBeGreaterThanOrEqual(66);
  const bad: string[] = [];
  for (const c of cases) {
    await page.goto(`demo/#${c}`);
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(result(page)).not.toHaveAttribute("data-result", /^(running|)$/, { timeout: 15_000 });
    const kind = await result(page).getAttribute("data-result");
    if (kind !== "match") bad.push(`${c}: ${kind} ${await result(page).textContent()}`);
  }
  expect(bad).toEqual([]);
});

test("runs the megaphone with my own arguments @mobile", async ({ page }) => {
  await page.goto("demo/#00/ex00/shout");
  const args = page.locator("#args");
  await expect(args).toHaveValue('"shhhhh... I think the neighbours are asleep..."');
  await args.fill("hello 'small world'"); // megaphone joins its arguments with no space
  await args.press("Enter");
  await expect(result(page)).toHaveAttribute("data-result", "ran");
  await expect(page.locator("#term")).toContainText("$ ./megaphone hello \"small world\"\nHELLOSMALL WORLD\nexit 0");
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(args).toHaveValue('"shhhhh... I think the neighbours are asleep..."');
  await expect(page.locator("#term")).toContainText("SHHHHH");
});

test("standard input goes to the program", async ({ page }) => {
  await page.goto("demo/#00/ex01");
  await page.locator("#args").fill("");
  await page.locator("#stdin").fill("ADD\nAda\nLovelace\nada\n555\nnone\nSEARCH\n0\nEXIT\n");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(result(page)).toHaveAttribute("data-result", "ran");
  await expect(page.locator("#term")).toContainText("Lovelace");
  await expect(page.locator("#term")).toContainText("exit 0");
});

test("a program that writes a file shows it", async ({ page }) => {
  await page.goto("demo/#01/ex04/replace");
  await page.locator("#args").fill("text world planet");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(result(page)).toHaveAttribute("data-result", "ran");
  await expect(page.locator("#term")).toContainText("$ cat text.replace\nhello planet");
});

test("arguments split like a shell", async ({ page }) => {
  await page.goto("demo/");
  const s = runner(page).split;
  expect(await s(`a "b c" 'd e' f\\ g "" ''`)).toEqual(["a", "b c", "d e", "f g", "", ""]);
  expect(await s(`"say \\"hi\\"" \\$x`)).toEqual(['say "hi"', "$x"]);
  expect(await s("  ")).toEqual([]);
});

test("inputs do not zoom on phones @mobile", async ({ page }) => {
  await page.goto("demo/#00/ex01");
  for (const id of ["#args", "#stdin"]) {
    const size = await page.locator(id).evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    expect(size).toBeGreaterThanOrEqual(16);
  }
});
