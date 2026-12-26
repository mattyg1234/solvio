"use client";

import {
  applyTicketType,
  ticketTransportAvailable,
  type ShowTicketType,
} from "@/lib/show-ops/ticket-types";
import { Check, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { hotelNamesForStops } from "@/lib/show-ops/directory-search";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useTransition } from "react";

import {
  getNightLoadAction,
  loadSupplierRatePricesAction,
  type ShowOpsNightLoad,
} from "@/app/dashboard/show-ops/actions";
import { ShowOpsNightCalendar } from "@/components/show-ops/night-calendar";
import { PhoneInput } from "@/components/show-ops/phone-input";
import {
  SearchableSelect,
  type SearchableOption,
} from "@/components/show-ops/searchable-select";
import { NumberInput } from "@/components/ui/number-input";
import {
  calculateExtras,
  sameExtraSelection,
  type ShowExtra,
  type ExtraSnapshot,
  type ExtraSelection,
} from "@/lib/show-ops/extras";
import { showOpsCurrencyFor } from "@/lib/show-ops/config";
import {
  computeBookingMoney,
  formatShowOpsPax,
  formatShowOpsMoney,
  hasPricingSnapshot,
  round2,
  showOpsDayName,
  type ShowOpsPricingSnapshot,
} from "@/lib/show-ops/calc";
import { pickRatePrice, type RatePriceRow } from "@/lib/show-ops/rate-cards";
import { parseStopRunsOn, pickupStopOffered, specialNightPickupsByIsland, stopRunsOnNight } from "@/lib/show-ops/bus";
import { isReceptionPartner, partnerSellsOnIsland } from "@/lib/show-ops/partners";
import {
  PRIVATE_ACCOMMODATIONS,
  PRIVATE_ACCOMMODATION_LABELS,
  PRIVATE_HOTEL_OPTION,
  parsePickupKind,
  parsePrivateAccommodation,
  privatePickupLabel,
  zoneOptionsFromStops,
  type PickupKind,
} from "@/lib/show-ops/private-pickup";
import {
  groupNightsByMonth,
  showOpsNightLabel,
  showOpsRunNights,
} from "@/lib/show-ops/nights";
import {
  SHOW_OPS_PAYMENT_METHOD_CHOICES,
  SHOW_OPS_PAYMENT_METHOD_LABELS,
  type ShowOpsBookingQuestion,
  type ShowOpsConfig,
} from "@/lib/show-ops/types";

export type BookingFormProduct = {
  show_ticket_types?: ShowTicketType[];
  show_extras?: ShowExtra[];
  id: string;
  name: string;
  island: string;
  adult_price: number;
  child_price: number;
  infant_price: number;
  adult_price_no_transport: number | null;
  child_price_no_transport: number | null;
  infant_price_no_transport: number | null;
  adult_nett: number | null;
  child_nett: number | null;
  transport_available: boolean;
  show_time?: string | null;
  /** 0=Sun..6=Sat — nights this show runs; empty/null = only dates already on the books. */
  run_weekdays?: number[] | null;
  /** Extra one-off nights this show runs. */
  run_dates?: string[] | null;
  /** Special-night bus choice: date -> resorts picked up ([] = no bus). */
  extra_night_buses?: Record<string, string[]> | null;
  /** Nights the show does not run despite its weekdays. */
  dark_dates?: string[] | null;
  /** Future (and current) nights that already have bookings for this show. */
  booked_dates?: string[];
};

export type BookingFormSupplier = {
  id: string;
  name: string;
  billing_mode: "deposit" | "invoice";
  deposit_percent: number;
  invoice_nett_percent: number;
  partner_type?: string;
  island?: string | null;
  /** Partners with this on may be switched between deposit and invoice per booking. */
  can_choose_billing_mode?: boolean | null;
  /** The rate card this partner sells at; null = master price + bus supplement. */
  sale_rate_id?: string | null;
};

export type BookingFormRateBook = {
  card: { id: string; name: string | null } | null;
  rows: RatePriceRow[];
};

export type BookingFormHotel = {
  id: string;
  name: string;
  island: string;
  bus_stop_id: string | null;
};

export type BookingFormStop = {
  id: string;
  stop_name: string;
  resort: string;
  pickup_time: string | null;
  island?: string;
  runs_on?: string | null;
  /** Resort code (PDC, CT…) — feeds the resort list for private transfers. */
  zone?: string | null;
};

export type BookingFormDefaults = {
  extras_snapshot?: ExtraSnapshot[];
  /** Edit mode: the prices the booking was sold at. Kept while show / partner / bus stay the same. */
  pricing_snapshot?: ShowOpsPricingSnapshot | null;
  id?: string;
  /** Partner booking link token — the action resolves the partner from it, no login. */
  partner_token?: string;
  show_date?: string;
  guest_name?: string;
  guest_mobile?: string | null;
  guest_email?: string | null;
  product_id?: string | null;
  ticket_type_id?: string | null;
  ticket_type_name?: string | null;
  hotel_id?: string | null;
  pickup_stop_id?: string | null;
  supplier_id?: string | null;
  transport_required?: boolean;
  /** bus / private / own_way — falls back to transport_required on older rows. */
  pickup_kind?: string | null;
  private_accommodation?: string | null;
  private_zone?: string | null;
  payment_method?: string | null;
  dietary_required?: boolean;
  dietary_notes?: string | null;
  adults?: number;
  children?: number;
  infants?: number;
  sales_channel?: string;
  supplier_ticket_number?: string | null;
  office_comments?: string | null;
  office_only_comments?: string | null;
  billing_mode?: "deposit" | "invoice";
  /** Edit only: what the guest has already paid (payments ledger), for "Total pending". */
  paid_so_far?: number | null;
  custom_answers?: Record<string, string | boolean | number>;
  attendees?: Array<{
    name?: string | null;
    type?: string | null;
    note?: string | null;
  }> | null;
};

type Props = {
  mode: "create" | "edit";
  action: (
    formData: FormData,
  ) => Promise<
    { ok: true; id?: string; message?: string } | { ok: false; message: string }
  >;
  /** Absolute path to navigate after success. Use `{ref}` for booking ref, or `{id}` for the created seller booking. */
  successPath?: string;
  products: BookingFormProduct[];
  suppliers: BookingFormSupplier[];
  hotels: BookingFormHotel[];
  stops: BookingFormStop[];
  config: ShowOpsConfig;
  defaults?: BookingFormDefaults;
  error?: string | null;
  /** Locked partner portal — supplier is fixed, office-only fields hidden. */
  sellerMode?: boolean;
  /** Invoiced bookings: money/pax/show/supplier stay frozen. */
  moneyLocked?: boolean;
  /**
   * Rate card of the one partner this form can book for (seller portal, partner
   * link). Multi-partner desks leave it unset and the form fetches on selection.
   */
  ratePrices?: BookingFormRateBook | null;
};

