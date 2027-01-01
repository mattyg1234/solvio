"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import {
  checkInShowOpsTicketAction,
  lookupShowOpsTicketAction,
  uploadNoShowProofAction,
  type TicketScanResult,
} from "@/app/dashboard/show-ops/actions";
import { DoorPayChooser, type DoorPayChoice } from "@/components/show-ops/door-pay-chooser";
import { shrinkPhoto } from "@/lib/show-ops/shrink-photo";
import { parseTicketTokenFromScan } from "@/lib/show-ops/ticket-token";
import { cn } from "@/lib/utils";

type Detector = {
  detect: (source: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
};

type Props = {
  variant?: "compact" | "door";
  onCheckedIn?: (result: TicketScanResult) => void;
};

export function TicketScanner({ variant = "compact", onCheckedIn }: Props) {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState("");
  const [result, setResult] = useState<TicketScanResult | null>(null);
  // Joel: scan, choose how many turned up, confirm. The scanned ticket waits here until the door confirms.
  const [stage, setStage] = useState<{ raw: string; ticket: TicketScanResult; count: number } | null>(null);
  const [camError, setCamError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const lastScan = useRef("");
  const door = variant === "door";
  const onCheckedInRef = useRef(onCheckedIn);
  onCheckedInRef.current = onCheckedIn;

  function submitScan(raw: string) {
    const fd = new FormData();
    fd.set("scan", raw);
    start(async () => {
      const res = await lookupShowOpsTicketAction(fd);
      if (res.ok && res.needsHeadcount && res.booked) {
        // Default to everyone still expected; the door adjusts and confirms.
        setResult(null);
        setStage({ raw, ticket: res, count: res.booked });
        return;
      }
      if (res.ok && res.alreadyIn && (res.payDue || res.refundDue)) {
        // Already in but still owing: offer the pay buttons straight away.
        setResult(null);
        setStage({ raw, ticket: res, count: res.arrivedPax || res.booked || 1 });
        return;
      }
      setStage(null);
      setResult(res);
    });
  }

  function confirmHeadcount(pay?: DoorPayChoice | { kind: "refund_cash" }) {
    if (!stage) return;
    const fd = new FormData();
    fd.set("scan", stage.raw);
    if (!stage.ticket.alreadyIn) fd.set("arrived_pax", String(stage.count));
    if (pay) fd.set("pay_method", pay.kind);
    if (pay?.kind === "split") {
      fd.set("cash_amount", String(pay.cash));
      fd.set("card_amount", String(pay.card));
    }
    start(async () => {
      const res = await checkInShowOpsTicketAction(fd);
      setStage(null);
      setResult(res);
      lastScan.current = "";
      if (res.ok || res.arrivedAt) {
        onCheckedInRef.current?.(res);
        router.refresh();
      }
    });
  }
  const submitScanRef = useRef(submitScan);
  submitScanRef.current = submitScan;

  useEffect(() => {
    if (!open) return;
    const video = videoRef.current;
    if (!video) return;
    let stream: MediaStream | null = null;
    let timer: number | null = null;
    let stopped = false;

    async function run() {
      setCamError(null);
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
      } catch {
        setCamError("Camera blocked — paste the ticket link or allow camera access.");
        return;
      }
      if (!video || stopped) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      video.srcObject = stream;
      await video.play().catch(() => undefined);

      // Chrome/Android have BarcodeDetector. iPhone/iPad Safari don't, so read the
      // camera frame ourselves with jsQR (loaded only when needed).
      const NativeDetector = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector })
        .BarcodeDetector;
      let detectRaw: () => Promise<string>;
      if (NativeDetector) {
        const detector = new NativeDetector({ formats: ["qr_code"] });
        detectRaw = async () => (await detector.detect(video))[0]?.rawValue?.trim() ?? "";
      } else {
        let jsQR: (typeof import("jsqr"))["default"];
        try {
          jsQR = (await import("jsqr")).default;
        } catch {
          setCamError("Couldn’t start the QR reader. Paste the ticket link instead.");
          return;
        }
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          setCamError("Couldn’t start the QR reader. Paste the ticket link instead.");
          return;
        }
        detectRaw = async () => {
          const w = video.videoWidth;
          const h = video.videoHeight;
          if (!w || !h) return "";
          // Keep frames small so older iPads stay quick.
          const scale = Math.min(1, 640 / Math.max(w, h));
          canvas.width = Math.round(w * scale);
          canvas.height = Math.round(h * scale);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          return jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" })?.data?.trim() ?? "";
        };
      }
      const tick = async () => {
        if (stopped || !video || video.readyState < 2) {
          timer = window.setTimeout(tick, 250);
          return;
        }
        try {
          const raw = await detectRaw();
          if (raw && raw !== lastScan.current && parseTicketTokenFromScan(raw)) {
            lastScan.current = raw;
            submitScanRef.current(raw);
            // Matty, 20 Dec: camera off once a ticket is read. "Scan ticket" turns it back on for the next guest.
            stopped = true;
            setOpen(false);
            return;
          }
        } catch {
          /* keep looping */
        }
        timer = window.setTimeout(tick, 350);
      };
      timer = window.setTimeout(tick, 400);
    }
    void run();
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      if (video) video.srcObject = null;
    };
  }, [open]);

  useEffect(() => {
    if (!result || !door) return;
    const t = window.setTimeout(() => setResult(null), 5000);
    return () => window.clearTimeout(t);
  }, [result, door]);

  return (
    <div
      className={cn(
        "print:hidden",
        door
          ? "sticky top-0 z-20 -mx-1 space-y-3 rounded-2xl bg-white p-3 shadow-sm ring-1 ring-slate-200"
          : "rounded-2xl bg-white p-4 ring-1 ring-slate-200",
      )}
    >
      {door ? (
        <button
          type="button"
          onClick={() => {
            setOpen((o) => !o);
            setResult(null);
            lastScan.current = "";
          }}
          className="flex min-h-16 w-full items-center justify-center rounded-2xl bg-slate-900 px-4 text-xl font-semibold text-white shadow-lg shadow-slate-900/20 active:scale-[0.99]"
        >
          {open ? "Close camera" : "Scan ticket"}
        </button>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-semibold text-slate-900">Door scanner</p>
            <p className="text-xs text-slate-500">Scan the guest QR to file them in. Camera stays on this phone.</p>
          </div>
          <button
            type="button"
            onClick={() => {
              setOpen((o) => !o);
              setResult(null);
              lastScan.current = "";
            }}
            className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white"
          >
            {open ? "Close camera" : "Scan ticket"}
          </button>
        </div>
      )}
      {open ? (
        <div className={door ? "space-y-3" : "mt-3 space-y-3"}>
          <video
            ref={videoRef}
            className={cn("w-full rounded-xl bg-black object-cover", door ? "aspect-[3/4] max-h-[42vh]" : "aspect-[4/3]")}
            playsInline
            muted
          />
          {camError ? <p className="text-sm text-amber-800">{camError}</p> : null}
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (manual.trim()) submitScan(manual.trim());
            }}
          >
            <input
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              placeholder="Or paste ticket link"
              className={cn(
                "min-w-0 flex-1 rounded-lg border border-slate-200 px-3 text-base",
                door ? "min-h-12" : "py-2 text-sm",
              )}
            />
            <button
              type="submit"
              disabled={pending}
              className={cn(
                "rounded-lg bg-[var(--show-ops-primary,#7c3aed)] px-3 font-semibold text-white disabled:opacity-50",
                door ? "min-h-12 px-4 text-base" : "py-2 text-sm",
              )}
            >
              File in
            </button>
          </form>
        </div>
      ) : null}
      {stage ? (
        // Joel, 20 Dec: a real pop-up over the whole screen, so every button shows
        // straight away instead of sitting under the camera in the pinned scan box.
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${stage.ticket.guestName ?? "Ticket"} ${stage.ticket.bookingRef ?? ""}`}
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/60 p-3"
        >
        <div className="max-h-full w-full max-w-md overflow-y-auto rounded-2xl bg-amber-50 p-4 shadow-2xl ring-2 ring-amber-400">
          <p className={cn("font-semibold text-slate-900", door ? "text-lg" : "text-base")}>
            {stage.ticket.guestName} · {stage.ticket.bookingRef}
          </p>
          <p className="text-sm text-slate-700">
            {stage.ticket.showName} · {stage.ticket.pax} booked
            {stage.ticket.arrivedPax ? ` · ${stage.ticket.arrivedPax} already in` : ""}
          </p>
          {/* Richard, 21 Dec: the table goes on the slip handed to the guest, so it is big. */}
          <TableBadge table={stage.ticket.tableNumber} className="mt-3" />
          {stage.ticket.dietary ? (
            <p className="mt-2 rounded-lg bg-amber-200 px-3 py-1.5 text-sm font-semibold text-amber-950">Diet: {stage.ticket.dietary}</p>
          ) : null}
          {stage.ticket.comments ? (
            <p className="mt-2 whitespace-pre-line rounded-lg bg-violet-100 px-3 py-1.5 text-sm font-medium text-violet-950">{stage.ticket.comments}</p>
          ) : null}
          {stage.ticket.bookingId ? (
            <ScanTicketPhoto key={stage.raw} bookingId={stage.ticket.bookingId} attached={Boolean(stage.ticket.hasTicketPhoto)} />
          ) : null}
          {stage.ticket.payDue ? (
            // Joel, 20 Dec: money owing is the first thing the door sees, so it's taken with the check-in.
            <div className="mt-3 rounded-xl bg-rose-600 px-4 py-3 text-white">
              <p className="text-xs font-bold uppercase tracking-wide text-rose-100">Balance outstanding</p>
              <p className="text-3xl font-black tabular-nums">{stage.ticket.outstandingLabel}</p>
            </div>
          ) : stage.ticket.refundDue ? (
            // Rich, 20 Dec: any money matter pops up here, a refund due included.
            <div className="mt-3 rounded-xl bg-violet-700 px-4 py-3 text-white">
              <p className="text-xs font-bold uppercase tracking-wide text-violet-100">Refund due to guest</p>
              <p className="text-3xl font-black tabular-nums">{stage.ticket.refundLabel}</p>
            </div>
          ) : null}
          {stage.ticket.alreadyIn ? null : (
            <>
              <p className={cn("mt-3 font-bold uppercase tracking-wide text-amber-900", door ? "text-base" : "text-sm")}>
                How many turned up?
              </p>
              <div className="mt-2 flex items-center gap-3">
                <button
                  type="button"
                  disabled={pending || stage.count <= 1}
                  onClick={() => setStage((s) => (s ? { ...s, count: Math.max(1, s.count - 1) } : s))}
                  className="grid h-14 w-14 place-items-center rounded-2xl bg-white text-3xl font-bold text-slate-900 ring-1 ring-slate-300 disabled:opacity-40"
                  aria-label="One fewer"
                >
                  −
                </button>
                <span className="min-w-[4rem] text-center text-4xl font-black tabular-nums text-slate-900" aria-live="polite">
                  {stage.count}
                </span>
                <button
                  type="button"
                  disabled={pending || stage.count >= (stage.ticket.booked ?? 1)}
                  onClick={() => setStage((s) => (s ? { ...s, count: Math.min(s.ticket.booked ?? 1, s.count + 1) } : s))}
                  className="grid h-14 w-14 place-items-center rounded-2xl bg-white text-3xl font-bold text-slate-900 ring-1 ring-slate-300 disabled:opacity-40"
                  aria-label="One more"
                >
                  +
                </button>
                <span className="text-sm text-slate-600">of {stage.ticket.booked}</span>
              </div>
            </>
          )}
          {stage.ticket.refundDue ? (
            <div className="mt-3 space-y-2">
              <button
                type="button"
                disabled={pending}
                onClick={() => confirmHeadcount({ kind: "refund_cash" })}
                className="min-h-14 w-full rounded-2xl bg-violet-700 px-3 text-base font-bold leading-tight text-white disabled:opacity-60"
              >
                {pending
                  ? "Saving…"
                  : stage.ticket.alreadyIn
                    ? `Refunded ${stage.ticket.refundLabel} cash`
                    : `Refunded cash · ${stage.count} in`}
              </button>
              <div className="flex gap-2">
                {stage.ticket.alreadyIn ? null : (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => confirmHeadcount()}
                    className="min-h-12 flex-1 rounded-2xl bg-white px-3 text-sm font-semibold text-slate-700 ring-1 ring-slate-300 disabled:opacity-60"
                  >
                    {`${stage.count} in, no refund now`}
                  </button>
                )}
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    setStage(null);
                    lastScan.current = "";
                  }}
                  className="min-h-12 rounded-2xl bg-white px-4 text-sm font-semibold text-slate-700 ring-1 ring-slate-300"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : stage.ticket.payDue ? (
            <div className="mt-3">
              <DoorPayChooser
                key={stage.raw}
                balance={stage.ticket.outstanding ?? 0}
                currency={stage.ticket.currency ?? "eur"}
                suffix={stage.ticket.alreadyIn ? "" : ` · ${stage.count} in`}
                pending={pending}
                onPay={(choice) => confirmHeadcount(choice)}
                extra={
                  <div className="flex gap-2">
                    {stage.ticket.alreadyIn ? null : (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => confirmHeadcount()}
                        className="min-h-12 flex-1 rounded-2xl bg-white px-3 text-sm font-semibold text-slate-700 ring-1 ring-slate-300 disabled:opacity-60"
                      >
                        {`${stage.count} in, not paid yet`}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => {
                        setStage(null);
                        lastScan.current = "";
                      }}
                      className="min-h-12 rounded-2xl bg-white px-4 text-sm font-semibold text-slate-700 ring-1 ring-slate-300"
                    >
                      Cancel
                    </button>
                  </div>
                }
              />
            </div>
          ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={() => confirmHeadcount()}
                className="min-h-14 flex-1 rounded-2xl bg-emerald-700 px-4 text-lg font-bold text-white disabled:opacity-60"
              >
                {pending ? "Saving…" : `Confirm ${stage.count} in`}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  setStage(null);
                  lastScan.current = "";
                }}
                className="min-h-14 rounded-2xl bg-white px-4 text-base font-semibold text-slate-700 ring-1 ring-slate-300"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
        </div>
      ) : null}
      {result ? (
        <p
          className={cn(
            "rounded-xl px-3 py-2 font-medium",
            door ? "text-base" : "mt-3 text-sm",
            !result.ok
              ? "bg-rose-50 text-rose-900"
              : result.alreadyIn
                ? "bg-amber-50 text-amber-950"
                : "bg-emerald-50 text-emerald-900",
          )}
        >
          {result.message}
        </p>
      ) : null}
      {result?.ok && result.tableNumber ? <TableBadge table={result.tableNumber} className="mt-2" /> : null}
    </div>
  );
}

export function DoorTicketScanner({ date, island }: { date: string; island: string }) {
  const router = useRouter();
  return (
    <TicketScanner
      variant="door"
      onCheckedIn={(res) => {
        if (!res.showDate) return;
        const sameNight = res.showDate === date;
        const sameIsland = !island || !res.island || res.island === island;
        if (sameNight && sameIsland) return;
        const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
        params.set("date", res.showDate);
        if (island && res.island) params.set("island", res.island);
        router.push(`/dashboard/show-ops/door?${params.toString()}`);
      }}
    />
  );
}

/** "Table 22" in big type, or "Table · Unallocated" (Matty, 21 Dec). */
function TableBadge({ table, className }: { table?: string | null; className?: string }) {
  if (!table) {
    return (
      <div className={cn("flex items-baseline gap-3 rounded-xl bg-white/70 px-4 py-2 ring-1 ring-slate-300", className)}>
        <span className="text-xs font-bold uppercase tracking-wide text-slate-500">Table</span>
        <span className="text-lg font-bold text-slate-600">Unallocated</span>
      </div>
    );
  }
  return (
    <div className={cn("flex items-baseline gap-3 rounded-xl bg-slate-900 px-4 py-3 text-white", className)}>
      <span className="text-xs font-bold uppercase tracking-wide text-slate-300">Table</span>
      <span className="text-4xl font-black tabular-nums leading-none">{table}</span>
    </div>
  );
}

/**
 * Joel, 1 Jan 2027: take the partner's ticket photo right on the scan pop-up, before
 * Cash / Card / All in, instead of scrolling back to the booking on the list after.
 * Same upload as the Door card's "Ticket photo" button; the pop-up stays open.
 */
function ScanTicketPhoto({ bookingId, attached }: { bookingId: string; attached: boolean }) {
  const [state, setState] = useState<"idle" | "uploading" | "done" | "error">(attached ? "done" : "idle");
  const [error, setError] = useState("");
  const [uploading, startUpload] = useTransition();
  const busy = uploading || state === "uploading";
  const btn = (done: boolean) =>
    cn(
      "inline-flex min-h-12 cursor-pointer items-center gap-2 rounded-2xl bg-white px-4 text-sm font-semibold ring-1",
      done ? "text-emerald-800 ring-emerald-300" : "text-slate-800 ring-slate-300",
      busy ? "pointer-events-none opacity-60" : "",
    );

  async function picked(input: HTMLInputElement) {
    const original = input.files?.[0];
    input.value = "";
    if (!original) return;
    setState("uploading");
    setError("");
    // A full-size camera shot is over the upload limit, so it's scaled down first.
    const file = await shrinkPhoto(original);
    const fd = new FormData();
    fd.set("booking_id", bookingId);
    fd.set("proof", file);
    startUpload(async () => {
      try {
        await uploadNoShowProofAction(fd);
        setState("done");
      } catch (err) {
        setState("error");
        setError(err instanceof Error && err.message ? err.message : "Photo not saved. Try again.");
      }
    });
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {/* Joel, 1 Jan 2027: open the camera straight from the pop-up, or pick from the gallery. */}
      <label className={btn(state === "done")}>
        <span aria-hidden>📷</span>
        {busy ? "Uploading…" : state === "done" ? "Ticket photo added ✓ · Retake" : "Take ticket photo"}
        <input
          type="file"
          accept="image/*"
          capture="environment"
          className="sr-only"
          onChange={(e) => void picked(e.currentTarget)}
        />
      </label>
      {busy ? null : (
        <label className={btn(false)}>
          <span aria-hidden>🖼️</span>
          Gallery
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
            className="sr-only"
            onChange={(e) => void picked(e.currentTarget)}
          />
        </label>
      )}
      {state === "error" ? <p className="w-full text-sm font-medium text-rose-700">{error}</p> : null}
    </div>
  );
}
