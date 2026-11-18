import { expect } from "@playwright/test";
import { flow } from "./flow";

/** D-428: Intake, with odd files and words. Recording one queues the classifier, which stops at once with no key. */

flow("Intake: two files with the same name, an empty file and a long subject", "Recording a notice on Intake with two files of the same name, an empty file or a long subject fails or drops a file.", async (page) => {
  const subject = `Walk notice ✅ שלום — ${"Collections services for delinquent accounts ".repeat(6).trim()}`;
  await page.goto("/intake");
  await page.getByRole("button", { name: "New intake" }).click();
  const dialog = page.getByRole("dialog", { name: "Record what arrived" });
  await dialog.getByRole("textbox", { name: "Subject" }).fill(subject);
  await dialog.locator('input[type="file"]').setInputFiles([
    { name: "notice.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% walk one\n") },
    { name: "notice.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% walk two, other words\n") },
    { name: "empty.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.alloc(0) },
  ]);
  await dialog.getByRole("button", { name: "Record intake" }).click();
  // Either it is recorded, or the dialog says plainly which file it will not take; never the error screen.
  const said = dialog.getByRole("alert");
  await expect(async () => {
    const recorded = await page.getByRole("link", { name: subject.slice(0, 30), exact: false }).count();
    const refused = await said.count();
    expect(recorded + refused).toBeGreaterThan(0);
  }).toPass({ timeout: 20_000 });
  if (await said.count()) await expect(said).toContainText(/empty|0 bytes|no words|nothing in it/i);
  else await expect(page.getByRole("link", { name: subject.slice(0, 30), exact: false }).first()).toBeVisible();
});
