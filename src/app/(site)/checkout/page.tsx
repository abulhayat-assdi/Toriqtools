"use client";

import { useState, useEffect, Suspense, useRef, useCallback } from "react";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Trash2, ShoppingCart, Loader2, CheckCircle2, MessageCircle } from "lucide-react";
import SiteConfirmModal from "@/components/ui/SiteConfirmModal";
import { buildWhatsAppUrl } from "@/lib/whatsapp";
import { cartLineToItem, normalizeCategory, pushEcommerce, trackContactClick } from "@/lib/analytics";
import { applySizePrice, type SizeOption } from "@/lib/size-price";
import { parsePrice } from "@/lib/parse-price";
import { formatPrice } from "@/lib/format-price";

const SHIPPING_OPTIONS = [
  { value: "inside", label: "ঢাকার ভেতরে", charge: 70 },
  { value: "outside", label: "ঢাকার বাইরে", charge: 120 },
];

/** One lone size or colour is not a choice, so it gets no picker. */
const hasSizeChoice = (item: { availableSizes?: SizeOption[] }) => (item.availableSizes?.length ?? 0) > 1;
const hasColorChoice = (item: { availableColors?: string[] }) => (item.availableColors?.length ?? 0) > 1;

type CheckoutProductMeta = {
  id: string;
  price: string;
  original_price: string | null;
  discount: string | null;
  colors: string[] | null;
  sizes: SizeOption[];
};

type CreatedOrderItem = {
  product_id: string;
  product_name: string;
  price: number;
  quantity: number;
  image_url: string;
  size: string | null;
  color: string | null;
};

