import { expect, test, type Page } from "@playwright/test";

/** The server draws the page before its buttons work; this status appears once they do. */
const ready = (page: Page) => expect(page.locator(".save-status")).toContainText("Local demo saved");

test("browser remembers the three main workspace views", async ({ page }) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await ready(page);
  await page.getByRole("button", { name: "Show calendar view" }).click();
  await page.reload();
  await ready(page);
  await expect(page.locator(".calendar-view")).toBeVisible();
  await page.getByLabel("Open appearance settings").click();
  await Promise.all([
    page.waitForEvent("framenavigated", frame => frame === page.mainFrame()),
    page.getByRole("button", { name: "Sign out", exact: true }).click(),
  ]);
  await ready(page);
  await expect(page.locator(".calendar-view")).toBeVisible();
  await page.getByRole("button", { name: "Open command deck overview" }).click();
  await expect(page.getByRole("dialog", { name: "Command deck overview" })).toBeVisible();
  await page.reload();
  await ready(page);
  await expect(page.getByRole("dialog", { name: "Command deck overview" })).toBeVisible();
  await page.getByRole("button", { name: "Close command deck" }).click();
  await page.getByRole("button", { name: "Show board view" }).click();
  await page.reload();
  await ready(page);
  await expect(page.locator(".board-scroll")).toBeVisible();
  await expect(page.locator(".calendar-view")).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Command deck overview" })).toHaveCount(0);
});
