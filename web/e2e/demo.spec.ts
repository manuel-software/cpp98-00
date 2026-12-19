import { expect, test, Page } from "@playwright/test";

// The runner: data collected from all nine modules, replaying recorded runs.
type Runner = { modules(): string[]; count(): number; text(): string; state(): { mod: string; ex: string; run: number; file: string; case?: string } };
const probe = (page: Page) => ({
  modules: () => page.evaluate(() => (globalThis as unknown as { runner: Runner }).runner.modules()),
  count: () => page.evaluate(() => (globalThis as unknown as { runner: Runner }).runner.count()),
  text: () => page.evaluate(() => (globalThis as unknown as { runner: Runner }).runner.text()),
  state: () => page.evaluate(() => (globalThis as unknown as { runner: Runner }).runner.state()),
});

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  (page as unknown as { errors: string[] }).errors = errors;
});
test.afterEach(async ({ page }) => { expect((page as unknown as { errors: string[] }).errors).toEqual([]); });

test("has all nine modules and 35 exercises", async ({ page }) => {
  await page.goto("demo/");
  const r = probe(page);
  expect(await r.modules()).toEqual(["00", "01", "02", "03", "04", "05", "06", "07", "08"]);
  expect(await r.count()).toBe(35);
  await expect(page.locator("#modules button")).toHaveCount(9);
});

test("replays the megaphone with its arguments @mobile", async ({ page }) => {
  await page.goto("demo/#00/ex00/shout");
  await expect(page.locator("#term")).toContainText('$ ./megaphone "shhhhh... I think the neighbours are asleep..."');
  await expect(page.locator("#term")).toContainText("SHHHHH... I THINK THE NEIGHBOURS ARE ASLEEP...");
  await page.getByRole("button", { name: "Replay" }).click();
  await expect(page.locator("#term")).toHaveAttribute("data-done", "yes");
  await expect(page.locator("#term")).toContainText("exit 0");
});

test("search and replace shows the input file and the file it wrote", async ({ page }) => {
  await page.goto("demo/#01/ex04/replace");
  const term = page.locator("#term");
  await expect(term).toContainText("$ cat text\nhello world");
  await expect(term).toContainText("$ cat text.replace\nhello there\nthere there therely");
  await page.locator("#cases button", { hasText: "wrong-args" }).click();
  await expect(term).toContainText("exit 1");
  expect(page.url()).toContain("#01/ex04/wrong-args");
});

test("picking a module and an exercise updates the address and the source", async ({ page }) => {
  await page.goto("demo/");
  await page.locator("#modules button", { hasText: "07" }).click();
  await page.locator("#exercises button", { hasText: "ex02" }).click();
  expect(page.url()).toMatch(/#07\/ex02\//);
  await page.getByRole("tab", { name: "Array.hpp" }).click();
  await expect(page.locator("#code")).toContainText("template");
  await expect(page.locator("#code .k").first()).toBeVisible();
  await expect(page.locator("#about h2")).toHaveText("Module 07 · Templates");
});

test("addresses are shown normalised with a note", async ({ page }) => {
  await page.goto("demo/#01/ex02/run");
  await expect(page.locator("#term")).toContainText("0xADDRESS");
  await expect(page.locator("#note")).toContainText("addresses change every run");
});

test("source has no school file header", async ({ page }) => {
  for (const hash of ["#00/ex00", "#03/ex03", "#08/ex02"]) {
    await page.goto(`demo/${hash}`);
    await expect(page.locator("#code")).not.toContainText(":+:");
    await expect(page.locator("#code")).not.toContainText("By: ");
  }
});

test("version stamp", async ({ request }) => {
  const v = await (await request.get("demo/version.json")).json();
  expect(v.sha).toMatch(/^[0-9a-f]{7,40}$/);
  if (process.env.EXPECT_SHA) expect(v.sha).toBe(process.env.EXPECT_SHA);
});
