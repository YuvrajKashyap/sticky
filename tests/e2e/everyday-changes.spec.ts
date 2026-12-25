import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".save-status")).toContainText("Local demo saved");
});

test("Ctrl+Z steps back through several completions, newest first", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "keyboard shortcut");
  const active = page.getByRole("region", { name: "Active tasks" });
  const titles = ["Clear the capture tray", "Tighten the details panel", "Review the launch checklist"];
  await page.locator("button.list-tab", { hasText: "reminders" }).click();
  // A task with open subtasks stays on the board for them, so finish that step first.
  await page.getByRole("button", { name: "Complete subtask: Pull one priority to the top", exact: true }).first().click();
  for (const title of titles) {
    await page.getByRole("button", { name: `Complete ${title}`, exact: true }).click();
    await expect(active.getByRole("button", { name: `Complete ${title}`, exact: true })).toHaveCount(0);
  }
  await page.locator("body").press("Escape");
  for (const title of [...titles].reverse()) {
    await page.keyboard.press("Control+z");
    await expect(active.getByRole("button", { name: `Complete ${title}`, exact: true })).toBeVisible();
  }
});

test("deleting a repeating task asks about today or for good", async ({ page }) => {
  const card = page.locator(".task-card", { hasText: "Daily planning pass" });
  await card.scrollIntoViewIfNeeded();
  await card.getByRole("button", { name: "Delete Daily planning pass" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: /Just today/ })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Stop repeating for good/ })).toBeVisible();
  await dialog.getByRole("button", { name: /Just today/ }).click();
  await expect(card).toHaveCount(0);
  await page.locator(".toast").getByRole("button", { name: /^Undo/ }).first().click();
  await expect(card).toBeVisible();
});

for (const [result, message] of [
  ["cancelled", /Google was not connected/],
  ["failed", /Google could not be connected/],
  ["connected", /Google is connected/],
] as const) {
  test(`coming back from Google says it was ${result}`, async ({ page }) => {
    await page.goto(`/?settings=integrations&google=${result}`);
    const connections = page.getByRole("dialog", { name: "Connections and notifications" });
    await expect(connections.getByText(message)).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
  });
}

test("every list color fits inside the New list window", async ({ page }, info) => {
  await page.getByRole("button", { name: info.project.name === "mobile" ? "Add list" : "New list", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New list" });
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  for (const color of await dialog.locator(".color-choice").all()) {
    const choice = (await color.boundingBox())!;
    expect(choice.x).toBeGreaterThanOrEqual(box.x);
    expect(choice.x + choice.width).toBeLessThanOrEqual(box.x + box.width);
  }
});

test("the Undo message never covers an open task's own buttons", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the phone sheet scrolls clear of it");
  await page.getByRole("button", { name: "Complete Review the launch checklist", exact: true }).click();
  await page.locator(".task-card", { hasText: "Clear the capture tray" }).locator(".task-body-button").first().click();
  await expect(page.locator(".toast")).toBeVisible();
  await expect(async () => {
    const toast = (await page.locator(".toast").first().boundingBox())!;
    const panel = (await page.locator(".details-panel").boundingBox())!;
    expect(toast.x + toast.width).toBeLessThanOrEqual(panel.x);
  }).toPass({ timeout: 5_000 });
});