function CustomQuestionField({
  q,
  defaults,
}: {
  q: ShowOpsBookingQuestion;
  defaults?: Record<string, string | boolean | number>;
}) {
  const name = `cq_${q.id}`;
  const prev = defaults?.[q.id];
  if (q.type === "checkbox") {
    return (
      <label className="flex items-center gap-2 text-sm sm:col-span-2">
        <input
          type="checkbox"
          name={name}
          value="1"
          defaultChecked={Boolean(prev)}
        />
        {q.label}
        {q.required ? " *" : ""}
      </label>
    );
  }
  if (q.type === "textarea") {
    return (
      <label className="text-sm sm:col-span-2">
        {q.label}
        {q.required ? " *" : ""}
        <textarea
          name={name}
          rows={2}
          required={q.required}
          defaultValue={prev != null ? String(prev) : ""}
          className="mt-1 w-full rounded-lg border px-3 py-2"
        />
      </label>
    );
  }
  if (q.type === "select") {
    return (
      <label className="text-sm sm:col-span-2">
        {q.label}
        {q.required ? " *" : ""}
        <select
          name={name}
          required={q.required}
          defaultValue={prev != null ? String(prev) : ""}
          className="mt-1 w-full rounded-lg border px-3 py-2"
        >
          <option value="">—</option>
          {(q.options ?? []).map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <label className="text-sm sm:col-span-2">
      {q.label}
      {q.required ? " *" : ""}
      <input
        name={name}
        type={q.type === "number" ? "number" : "text"}
        required={q.required}
        defaultValue={prev != null ? String(prev) : ""}
        className="mt-1 w-full rounded-lg border px-3 py-2"
      />
    </label>
  );
}

export function ShowOpsBookingForm({
  mode,
  action,
  successPath,
  products,
  suppliers,
  hotels,
  stops,
  config,
  defaults = {},
  error,
  sellerMode = false,
  moneyLocked = false,
  ratePrices,
}: Props) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(error ?? null);
  /** The label id of the required field the last save stopped on (shows "This field is required"). */
  const [missingId, setMissingId] = useState<string | null>(null);
  const [extraChoices, setExtraChoices] = useState<{
    productId: string;
    selections: ExtraSelection[];
  }>(() => ({
    productId: defaults.product_id ?? "",
    selections: (defaults.extras_snapshot ?? []).map((line) => ({
      id: line.id,
      quantity: line.charge_basis === "quantity" ? line.quantity : 1,
    })),
  }));
  const [ticketTypeId, setTicketTypeId] = useState(
    defaults.ticket_type_id ?? "",
  );
  const [productId, setProductId] = useState(defaults.product_id ?? "");
  const [supplierId, setSupplierId] = useState(defaults.supplier_id ?? "");
  /**
   * The chosen partner's rate card. Preloaded on single-partner pages; the desk
   * fetches it when the partner changes. A stale reply (partner switched again
   * while a fetch was in flight) is dropped, never applied to the wrong partner.
   */
  const [rateBook, setRateBook] = useState<BookingFormRateBook | null>(ratePrices ?? null);
  const [rateBookLoading, setRateBookLoading] = useState(false);
  const rateFetchSeq = useRef(0);
  useEffect(() => {
    if (ratePrices !== undefined) return;
    const seq = ++rateFetchSeq.current;
    if (!supplierId) {
      setRateBook(null);
      setRateBookLoading(false);
      return;
    }
    setRateBookLoading(true);
    loadSupplierRatePricesAction(supplierId)
      .then((book) => {
        if (rateFetchSeq.current !== seq) return;
        setRateBook(book);
      })
      .catch(() => {
        if (rateFetchSeq.current !== seq) return;
        setRateBook(null);
      })
      .finally(() => {
        if (rateFetchSeq.current === seq) setRateBookLoading(false);
      });
  }, [supplierId, ratePrices]);
  const [channel, setChannel] = useState(
    defaults.sales_channel || config.sales_channels[0] || "direct",
  );
  /** Set once the operator overrides the channel by hand; stops the partner re-writing it. */
  const channelPinned = useRef(Boolean(defaults.sales_channel));
  const [hotelId, setHotelId] = useState(defaults.hotel_id ?? "");
  const [pickupStopId, setPickupStopId] = useState(
    defaults.pickup_stop_id ?? "",
  );
  const skipHotelFollow = useRef(Boolean(defaults.pickup_stop_id));
  // Bus / Private / Own way. transport_required (pricing + bus list) is simply "kind is bus".
  const [pickupKind, setPickupKind] = useState<PickupKind>(() =>
    parsePickupKind(defaults.pickup_kind, Boolean(defaults.transport_required)),
  );
  const transport = pickupKind === "bus";
  const [privateAcc, setPrivateAcc] = useState(
    defaults.private_accommodation ?? "",
  );
  const [privateZone, setPrivateZone] = useState(defaults.private_zone ?? "");
  // Editing a booking saved with no email: keep "Guest has no email" ticked.
  const [noEmail, setNoEmail] = useState(mode === "edit" && !String(defaults.guest_email ?? "").trim());
  const [amountPaid, setAmountPaid] = useState("");
  const [roundUpDeposit, setRoundUpDeposit] = useState(() =>
    Boolean(defaults.pricing_snapshot?.deposit_round_up),
  );
  const [paymentMethod, setPaymentMethod] = useState(
    defaults.payment_method ?? "",
  );
  // Dietary is a required Yes / No. A new booking starts unanswered; an edit
  // starts on whatever was saved.
  const [dietary, setDietary] = useState<boolean | null>(() =>
    mode === "edit" ? Boolean(defaults.dietary_required) : null,
  );
  const [adults, setAdults] = useState(defaults.adults ?? 2);
  const [children, setChildren] = useState(defaults.children ?? 0);
  const [infants, setInfants] = useState(defaults.infants ?? 0);
  const [attNames, setAttNames] = useState<string[]>(() =>
    (defaults.attendees ?? []).map((a) => a?.name ?? ""),
  );
  const [attNotes, setAttNotes] = useState<string[]>(() =>
    (defaults.attendees ?? []).map((a) => a?.note ?? ""),
  );
  const [billingMode, setBillingMode] = useState<"deposit" | "invoice" | "split" | "">(
    defaults.billing_mode ?? "",
  );
  const [splitInv, setSplitInv] = useState({ adults: 0, children: 0, infants: 0 });
  const [showDate, setShowDate] = useState(defaults.show_date ?? "");
  const [customDate, setCustomDate] = useState(false);
  const [nightLoad, setNightLoad] = useState<ShowOpsNightLoad | null>(null);
  /** Set on a successful create so the desk can read the ref back to the caller. */
  const [saved, setSaved] = useState<SavedBooking | null>(null);

  useEffect(() => {
    setNightLoad(null);
    if (!productId || !/^\d{4}-\d{2}-\d{2}$/.test(showDate)) return;
    const t = setTimeout(() => {
      getNightLoadAction(productId, showDate)
        .then((res) => {
          if (res.ok) setNightLoad(res.load);
        })
        .catch(() => {});
    }, 250);
    return () => clearTimeout(t);
  }, [productId, showDate]);

  const baseProduct = products.find((p) => p.id === productId) ?? null;
  const selectedTicketType =
    baseProduct?.show_ticket_types?.find((t) => t.id === ticketTypeId) ?? null;
  const product = useMemo(() => {
    if (!baseProduct) return null;
    const pricedProduct = applyTicketType(baseProduct, selectedTicketType);
    return {
      ...pricedProduct,
      transport_available: ticketTransportAvailable(
        pricedProduct.transport_available,
        productId,
        ticketTypeId,
        mode === "edit"
          ? {
              product_id: defaults.product_id,
              ticket_type_id: defaults.ticket_type_id,
              transport_required: defaults.transport_required,
            }
          : undefined,
      ),
    };
  }, [
    baseProduct,
    selectedTicketType,
    productId,
    ticketTypeId,
    mode,
    defaults.product_id,
    defaults.ticket_type_id,
    defaults.transport_required,
  ]);

  /*
   * The desk works location → date → ticket type, in that order: an operator on
   * the phone knows which island the caller is on long before they know which
   * show they want. Everything below narrows from that.
   */
  const islands = useMemo(
    () =>
      [...new Set(products.map((p) => p.island).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b),
      ),
    [products],
  );
  const [island, setIsland] = useState(
    () =>
      products.find((p) => p.id === defaults.product_id)?.island ??
      (islands.length === 1 ? islands[0] : ""),
  );
  const islandProducts = useMemo(
    () => (island ? products.filter((p) => p.island === island) : products),
    [products, island],
  );

  const runNightsFor = (p: BookingFormProduct) =>
    showOpsRunNights({
      weekdays: p.run_weekdays,
      extraDates: p.run_dates,
      darkDates: p.dark_dates,
      bookedDates: p.booked_dates,
    });

  /** Every night any show on this island runs — the date list before a show is picked. */
  const nights = useMemo(() => {
    const set = new Set<string>();
    for (const p of islandProducts) for (const d of runNightsFor(p)) set.add(d);
    if (!customDate && showDate) set.add(showDate);
    return [...set].sort();
  }, [islandProducts, showDate, customDate]);
  const nightGroups = useMemo(() => groupNightsByMonth(nights), [nights]);

  /**
   * Shows on that island running that night. Nothing running = an empty list and a
   * "no show on this date" block; the form never offers a show on a night it doesn't run.
   */
  const showsForNight = useMemo(() => {
    if (!showDate) return islandProducts;
    return islandProducts.filter((p) => runNightsFor(p).includes(showDate));
  }, [islandProducts, showDate]);
  /** A date was chosen but no show on this island runs that night. */
  const noShowOnDate = Boolean(showDate) && islandProducts.length > 0 && showsForNight.length === 0;
  /** The location everything downstream filters by: the show's if picked, else the operator's choice. */
  const activeIsland = product?.island || island || "";
  const supplier = suppliers.find((s) => s.id === supplierId) ?? null;
  const suppliersForIsland = activeIsland
    ? suppliers.filter(
        (s) =>
          partnerSellsOnIsland(s.island, activeIsland) || s.id === supplierId,
      )
    : suppliers;
  const hotelsForIsland = activeIsland
    ? hotels.filter((h) => h.island === activeIsland)
    : hotels;
  const hotel =
    hotelsForIsland.find((h) => h.id === hotelId) ??
    hotels.find((h) => h.id === hotelId) ??
    null;
  const stop =
    (pickupStopId ? stops.find((s) => s.id === pickupStopId) : null) ??
    (hotel?.bus_stop_id
      ? (stops.find((s) => s.id === hotel.bus_stop_id) ?? null)
      : null);
  // Special nights: the chosen show's bus choice, or every show on the stop's island before one is picked.
  const specialsByIsland = useMemo(
    () => specialNightPickupsByIsland(baseProduct ? [baseProduct] : products),
    [baseProduct, products],
  );
  const specialsFor = (island: string | null | undefined) =>
    specialsByIsland.get((baseProduct ? baseProduct.island : island) ?? "") ?? null;
  const islandStops = stops.filter((s) =>
    pickupStopOffered(s, {
      island: activeIsland || undefined,
      showDate,
      selectedId: pickupStopId,
      specials: specialsFor(s.island),
    }),
  );
  /** Bus pick-up chosen from an area that has no pick-up on that weekday (e.g. Costa Teguise on a Tuesday). */
  const stopBlocked = Boolean(
    transport && stop && showDate && !stopRunsOnNight(stop, showDate, specialsFor(stop.island)),
  );
  const stopBlockedMessage = useMemo(() => {
    if (!stopBlocked || !stop || !showDate) return null;
    const area = stop.resort || stop.stop_name;
    if (specialsFor(stop.island)?.has(showDate.slice(0, 10))) {
      return `No coach from ${area} on this special night. Pick another pick-up, or own way / private.`;
    }
    const days = parseStopRunsOn(stop.runs_on)
      .sort((a, b) => a - b)
      .map((n) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][n]);
    const dayList = days.length > 1 ? `${days.slice(0, -1).join(", ")} & ${days[days.length - 1]}` : days[0] ?? "";
    return `No pick-up from ${area} on ${showOpsDayName(showDate) ?? "that day"}s. ${area} pick-ups are ${dayList}.`;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- specialsFor only reads specialsByIsland/baseProduct
  }, [stopBlocked, stop, showDate, specialsByIsland, baseProduct]);

  useEffect(() => {
    if (skipHotelFollow.current) {
      skipHotelFollow.current = false;
      return;
    }
    if (hotel?.bus_stop_id) setPickupStopId(hotel.bus_stop_id);
  }, [hotelId, hotel?.bus_stop_id]);

  useEffect(() => {
    if (product && product.transport_available === false && transport)
      setPickupKind("own_way");
  }, [product, transport]);

  /** Resort codes on this island's stops — the "from where" of a private transfer. */
  const zoneOptions = useMemo(
    () => zoneOptionsFromStops(stops, activeIsland || null),
    [stops, activeIsland],
  );
  const privateLabel = privatePickupLabel(
    privateZone,
    parsePrivateAccommodation(privateAcc),
  );

  /*
   * Classify the sale by the partner who made it. Legacy imports tend to stamp
   * every row with one channel regardless of who sold it, which wrecks the channel
   * split in the commercial stats — the partner's own type is the truth.
   */
  useEffect(() => {
    if (channelPinned.current) return;
    const type = suppliers.find((s) => s.id === supplierId)?.partner_type;
    setChannel(
      type || (supplierId ? "partner" : config.sales_channels[0] || "direct"),
    );
  }, [supplierId, suppliers, config.sales_channels]);

  const paxSlots = Math.min(adults + children + infants, 20);
  const attendeeType = (i: number) =>
    i < adults ? "adult" : i < adults + children ? "child" : "infant";
  const setAt = (list: string[], i: number, v: string) => {
    const next = [...list];
    while (next.length <= i) next.push("");
    next[i] = v;
    return next;
  };
  const specialMeals = attNotes
    .slice(0, paxSlots)
    .filter((n) => n.trim()).length;

  /*
   * Hotels carry no resort of their own — it comes from the stop they are
   * mapped to. Folding it into the searchable text means an operator who knows
   * the resort but not the hotel name can still find it, which is how the
   * phone call usually goes.
   */
  const hotelOptions = useMemo<SearchableOption[]>(
    () => [
      {
        value: PRIVATE_HOTEL_OPTION,
        label: "Private — not a listed hotel",
        hint: "Airbnb, villa, friends & family, unknown",
        keywords: "private airbnb villa friends family unknown apartment",
      },
      ...hotelsForIsland.map((h) => {
        const stopFor = h.bus_stop_id
          ? stops.find((s) => s.id === h.bus_stop_id)
          : null;
        const time = stopFor?.pickup_time
          ? String(stopFor.pickup_time).slice(0, 5)
          : "";
        const hint = [stopFor?.stop_name, stopFor?.resort, time].filter(Boolean).join(" · ");
        return {
          value: h.id,
          label: h.name,
          hint: hint || undefined,
          keywords: [stopFor?.resort, stopFor?.stop_name, h.island]
            .filter(Boolean)
            .join(" "),
        };
      }),
    ],
    [hotelsForIsland, stops],
  );

  const hotelNamesByStop = useMemo(() => hotelNamesForStops(hotels), [hotels]);
  const stopOptions = useMemo<SearchableOption[]>(
    () =>
      islandStops.map((s) => ({
        value: s.id,
        label: `${s.resort} · ${s.stop_name}`,
        hint:
          [
            s.pickup_time ? String(s.pickup_time).slice(0, 5) : "",
            s.runs_on ?? "",
          ]
            .filter(Boolean)
            .join(" · ") || undefined,
        keywords: [s.resort, s.stop_name, s.runs_on, s.island, ...(hotelNamesByStop[s.id] ?? [])]
          .filter(Boolean)
          .join(" "),
      })),
    [islandStops, hotelNamesByStop],
  );

  const supplierOptions = useMemo<SearchableOption[]>(
    () =>
      suppliersForIsland.map((s) => ({
        value: s.id,
        label: s.name,
        hint: [
          s.island || "",
          s.billing_mode === "deposit"
            ? isReceptionPartner(s.partner_type)
              ? "total price, no deposit"
              : `deposit ${s.deposit_percent}%`
            : `invoice nett ${s.invoice_nett_percent}%`,
        ]
          .filter(Boolean)
          .join(" · "),
        keywords: s.partner_type ?? "",
      })),
    [suppliersForIsland],
  );

  const moneyFmt = (n: number) =>
    formatShowOpsMoney(n, showOpsCurrencyFor(config, baseProduct?.island));
  const supplement = Number(config.transport_supplement) || 0;
  /** Card row for the picked show and bus choice; null = master price + supplement. */
  const rateCard = useMemo(
    () => pickRatePrice(rateBook?.rows, productId, transport, rateBook?.card),
    [rateBook, productId, transport],
  );
  /**
   * Editing pax on the same show / ticket / partner / bus keeps the prices the
   * booking was sold at. Anything else reprices from the card or master price.
   */
  const frozen = useMemo(() => {
    if (mode !== "edit" || !hasPricingSnapshot(defaults.pricing_snapshot)) return null;
    const same =
      productId === (defaults.product_id ?? "") &&
      ticketTypeId === (defaults.ticket_type_id ?? "") &&
      supplierId === (defaults.supplier_id ?? "") &&
      transport === Boolean(defaults.transport_required);
    return same ? (defaults.pricing_snapshot as ShowOpsPricingSnapshot) : null;
  }, [mode, defaults, productId, ticketTypeId, supplierId, transport]);
  const productPriceLabel = (p: BookingFormProduct) => {
    const card = pickRatePrice(rateBook?.rows, p.id, transport);
    const adultGross = card ? card.adult_price : p.adult_price;
    const childGross = card ? card.child_price : p.child_price;
    if (sellerMode && supplier && (effectiveBilling ?? supplier.billing_mode) === "invoice") {
      const pct = Number(supplier.invoice_nett_percent);
      const adult = adultGross * (pct / 100);
      const child = childGross * (pct / 100);
      return `${p.name} (${moneyFmt(adult)} / ${moneyFmt(child)} nett)`;
    }
    return `${p.name} (${moneyFmt(adultGross)} / ${moneyFmt(childGross)})`;
  };

  // Only a partner explicitly given the permission ("can do both") can be flipped
  // between deposit and invoice on a single booking; everyone else follows their
  // partner record. The partner picks it themselves on their own login too (Joel, 8 Nov).
  const canPickBilling =
    Boolean(supplier?.can_choose_billing_mode) && !moneyLocked;
  const effectiveBilling =
    canPickBilling && (billingMode === "deposit" || billingMode === "invoice")
      ? billingMode
      : undefined;

  // "Both" (Matty, 9 Nov): how many of the guests go on the partner's invoice. The rest
  // are on deposit. Saved as two linked bookings, one per billing.
  const splitDep = {
    adults: Math.max(0, adults - splitInv.adults),
    children: Math.max(0, children - splitInv.children),
    infants: Math.max(0, infants - splitInv.infants),
  };
  const splitRow = (label: string, key: "adults" | "children" | "infants", max: number) => (
    <label className="flex items-center justify-between gap-3 text-sm">
      <span className="text-slate-700">{label}</span>
      <span className="flex items-center gap-2">
        <input
          type="number"
          min={0}
          max={max}
          name={`split_invoice_${key}`}
          value={Math.min(splitInv[key], max)}
          onChange={(e) =>
            setSplitInv((p) => ({ ...p, [key]: Math.max(0, Math.min(max, Math.floor(Number(e.target.value) || 0))) }))
          }
          className="w-16 rounded-lg border border-slate-300 px-2 py-1 text-center"
        />
        <span className="w-24 text-xs text-slate-500">of {max} · {splitDep[key]} on deposit</span>
      </span>
    </label>
  );
  const splitBox = (
    <div className="mt-2 space-y-2 rounded-xl bg-amber-50 p-3 ring-1 ring-amber-200">
      <p className="text-xs font-semibold uppercase tracking-wide text-amber-900">How many on invoice?</p>
      {splitRow("Adults", "adults", adults)}
      {children > 0 ? splitRow("Children", "children", children) : null}
      {infants > 0 ? splitRow("Infants", "infants", infants) : null}
      <p className="text-xs text-amber-900">
        Saved as two bookings for the same guest: one on invoice (nett {supplier?.invoice_nett_percent}%), one on
        deposit ({supplier?.deposit_percent}%). Extras, names and the guest email go on the deposit one.
      </p>
    </div>
  );

  const extraSelections = useMemo(
    () => (extraChoices.productId === productId ? extraChoices.selections : []),
    [extraChoices, productId],
  );
  const extrasPreview = useMemo(() => {
    const original = defaults.extras_snapshot ?? [];
    const originalSelection = original.map((line) => ({
      id: line.id,
      quantity: line.charge_basis === "quantity" ? line.quantity : 1,
    }));
    const unchanged =
      mode === "edit" &&
      productId === (defaults.product_id ?? "") &&
      ticketTypeId === (defaults.ticket_type_id ?? "") &&
      adults === (defaults.adults ?? 2) &&
      children === (defaults.children ?? 0) &&
      infants === (defaults.infants ?? 0) &&
      supplierId === (defaults.supplier_id ?? "") &&
      transport === Boolean(defaults.transport_required) &&
      (effectiveBilling ?? supplier?.billing_mode ?? "deposit") ===
        (defaults.billing_mode ?? supplier?.billing_mode ?? "deposit") &&
      sameExtraSelection(extraSelections, originalSelection);
    if (moneyLocked || unchanged) return { lines: original, error: "" };
    try {
      for (const selected of extraSelections) {
        const catalogueExtra = baseProduct?.show_extras?.find(
          (item) => item.id === selected.id,
        );
        const previous = original.find((line) => line.id === selected.id);
        if (catalogueExtra && !catalogueExtra.active && previous) {
          const nextQuantity =
            catalogueExtra.charge_basis === "per_person"
              ? adults + children + infants
              : catalogueExtra.charge_basis === "per_booking"
                ? 1
                : selected.quantity;
          if (nextQuantity !== previous.quantity)
            throw new Error(
              `Remove the archived extra "${previous.name}" before changing its quantity or passenger count.`,
            );
        }
      }
      return {
        lines: calculateExtras(
          baseProduct?.show_extras ?? [],
          extraSelections,
          adults + children + infants,
          Number(supplier?.invoice_nett_percent ?? 100),
          {
            allowArchived: mode === "edit" && productId === defaults.product_id,
          },
        ),
        error: "",
      };
    } catch (failure) {
      return {
        lines: [] as ExtraSnapshot[],
        error:
          failure instanceof Error
            ? failure.message
            : "Could not calculate extras. Check your selection.",
      };
    }
  }, [
    defaults,
    mode,
    productId,
    ticketTypeId,
    adults,
    children,
    infants,
    supplierId,
    transport,
    effectiveBilling,
    supplier,
    extraSelections,
    moneyLocked,
    baseProduct,
  ]);
  const extraLines = extrasPreview.lines;
  const visibleExtras = (baseProduct?.show_extras ?? []).filter(
    (extra) =>
      extra.active ||
      (productId === defaults.product_id &&
        defaults.extras_snapshot?.some((line) => line.id === extra.id)),
  );
  function updateExtra(id: string, quantity: number | null) {
    const next = extraSelections.filter((item) => item.id !== id);
    if (quantity !== null) next.push({ id, quantity });
    setExtraChoices({ productId, selections: next });
  }

  const money = useMemo(
    () =>
      computeBookingMoney({
        adults,
        children,
        infants,
        product,
        supplier,
        billingMode: effectiveBilling,
        transportRequired: transport,
        transportSupplement: supplement,
        extras: extraLines,
        rateCard,
        frozen,
        roundUpDeposit,
      }),
    [
      adults,
      children,
      infants,
      product,
      supplier,
      transport,
      supplement,
      effectiveBilling,
      extraLines,
      rateCard,
      frozen,
      roundUpDeposit,
    ],
  );
  // "Both": price each part on its own so the summary matches the two bookings saved.
  const splitMoney = useMemo(() => {
    if (!(canPickBilling && billingMode === "split" && mode === "create")) return null;
    const inv = {
      adults: Math.min(splitInv.adults, adults),
      children: Math.min(splitInv.children, children),
      infants: Math.min(splitInv.infants, infants),
    };
    const base = { product, supplier, transportRequired: transport, transportSupplement: supplement, rateCard, frozen, roundUpDeposit };
    return {
      inv,
      dep: { adults: adults - inv.adults, children: children - inv.children, infants: infants - inv.infants },
      invoice: computeBookingMoney({ ...base, ...inv, billingMode: "invoice", extras: [] }),
      deposit: computeBookingMoney({
        ...base,
        adults: adults - inv.adults,
        children: children - inv.children,
        infants: infants - inv.infants,
        billingMode: "deposit",
        extras: extraLines,
      }),
    };
  }, [canPickBilling, billingMode, mode, splitInv, adults, children, infants, product, supplier, transport, supplement, rateCard, frozen, roundUpDeposit, extraLines]);
  const splitSummary = splitMoney ? (
    <div className="mt-4 space-y-2 rounded-xl bg-slate-50 px-3 py-3 text-sm ring-1 ring-slate-200/70">
      <div>
        <p className="font-semibold text-slate-800">
          On invoice · {formatShowOpsPax(splitMoney.inv.adults, splitMoney.inv.children, splitMoney.inv.infants)}
        </p>
        <div className="flex justify-between text-slate-600">
          <span>Ticket total</span>
          <span className="tabular-nums">{moneyFmt(splitMoney.invoice.total_cost)}</span>
        </div>
        <div className="flex justify-between font-semibold text-slate-900">
          <span>Nett to invoice ({supplier?.invoice_nett_percent}%)</span>
          <span className="tabular-nums">{moneyFmt(splitMoney.invoice.nett_total)}</span>
        </div>
      </div>
      <div className="border-t border-slate-200 pt-2">
        <p className="font-semibold text-slate-800">
          On deposit · {formatShowOpsPax(splitMoney.dep.adults, splitMoney.dep.children, splitMoney.dep.infants)}
        </p>
        <div className="flex justify-between text-slate-600">
          <span>Ticket total</span>
          <span className="tabular-nums">{moneyFmt(splitMoney.deposit.total_cost)}</span>
        </div>
        <div className="flex justify-between font-semibold text-slate-900">
          <span>Deposit to collect ({supplier?.deposit_percent}%)</span>
          <span className="tabular-nums">{moneyFmt(splitMoney.deposit.deposit_amount)}</span>
        </div>
      </div>
    </div>
  ) : null;

  /*
   * MHT's own direct sales (MHT Reception / MHT Direct): no % deposit, the guest
   * pays what they pay and the balance is total − paid. On an edit, "paid" is
   * every payment taken so far; more go on top with Add payment.
   */
  const reception = isReceptionPartner(supplier?.partner_type);
  const paidSoFar = mode === "edit" ? Math.max(0, Number(defaults.paid_so_far) || 0) : 0;
  const receptionPaid =
    mode === "edit"
      ? paidSoFar
      : Math.min(Math.max(0, Number(amountPaid) || 0), money.total_cost);
  // On an edit this goes below zero when the guest already paid more than the new
  // total (fewer PAX, no bus): the minus figure is the refund due (Joel/Ruth, 19 Dec).
  const receptionBalance = round2(money.total_cost - receptionPaid);
  /*
   * "Total pending": what the guest still owes after the deposit. On an edit
   * where payments were already taken, it is the total minus what was paid.
   */
  const showPending = money.billing_mode === "deposit" && !reception;
  const totalPending = round2(
    paidSoFar > 0
      ? money.total_cost - paidSoFar
      : Math.max(0, money.total_cost - money.deposit_amount),
  );
  // What the money above was actually priced at — card, master or the frozen original.
  const unit = money.pricing_snapshot;
  // The bus supplement only exists as a separate line when the price came from the master list.
  const supplementTotal =
    transport && product != null && unit.transport_supplement > 0
      ? round2(unit.transport_supplement * (adults + children))
      : 0;
  const priceSourceNote =
    unit.frozen_from
      ? "Prices kept from the original booking."
      : unit.price_source === "rate_card"
        ? `Priced from rate card${unit.rate_card?.name ? ` “${unit.rate_card.name}”` : ""}${
            unit.ticket_uplift
              ? ` plus ${unit.ticket_uplift.name} ${moneyFmt(unit.ticket_uplift.adult)} per adult${
                  unit.ticket_uplift.child !== unit.ticket_uplift.adult
                    ? `, ${moneyFmt(unit.ticket_uplift.child)} per child`
                    : ""
                }`
              : ""
          }.`
        : rateBookLoading
          ? "Checking the partner's rate card…"
          : supplier?.sale_rate_id
            ? "No rate-card price for this show — master price used."
            : null;
  // Commission = the slice the partner keeps (100% − the nett % we invoice them at).
  const commissionPct =
    supplier && money.billing_mode === "invoice"
      ? Math.max(0, round2(100 - Number(supplier.invoice_nett_percent ?? 100)))
      : 0;
  const commissionAmount = round2(
    ((money.total_cost -
      extraLines.reduce((sum, line) => sum + line.gross_total, 0)) *
      commissionPct) /
      100 +
      extraLines.reduce(
        (sum, line) => sum + line.gross_total - line.nett_total,
        0,
      ),
  );

  if (saved) {
    return (
      <BookingSavedPanel
        saved={saved}
        onAnother={() => {
          // A completely clear form (20 Nov 2026, Joel): a fresh page load, so
          // nothing from the booking just saved (or the email it came from) stays.
          // The extra ?new= makes it a new visit, so the browser can't refill the fields.
          window.location.assign(`${window.location.pathname}?new=${Date.now()}`);
        }}
        backHref={(successPath ?? "/dashboard/show-ops/bookings").replace(
          "{ref}",
          encodeURIComponent(saved.ref),
        )}
      />
    );
  }

  return (
    <MissingFieldContext.Provider value={missingId}>
    <form
      className="mt-6 space-y-4"
      noValidate
      onKeyDown={enterToNextField}
      onSubmit={(e) => {
        e.preventDefault();
        if (extrasPreview.error) {
          setMsg(extrasPreview.error);
          return;
        }
        // Required fields, in the order they sit on the form. The first one
        // missing stops the save and takes the desk straight back to it.
        const fdCheck = new FormData(e.currentTarget);
        const guestName = String(fdCheck.get("guest_name") ?? "").trim();
        const dietaryText = [
          ...fdCheck.getAll("dietary_option").map(String),
          String(fdCheck.get("dietary_notes") ?? ""),
        ]
          .join(" ")
          .trim();
        const missing: Array<[boolean, string, string]> = [
          [islands.length > 1 && !island && !product?.island, "bf-island", `Choose the ${config.location_label.toLowerCase()}.`],
          [!showDate, "bf-date", "Choose the date."],
          [!productId, "bf-show", "Choose the show."],
          [adults + children + infants < 1, "bf-pax", "Add at least one guest — a booking can't be for 0 people."],
          [!sellerMode && !supplierId, "bf-partner", "Choose the partner / supplier."],
          [!guestName, "bf-name", "Type the lead booking name."],
          [!hotelId, "bf-hotel", "Choose the guest's hotel, or Private if they're not at a listed hotel."],
          [
            reception && mode === "create" && receptionPaid > 0 && !paymentMethod,
            "bf-paid-by",
            "Choose how the guest paid (Cash, Card or Direct).",
          ],
          [dietary === null, "bf-dietary", "Answer Yes or No for dietary requirements."],
          [dietary === true && !dietaryText, "bf-dietary-details", "Type the dietary requirements (or choose No)."],
        ];
        const firstMissing = missing.find(([isMissing]) => isMissing);
        if (firstMissing) {
          setMissingId(firstMissing[1]);
          setMsg(`This field is required. ${firstMissing[2]}`);
          jumpToField(firstMissing[1]);
          return;
        }
        // Anything else the browser says is missing or wrong (email, bus stop,
        // a custom question…): say which field in words and take the desk to it.
        // A browser bubble alone was easy to miss on the long form (Ruth, 3 Nov).
        const invalid = e.currentTarget.querySelector<HTMLElement>(":invalid:not(fieldset)");
        if (invalid) {
          const m = `Check ${fieldNameFor(invalid)}: ${
            (invalid as HTMLInputElement).validationMessage || "it needs filling in."
          }${invalid.getAttribute("name") === "guest_email" ? " Or tick No email." : ""}`;
          setMissingId(labelIdFor(invalid) ?? "bf-unlabelled");
          setMsg(`This field is required. ${m}`);
          focusInvalidField(invalid);
          return;
        }
        setMissingId(null);
        if (noShowOnDate) {
          const m = `No show on ${showOpsNightLabel(showDate)}${activeIsland ? ` on ${activeIsland}` : ""}. Pick a night the show runs.`;
          setMsg(m);
          if (typeof window !== "undefined") window.alert(m);
          return;
        }
        if (stopBlocked && stopBlockedMessage) {
          const m = `${stopBlockedMessage} Change the date, or set the guest to own way / private transfer.`;
          setMsg(m);
          if (typeof window !== "undefined") window.alert(m);
          return;
        }
        const fd = new FormData(e.currentTarget);
        start(async () => {
          setMsg(null);
          const res = await action(fd);
          if (!res.ok) {
            setMsg(res.message || "Save failed");
            return;
          }
          if (
            mode === "create" &&
            sellerMode &&
            res.id &&
            successPath?.includes("{id}")
          ) {
            router.push(
              successPath
                .replace("{id}", encodeURIComponent(res.id))
                .replace("{ref}", encodeURIComponent(res.message ?? "")),
            );
            router.refresh();
            return;
          }
          if (mode === "create") {
            // Read-back panel: the ref and the pick-up the guest is waiting to hear.
            setSaved({
              id: res.id ?? null,
              confirmationHref:
                res.id && ["Tenerife", "Lanzarote"].includes(String(product?.island ?? ""))
                  ? `/dashboard/show-ops/bookings/${encodeURIComponent(res.id)}/confirmation.pdf`
                  : null,
              ref: res.message ?? "",
              show: product?.name ?? "",
              date: showDate,
              guestName: String(fd.get("guest_name") ?? ""),
              pax: { adults, children, infants },
              transport,
              privateLabel: pickupKind === "private" ? privateLabel : null,
              stopName:
                transport && stop ? `${stop.resort} · ${stop.stop_name}` : null,
              pickupTime:
                transport && stop?.pickup_time
                  ? String(stop.pickup_time).slice(0, 5)
                  : null,
              showTime: product?.show_time
                ? String(product.show_time).slice(0, 5)
                : null,
              total: moneyFmt(money.total_cost),
              dueLabel:
                money.billing_mode === "invoice"
                  ? "Nett to invoice"
                  : reception
                    ? "Total pending"
                    : "Deposit to collect",
              dueAmount: moneyFmt(
                money.billing_mode === "invoice"
                  ? money.nett_total
                  : reception
                    ? receptionBalance
                    : money.deposit_amount,
              ),
            });
            router.refresh();
            return;
          }
          if (successPath) {
            const href = successPath.replace(
              "{ref}",
              encodeURIComponent(res.message ?? ""),
            );
            router.push(href);
            router.refresh();
          } else {
            router.refresh();
          }
        });
      }}
    >
      <input
        type="hidden"
        name="extras"
        value={JSON.stringify(extraSelections)}
      />
      {defaults.id ? (
        <input type="hidden" name="id" value={defaults.id} />
      ) : null}
      {defaults.partner_token ? (
        <input type="hidden" name="partner_token" value={defaults.partner_token} />
      ) : null}
      {moneyLocked ? (
        <>
          <input type="hidden" name="product_id" value={productId} />
          <input type="hidden" name="supplier_id" value={supplierId} />
          <input type="hidden" name="adults" value={adults} />
          <input type="hidden" name="children" value={children} />
          <input type="hidden" name="infants" value={infants} />
          <input type="hidden" name="pickup_kind" value={pickupKind} />
          {transport ? (
            <input type="hidden" name="transport_required" value="1" />
          ) : null}
        </>
      ) : null}
      {msg ? (
        <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">
          {msg}
        </p>
      ) : null}
      {moneyLocked ? (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">
          This booking is on an invoice pack. Pax, show, supplier and transport
          are locked — void the invoice to change them. Comments still save.
        </p>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-3 xl:items-start">
        {/* ── 1 · The show ─────────────────────────────── */}
        <StepColumn step={1} label={`${config.location_label}, date, ticket`}>
          {islands.length > 1 ? (
            <>
              <FieldLabel id="bf-island" required>{config.location_label}</FieldLabel>
              <select
                value={island}
                onChange={(e) => {
                  const next = e.target.value;
                  setIsland(next);
                  setCustomDate(false);
                  // Drop a show or hotel that does not belong to the new location.
                  const keptProduct = products.find((p) => p.id === productId);
                  if (keptProduct && next && keptProduct.island !== next)
                    setProductId("");
                  const keptHotel = hotels.find((h) => h.id === hotelId);
                  if (keptHotel && next && keptHotel.island !== next)
                    setHotelId("");
                }}
                className={INPUT}
                disabled={moneyLocked}
                aria-label={config.location_label}
              >
                <option value="">
                  All {config.location_label.toLowerCase()}s
                </option>
                {islands.map((i) => (
                  <option key={i} value={i}>
                    {i}
                  </option>
                ))}
              </select>
            </>
          ) : null}

          <FieldLabel id="bf-date" required className={islands.length > 1 ? "mt-4" : ""}>
            Date
          </FieldLabel>
          {!nights.length && !customDate ? (
            <select disabled className={INPUT} aria-label="Show date">
              <option>
                No nights on the books{island ? ` for ${island}` : ""}
              </option>
            </select>
          ) : (
            <>
              {customDate && !sellerMode ? (
                <input
                  type="date"
                  name="show_date"
                  required
                  value={showDate}
                  onChange={(e) => setShowDate(e.target.value)}
                  className={INPUT}
                />
              ) : (
                <select
                  name="show_date"
                  required
                  value={showDate}
                  onChange={(e) => setShowDate(e.target.value)}
                  className={INPUT}
                >
                  <option value="">Select a night…</option>
                  {nightGroups.map((g) => (
                    <optgroup key={g.month} label={g.month}>
                      {g.dates.map((d) => (
                        <option key={d} value={d}>
                          {showOpsNightLabel(d)}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              )}
              <ShowOpsNightCalendar
                nights={nights}
                selected={showDate}
                onSelect={(iso) => {
                  setCustomDate(false);
                  setShowDate(iso);
                }}
              />
              <p className="mt-1 text-xs text-slate-500">
                {showDate ? `${showOpsDayName(showDate) ?? ""} — ` : ""}
                purple dates are nights a show runs
                {island ? ` on ${island}` : ""}.{" "}
                {customDate && !sellerMode ? (
                  <button
                    type="button"
                    className="font-semibold text-[var(--show-ops-primary,#7c3aed)] underline"
                    onClick={() => setCustomDate(false)}
                  >
                    Back to listed nights
                  </button>
                ) : !sellerMode ? (
                  <button
                    type="button"
                    className="underline"
                    onClick={() => setCustomDate(true)}
                  >
                    Night not listed
                  </button>
                ) : null}
              </p>
            </>
          )}

          {noShowOnDate ? (
            <div
              role="alert"
              className="mt-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              <p className="font-semibold">
                No show on {showOpsNightLabel(showDate)}
                {activeIsland ? ` on ${activeIsland}` : ""}.
              </p>
              <p className="mt-1 text-xs">
                Nothing runs that night, so this booking can&apos;t be saved. Pick one of the purple nights, or add the night to the show in Master → Shows.
              </p>
            </div>
          ) : null}

          <FieldLabel id="bf-show" required className="mt-4">Show</FieldLabel>
          <select
            name="product_id"
            required
            value={productId}
            onChange={(e) => {
              const next = e.target.value;
              setProductId(next);
              setTicketTypeId("");
              const p = products.find((x) => x.id === next);
              // A hotel from another island cannot survive the show change.
              if (
                p &&
                hotelId &&
                hotelId !== PRIVATE_HOTEL_OPTION &&
                !hotels.some((h) => h.id === hotelId && h.island === p.island)
              ) {
                setHotelId("");
              }
              if (p?.island && p.island !== island) setIsland(p.island);
            }}
            className={INPUT}
            disabled={moneyLocked}
          >
            <option value="">
              {showsForNight.length
                ? "Select a show"
                : products.length
                  ? "Nothing runs that night"
                  : "No shows available with your access"}
            </option>
            {product && !showsForNight.some((p) => p.id === product.id) ? (
              <option value={product.id}>{productPriceLabel(product)}</option>
            ) : null}
            {showsForNight.map((p) => (
              <option key={p.id} value={p.id}>
                {productPriceLabel(p)}
              </option>
            ))}
          </select>
          {products.length === 0 ? (
            <p className="mt-1 text-xs text-amber-700">
              No shows are available with your current access. Contact an
              administrator if you need another show or island.
            </p>
          ) : null}

          {baseProduct ? (
            <label className="mt-4 block text-sm font-medium">
              Ticket type
              <select
                name="ticket_type_id"
                value={ticketTypeId}
                disabled={moneyLocked}
                onChange={(e) => setTicketTypeId(e.target.value)}
                className={INPUT}
              >
                <option value="">Standard ticket</option>
                {(baseProduct.show_ticket_types ?? [])
                  .filter((t) => t.active || t.id === defaults.ticket_type_id)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.active ? "" : " (archived)"}
                    </option>
                  ))}
              </select>
              {moneyLocked ? (
                <input
                  type="hidden"
                  name="ticket_type_id"
                  value={ticketTypeId}
                />
              ) : null}
            </label>
          ) : null}

          <FieldLabel id="bf-pax" required className="mt-4">Adults</FieldLabel>
          <Stepper
            name="adults"
            value={adults}
            onChange={setAdults}
            disabled={moneyLocked}
          />
          <FieldLabel className="mt-4">Children</FieldLabel>
          <Stepper
            name="children"
            value={children}
            onChange={setChildren}
            disabled={moneyLocked}
          />
          <FieldLabel className="mt-4">Infants</FieldLabel>
          <Stepper
            name="infants"
            value={infants}
            onChange={setInfants}
            disabled={moneyLocked}
          />

          {visibleExtras.length || extraSelections.length ? (
            <section
              className="mt-5 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3"
              aria-label="Optional extras"
            >
              <h3 className="text-sm font-semibold text-slate-900">
                Optional extras
              </h3>
              <p className="text-xs text-slate-500">
                Choose any additions. Per-guest extras charge for adults,
                children and infants.
              </p>
              {visibleExtras.map((extra) => {
                const selected = extraSelections.find(
                  (item) => item.id === extra.id,
                );
                const line = extraLines.find((item) => item.id === extra.id);
                return (
                  <div key={extra.id} className="rounded-lg bg-white p-3">
                    <label className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={Boolean(selected)}
                        disabled={moneyLocked}
                        onChange={(event) =>
                          updateExtra(extra.id, event.target.checked ? 1 : null)
                        }
                        className="mt-1"
                      />
                      <span>
                        <span className="font-medium">
                          {line?.name ?? extra.name}
                          {!extra.active ? " (archived)" : ""}
                        </span>
                        <span className="ml-2 text-slate-500">
                          {moneyFmt(line?.unit_price ?? extra.unit_price)} ·{" "}
                          {(line?.charge_basis ?? extra.charge_basis) ===
                          "per_booking"
                            ? "once per booking"
                            : (line?.charge_basis ?? extra.charge_basis) ===
                                "per_person"
                              ? "per guest, including infants"
                              : "each"}
                        </span>
                        {extra.description ? (
                          <span className="mt-1 block text-xs text-slate-500">
                            {extra.description}
                          </span>
                        ) : null}
                      </span>
                    </label>
                    {selected &&
                    (line?.charge_basis ?? extra.charge_basis) ===
                      "quantity" ? (
                      <label className="mt-2 block text-xs font-medium">
                        Quantity
                        <input
                          type="number"
                          min={1}
                          max={100}
                          step={1}
                          value={selected.quantity}
                          disabled={moneyLocked || !extra.active}
                          onChange={(event) =>
                            updateExtra(
                              extra.id,
                              Math.min(
                                100,
                                Math.max(
                                  1,
                                  Math.trunc(Number(event.target.value) || 1),
                                ),
                              ),
                            )
                          }
                          className="ml-2 w-20 rounded-lg border border-slate-200 px-2 py-1"
                        />
                      </label>
                    ) : null}
                    {line ? (
                      <p className="mt-2 text-xs font-medium text-slate-700">
                        {line.quantity} × {moneyFmt(line.unit_price)} ={" "}
                        {moneyFmt(line.gross_total)}
                      </p>
                    ) : null}
                  </div>
                );
              })}
              {extraSelections
                .filter(
                  (selection) =>
                    !visibleExtras.some((extra) => extra.id === selection.id),
                )
                .map((selection) => {
                  const line = defaults.extras_snapshot?.find(
                    (item) => item.id === selection.id,
                  );
                  return (
                    <p key={selection.id} className="text-xs text-slate-600">
                      {line ? (
                        <>
                          Recorded extra: {line.name} · {line.quantity} ×{" "}
                          {moneyFmt(line.unit_price)} ={" "}
                          {moneyFmt(line.gross_total)}
                        </>
                      ) : (
                        "This selected extra is no longer available."
                      )}
                      {!moneyLocked ? (
                        <button
                          type="button"
                          onClick={() => updateExtra(selection.id, null)}
                          className="ml-2 underline"
                        >
                          Remove extra
                        </button>
                      ) : null}
                    </p>
                  );
                })}
              {moneyLocked ? (
                <p className="text-xs text-slate-500">
                  Extras are locked with this invoice.
                </p>
              ) : null}
            </section>
          ) : null}
          {extrasPreview.error ? (
            <p role="alert" className="mt-3 text-sm text-rose-700">
              {extrasPreview.error}
            </p>
          ) : null}

          {sellerMode ? (
            <>
              {canPickBilling ? (
                <>
                  <FieldLabel className="mt-4">How is this booking paid?</FieldLabel>
                  <select
                    name="billing_mode"
                    value={billingMode || supplier?.billing_mode || "deposit"}
                    onChange={(e) => setBillingMode(e.target.value as "deposit" | "invoice" | "split")}
                    className={INPUT}
                  >
                    <option value="deposit">Deposit — take {supplier?.deposit_percent}% from the guest now, rest paid at the show</option>
                    <option value="invoice">Invoice — we bill you nett {supplier?.invoice_nett_percent}% on the monthly invoice</option>
                    {mode === "create" ? <option value="split">Both — some guests on invoice, the rest on deposit</option> : null}
                  </select>
                  <p className="mt-1 text-xs text-slate-500">You can do both. Pick the one that fits this booking.</p>
                  {billingMode === "split" && mode === "create" ? splitBox : null}
                </>
              ) : null}
              <input type="hidden" name="supplier_id" value={supplierId} />
              <input
                type="hidden"
                name="sales_channel"
                value={
                  supplier?.partner_type || defaults.sales_channel || "partner"
                }
              />
            </>
          ) : (
            <>
              <FieldLabel id="bf-partner" required className="mt-4">Partner / supplier</FieldLabel>
              <SearchableSelect
                name="supplier_id"
                value={supplierId}
                onChange={setSupplierId}
                options={supplierOptions}
                disabled={moneyLocked}
                required
                ariaLabel="Partner / supplier"
                placeholder="Type a partner name…"
              />
              {canPickBilling ? (
                <>
                  <FieldLabel className="mt-4">
                    Billing for this booking
                  </FieldLabel>
                  <select
                    name="billing_mode"
                    value={billingMode || supplier?.billing_mode || "deposit"}
                    onChange={(e) =>
                      setBillingMode(e.target.value as "deposit" | "invoice" | "split")
                    }
                    className={INPUT}
                  >
                    <option value="deposit">
                      {reception
                        ? "Total price — no deposit, take what the guest pays"
                        : `Deposit — collect ${supplier?.deposit_percent}% now`}
                    </option>
                    <option value="invoice">
                      Invoice — nett {supplier?.invoice_nett_percent}% on the
                      monthly pack
                    </option>
                    {mode === "create" ? (
                      <option value="split">Both — some guests on invoice, the rest on deposit</option>
                    ) : null}
                  </select>
                  {billingMode === "split" && mode === "create" ? splitBox : null}
                  <p className="mt-1 text-xs text-slate-500">
                    {supplier?.name} is allowed to switch. Their default is{" "}
                    {supplier?.billing_mode}.
                  </p>
                </>
              ) : null}

              {/* No picker: the channel always follows the partner's type (see the effect above). */}
              <input type="hidden" name="sales_channel" value={channel} />
            </>
          )}

          {splitSummary}
          <div className={splitMoney ? "hidden" : "mt-4 space-y-1.5 rounded-xl bg-slate-50 px-3 py-3 text-sm ring-1 ring-slate-200/70"}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-slate-600">
                {sellerMode ? "Your rate" : reception && money.billing_mode !== "invoice" ? "Total price" : "Ticket total"}
                {product ? (
                  <span className="text-slate-400">
                    : {adults} × {moneyFmt(unit.adult_price - unit.transport_supplement)}
                    {children > 0
                      ? ` + ${children} × ${moneyFmt(unit.child_price - unit.transport_supplement)}`
                      : ""}
                    {supplementTotal > 0
                      ? ` + bus ${moneyFmt(supplementTotal)}`
                      : ""}
                  </span>
                ) : null}
              </span>
              <span className="font-semibold tabular-nums text-slate-900">
                {moneyFmt(money.total_cost)}
              </span>
            </div>
            {priceSourceNote ? (
              <p className="text-xs text-slate-500">{priceSourceNote}</p>
            ) : null}
            {commissionPct > 0 ? (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-slate-600">
                  {sellerMode ? "Your commission" : "Partner commission"} (
                  {commissionPct}%)
                </span>
                <span className="font-semibold tabular-nums text-rose-600">
                  −{moneyFmt(commissionAmount)}
                </span>
              </div>
            ) : null}
            {reception && money.billing_mode !== "invoice" && receptionPaid > 0 ? (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-slate-600">{mode === "edit" ? "Paid so far" : "Paid now"}</span>
                <span className="font-semibold tabular-nums text-slate-900">{moneyFmt(receptionPaid)}</span>
              </div>
            ) : null}
            <div className="flex items-baseline justify-between gap-2 border-t border-slate-200 pt-1.5">
              <span className="font-semibold text-slate-900">
                {money.billing_mode === "invoice"
                  ? "Nett to invoice"
                  : reception
                    ? "Total pending"
                    : "Deposit to collect"}
              </span>
              <span
                className="text-lg font-semibold tabular-nums"
                style={{ color: ACCENT }}
              >
                {moneyFmt(
                  money.billing_mode === "invoice"
                    ? money.nett_total
                    : reception
                      ? receptionBalance
                      : money.deposit_amount,
                )}
              </span>
            </div>
            {!sellerMode && !reception && money.billing_mode === "deposit" ? (
              <label className="mt-1 flex items-start gap-2 text-sm text-slate-700">
                {moneyLocked ? null : (
                  <input type="hidden" name="deposit_round_up_field" value="1" />
                )}
                <input
                  type="checkbox"
                  name="deposit_round_up"
                  value="1"
                  checked={roundUpDeposit}
                  disabled={moneyLocked}
                  onChange={(e) => setRoundUpDeposit(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Round up deposit
                  <span className="block text-xs text-slate-500">
                    Rounds the deposit up to the next whole euro (e.g. 29.40 becomes 30.00).
                  </span>
                </span>
              </label>
            ) : null}
            {showPending ? (
              <>
                {paidSoFar > 0 ? (
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-slate-600">Paid so far</span>
                    <span className="font-semibold tabular-nums text-slate-900">{moneyFmt(paidSoFar)}</span>
                  </div>
                ) : null}
                <div className="flex items-baseline justify-between gap-2 border-t border-slate-200 pt-1.5">
                  <span className="font-semibold text-slate-900">
                    Total pending
                    {totalPending < 0 ? <RefundDueNote /> : null}
                  </span>
                  <span className="text-lg font-semibold tabular-nums text-rose-700">{moneyFmt(totalPending)}</span>
                </div>
              </>
            ) : null}
            {reception && money.billing_mode !== "invoice" && mode === "create" ? (
              <div className="mt-2">
                <FieldLabel>Amount paid by guest ({moneyFmt(0).replace(/[\d.,\s]/g, "") || "€"})</FieldLabel>
                <input
                  type="number"
                  name="amount_paid"
                  min={0}
                  step="0.01"
                  inputMode="decimal"
                  value={amountPaid}
                  onChange={(e) => setAmountPaid(e.target.value)}
                  placeholder="0.00"
                  className={INPUT}
                />
                <p className="mt-1 text-xs text-slate-500">
                  Direct booking: no deposit. Type what the guest actually paid; the rest shows as pending on the booking and the night list. More payments can be added later.
                </p>
              </div>
            ) : null}
          </div>

          {sellerMode ? null : (
            <>
              <FieldLabel id="bf-paid-by" className="mt-3" required={reception && mode === "create" && receptionPaid > 0}>
                Paid by
              </FieldLabel>
              <select
                name="payment_method"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className={INPUT}
                aria-label="Paid by"
              >
                <option value="">—</option>
                {SHOW_OPS_PAYMENT_METHOD_CHOICES.map((m) => (
                  <option key={m} value={m}>
                    {SHOW_OPS_PAYMENT_METHOD_LABELS[m]}
                  </option>
                ))}
                {paymentMethod &&
                !(SHOW_OPS_PAYMENT_METHOD_CHOICES as string[]).includes(paymentMethod) ? (
                  <option value={paymentMethod}>
                    {(SHOW_OPS_PAYMENT_METHOD_LABELS as Record<string, string>)[paymentMethod] ?? paymentMethod}
                  </option>
                ) : null}
              </select>
            </>
          )}

          {nightLoad ? (
            <div className="mt-3 rounded-xl bg-violet-50/70 px-3 py-2.5 ring-1 ring-violet-100">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-violet-900/60">
                Capacity left tonight
              </p>
              <p className="text-lg font-semibold tabular-nums text-violet-900">
                {nightLoad.show_free != null
                  ? `${nightLoad.show_free} tickets`
                  : `${nightLoad.show_pax} booked`}
              </p>
              <p className="text-[11px] text-violet-900/60">
                {nightLoad.seats_ordered != null
                  ? `Bus ${nightLoad.bus_pax}/${nightLoad.seats_ordered} · ${nightLoad.bus_free} seats free`
                  : "No bus ordered for this night yet"}
              </p>
              {nightLoad.close_kind === "full" ? (
                <p className="mt-1 text-xs font-semibold text-rose-800">
                  Fully closed — partners cannot add more. Office can still
                  override.
                </p>
              ) : nightLoad.close_kind === "part" ? (
                <p className="mt-1 text-xs font-semibold text-amber-800">
                  Part close — last seats only.
                </p>
              ) : null}
            </div>
          ) : null}
        </StepColumn>

        {/* Columns 2 + 3, with the summary and price breakdown stacked in the
            space under them so the page does not need a long scroll. */}
        <div className="grid gap-4 xl:col-span-2 xl:grid-cols-2 xl:items-start">
        {/* ── 2 · Attendees ────────────────────────────── */}
        <StepColumn
          step={2}
          label="Attendees"
          note={paxSlots ? `${paxSlots} of ${paxSlots}` : undefined}
        >
          <FieldLabel id="bf-name" required>Lead booking name</FieldLabel>
          <input
            name="guest_name"
            required
            defaultValue={defaults.guest_name}
            className={INPUT}
          />
          <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
            <div>
              <FieldLabel>Mobile</FieldLabel>
              <PhoneInput name="guest_mobile" defaultValue={defaults.guest_mobile} defaultCode="44" placeholder="7700 900123" className={INPUT} />
            </div>
            <div>
              <FieldLabel id="bf-email" required={!noEmail}>Email</FieldLabel>
              <input
                type="email"
                name="guest_email"
                required={!noEmail}
                defaultValue={defaults.guest_email ?? ""}
                className={INPUT}
              />
              <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-500">
                <input
                  type="checkbox"
                  name="no_email"
                  value="1"
                  checked={noEmail}
                  onChange={(e) => setNoEmail(e.target.checked)}
                />
                Guest has no email
              </label>
            </div>
          </div>
          {mode === "create" ? (
            <label className="mt-3 flex items-start gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                name="send_ticket"
                value="1"
                defaultChecked
                className="mt-0.5"
              />
              Send the guest their ticket (email / text) with QR and pick-up
              details
            </label>
          ) : (
            <label className="mt-3 flex items-start gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                name="send_update"
                value="1"
                defaultChecked
                className="mt-0.5"
              />
              If anything the guest sees changes (date, guests, hotel, pick-up,
              total…), send them the updated booking by email and WhatsApp
            </label>
          )}

          {paxSlots > 0 ? (
            <div className="mt-4 space-y-2">
              {Array.from({ length: paxSlots }, (_, i) => {
                const type = attendeeType(i);
                const note = attNotes[i] ?? "";
                const flagged = Boolean(note.trim());
                return (
                  <div
                    key={i}
                    className={`rounded-xl px-3 py-2.5 ring-1 ${
                      flagged
                        ? "bg-violet-50 ring-violet-200"
                        : "bg-white ring-slate-200"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <Users
                        className="h-4 w-4 shrink-0 text-slate-400"
                        aria-hidden
                      />
                      <input
                        name={`attendee_name_${i}`}
                        value={attNames[i] ?? ""}
                        onChange={(e) =>
                          setAttNames((l) => setAt(l, i, e.target.value))
                        }
                        placeholder={`${type === "adult" ? "Adult" : type === "child" ? "Child" : "Infant"} ${i + 1}`}
                        className="w-full border-0 bg-transparent p-0 text-sm font-semibold text-slate-900 placeholder:font-normal placeholder:text-slate-400 focus:outline-none focus:ring-0"
                      />
                    </div>
                    <div className="mt-1 flex items-center gap-2 pl-6">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        {type}
                      </span>
                      <span className="text-slate-300">·</span>
                      <input
                        name={`attendee_note_${i}`}
                        value={note}
                        onChange={(e) =>
                          setAttNotes((l) => setAt(l, i, e.target.value))
                        }
                        placeholder="no notes"
                        className={`w-full border-0 bg-transparent p-0 text-xs focus:outline-none focus:ring-0 ${
                          flagged
                            ? "font-medium text-violet-900"
                            : "text-slate-500 placeholder:text-slate-400"
                        }`}
                      />
                      {flagged ? (
                        <span className="shrink-0 rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-violet-700">
                          meal
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              <p className="rounded-xl border border-dashed border-slate-300 px-3 py-2 text-center text-xs text-slate-500">
                Change the adult / child / infant counts to add or remove
                attendees
              </p>
            </div>
          ) : null}

          <fieldset className="mt-4">
            <FieldLabel id="bf-dietary" required>
              Dietary requirements?
            </FieldLabel>
            <div className="flex gap-2">
              {([
                [true, "Yes"],
                [false, "No"],
              ] as const).map(([val, label]) => (
                <label
                  key={label}
                  className={`flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold ${
                    dietary === val
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-300 bg-white text-slate-800"
                  }`}
                >
                  <input
                    type="radio"
                    name="dietary_required"
                    value={val ? "1" : "0"}
                    checked={dietary === val}
                    onChange={() => setDietary(val)}
                    className="sr-only"
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          {dietary ? (
            <FieldLabel id="bf-dietary-details" required className="mt-2">
              Dietary details
            </FieldLabel>
          ) : null}
          {dietary &&
          config.dietary_mode === "options" &&
          config.dietary_options.length ? (
            <fieldset className="space-y-2 text-sm">
              <div className="flex flex-wrap gap-3">
                {config.dietary_options.map((opt) => (
                  <label
                    key={opt}
                    className="flex items-center gap-1.5 text-xs"
                  >
                    <input
                      type="checkbox"
                      name="dietary_option"
                      value={opt}
                      defaultChecked={Boolean(
                        defaults.dietary_notes?.includes(opt),
                      )}
                    />
                    {opt}
                  </label>
                ))}
              </div>
              <input
                id="bf-dietary-notes"
                name="dietary_notes"
                defaultValue=""
                placeholder="Extra notes"
                className={INPUT}
              />
            </fieldset>
          ) : null}
          {dietary &&
          (config.dietary_mode !== "options" ||
            !config.dietary_options.length) ? (
            <input
              id="bf-dietary-notes"
              name="dietary_notes"
              defaultValue={defaults.dietary_notes ?? ""}
              className={INPUT}
              placeholder="Type the dietary requirements, e.g. 1x gluten free, child nut allergy"
            />
          ) : null}
          {config.booking_questions.map((q) => (
            <div key={q.id} className="mt-3">
              <CustomQuestionField q={q} defaults={defaults.custom_answers} />
            </div>
          ))}
        </StepColumn>

        {/* ── 3 · Pick-up ──────────────────────────────── */}
        <StepColumn step={3} label="Pick-up">
          <FieldLabel id="bf-hotel" required>Hotel</FieldLabel>
          <SearchableSelect
            name="hotel_id"
            value={hotelId}
            onChange={setHotelId}
            options={hotelOptions}
            required
            ariaLabel="Hotel"
            placeholder="Type a hotel, or Private…"
          />
          {activeIsland && hotelsForIsland.length === 0 ? (
            <p className="mt-1 text-xs text-amber-700">
              No hotels on {activeIsland} yet — add under Master data.
            </p>
          ) : null}

          <FieldLabel className="mt-3">Getting there</FieldLabel>
          <select
            name="pickup_kind"
            value={pickupKind}
            disabled={moneyLocked}
            onChange={(e) => setPickupKind(e.target.value as PickupKind)}
            className={INPUT}
            aria-label="Getting there"
          >
            <option
              value="bus"
              disabled={product?.transport_available === false}
            >
              Bus
            </option>
            <option value="private">Private</option>
            <option value="own_way">Own way</option>
          </select>
          {moneyLocked ? null : (
            <input
              type="hidden"
              name="transport_required"
              value={transport ? "1" : "0"}
            />
          )}
          <p className="mt-1 text-xs text-slate-500">
            {product?.transport_available === false
              ? "No bus on this show."
              : supplier?.sale_rate_id
                ? "Bus and no-bus prices come from the partner's rate card. Infants free."
                : supplement > 0
                  ? `Bus adds ${moneyFmt(supplement)} per adult & child, infants free.`
                  : "Bus puts them on the coach list. Private and own way pay the no-bus price."}
          </p>

          {hotelId === PRIVATE_HOTEL_OPTION || pickupKind === "private" ? (
            <>
              {/* Own way (free guests, raffle winners…): no pick-up to plan, so
                  Staying at and Resort are optional (Richard, 20 Dec 2026). */}
              <FieldLabel id="bf-staying" required={pickupKind !== "own_way"} className="mt-3">Staying at</FieldLabel>
              <select
                name="private_accommodation"
                required={pickupKind !== "own_way"}
                value={privateAcc}
                onChange={(e) => setPrivateAcc(e.target.value)}
                className={INPUT}
                aria-label="Staying at"
              >
                <option value="">Pick one…</option>
                {PRIVATE_ACCOMMODATIONS.map((a) => (
                  <option key={a} value={a}>
                    {PRIVATE_ACCOMMODATION_LABELS[a]}
                  </option>
                ))}
              </select>
              <FieldLabel id="bf-resort" required={pickupKind !== "own_way"} className="mt-3">Resort</FieldLabel>
              {zoneOptions.length ? (
                <select
                  name="private_zone"
                  required={pickupKind !== "own_way"}
                  value={privateZone}
                  onChange={(e) => setPrivateZone(e.target.value)}
                  className={INPUT}
                  aria-label="Resort"
                >
                  <option value="">Pick a resort…</option>
                  {privateZone &&
                  !zoneOptions.some((z) => z.code === privateZone) ? (
                    <option value={privateZone}>{privateZone}</option>
                  ) : null}
                  {zoneOptions.map((z) => (
                    <option key={z.code} value={z.code}>
                      {z.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  name="private_zone"
                  value={privateZone}
                  onChange={(e) => setPrivateZone(e.target.value.toUpperCase())}
                  placeholder="Resort code, e.g. PDC"
                  className={INPUT}
                  aria-label="Resort"
                />
              )}
              <p className="mt-1 text-xs text-slate-500">
                Office list shows: {privateLabel}.
              </p>
            </>
          ) : null}

          {transport ? (
            <>
              <FieldLabel id="bf-stop" required={transport} className="mt-4">Pick-up point</FieldLabel>
              <SearchableSelect
                name="pickup_stop_id"
                value={pickupStopId}
                onChange={setPickupStopId}
                options={stopOptions}
                ariaLabel="Pick-up point"
                placeholder="Type a pickup or hotel name…"
                emptyLabel="— pick a stop —"
              />
              <p className="mt-1 text-xs text-slate-500">
                {hotel?.bus_stop_id && pickupStopId === hotel.bus_stop_id
                  ? `Assigned by hotel${stop?.resort ? `: ${stop.resort}` : ""}.`
                  : hotel?.bus_stop_id && pickupStopId
                    ? "Custom stop (not the hotel default)."
                    : "Changing this only moves this booking."}
              </p>
              {stopBlocked && stopBlockedMessage ? (
                <div
                  role="alert"
                  className="mt-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
                >
                  <p className="font-semibold">{stopBlockedMessage}</p>
                  <p className="mt-1 text-xs">
                    Change the date, pick a stop that runs that night, or switch the guest to:
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setPickupKind("own_way")}
                      className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-red-800 ring-1 ring-red-200"
                    >
                      Guest makes own way
                    </button>
                    <button
                      type="button"
                      onClick={() => setPickupKind("private")}
                      className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-red-800 ring-1 ring-red-200"
                    >
                      Private transfer
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="mt-3 space-y-2 rounded-xl bg-slate-50 px-4 py-3 ring-1 ring-slate-200/70">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Pick-up
                  </p>
                  <p className="text-2xl font-semibold tabular-nums text-slate-900">
                    {stop?.pickup_time
                      ? String(stop.pickup_time).slice(0, 5)
                      : "—"}
                  </p>
                </div>
                <div className="border-t border-slate-200 pt-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Show starts
                  </p>
                  {product?.show_time ? (
                    <p className="text-2xl font-semibold tabular-nums text-slate-900">
                      {String(product.show_time).slice(0, 5)}
                    </p>
                  ) : (
                    <p className="text-xs text-amber-700">
                      {product
                        ? `No start time saved for ${product.name} — set it under Shows.`
                        : "Pick a show first."}
                    </p>
                  )}
                </div>
              </div>
            </>
          ) : null}

          <FieldLabel className="mt-4">Supplier ticket #</FieldLabel>
          <input
            name="supplier_ticket_number"
            defaultValue={defaults.supplier_ticket_number ?? ""}
            className={INPUT}
          />
          {mode === "create" ? (
            <>
              <FieldLabel className="mt-3">Ticket photo</FieldLabel>
              <input
                name="ticket_photo"
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                className="mt-1 block w-full text-sm text-slate-700 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-slate-700"
              />
              <p className="mt-1 text-xs text-slate-500">
                {sellerMode
                  ? "A photo of the ticket or voucher you gave the guest. The office sees it on the booking, the night list and at the door."
                  : "The partner's voucher or ticket, if there is one. Shows on the booking, the night lists and the door. Up to 5 MB."}
              </p>
            </>
          ) : null}
          <FieldLabel className="mt-3">Comments (office list)</FieldLabel>
          <textarea
            name="office_comments"
            rows={2}
            defaultValue={defaults.office_comments ?? ""}
            className={INPUT}
          />
          {sellerMode ? null : (
            <>
              <FieldLabel className="mt-3">Office-only comments</FieldLabel>
              <textarea
                name="office_only_comments"
                rows={2}
                defaultValue={defaults.office_only_comments ?? ""}
                className={INPUT}
              />
            </>
          )}
        </StepColumn>

      {/* ── Summary + price breakdown ─────────────────── */}
      <div className="grid gap-4 lg:grid-cols-2 xl:col-span-2 xl:grid-cols-1">
        <div className="rounded-2xl bg-slate-900 p-5 text-sm text-white">
          <h3 className="font-semibold">Booking summary</h3>
          <dl className="mt-3 space-y-2">
            <SummaryLine label="Show" value={product?.name ?? "—"} />
            <SummaryLine
              label="Date"
              value={
                showDate
                  ? `${showOpsDayName(showDate) ?? ""}, ${showDate}`
                  : "—"
              }
            />
            <SummaryLine
              label="Attendees"
              value={
                [
                  adults ? `${adults} Adult${adults === 1 ? "" : "s"}` : "",
                  children
                    ? `${children} Child${children === 1 ? "" : "ren"}`
                    : "",
                  infants ? `${infants} Infant${infants === 1 ? "" : "s"}` : "",
                ]
                  .filter(Boolean)
                  .join(", ") || "—"
              }
            />
            {transport ? (
              <>
                <SummaryLine
                  label="Pick-up point"
                  value={
                    stop ? `${stop.resort} · ${stop.stop_name}` : "Not set"
                  }
                />
                <SummaryLine
                  label="Pick-up time"
                  value={
                    stop?.pickup_time
                      ? String(stop.pickup_time).slice(0, 5)
                      : "—"
                  }
                />
              </>
            ) : pickupKind === "private" ? (
              <SummaryLine label="Transport" value={privateLabel} />
            ) : (
              <SummaryLine label="Transport" value="Guest makes own way" />
            )}
            <SummaryLine
              label="Show time"
              value={
                product?.show_time ? String(product.show_time).slice(0, 5) : "—"
              }
            />
            {specialMeals > 0 || dietary ? (
              <SummaryLine
                label="Special notes"
                value={
                  specialMeals > 0
                    ? `${specialMeals} special meal${specialMeals === 1 ? "" : "s"}`
                    : "Dietary noted"
                }
              />
            ) : null}
          </dl>
        </div>

        <div className="rounded-2xl bg-white p-5 text-sm shadow-sm ring-1 ring-slate-200/80">
          <h3 className="font-semibold text-slate-900">Price breakdown</h3>
          <dl className="mt-3 space-y-2">
            {product ? (
              <>
                <PriceLine
                  label={`Adults (${adults} × ${moneyFmt(unit.adult_price - unit.transport_supplement)})`}
                  value={moneyFmt(round2(adults * (unit.adult_price - unit.transport_supplement)))}
                />
                {children > 0 ? (
                  <PriceLine
                    label={`Children (${children} × ${moneyFmt(unit.child_price - unit.transport_supplement)})`}
                    value={moneyFmt(
                      round2(children * (unit.child_price - unit.transport_supplement)),
                    )}
                  />
                ) : null}
                {infants > 0 && unit.infant_price > 0 ? (
                  <PriceLine
                    label={`Infants (${infants} × ${moneyFmt(unit.infant_price)})`}
                    value={moneyFmt(round2(infants * unit.infant_price))}
                  />
                ) : null}
                {supplementTotal > 0 ? (
                  <PriceLine
                    label={`Transport (${adults + children} × ${moneyFmt(supplement)}${infants > 0 ? ", infants free" : ""})`}
                    value={moneyFmt(supplementTotal)}
                  />
                ) : null}
              </>
            ) : (
              <p className="text-slate-500">Pick a show to see the price.</p>
            )}
            {extraLines.map((line) => (
              <PriceLine
                key={line.id}
                label={`${line.name} (${line.quantity} × ${moneyFmt(line.unit_price)})`}
                value={moneyFmt(line.gross_total)}
              />
            ))}
            <div className="border-t border-slate-200 pt-2">
              <PriceLine
                label={
                  sellerMode
                    ? "Your rate including extras"
                    : reception && money.billing_mode !== "invoice"
                      ? "Total price including extras"
                      : "Total including extras"
                }
                value={moneyFmt(money.total_cost)}
                strong
              />
            </div>
            {commissionPct > 0 && !splitMoney ? (
              <PriceLine
                label={`${sellerMode ? "Your commission" : "Partner commission"} (${commissionPct}%)`}
                value={`− ${moneyFmt(commissionAmount)}`}
                tone="rose"
              />
            ) : null}
          </dl>
          {splitMoney ? (
            <div className="mt-3 space-y-2">
              {[
                { label: `Nett to invoice · ${formatShowOpsPax(splitMoney.inv.adults, splitMoney.inv.children, splitMoney.inv.infants)}`, value: splitMoney.invoice.nett_total },
                { label: `Deposit to collect · ${formatShowOpsPax(splitMoney.dep.adults, splitMoney.dep.children, splitMoney.dep.infants)}`, value: splitMoney.deposit.deposit_amount },
              ].map((row) => (
                <div
                  key={row.label}
                  className="flex items-baseline justify-between gap-2 rounded-xl px-3 py-2.5"
                  style={{ backgroundColor: "rgba(124,58,237,0.08)" }}
                >
                  <span className="font-semibold" style={{ color: ACCENT }}>{row.label}</span>
                  <span className="text-lg font-semibold tabular-nums" style={{ color: ACCENT }}>{moneyFmt(row.value)}</span>
                </div>
              ))}
              <p className="px-3 text-xs text-slate-500">Saved as two bookings: one on invoice, one on deposit.</p>
            </div>
          ) : null}
          <div
            className={splitMoney ? "hidden" : "mt-3 flex items-baseline justify-between gap-2 rounded-xl px-3 py-2.5"}
            style={{ backgroundColor: "rgba(124,58,237,0.08)" }}
          >
            <span className="font-semibold" style={{ color: ACCENT }}>
              {money.billing_mode === "invoice"
                ? "Nett to invoice"
                : reception
                  ? "Total price"
                  : "Deposit to collect"}
            </span>
            <span
              className="text-lg font-semibold tabular-nums"
              style={{ color: ACCENT }}
            >
              {moneyFmt(
                money.billing_mode === "invoice"
                  ? money.nett_total
                  : reception
                    ? money.total_cost
                    : money.deposit_amount,
              )}
            </span>
          </div>
          {reception && money.billing_mode !== "invoice" ? (
            <div className="mt-2 space-y-1 px-3">
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="text-slate-600">{mode === "edit" ? "Paid so far" : "Paid now"}</span>
                <span className="font-semibold tabular-nums text-slate-900">{moneyFmt(receptionPaid)}</span>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-semibold text-slate-900">
                  Total pending
                  {receptionBalance < 0 ? <RefundDueNote /> : null}
                </span>
                <span className="text-lg font-semibold tabular-nums text-rose-700">{moneyFmt(receptionBalance)}</span>
              </div>
            </div>
          ) : null}
          {showPending && !splitMoney ? (
            <div className="mt-2 space-y-1 px-3">
              {paidSoFar > 0 ? (
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="text-slate-600">Paid so far</span>
                  <span className="font-semibold tabular-nums text-slate-900">{moneyFmt(paidSoFar)}</span>
                </div>
              ) : null}
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-semibold text-slate-900">
                  Total pending
                  <span className="block text-xs font-normal text-slate-500">
                    {paidSoFar > 0 ? "Total minus what has been paid" : "Total minus the deposit"}
                  </span>
                  {totalPending < 0 ? <RefundDueNote /> : null}
                </span>
                <span className="text-lg font-semibold tabular-nums text-rose-700">{moneyFmt(totalPending)}</span>
              </div>
            </div>
          ) : null}
          <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
            Once confirmed, the booking appears in that night&apos;s lists
            {money.billing_mode === "invoice"
              ? " and on the next invoice."
              : " and on the bus board."}
          </p>
        </div>
      {/* Cancel + Confirm sit in the space under the price breakdown. */}
      <div className="grid grid-cols-2 gap-3 lg:col-span-2 xl:col-span-1">
        {msg ? (
          <p role="alert" className="col-span-2 rounded-lg bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800 ring-1 ring-rose-200">
            {missingId ? <span className="mr-1 text-lg leading-none text-rose-600">*</span> : null}
            {msg}
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => router.back()}
          className="flex items-center justify-center rounded-2xl bg-white px-4 py-5 text-xl font-bold text-slate-700 shadow-md ring-1 ring-slate-200 hover:bg-slate-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={pending || Boolean(extrasPreview.error)}
          className="flex items-center justify-center gap-3 rounded-2xl px-4 py-5 text-xl font-bold text-white shadow-md disabled:opacity-60"
          style={{ backgroundColor: ACCENT }}
        >
          <Check className="h-7 w-7" aria-hidden />
          {pending
            ? "Saving…"
            : mode === "edit"
              ? "Update booking"
              : "Confirm booking"}
        </button>
      </div>
      </div>
        </div>
      </div>

    </form>
    </MissingFieldContext.Provider>
  );
}

const INPUT =
  "w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-100";
const ACCENT = "var(--show-ops-primary,#7c3aed)";

/** Which field label the save stopped on, so that label can say "This field is required". */
const MissingFieldContext = createContext<string | null>(null);

function FieldLabel({
  children,
  className = "",
  id,
  required = false,
}: {
  children: React.ReactNode;
  className?: string;
  /** Lets the save check scroll back to this field when it is missing. */
  id?: string;
  /** Shows a red asterisk: the booking cannot be saved without this field. */
  required?: boolean;
}) {
  const missing = useContext(MissingFieldContext);
  const flagged = Boolean(id) && missing === id;
  return (
    <p
      id={id}
      className={`mb-1 scroll-mt-24 text-[10px] font-semibold uppercase tracking-wider ${flagged ? "text-rose-700" : "text-slate-400"} ${className}`}
    >
      {children}
      {required || flagged ? (
        <span className="ml-0.5 text-rose-600" aria-hidden="true">
          *
        </span>
      ) : null}
      {flagged ? (
        <span role="alert" className="ml-2 rounded bg-rose-50 px-1.5 py-0.5 text-[11px] font-semibold normal-case tracking-normal text-rose-700 ring-1 ring-rose-200">
          This field is required
        </span>
      ) : null}
    </p>
  );
}

const NEXT_FIELD_SELECTOR =
  'input:not([type=hidden]):not([disabled]):not([tabindex="-1"]),select:not([disabled]),textarea:not([disabled]),button[aria-haspopup]:not([disabled])';

/**
 * Enter in a box moves the cursor to the next field instead of saving the
 * booking (Joel, 2 Nov). Buttons and long-text boxes keep their own Enter, and
 * pickers that already use Enter (the search lists) stop it before it gets here.
 */
function enterToNextField(e: React.KeyboardEvent<HTMLFormElement>) {
  if (e.key !== "Enter" || e.defaultPrevented || e.nativeEvent.isComposing) return;
  if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
  const el = e.target as HTMLElement;
  if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return;
  if (el instanceof HTMLInputElement && ["submit", "button", "reset"].includes(el.type)) return;
  e.preventDefault();
  const groupOf = (f: HTMLElement) =>
    f instanceof HTMLInputElement && f.type === "radio" && f.name ? f.name : null;
  const seenGroups = new Set<string>();
  const fields = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>(NEXT_FIELD_SELECTOR),
  ).filter((f) => {
    if (f !== el && f.getClientRects().length === 0 && !f.classList.contains("sr-only")) return false;
    // One stop per Yes / No group: the box Enter was pressed in, or the group's first option.
    const group = groupOf(f);
    if (!group) return true;
    if (group === groupOf(el)) return f === el;
    if (seenGroups.has(group)) return false;
    seenGroups.add(group);
    return true;
  });
  const at = fields.indexOf(el);
  if (at >= 0) fields[at + 1]?.focus();
}

/** The id of the field label above an invalid control, when it has one. */
function labelIdFor(el: HTMLElement): string | null {
  let node: Element | null = el.closest("div.relative") ?? el;
  for (let i = 0; node && i < 4; i += 1) {
    let prev = node.previousElementSibling;
    while (prev) {
      if (prev.tagName === "P" && prev.className.includes("uppercase")) return prev.id || null;
      prev = prev.previousElementSibling;
    }
    node = node.parentElement;
  }
  return null;
}

/** The field's name as the desk sees it: its label above, or its aria-label. */
function fieldNameFor(el: HTMLElement): string {
  const aria = el.getAttribute("aria-label");
  // SearchableSelect's hidden check box sits next to the picker button, which has the label.
  const box = el.closest("div.relative");
  const picker = box?.querySelector<HTMLElement>("button[aria-haspopup]");
  const pickerName = picker?.getAttribute("aria-label");
  if (pickerName) return `the ${pickerName.toLowerCase()}`;
  let node: Element | null = box ?? el;
  for (let i = 0; node && i < 4; i += 1) {
    let prev = node.previousElementSibling;
    while (prev) {
      if (prev.tagName === "P" && prev.className.includes("uppercase")) {
        return `“${(prev.textContent ?? "").replace("*", "").trim()}”`;
      }
      prev = prev.previousElementSibling;
    }
    node = node.parentElement;
  }
  return aria ? `“${aria}”` : "the highlighted field";
}

/** Scroll to an invalid field and put the cursor there (or on its picker button). */
function focusInvalidField(el: HTMLElement) {
  const box = el.closest("div.relative");
  const picker = box?.querySelector<HTMLElement>("button[aria-haspopup]");
  const target = el.getClientRects().length && !el.classList.contains("pointer-events-none") ? el : picker ?? el;
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.focus({ preventScroll: true });
}

/** Scroll to a field's label and put the cursor in the field under it. */
function jumpToField(id: string) {
  if (typeof document === "undefined") return;
  const label = document.getElementById(id);
  if (!label) return;
  label.scrollIntoView({ behavior: "smooth", block: "center" });
  if (label.matches("input,select,textarea")) {
    label.focus({ preventScroll: true });
    return;
  }
  const next = label.nextElementSibling as HTMLElement | null;
  const target =
    next && next.matches("input,select,textarea,button")
      ? next
      : (next?.querySelector<HTMLElement>(
          "input:not([type=hidden]):not([disabled]),select:not([disabled]),textarea,button:not([disabled])",
        ) ?? null);
  target?.focus({ preventScroll: true });
}

function StepColumn({
  step,
  label,
  note,
  children,
}: {
  step: number;
  label: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="mb-3 flex items-center gap-3">
        <span
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-lg font-bold text-white"
          style={{ backgroundColor: ACCENT }}
        >
          {step}
        </span>
        <span className="text-2xl font-bold text-slate-900">{label}</span>
      </div>
      <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200/80">
        <div className="mb-3 flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <h3 className="text-sm font-semibold text-slate-900">{label}</h3>
          {note ? (
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              {note}
            </span>
          ) : null}
        </div>
        {children}
      </section>
    </div>
  );
}

function Stepper({
  name,
  value,
  onChange,
  disabled,
}: {
  name: string;
  value: number;
  onChange: (n: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-stretch overflow-hidden rounded-xl border border-slate-200">
      <button
        type="button"
        aria-label={`One fewer ${name}`}
        disabled={disabled || value <= 0}
        onClick={() => onChange(Math.max(0, value - 1))}
        className="w-11 shrink-0 text-lg font-semibold text-slate-500 hover:bg-slate-50 disabled:opacity-40"
      >
        −
      </button>
      <NumberInput
        min={0}
        name={name}
        value={value}
        disabled={disabled}
        onValueChange={(n) => onChange(Math.max(0, n === "" ? 0 : n))}
        className="w-full border-x border-slate-200 py-2.5 text-center text-base font-semibold text-slate-900 focus:outline-none"
      />
      <button
        type="button"
        aria-label={`One more ${name}`}
        disabled={disabled}
        onClick={() => onChange(value + 1)}
        className="w-11 shrink-0 text-lg font-semibold text-slate-500 hover:bg-slate-50 disabled:opacity-40"
      >
        +
      </button>
    </div>
  );
}

function SummaryLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-white/50">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}

function PriceLine({
  label,
  value,
  strong,
  tone,
}: {
  label: string;
  value: string;
  strong?: boolean;
  tone?: "rose";
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt
        className={strong ? "font-semibold text-slate-900" : "text-slate-600"}
      >
        {label}
      </dt>
      <dd
        className={`tabular-nums ${tone === "rose" ? "text-rose-600" : strong ? "font-semibold text-slate-900" : "text-slate-700"}`}
      >
        {value}
      </dd>
    </div>
  );
}

type SavedBooking = {
  /** Row id — the printed confirmation route needs it. */
  id: string | null;
  /** Ruth's printed confirmation exists for Tenerife and Lanzarote only. */
  confirmationHref: string | null;
  ref: string;
  show: string;
  date: string;
  guestName: string;
  pax: { adults: number; children: number; infants: number };
  transport: boolean;
  /** "Private PDC · Villa" when the guest has their own transfer. */
  privateLabel: string | null;
  stopName: string | null;
  pickupTime: string | null;
  showTime: string | null;
  total: string;
  dueLabel: string;
  dueAmount: string;
};

/**
 * What the operator reads back down the phone the moment a booking saves: the
 * reference first, then the day, the stop and the time the coach comes.
 */
function BookingSavedPanel({
  saved,
  onAnother,
  backHref,
}: {
  saved: SavedBooking;
  onAnother: () => void;
  backHref: string;
}) {
  const pax = [
    saved.pax.adults
      ? `${saved.pax.adults} adult${saved.pax.adults === 1 ? "" : "s"}`
      : "",
    saved.pax.children
      ? `${saved.pax.children} child${saved.pax.children === 1 ? "" : "ren"}`
      : "",
    saved.pax.infants
      ? `${saved.pax.infants} infant${saved.pax.infants === 1 ? "" : "s"}`
      : "",
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <div className="mt-6 print:mt-0">
      <div className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
        <div
          className="flex flex-wrap items-center gap-3 px-6 py-5"
          style={{ backgroundColor: ACCENT }}
        >
          <Check className="h-6 w-6 text-white" aria-hidden />
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-white/70">
              Booking saved
            </p>
            <p className="font-mono text-2xl font-bold tracking-tight text-white">
              {saved.ref}
            </p>
          </div>
        </div>
        <dl className="divide-y divide-slate-100">
          <SavedLine label="Guest" value={saved.guestName} />
          <SavedLine label="Show" value={saved.show} />
          <SavedLine
            label="Date"
            value={
              saved.date
                ? `${showOpsDayName(saved.date) ?? ""} ${saved.date}`.trim()
                : "—"
            }
            strong
          />
          <SavedLine label="Party" value={pax || "—"} />
          {saved.transport ? (
            <>
              <SavedLine
                label="Pick-up stop"
                value={saved.stopName ?? "Not set"}
                strong
              />
              <SavedLine
                label="Pick-up time"
                value={saved.pickupTime ?? "—"}
                strong
              />
            </>
          ) : saved.privateLabel ? (
            <SavedLine label="Transport" value={saved.privateLabel} strong />
          ) : (
            <SavedLine label="Transport" value="Guest makes their own way" />
          )}
          <SavedLine label="Show starts" value={saved.showTime ?? "—"} />
          <SavedLine label="Total" value={saved.total} />
          <SavedLine label={saved.dueLabel} value={saved.dueAmount} strong />
        </dl>
      </div>
      <div className="mt-4 flex flex-wrap gap-3 print:hidden">
        <button
          type="button"
          onClick={onAnother}
          className="rounded-xl px-6 py-2.5 text-sm font-semibold text-white shadow-sm"
          style={{ backgroundColor: ACCENT }}
        >
          Take another booking
        </button>
        {saved.confirmationHref ? (
          <a
            href={saved.confirmationHref}
            target="_blank"
            rel="noopener"
            className="rounded-xl bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 shadow-sm ring-1 ring-slate-200 hover:bg-slate-50"
          >
            Print confirmation
          </a>
        ) : null}
        <button
          type="button"
          onClick={() => window.print()}
          className="rounded-xl bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 shadow-sm ring-1 ring-slate-200 hover:bg-slate-50"
        >
          Print
        </button>
        <a
          href={backHref}
          className="rounded-xl bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 shadow-sm ring-1 ring-slate-200 hover:bg-slate-50"
        >
          Back to bookings
        </a>
      </div>
    </div>
  );
}

function SavedLine({
  label,
  value,
  strong,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-6 py-3">
      <dt className="shrink-0 text-sm text-slate-500">{label}</dt>
      <dd
        className={`text-right text-sm ${strong ? "text-base font-semibold text-slate-900" : "text-slate-800"}`}
      >
        {value}
      </dd>
    </div>
  );
}

/** Under "Total pending" when it is a minus figure: the guest paid more than the new total. */
function RefundDueNote() {
  return (
    <span className="block text-xs font-semibold text-rose-700">
      Refund due to guest: add a refund on the booking, or note &quot;refund cash on door&quot;
    </span>
  );
}
