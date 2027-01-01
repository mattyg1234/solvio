import { requireShowOpsRole } from "@/lib/show-ops/access";
import { hasShowOpsModule } from "@/lib/show-ops/config";
import { loadInvoiceDelivery } from "@/lib/show-ops/invoice-delivery";
import { buildInvoicePhotosPdf, invoicePhotosPdfFilename } from "@/lib/show-ops/invoice-photos-pdf";
import { canSeeShowOpsPage } from "@/lib/show-ops/nav";

export const runtime = "nodejs";

/** ?with=invoice puts the invoice pages in front of the ticket photos, as one file. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireShowOpsRole("finance");
  if (!canSeeShowOpsPage(ctx.role, ctx.allowedPages, "invoices") || !hasShowOpsModule(ctx.config, ctx.tier, "invoices")) {
    return new Response("Invoice access is required.", { status: 403 });
  }
  const { id } = await params;
  const withInvoice = new URL(request.url).searchParams.get("with") === "invoice";
  try {
    const delivery = await loadInvoiceDelivery(ctx.supabase, ctx.business.id, id);
    const dateByBooking = new Map(delivery.lines.map((line) => [line.booking_id as string, line.show_date as string]));
    const number = String(delivery.invoice.invoice_number || delivery.invoice.verifactu_number || "");
    const bytes = await buildInvoicePhotosPdf({
      invoiceNumber: number,
      partnerName: String(delivery.invoice.recipient_name || delivery.invoice.supplier_name || ""),
      photos: delivery.evidence.photos.map((p) => ({ ...p, showDate: dateByBooking.get(p.bookingId) ?? null })),
      missing: delivery.evidence.missing,
      invoicePdf: withInvoice ? delivery.bytes : null,
    });
    return new Response(Buffer.from(bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${invoicePhotosPdfFilename(number, withInvoice)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return new Response(error instanceof Error ? error.message : "Could not prepare the ticket photos PDF.", {
      status: 400, headers: { "Cache-Control": "private, no-store" },
    });
  }
}
