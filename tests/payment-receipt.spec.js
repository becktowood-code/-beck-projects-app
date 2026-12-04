import { test, expect } from "@playwright/test";
import { PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import fs from "node:fs/promises";

const url = "http://127.0.0.1:5174";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const downloadReceipt = "Download payment receipt";
const viewReceipt = "View / print receipt";

async function assertUnavailable(page) {
  await expect(button(page, downloadReceipt)).toHaveCount(0);
  await expect(button(page, viewReceipt)).toHaveCount(0);
}
async function downloadBytes(page, name) {
  const pending = page.waitForEvent("download");
  await button(page, name).click();
  const file = await pending;
  return { name: file.suggestedFilename(), bytes: await fs.readFile(await file.path()) };
}
async function backup(page) {
  await button(page, "Backup & storage").click();
  const file = await downloadBytes(page, "Download full backup");
  return JSON.parse(file.bytes.toString("utf8"));
}
async function inspectReceipt(bytes) {
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBeGreaterThan(0);
  const text = pdf.context.enumerateIndirectObjects().flatMap(([, obj]) => {
    if (!(obj instanceof PDFRawStream)) return [];
    try {
      return [...Buffer.from(decodePDFRawStream(obj).decode())
        .toString("latin1").matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)]
        .map(m => Buffer.from(m[1], "hex").toString("latin1"));
    } catch { return []; }
  }).join("\n");
  for (const line of [
    "PAYMENT RECEIPT", "PAID IN FULL", "Receipt number: HA-0001-R1",
    "Original invoice: HA-0001", "Receipt Test Customer", "2026-11-01",
    "Payment method: Zelle", "Payment reference: TEST-RECEIPT-123",
    "Install outlets", "Wire", "Labor subtotal: $200.00",
    "Materials subtotal: $100.00", "Sales tax: $21.00",
    "Invoice total: $321.00", "Amount received: $321.00", "Balance due: $0.00",
  ]) expect(text).toContain(line);
  expect(pdf.getTitle()).toBe("Payment receipt HA-0001-R1");
}

test("paid invoice receipt downloads, opens for printing, reconciles totals and preserves records", async ({ page }) => {
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(url);
  await button(page, "+ New invoice").click();
  await page.getByLabel("Customer name", { exact: true }).fill("Receipt Test Customer");
  await page.getByLabel("Labor 1 Description").fill("Install outlets");
  await page.getByLabel("Labor 1 Hours").fill("2");
  await page.getByLabel("Labor 1 Rate ($)", { exact: true }).fill("100");
  await button(page, "+ Add materials").click();
  await page.getByLabel("Materials 1 Description").fill("Wire");
  await page.getByLabel("Materials 1 Unit cost ($)", { exact: true }).fill("100");
  await page.getByLabel("Materials 1 Markup (%)", { exact: true }).fill("0");
  await expect(page.locator(".paper .grand")).toContainText("$321.00");
  await assertUnavailable(page);
  await button(page, "Generate / issue invoice").click();
  await expect(page.getByRole("heading", { name: "HA-0001 Issued", exact: true })).toBeVisible();
  await assertUnavailable(page);
  await button(page, "Mark paid").click();
  await page.getByLabel("Paid date", { exact: true }).fill("2026-11-01");
  await page.getByLabel("Payment method", { exact: true }).selectOption("Zelle");
  await page.getByLabel("Payment reference / note").fill("TEST-RECEIPT-123");
  await button(page, "Confirm paid & lock").click();
  await expect(page.getByRole("heading", { name: "HA-0001 Paid", exact: true })).toBeVisible();
  await expect(page.getByLabel("Customer name", { exact: true })).toBeDisabled();
  const before = await backup(page);
  await button(page, "Invoice records").click();
  await button(page, "Open").click();
  const first = await downloadBytes(page, downloadReceipt);
  expect(first.name).toBe("HA-0001-receipt.pdf");
  await inspectReceipt(first.bytes);
  await button(page, viewReceipt).click();
  const dialog = page.getByRole("dialog", { name: "Print PDF" });
  await expect(dialog).toBeVisible();
  const blobUrl = await dialog.getByRole("link", { name: "Open PDF" }).getAttribute("href");
  expect(blobUrl).toMatch(/^blob:/);
  await expect(dialog.locator("iframe")).toHaveAttribute("src", blobUrl);
  const viewed = await page.evaluate(async url => Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer())), blobUrl);
  await inspectReceipt(Buffer.from(viewed));
  await button(page, "Close PDF").click();
  await page.reload();
  await button(page, "Open").click();
  await expect(page.getByLabel("Customer name", { exact: true })).toBeDisabled();
  const second = await downloadBytes(page, downloadReceipt);
  expect(second.name).toBe(first.name);
  await inspectReceipt(second.bytes);
  await expect(button(page, "Download PDF")).toBeEnabled();
  const after = await backup(page);
  for (const key of ["documents", "attachments", "revisions", "settings"])
    expect(after[key]).toEqual(before[key]);
  expect(after.documents).toHaveLength(1);
  expect(after.documents[0].status).toBe("Paid");
  expect(errors).toEqual([]);
});

test("quotes do not expose payment receipt actions", async ({ page }) => {
  await page.goto(url);
  await button(page, "+ New quote").click();
  await page.getByLabel("Customer name", { exact: true }).fill("Receipt Quote Test");
  await assertUnavailable(page);
  await button(page, "Generate / issue quote").click();
  await expect(page.getByRole("heading", { name: /HA-0001 Issued/ })).toBeVisible();
  await assertUnavailable(page);
});
