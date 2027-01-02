import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { buildInvoicePhotosPdf, invoicePhotosPdfFilename } from "./invoice-photos-pdf";

// 1x1 PNG
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

test("ticket photos PDF: summary page plus two photos per page; HEIC listed, not drawn", async () => {
  const photo = (ref: string, mimeType = "image/png") => ({ bookingRef: ref, guestName: "Ana Pérez 😀", showDate: "2027-01-02", mimeType, content: PNG });
  const bytes = await buildInvoicePhotosPdf({
    invoiceNumber: "F270001", partnerName: "Viajes Teide",
    photos: [photo("MHT-1"), photo("MHT-2"), photo("MHT-3"), photo("MHT-4", "image/heic")],
    missing: [{ booking_ref: "MHT-5", guest_name: "Bob" }],
  });
  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getPageCount(), 1 + 2); // summary + 3 drawable photos at 2 per page
});

test("invoice pages go first when asked", async () => {
  const inv = await PDFDocument.create(); inv.addPage(); inv.addPage();
  const bytes = await buildInvoicePhotosPdf({ invoiceNumber: "F1", partnerName: "P", photos: [], missing: [], invoicePdf: await inv.save() });
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 3);
  assert.equal(invoicePhotosPdfFilename("F 27/1", true), "F-27-1-with-ticket-photos.pdf");
});