function CheckoutContent() {
  const [cartItems, setCartItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [isPlacingOrder, setIsPlacingOrder] = useState(false);
  const [orderError, setOrderError] = useState("");
  const [whatsappNumber, setWhatsappNumber] = useState<string | null>(null);
  const [couponEnabled, setCouponEnabled] = useState(false);
  
  // Confirm Modal state
  const [confirmModal, setConfirmModal] = useState({
    isOpen: false,
    itemId: "",
    title: "",
    message: ""
  });
  const [shippingCharge, setShippingCharge] = useState(120);
  const beginCheckoutKey = useRef<string | null>(null);
  const [user, setUser] = useState<any>(null);
  const [phoneError, setPhoneError] = useState(false);
  const phoneRef = useRef<HTMLInputElement>(null);
  const draftSessionId = useRef<string>('');
  const isPlacingRef = useRef(false);
  const cartItemsRef = useRef<any[]>([]);

  // Size & Color selections per item
  const [itemSelections, setItemSelections] = useState<Record<string, { size?: string | null; colorIdx?: number | null }>>({});
  const [selectionErrors, setSelectionErrors] = useState<Record<string, { size?: boolean; color?: boolean }>>({});

  // Coupon state
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; discount: number } | null>(null);
  const [couponError, setCouponError] = useState("");
  const [isApplyingCoupon, setIsApplyingCoupon] = useState(false);
  
  const [form, setForm] = useState({
    name: "",
    phone: "",
    address: "",
    shipping_zone: "outside",
  });

  const router = useRouter();
  const searchParams = useSearchParams();
  const buyNowId = searchParams.get("buyNow");

  // ── Draft (incomplete order) tracking ───────────────────────────────────────
  // Initialise a persistent session ID so we can upsert one draft per visit.
  useEffect(() => {
    const stored = localStorage.getItem('sv_draft_session');
    if (stored) {
      draftSessionId.current = stored;
    } else {
      const id = crypto.randomUUID();
      localStorage.setItem('sv_draft_session', id);
      draftSessionId.current = id;
    }
  }, []);

  // Keep a ref so the debounce callback always sees the latest cart without
  // being listed as a dependency (avoids re-registering the timer on every render).
  useEffect(() => { cartItemsRef.current = cartItems; }, [cartItems]);

  const saveDraft = useCallback(async () => {
    if (isPlacingRef.current || !draftSessionId.current) return;
    if (!form.name && !form.phone && !form.address) return;
    try {
      await fetch('/api/orders/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: draftSessionId.current,
          name: form.name || undefined,
          phone: form.phone || undefined,
          address: form.address || undefined,
          shippingZone: form.shipping_zone,
          items: cartItemsRef.current.map(item => ({
            id: item.id,
            name: item.name,
            price: item.price,
            image: item.image,
            quantity: item.quantity,
          })),
        }),
      });
    } catch { /* fire-and-forget — never block the UI */ }
  }, [form.name, form.phone, form.address, form.shipping_zone]);

  // Debounce: save draft 1.5 s after the user stops typing in any form field.
  useEffect(() => {
    const timer = setTimeout(saveDraft, 1500);
    return () => clearTimeout(timer);
  }, [saveDraft]);
  // ─────────────────────────────────────────────────────────────────────────────

  useEffect(() => {
    const checkUser = async () => {
      // 1. Try to load from localStorage first (for repeat guests/users)
      const savedInfo = localStorage.getItem("sv_checkout_info");
      if (savedInfo) {
        try {
          const parsed = JSON.parse(savedInfo);
          setForm(prev => ({
            ...prev,
            name: parsed.name || prev.name,
            phone: parsed.phone || prev.phone,
            address: parsed.address || prev.address,
          }));
        } catch (e) {}
      }

      // 2. If logged in, profile from DB takes priority
      const sessionRes = await fetch('/api/auth/session');
      const sessionData = await sessionRes.json();
      if (sessionData.user) {
        setUser(sessionData.user);
        const profileRes = await fetch('/api/customer/profile');
        const profileData = await profileRes.json();
        if (profileData.customer) {
          setForm(prev => ({
            ...prev,
            name: profileData.customer.name || prev.name,
            phone: profileData.customer.phone || prev.phone,
            address: profileData.customer.address || prev.address,
          }));
        }
      }
    };
    checkUser();

    fetch('/api/settings/public')
      .then(res => res.json())
      .then(data => {
        setWhatsappNumber(data.whatsapp_number || null);
        setCouponEnabled(data.coupon_enabled === true);
      })
      .catch(() => {});
  }, []);

  // Removed applySuggestion as we now auto-fill or use native autocomplete

  // Cart lines -> GA4 items using the size/colour the customer currently has selected
  const toTrackItems = (
    items: any[],
    sels: Record<string, { size?: string | null; colorIdx?: number | null }>
  ) =>
    items.map((it) => {
      const sel = sels[it.id] || {};
      return cartLineToItem({
        ...it,
        selectedSize: ("size" in sel ? sel.size : it.selectedSize) || undefined,
        selectedColorIdx: (sel.colorIdx ?? it.selectedColorIdx) ?? undefined,
      });
    });

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const saved = localStorage.getItem("cart");
      const buyNowRaw = localStorage.getItem("sv_buy_now_item");

      // Parse sv_buy_now_item once
      let buyNowItem: any = null;
      if (buyNowRaw) {
        try { buyNowItem = JSON.parse(buyNowRaw); } catch (e) {}
      }

      let items: any[] = [];

      if (buyNowId) {
        // Priority 1: sv_buy_now_item — always freshly set by the product page with
        // current selections AND availableColors/availableSizes metadata.
        if (buyNowItem && buyNowItem.id === buyNowId) {
          items = [buyNowItem];
        }
        // Priority 2: Fall back to main cart only when sv_buy_now_item is unavailable
        if (items.length === 0 && saved) {
          try {
            const parsed = JSON.parse(saved);
            items = (parsed as any[]).filter((item: any) => item.id === buyNowId);
          } catch (e) {}
        }
      } else if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed)) items = parsed;
        } catch (e) {}
      }

      // Cart snapshots can outlive catalog price and variant changes.
      if (items.length > 0) {
        try {
          const res = await fetch('/api/products/meta', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: [...new Set(items.map((item) => item.id))] }),
            signal: controller.signal,
          });
          if (res.ok) {
            const { data: metaList }: { data: CheckoutProductMeta[] } = await res.json();
            const metaMap = new Map(metaList.map((meta) => [meta.id, meta]));
            items = items.map((item) => {
              const meta = metaMap.get(item.id);
              if (!meta) return item;

              const colors = Array.isArray(meta.colors) ? meta.colors : [];
              const savedColor = item.availableColors?.[item.selectedColorIdx];
              const colorIndex = colors.indexOf(savedColor);
              return {
                ...item,
                basePrice: meta.price,
                baseOriginalPrice: meta.original_price ?? "",
                baseDiscount: meta.discount ?? "",
                availableColors: colors.length ? colors : undefined,
                availableSizes: meta.sizes.length ? meta.sizes : undefined,
                selectedColorIdx: colorIndex >= 0 ? colorIndex : undefined,
                selectedSize: meta.sizes.some((size) => size.size === item.selectedSize)
                  ? item.selectedSize
                  : !item.selectedSize
                    ? meta.sizes.find((size) => size.available)?.size
                    : undefined,
              };
            });
          }
        } catch { /* The order endpoint still validates catalog prices. */ }
      }

      if (controller.signal.aborted) return;
      const selections = initSelections(items);
      // Price each line by its selected size (a size may carry its own price)
      items = items.map((item: any) => applySizePrice(item, selections[item.id]?.size));
      setCartItems(items);
      setLoading(false);

      // GA4/GTM begin_checkout — once per mount, and again only if buyNowId changes
      if (items.length > 0 && beginCheckoutKey.current !== (buyNowId ?? "")) {
        beginCheckoutKey.current = buyNowId ?? "";
        pushEcommerce("begin_checkout", { items: toTrackItems(items, selections) });
      }
    };

    load();
    return () => controller.abort();
  }, [buyNowId]);

  const initSelections = (items: any[]) => {
    const initial: Record<string, { size?: string | null; colorIdx?: number | null }> = {};
    for (const item of items) {
      const size = item.availableSizes?.length === 1 ? item.availableSizes[0].size : item.selectedSize;
      // Never preselect a stock-out size (old cart items may carry one)
      const sizeAvailable = !size
        || (item.availableSizes?.find((s: SizeOption) => s.size === size)?.available ?? true);
      initial[item.id] = {
        size: sizeAvailable ? (size || null) : null,
        colorIdx: item.availableColors?.length === 1 ? 0 : (item.selectedColorIdx ?? null),
      };
    }
    setItemSelections(initial);
    return initial;
  };


  // Switching size re-prices the line instantly when that size has its own price
  const selectItemSize = (id: string, size: string) => {
    const updated = cartItems.map(item =>
      item.id === id ? applySizePrice({ ...item, selectedSize: size }, size) : item
    );
    setCartItems(updated);
    if (!buyNowId) {
      localStorage.setItem("cart", JSON.stringify(updated));
      window.dispatchEvent(new CustomEvent("cart:add"));
    }
  };

  const updateQuantity = (id: string, delta: number) => {
    const updated = cartItems.map(item => {
      if (item.id === id) {
        return { ...item, quantity: Math.max(1, item.quantity + delta) };
      }
      return item;
    });
    setCartItems(updated);
    
    if (!buyNowId) {
      localStorage.setItem("cart", JSON.stringify(updated));
    }
  };

  const removeItem = (id: string) => {
    const item = cartItems.find(i => i.id === id);
    if (!item) return;

    setConfirmModal({
      isOpen: true,
      itemId: id,
      title: "পণ্যটি বাদ দিতে চান?",
      message: `আপনি কি নিশ্চিত যে আপনার অর্ডার থেকে "${item.name}" বাদ দিতে চান?`
    });
  };

  const confirmRemove = () => {
    const id = confirmModal.itemId;
    const removed = cartItems.find(item => item.id === id);
    if (removed) pushEcommerce("remove_from_cart", { items: toTrackItems([removed], itemSelections) });
    const updated = cartItems.filter(item => item.id !== id);
    setCartItems(updated);
    
    if (!buyNowId) {
      localStorage.setItem("cart", JSON.stringify(updated));
    }
    window.dispatchEvent(new CustomEvent("cart:add"));
    setConfirmModal({ ...confirmModal, isOpen: false });
  };

  const subtotal = cartItems.reduce((acc, item) => {
    const price = parsePrice(item.price);
    return acc + price * item.quantity;
  }, 0);

  const couponDiscount = appliedCoupon?.discount ?? 0;
  const grandTotal = subtotal - couponDiscount + shippingCharge;

  const handleApplyCoupon = async () => {
    const code = couponInput.trim();
    if (!code) return;
    setIsApplyingCoupon(true);
    setCouponError("");
    try {
      const res = await fetch("/api/coupons/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, subtotal }),
      });
      const data = await res.json();
      if (!res.ok) {
        setCouponError(data.error || "কুপনটি সঠিক নয়।");
        setAppliedCoupon(null);
      } else {
        setAppliedCoupon({ code: data.code, discount: data.discount });
        setCouponError("");
      }
    } catch {
      setCouponError("কুপনটি ব্যবহার করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।");
    } finally {
      setIsApplyingCoupon(false);
    }
  };

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null);
    setCouponInput("");
    setCouponError("");
  };

  const normalizePhone = (raw: string): string => {
    let num = raw.replace(/[\s\-\(\)]/g, '');
    if (num.startsWith('+880')) num = '0' + num.slice(4);
    else if (num.startsWith('880')) num = '0' + num.slice(3);
    return num;
  };

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    // Ignore a second tap/Enter while the first submit is still in progress.
    if (isPlacingRef.current) return;
    setOrderError("");
    if (cartItems.length === 0) {
      setOrderError("আপনার কার্ট খালি!");
      return;
    }

    const normalizedPhone = normalizePhone(form.phone);
    const phoneRegex = /^01[3-9][0-9]{8}$/;
    if (!normalizedPhone || !phoneRegex.test(normalizedPhone)) {
      setPhoneError(true);
      phoneRef.current?.focus();
      return;
    }

    if (!form.name || !form.address) {
      setOrderError("নাম ও ঠিকানা পূরণ করুন।");
      return;
    }

    // Validate size & color selections
    const newErrors: Record<string, { size?: boolean; color?: boolean }> = {};
    let hasSelectionError = false;
    for (const item of cartItems) {
      const sel = itemSelections[item.id] || {};
      if (item.availableSizes?.length === 1 && !sel.size) {
        // The only size is sold out and there is no picker to show it in.
        setOrderError(`"${item.name}" এই মুহূর্তে স্টকে নেই। পণ্যটি বাদ দিয়ে আবার চেষ্টা করুন।`);
        return;
      }
      if (hasSizeChoice(item) && !sel.size) {
        newErrors[item.id] = { ...newErrors[item.id], size: true };
        hasSelectionError = true;
      }
      if (hasColorChoice(item) && (sel.colorIdx === undefined || sel.colorIdx === null)) {
        newErrors[item.id] = { ...newErrors[item.id], color: true };
        hasSelectionError = true;
      }
    }
    if (hasSelectionError) {
      setSelectionErrors(newErrors);
      // The submit button is sticky, so the picker may be off screen.
      document.getElementById("checkout-items")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }

    setIsPlacingOrder(true);
    isPlacingRef.current = true;

    pushEcommerce("add_payment_info", {
      items: toTrackItems(cartItems, itemSelections),
      extra: { payment_type: "Cash on Delivery" },
    });

    try {
      // 1. Call the server-side API to create the order
      const response = await fetch('/api/orders/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: user?.id || null,
          name: form.name,
          phone: normalizedPhone,
          address: form.address,
          items: cartItems.map(item => {
            const colorIdx = itemSelections[item.id]?.colorIdx ?? null;
            const colorUrl = (item.availableColors?.length > 0 && colorIdx !== null)
              ? item.availableColors[colorIdx]
              : null;
            return {
              productId: item.id,
              quantity: item.quantity,
              size: itemSelections[item.id]?.size || undefined,
              color: colorUrl || undefined,
            };
          }),
          paymentMethod: 'cash',
          couponCode: appliedCoupon?.code || undefined,
          shippingZone: form.shipping_zone
        })
      });

      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(result.error || result.message || 'Failed to create order');
      }

      const finalOrderId = result.orderId;

      // 2. Save to localStorage fallback for Thank You page
      const lastOrderData = {
        orderId: finalOrderId,
        name: form.name,
        phone: normalizedPhone,
        address: form.address,
        items: (result.items as CreatedOrderItem[]).map(item => ({
          id: item.product_id,
          name: item.product_name,
          price: item.price,
          image: item.image_url,
          quantity: item.quantity,
          category: normalizeCategory(cartItems.find((line) => line.id === item.product_id)?.category),
          size: item.size,
          color: item.color,
        })),
        subtotal: result.subtotal,
        shipping: result.shipping,
        discount: result.discount,
        total: result.total,
        paymentMethod: 'cash',
        amountPaid: 0,
        placedAt: result.placedAt,
        couponCode: result.couponCode,
      };
      localStorage.setItem("sv_last_order", JSON.stringify(lastOrderData));

      // 4. Success - Remove ONLY ordered items from global cart
      const savedCartRaw = localStorage.getItem("cart");
      const savedCart = savedCartRaw ? JSON.parse(savedCartRaw) : [];
      const orderedIds = cartItems.map(i => i.id);
      const remainingCart = savedCart.filter((item: any) => !orderedIds.includes(item.id));
      
      localStorage.setItem("cart", JSON.stringify(remainingCart));
      localStorage.removeItem("sv_buy_now_item"); // Always clean up temporary storage
      
      // Save info for next time
      localStorage.setItem("sv_checkout_info", JSON.stringify({
        name: form.name,
        phone: normalizedPhone,
        address: form.address,
      }));

      window.dispatchEvent(new CustomEvent("cart:add")); // notify header to refresh count

      // Delete the draft now that the real order is placed.
      const sessId = draftSessionId.current;
      if (sessId) {
        fetch('/api/orders/draft', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: sessId }),
        }).catch(() => {});
        localStorage.removeItem('sv_draft_session');
        draftSessionId.current = '';
      }

      router.push(`/thank-you/${finalOrderId}`);
      
    } catch (err: any) {
      console.error("Order error:", err);
      // Server errors arrive in Bengali; fall back to a generic Bengali message
      // for network failures (TypeError: Failed to fetch etc.)
      const message =
        err?.message && !/failed to fetch|networkerror|load failed/i.test(err.message)
          ? err.message
          : "অর্ডার সম্পন্ন করা যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।";
      setOrderError(message);
    } finally {
      setIsPlacingOrder(false);
      isPlacingRef.current = false;
    }
  };

  if (loading) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center gap-4">
        <Loader2 className="w-10 h-10 animate-spin text-[#eb1c24]" />
        <p className="text-[#666]">চেকআউট প্রস্তুত করা হচ্ছে...</p>
      </div>
    );
  }

  // globals.css sets an unlayered `font: inherit` on form controls, hence the `!` font utilities.
  // Inputs stay at 16px so iOS does not zoom in on focus.
  const inputClass =
    "w-full rounded-[8px] border bg-white px-3 text-[16px]! text-[#222] outline-none transition-colors placeholder:text-[#999] focus:border-[#eb1c24]";

  if (cartItems.length === 0) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3 px-4 text-center">
        <ShoppingCart className="w-10 h-10 text-[#bbb]" />
        <p className="text-[#666]">আপনার কার্ট খালি।</p>
        <Link href="/" className="font-bold text-[#eb1c24] underline">কেনাকাটা চালিয়ে যান</Link>
      </div>
    );
  }

  return (
    <div className="bg-[#f5f5f5] px-3 md:py-10">
      <form onSubmit={handlePlaceOrder} className="mx-auto max-w-[600px] space-y-3 pt-3 md:pt-0">
        {/* Items */}
        <div id="checkout-items" className="scroll-mt-32 rounded-[12px] border border-[#eee] bg-white px-4 divide-y divide-[#f0f0f0]">
          {cartItems.map(item => {
            const price = parsePrice(item.price);
            const origPrice = parsePrice(item.originalPrice ?? "");
            const sel = itemSelections[item.id] || {};
            const err = selectionErrors[item.id] || {};
            return (
              <div key={item.id} className="py-4">
                <div className="flex gap-3">
                  <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-[8px] border border-[#eee] bg-white text-gray-300">
                    {item.image ? (
                      <img src={item.image} alt={item.name} className="h-full w-full object-contain" />
                    ) : (
                      <ShoppingCart size={20} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-[14px] font-semibold leading-snug text-[#222]">{item.name}</p>
                      <button
                        type="button"
                        onClick={() => removeItem(item.id)}
                        aria-label={`${item.name} বাদ দিন`}
                        className="-mr-2 -mt-2 flex h-10 w-10 shrink-0 items-center justify-center text-[#999] transition-colors hover:text-red-600"
                      >
                        <Trash2 size={17} />
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex h-10 items-center rounded-[8px] border border-[#ddd]">
                        <button type="button" aria-label="পরিমাণ কমান" disabled={item.quantity <= 1} onClick={() => updateQuantity(item.id, -1)} className="h-full w-10 text-[18px]! text-[#555] disabled:opacity-30">−</button>
                        <span className="w-7 text-center text-[14px] font-bold text-[#222]">{item.quantity}</span>
                        <button type="button" aria-label="পরিমাণ বাড়ান" onClick={() => updateQuantity(item.id, 1)} className="h-full w-10 text-[18px]! text-[#555]">+</button>
                      </div>
                      <div className="text-right leading-tight">
                        {origPrice > price ? (
                          <div className="text-[12px] text-[#999] line-through">{formatPrice(origPrice * item.quantity)}</div>
                        ) : null}
                        <div className="text-[15px] font-bold text-[#222]">{formatPrice(price * item.quantity)}</div>
                      </div>
                    </div>
                  </div>
                </div>

                {hasSizeChoice(item) && (
                  <div className="mt-3">
                    <p className="mb-1.5 text-[13px] font-bold text-[#444]">সাইজ</p>
                    <div className="flex flex-wrap gap-2">
                      {item.availableSizes.map(({ size, available }: SizeOption) => (
                        <button
                          key={size}
                          type="button"
                          disabled={!available}
                          aria-pressed={sel.size === size}
                          onClick={() => {
                            setItemSelections(prev => ({ ...prev, [item.id]: { ...prev[item.id], size } }));
                            setSelectionErrors(prev => ({ ...prev, [item.id]: { ...prev[item.id], size: false } }));
                            selectItemSize(item.id, size);
                          }}
                          className={`h-10 min-w-[44px] rounded-[8px] border px-3 text-[13px]! font-semibold! transition-colors ${sel.size === size ? "border-[#eb1c24] bg-[#eb1c24] text-white" : "border-[#ddd] bg-white text-[#222]"} ${!available ? "cursor-not-allowed line-through opacity-40" : ""}`}
                        >
                          {size}
                        </button>
                      ))}
                    </div>
                    {err.size && <p className="mt-1.5 text-[13px] font-medium text-red-600">সাইজ নির্বাচন করুন</p>}
                  </div>
                )}

                {hasColorChoice(item) && (
                  <div className="mt-3">
                    <p className="mb-1.5 text-[13px] font-bold text-[#444]">কালার</p>
                    <div className="flex flex-wrap gap-2">
                      {item.availableColors.map((imgUrl: string, idx: number) => (
                        <button
                          key={idx}
                          type="button"
                          aria-pressed={sel.colorIdx === idx}
                          onClick={() => {
                            setItemSelections(prev => ({ ...prev, [item.id]: { ...prev[item.id], colorIdx: idx } }));
                            setSelectionErrors(prev => ({ ...prev, [item.id]: { ...prev[item.id], color: false } }));
                          }}
                          className={`h-12 w-12 overflow-hidden rounded-[8px] border-2 transition-colors ${sel.colorIdx === idx ? "border-[#eb1c24]" : "border-[#ddd]"}`}
                        >
                          <img src={imgUrl} alt={`কালার ${idx + 1}`} className="h-full w-full object-cover" />
                        </button>
                      ))}
                    </div>
                    {err.color && <p className="mt-1.5 text-[13px] font-medium text-red-600">কালার নির্বাচন করুন</p>}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Customer details */}
        <div className="space-y-3 rounded-[12px] border border-[#eee] bg-white p-4">
          <div>
            <label htmlFor="co-name" className="mb-1 block text-[13px] font-bold text-[#444]">আপনার নাম</label>
            <input
              id="co-name"
              required
              type="text"
              placeholder="আপনার নাম লিখুন"
              autoComplete="name"
              className={`${inputClass} h-12 border-[#ddd]`}
              value={form.name}
              onChange={e => setForm({ ...form, name: e.target.value })}
            />
          </div>

          <div>
            <label htmlFor="co-phone" className="mb-1 block text-[13px] font-bold text-[#444]">মোবাইল নম্বর</label>
            <input
              id="co-phone"
              required
              type="tel"
              ref={phoneRef}
              placeholder="01XXXXXXXXX"
              autoComplete="tel"
              aria-invalid={phoneError}
              className={`${inputClass} scroll-mt-32 h-12 ${phoneError ? "border-red-500" : "border-[#ddd]"}`}
              value={form.phone}
              onChange={e => {
                setForm({ ...form, phone: e.target.value.replace(/[^0-9+\-]/g, "") });
                if (phoneError) setPhoneError(false);
              }}
            />
            {phoneError && (
              <p className="mt-1 text-[13px] font-medium text-red-600">১১ ডিজিটের সঠিক মোবাইল নম্বর দিন (যেমন: 01XXXXXXXXX)</p>
            )}
          </div>

          <div>
            <label htmlFor="co-address" className="mb-1 block text-[13px] font-bold text-[#444]">সম্পূর্ণ ঠিকানা</label>
            <textarea
              id="co-address"
              required
              rows={2}
              placeholder="বাসা/রোড, এলাকা, থানা, জেলা"
              autoComplete="street-address"
              className={`${inputClass} resize-none border-[#ddd] py-2.5`}
              value={form.address}
              onChange={e => setForm({ ...form, address: e.target.value })}
            />
          </div>

          <fieldset>
            <legend className="mb-1 text-[13px] font-bold text-[#444]">ডেলিভারি এলাকা</legend>
            <div className="grid grid-cols-2 gap-2">
              {SHIPPING_OPTIONS.map(opt => (
                <label
                  key={opt.value}
                  className={`flex h-12 cursor-pointer items-center justify-center rounded-[8px] border text-[14px] font-semibold transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[#eb1c24]/40 ${
                    form.shipping_zone === opt.value
                      ? "border-[#eb1c24] bg-[#fff1f1] text-[#c4141b]"
                      : "border-[#ddd] text-[#444]"
                  }`}
                >
                  <input
                    type="radio"
                    name="shipping_zone"
                    value={opt.value}
                    checked={form.shipping_zone === opt.value}
                    onChange={() => {
                      setForm({ ...form, shipping_zone: opt.value });
                      setShippingCharge(opt.charge);
                      pushEcommerce("add_shipping_info", {
                        items: toTrackItems(cartItems, itemSelections),
                        extra: { shipping_tier: opt.value === "inside" ? "Inside Dhaka" : "Outside Dhaka" },
                      });
                    }}
                    className="sr-only"
                  />
                  {opt.label}
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        {/* Price summary */}
        <div className="space-y-2 rounded-[12px] border border-[#eee] bg-white p-4 text-[14px] text-[#555]">
          {(couponEnabled || appliedCoupon) && (
            <div className="border-b border-[#f0f0f0] pb-3">
              {appliedCoupon ? (
                <div className="flex items-center justify-between gap-2 font-semibold text-green-700">
                  <span className="flex items-center gap-2"><CheckCircle2 size={16} /> কুপন {appliedCoupon.code}</span>
                  <button type="button" onClick={handleRemoveCoupon} className="px-2 py-1 text-[13px] text-red-600 hover:underline">মুছুন</button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <input
                    type="text"
                    aria-label="কুপন কোড"
                    placeholder="কুপন কোড"
                    value={couponInput}
                    onChange={e => { setCouponInput(e.target.value.toUpperCase()); setCouponError(""); }}
                    onKeyDown={e => {
                      if (e.key !== "Enter") return;
                      e.preventDefault();
                      handleApplyCoupon();
                    }}
                    className={`${inputClass} h-11 min-w-0 flex-1 border-[#ddd]`}
                  />
                  <button
                    type="button"
                    onClick={handleApplyCoupon}
                    disabled={isApplyingCoupon || !couponInput.trim()}
                    className="h-11 shrink-0 rounded-[8px] border border-[#222] px-4 text-[13px]! font-bold! text-[#222] disabled:opacity-40"
                  >
                    {isApplyingCoupon ? <Loader2 size={14} className="animate-spin" /> : "প্রয়োগ করুন"}
                  </button>
                </div>
              )}
              {couponError && <p className="mt-1 text-[13px] font-medium text-red-600">{couponError}</p>}
            </div>
          )}
          <div className="flex justify-between">
            <span>সাবটোটাল</span>
            <span className="font-semibold text-[#222]">{formatPrice(subtotal)}</span>
          </div>
          {couponDiscount > 0 && (
            <div className="flex justify-between text-green-700">
              <span>কুপন ছাড়</span>
              <span className="font-semibold">−{formatPrice(couponDiscount)}</span>
            </div>
          )}
          <div className="flex justify-between">
            <span>ডেলিভারি চার্জ</span>
            <span className="font-semibold text-[#222]">{formatPrice(shippingCharge)}</span>
          </div>
          <div className="flex justify-between border-t border-[#eee] pt-2 text-[18px] font-bold text-[#222]">
            <span>সর্বমোট</span>
            <span>{formatPrice(grandTotal)}</span>
          </div>
        </div>

        {/* Sticks above the mobile bottom nav; the extra bottom padding clears the nav's raised Home button. */}
        <div className="sticky bottom-[calc(54px+env(safe-area-inset-bottom))] z-20 -mx-3 border-t border-[#eee] bg-white px-3 pb-6 pt-3 md:bottom-0 md:mx-0 md:rounded-[12px] md:border md:p-4">
          {orderError && (
            <div role="alert" className="mb-2 rounded-[8px] border border-red-200 bg-red-50 px-3 py-2 text-[13px] font-semibold text-red-600">
              <p>{orderError}</p>
              {orderError.includes("ইতিমধ্যে একটি অর্ডার") && (
                <a
                  href={buildWhatsAppUrl(whatsappNumber)}
                  onClick={() => trackContactClick("whatsapp", "checkout")}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1 inline-flex items-center gap-1.5 text-green-700 underline"
                >
                  <MessageCircle size={15} /> আরেকটি অর্ডার করতে হোয়াটসঅ্যাপে মেসেজ করুন
                </a>
              )}
            </div>
          )}
          <button
            type="submit"
            disabled={isPlacingOrder}
            className="flex h-[52px] w-full items-center justify-center gap-2 rounded-[8px] bg-[#eb1c24] text-[16px]! font-bold! text-white transition-colors hover:bg-[#c4141b] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isPlacingOrder ? (
              <>
                <Loader2 className="animate-spin" size={18} />
                অর্ডার সম্পন্ন হচ্ছে...
              </>
            ) : (
              `অর্ডার কনফার্ম করুন — ${formatPrice(grandTotal)}`
            )}
          </button>
          <p className="mt-1.5 text-center text-[12px] text-[#666]">ক্যাশ অন ডেলিভারি — পণ্য হাতে পেয়ে টাকা দিন</p>
        </div>
      </form>
      <SiteConfirmModal 
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        message={confirmModal.message}
        onConfirm={confirmRemove}
        onCancel={() => setConfirmModal({ ...confirmModal, isOpen: false })}
        confirmText="হ্যাঁ, বাদ দিন"
        cancelText="বাতিল করুন"
      />
    </div>
  );
}

export default function CheckoutPage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center">চেকআউট লোড হচ্ছে...</div>}>
      <CheckoutContent />
    </Suspense>
  );
}
