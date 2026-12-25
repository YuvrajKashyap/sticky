import { expect, test, type Page } from "@playwright/test";

const pad = (value: number) => String(value).padStart(2, "0");
const plusDays = (key: string, days: number) => {
  const date = new Date(`${key}T12:00:00`);
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

async function openEditor(page: Page) {
  await page.goto("/");
  await expect(page.locator(".save-status")).toContainText("Local demo saved", { timeout: 20_000 });
  await page.getByRole("button", { name: "Show calendar view" }).click();
  await page.locator(".calendar-add-event").click();
  const editor = page.getByRole("dialog", { name: "Create calendar event" });
  await expect(editor.getByLabel("Title")).toBeFocused();
  return editor;
}

test("an overnight event says why it cannot be saved, then keeps both days", async ({ page }) => {
  const editor = await openEditor(page);
  await editor.getByRole("button", { name: "Reserve" }).click();
  await expect(editor.getByText("Add a title.")).toBeVisible();
  await editor.getByLabel("Title").fill("Night train");
  await editor.getByLabel("Start time").fill("22:00");
  await editor.getByLabel("End time").fill("02:00");
  await editor.getByRole("button", { name: "Reserve" }).click();
  await expect(editor).toBeVisible();
  await editor.getByRole("button", { name: "End the next day" }).click();
  const start = await editor.getByLabel("Starts", { exact: true }).inputValue();
  await expect(editor.getByLabel("Ends", { exact: true })).toHaveValue(plusDays(start, 1));
  await editor.getByRole("button", { name: "Reserve" }).click();
  await expect(editor).toHaveCount(0);
});

test("an all-day event cannot end before it starts", async ({ page }) => {
  const editor = await openEditor(page);
  await editor.getByLabel("Title").fill("Trip");
  await editor.getByRole("button", { name: "All day" }).click();
  const first = await editor.getByLabel("First day").inputValue();
  await editor.getByLabel("Last day").fill(plusDays(first, -1));
  await expect(editor.getByRole("alert")).toBeVisible();
  await editor.getByRole("button", { name: "Reserve" }).click();
  await expect(editor).toBeVisible();
  await editor.getByLabel("Last day").fill(plusDays(first, 2));
  await editor.getByRole("button", { name: "Reserve" }).click();
  await expect(editor).toHaveCount(0);
});

test("Escape closes the editor and N never opens it", async ({ page }) => {
  const editor = await openEditor(page);
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(page.locator(".calendar-add-event")).toBeFocused();
  await page.keyboard.press("n");
  await expect(editor).toHaveCount(0);
});
