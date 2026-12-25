import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ timeout: 60_000 });

/**
 * Reload on a remembered screen, hold back that screen's own code, and press
 * the mouse meanwhile. The server already drew the screen, so it must stay put.
 */
async function pressWhileLoading(page: Page, code: string, surface: string, button: string) {
  await expect(page.locator(".save-status")).toContainText("Local demo saved");
  // Chunk names are hashes, so find the screen's code by text only it contains.
  const chunk = await page.evaluate(async (text) => {
    const urls = performance.getEntriesByType("resource").map((entry) => entry.name).filter((url) => /\/_next\/static\/.*\.js/.test(url));
    const bodies = await Promise.all(urls.map(async (url) => ({ url, body: await (await fetch(url)).text() })));
    return bodies.find(({ body }) => body.includes(text))?.url;
  }, code);
  expect(chunk).toBeTruthy();
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  const held = page.waitForRequest(chunk!);
  await page.route(chunk!, async (route) => {
    await released;
    await route.continue();
  });
  await page.addInitScript((selector) => {
    const watch = window as Window & { surfaceSeen?: boolean; surfaceLost?: boolean };
    new MutationObserver(() => {
      const present = Boolean(document.querySelector(selector));
      if (present) watch.surfaceSeen = true;
      else if (watch.surfaceSeen) watch.surfaceLost = true;
    }).observe(document, { childList: true, subtree: true });
  }, surface);
  await page.reload({ waitUntil: "commit" });
  await expect(page.locator(surface)).toBeVisible();
  await held;
  const box = (await page.getByRole("button", { name: button }).boundingBox())!;
  // Everything else gets time to load, so only the held code is missing.
  await page.waitForTimeout(2_000);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { delay: 50 });
  await page.waitForTimeout(500);
  const lost = () => page.evaluate(() => Boolean((window as Window & { surfaceLost?: boolean }).surfaceLost));
  expect(await lost()).toBe(false);
  release();
  await expect(page.locator(".save-status")).toContainText("Local demo saved");
  expect(await lost()).toBe(false);
}

test("a remembered overview stays on screen when pressed while it loads", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".save-status")).toContainText("Local demo saved");
  await page.getByRole("button", { name: "Open command deck overview" }).click();
  await expect(page.locator(".deck-overlay")).toBeVisible();
  await pressWhileLoading(page, "Sticky // Command deck", ".deck-overlay", "Close command deck");
  await page.getByRole("button", { name: "Close command deck" }).click();
  await expect(page.locator(".deck-overlay")).toHaveCount(0);
});

test("a remembered calendar stays on screen when a control is pressed while it loads", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".save-status")).toContainText("Local demo saved");
  await page.getByRole("button", { name: "Show calendar view" }).click();
  await expect(page.locator(".calendar-view")).toBeVisible();
  await pressWhileLoading(page, "calendar-view-switcher", ".calendar-view", "Open command deck overview");
  await page.getByRole("button", { name: "Open command deck overview" }).click();
  await expect(page.locator(".deck-overlay")).toBeVisible();
});
