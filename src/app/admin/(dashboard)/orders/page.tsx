'use client';

import { useState, useEffect, useRef } from 'react';
import { Search, ShoppingBag, X, CheckCircle2, ChevronDown, Send, Plus, Download } from 'lucide-react';
import { downloadCourierLabel } from '@/lib/courier-label';
import toast, { Toaster } from 'react-hot-toast';
import { LinesEditor, ManualOrderModal, linesSubtotal, newLineKey, type EditLine } from './order-tools';

type OrderItem = {
  id: string;
  product_id: string;
  product_name: string;
  price: number;
  quantity: number;
  image_url: string;
  size?: string | null;
  color?: string | null;
};

type Order = {
  id: string;
  order_id: string;
  customer_name: string;
  phone: string;
  address: string;
  subtotal: number;
  shipping: number;
  discount: number;
  total: number;
  payment_method: string;
  amount_paid: number;
  status: 'pending' | 'received' | 'preparing' | 'on_way' | 'delivered' | 'cancelled' | 'payment_failed' | 'returned' | 'incomplete';
  consignment_id?: string | null;
  tracking_code?: string | null;
  placed_at: string;
  ip_address?: string | null;
  local_stats?: {
    total: number;
    success: number;
    cancel: number;
  };
  items?: OrderItem[];
};

// Simplified tabs — intermediate statuses removed
const TABS = [
  { id: 'pending', label: 'New Orders' },
  { id: 'on_way', label: 'Courier-এ আছে' },
  { id: 'delivered', label: 'Completed Orders' },
  { id: 'cancelled', label: 'Failed / Cancelled' },
  { id: 'incomplete', label: 'Abandoned Orders' },
];

const isNewOrder = (order: Order) => ['pending', 'received', 'preparing'].includes(order.status);

type OrderAction = 'pending' | 'on_way' | 'delivered' | 'returned' | 'cancelled' | 'delete';
const ORDER_ACTIONS = {
  pending: ['on_way', 'cancelled'],
  received: ['on_way', 'cancelled'],
  preparing: ['on_way', 'cancelled'],
  on_way: ['delivered', 'returned', 'cancelled', 'delete'],
  delivered: ['pending', 'on_way', 'cancelled', 'delete'],
  cancelled: ['pending', 'delete'],
  payment_failed: ['pending', 'delete'],
  returned: ['pending', 'delete'],
  incomplete: ['pending', 'cancelled', 'delete'],
} satisfies Record<Order['status'], OrderAction[]>;

const ACTION_LABELS: Record<OrderAction, string> = {
  pending: 'Move to New Orders',
  on_way: 'Move to Courier (Manual)',
  delivered: 'Mark Delivered',
  returned: 'Not Received (Returned)',
  cancelled: 'Cancel Order',
  delete: 'Permanently Delete',
};

type RatioCourier = {
  key: string;
  name: string;
  logo?: string | null;
  total: number;
  success: number;
  cancel: number;
  success_rate: number;
};
type RatioSteadfast = {
  total?: number;
  success?: number;
  cancel?: number;
  success_rate?: number;
  couriers?: RatioCourier[];
  fraud_reports?: any[];
  error?: string;
};
type RatioMeta = {
  cached?: boolean;
  stale?: boolean;
  fetched_at?: string | null;
  next_retry_at?: string | null;
};
type RatioPayload = {
  steadfast: RatioSteadfast | null;
  meta: RatioMeta | null;
};

/**
 * Client-side report cache. The server already keeps a long-lived DB cache of the
 * Steadfast response (so its search quota is never spent twice on one number);
 * this just avoids repeating the round-trip while the admin browses orders.
 */
const RATIO_CACHE_TTL = 12 * 60 * 60 * 1000;
const ratioCache = new Map<string, { at: number; payload: RatioPayload }>();
const ratioInflight = new Map<string, Promise<RatioPayload>>();

function readRatioCache(phone: string): RatioPayload | null {
  const hit = ratioCache.get(phone);
  if (!hit) return null;
  if (Date.now() - hit.at > RATIO_CACHE_TTL) {
    ratioCache.delete(phone);
    return null;
  }
  return hit.payload;
}

async function fetchRatioReport(phone: string, force = false): Promise<RatioPayload> {
  if (!force) {
    const cached = readRatioCache(phone);
    if (cached) return cached;
    const running = ratioInflight.get(phone);
    if (running) return running;
  }

  const request = (async () => {
    const res = await fetch('/api/admin/orders/check-ratio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, force }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status} Error`);
    if (!data.success) throw new Error(data.error || 'Failed to fetch ratio');

    const payload: RatioPayload = {
      steadfast: data.steadfast ?? null,
      meta: data.steadfast_meta ?? null,
    };
    ratioCache.set(phone, { at: Date.now(), payload });
    return payload;
  })();

  ratioInflight.set(phone, request);
  try {
    return await request;
  } finally {
    ratioInflight.delete(phone);
  }
}

function formatFetchedAt(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('bn-BD', { dateStyle: 'medium', timeStyle: 'short' });
}

export default function OrdersPage() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('pending');
  const [search, setSearch] = useState('');
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);

  const [ratioData, setRatioData] = useState<{
    loading: boolean;
    steadfast: RatioSteadfast | null;
    meta: RatioMeta | null;
    error: string | null;
  }>({ loading: false, steadfast: null, meta: null, error: null });

  const fetchRatioData = async (phone: string, force = false) => {
    if (!phone || phone === '—') return;

    // Re-opening the same order reuses the cached report instead of re-querying.
    if (!force) {
      const cached = readRatioCache(phone);
      if (cached) {
        setRatioData({ loading: false, steadfast: cached.steadfast, meta: cached.meta, error: null });
        return;
      }
    }

    setRatioData(prev => ({ ...prev, loading: true, error: null }));
    try {
      const payload = await fetchRatioReport(phone, force);
      setRatioData({ loading: false, steadfast: payload.steadfast, meta: payload.meta, error: null });
    } catch (err: any) {
      setRatioData(prev => ({ ...prev, loading: false, error: err?.message || 'Network Error' }));
    }
  };

  // Keyed on the phone number, not the order object — re-selecting the same
  // customer (e.g. after an edit refresh) must not trigger another lookup.
  const selectedPhone = selectedOrder?.phone ?? null;
  useEffect(() => {
    if (selectedPhone) {
      fetchRatioData(selectedPhone);
    } else {
      setRatioData({ loading: false, steadfast: null, meta: null, error: null });
    }
  }, [selectedPhone]);
  const [isEditing, setIsEditing] = useState(false);
  const [editForm, setEditForm] = useState<{
    name: string;
    phone: string;
    address: string;
    shipping: number;
    discount: number;
    items: EditLine[];
  }>({ name: '', phone: '', address: '', shipping: 0, discount: 0, items: [] });
  const [removedItemIds, setRemovedItemIds] = useState<string[]>([]);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [showManualOrder, setShowManualOrder] = useState(false);
  const [orderMutations, setOrderMutations] = useState<Record<string, 'send' | 'status'>>({});
  const [downloadingLabel, setDownloadingLabel] = useState<string | null>(null);
  const [zoomedColor, setZoomedColor] = useState<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean; title: string; message: string; onConfirm: () => void; confirmText?: string; isDanger?: boolean;
  }>({ isOpen: false, title: '', message: '', onConfirm: () => {} });
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ordersRequest = useRef(0);

  const askConfirm = (title: string, message: string, onConfirm: () => void, confirmText = 'Confirm', isDanger = false) => {
    setConfirmModal({ isOpen: true, title, message, onConfirm, confirmText, isDanger });
  };

  const fetchOrders = async (showLoader = true) => {
    const request = ++ordersRequest.current;
    if (showLoader) setLoading(true);
    try {
      const res = await fetch('/api/admin/orders');
      const data = await res.json();
      if (data.data && request === ordersRequest.current) setOrders(data.data as Order[]);
    } catch (error) {
      console.error('Error fetching orders:', error);
      if (showLoader) toast.error('Failed to load orders');
    }
    if (showLoader) setLoading(false);
  };

  useEffect(() => {
    setTimeout(() => {
      fetchOrders(true);
    }, 0);
    pollingRef.current = setInterval(() => fetchOrders(false), 10000);
    return () => { if (pollingRef.current) clearInterval(pollingRef.current); };
  }, []);

  const finishOrderMutation = (id: string) => {
    setOrderMutations(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const updateStatus = async (id: string, newStatus: Order['status']) => {
    if (orderMutations[id]) return;
    setOrderMutations(prev => ({ ...prev, [id]: 'status' }));
    try {
      const res = await fetch('/api/admin/orders', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status: newStatus }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update order status');

      const status: Order['status'] = data.data.status;
      setOrders(prev => prev.map(order => order.id === id ? { ...order, status } : order));
      setSelectedOrder(prev => prev?.id === id ? { ...prev, status } : prev);
      toast.success('Order status updated');
      void fetchOrders(false);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to update order status');
    } finally {
      finishOrderMutation(id);
    }
  };

  const deleteOrder = async (id: string) => {
    askConfirm(
      'Delete Order Permanently?',
      'Are you sure you want to PERMANENTLY DELETE this order? This cannot be undone.',
      async () => {
        try {
          const res = await fetch('/api/admin/orders', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id }),
          });
          if (!res.ok) {
            const data = await res.json();
            toast.error(`Delete failed: ${data.error}`);
          } else {
            toast.success('Order deleted permanently');
            setSelectedOrder(null);
            fetchOrders(false);
          }
        } catch (err: unknown) {
          toast.error(`System error: ${err instanceof Error ? err.message : String(err)}`);
        }
      },
      'Delete Permanently',
      true
    );
  };

  const calculateEditTotals = (form: typeof editForm) => {
    const subtotal = linesSubtotal(form.items);
    const total = subtotal + Number(form.shipping) - Number(form.discount);
    return { subtotal, total };
  };

  const startEditing = (order: Order) => {
    setEditForm({
      name: order.customer_name,
      phone: order.phone,
      address: order.address,
      shipping: Number(order.shipping),
      discount: Number(order.discount),
      items: (order.items || []).map(item => ({
        key: newLineKey(),
        id: item.id,
        product_id: item.product_id,
        product_name: item.product_name,
        image_url: item.image_url || '',
        size: item.size || '',
        color: item.color || '',
        price: Number(item.price),
        quantity: Number(item.quantity),
      })),
    });
    setRemovedItemIds([]);
    setIsEditing(true);
  };

  const saveCustomerInfo = async () => {
    if (!selectedOrder || isSavingEdit) return;
    if (editForm.items.length === 0) {
      toast.error('অর্ডারে অন্তত একটি প্রোডাক্ট থাকতে হবে');
      return;
    }

    const { subtotal, total } = calculateEditTotals(editForm);

    const payload = {
      id: selectedOrder.id,
      customer_name: editForm.name,
      phone: editForm.phone,
      address: editForm.address,
      shipping: editForm.shipping,
      discount: editForm.discount,
      subtotal,
      total,
      removed_item_ids: removedItemIds,
      // Lines without an id are products newly added to this order.
      items: editForm.items.map(item => ({
        id: item.id,
        product_id: item.product_id,
        size: item.size || null,
        color: item.color || null,
        price: item.price,
        quantity: item.quantity,
      })),
    };

    setIsSavingEdit(true);
    try {
      const res = await fetch('/api/admin/orders', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(result.error || 'Failed to save order info');
        return;
      }
      if (result.data) setSelectedOrder(result.data);
      setIsEditing(false);
      setRemovedItemIds([]);
      toast.success('অর্ডার আপডেট হয়েছে');
      fetchOrders(false);
    } catch (err: unknown) {
      toast.error(`System error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsSavingEdit(false);
    }
  };

  const sendToCourier = async (order: Order) => {
    if (orderMutations[order.id]) return;
    setOrderMutations(prev => ({ ...prev, [order.id]: 'send' }));
    try {
      const payload = {
        order_id: order.id,
        invoice: order.order_id,
        customer_name: order.customer_name,
        customer_phone: order.phone,
        customer_address: order.address,
        amount_to_collect: order.payment_method === 'cash' ? order.total : 0,
        note: 'Order ID: ' + order.order_id,
      };
      const res = await fetch('/api/orders/send-to-courier', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.success) {
        const cid: string | null = data.consignment_id || null;
        const tcode: string | null = data.tracking_code || null;
        toast.success('✅ Courier-এ পাঠানো হয়েছে! এখন Download Receipt থেকে স্টিকার নামাতে পারবেন।', { duration: 6000 });
        const courier = { consignment_id: cid, tracking_code: tcode };
        setOrders(prev => prev.map(item => item.id === order.id ? { ...item, ...courier } : item));
        setSelectedOrder(prev => prev?.id === order.id ? { ...prev, ...courier } : prev);
        void fetchOrders(false);
      } else {
        toast.error(data.error || 'Failed to send to Steadfast');
      }
    } catch (error: unknown) {
      toast.error('System error: ' + (error instanceof Error ? error.message : String(error)));
    } finally {
      finishOrderMutation(order.id);
    }
  };

  // "pending" tab shows pending + received + preparing (all not-yet-couriered);
  // "cancelled" also holds returned orders; "incomplete" (abandoned) needs a phone number.
  const matchesTab = (o: Order, tabId: string) => {
    if (tabId === 'pending') return isNewOrder(o);
    if (tabId === 'cancelled') return o.status === 'cancelled' || o.status === 'payment_failed' || o.status === 'returned';
    if (tabId === 'incomplete') return o.status === 'incomplete' && !!o.phone && o.phone !== '—';
    return o.status === tabId;
  };

  const tabCount = (tabId: string) => orders.filter(o => matchesTab(o, tabId)).length;
  const showCourierColumn = activeTab === 'pending' || activeTab === 'on_way';
  const courierColumnLabel = activeTab === 'pending' ? 'Courier' : 'Courier Receipt';
  const tableColumnCount = showCourierColumn ? 8 : 7;

  const filteredOrders = orders.filter(o => {
    if (!matchesTab(o, activeTab)) return false;
    if (search) {
      const q = search.toLowerCase();
      return o.order_id.toLowerCase().includes(q) || o.customer_name.toLowerCase().includes(q) || o.phone.includes(q);
    }
    return true;
  });

  const fmt = (n: number) => `৳${n.toLocaleString('en-US', { minimumFractionDigits: 2 })}`;

  const fmtDateTime = (iso: string) => {
    const d = new Date(iso);
    const date = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
    return { date, time };
  };

  const renderSendToCourierBtn = (order: Order, fullWidth = false) => (
    <button
      onClick={(e) => { e.stopPropagation(); sendToCourier(order); }}
      disabled={Boolean(orderMutations[order.id])}
      style={{
        background: orderMutations[order.id]
          ? 'rgba(74,158,255,0.5)'
          : 'linear-gradient(135deg, #4a9eff 0%, #2563eb 100%)',
        color: 'white',
        border: 'none',
        padding: fullWidth ? '12px 16px' : '6px 12px',
        borderRadius: 8,
        fontSize: fullWidth ? 15 : 12,
        fontWeight: 700,
        cursor: orderMutations[order.id] ? 'not-allowed' : 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        width: fullWidth ? '100%' : 'auto',
        opacity: orderMutations[order.id] ? 0.7 : 1,
        transition: 'all 0.2s',
        boxShadow: orderMutations[order.id] ? 'none' : '0 2px 10px rgba(74,158,255,0.35)',
        whiteSpace: 'nowrap',
      }}
    >
      <Send size={fullWidth ? 16 : 13} />
      {orderMutations[order.id] === 'send' ? 'Sending...' : 'Send to Courier'}
    </button>
  );

  const handleDownloadLabel = async (order: Order) => {
    setDownloadingLabel(order.id);
    try {
      await downloadCourierLabel(order);
    } catch (err) {
      toast.error('Receipt ডাউনলোড ব্যর্থ: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setDownloadingLabel(null);
    }
  };

  const renderDownloadReceiptBtn = (order: Order, fullWidth = false) => {
    const busy = downloadingLabel === order.id;
    return (
      <button
        onClick={(e) => { e.stopPropagation(); handleDownloadLabel(order); }}
        disabled={busy}
        title="Steadfast স্টিকার (PDF) ডাউনলোড করুন"
        style={{
          background: busy ? 'rgba(68,211,117,0.08)' : 'rgba(68,211,117,0.12)',
          color: '#44d375',
          border: '1px solid rgba(68,211,117,0.4)',
          padding: fullWidth ? '12px 16px' : '6px 12px',
          borderRadius: 8,
          fontSize: fullWidth ? 15 : 12,
          fontWeight: 700,
          cursor: busy ? 'wait' : 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
          width: fullWidth ? '100%' : 'auto',
          whiteSpace: 'nowrap',
          opacity: busy ? 0.7 : 1,
          transition: 'all 0.2s',
        }}
      >
        <Download size={fullWidth ? 16 : 13} />
        {busy ? 'Preparing...' : 'Download Receipt'}
      </button>
    );
  };

  const renderCompleteOrderBtn = (order: Order, fullWidth = false) => (
    <button
      onClick={(e) => { e.stopPropagation(); updateStatus(order.id, 'delivered'); }}
      disabled={Boolean(orderMutations[order.id])}
      style={{
        background: 'linear-gradient(135deg, #44d375 0%, #1fa855 100%)',
        color: 'white',
        border: 'none',
        padding: fullWidth ? '12px 16px' : '6px 12px',
        borderRadius: 8,
        fontSize: fullWidth ? 15 : 12,
        fontWeight: 700,
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        width: fullWidth ? '100%' : 'auto',
        transition: 'all 0.2s',
        boxShadow: '0 2px 10px rgba(68,211,117,0.35)',
        whiteSpace: 'nowrap',
      }}
    >
      <CheckCircle2 size={fullWidth ? 16 : 13} />
      Complete Order
    </button>
  );

  const renderCourierControls = (order: Order, fullWidth = false) => {
    if (isNewOrder(order)) {
      if (!order.consignment_id) return renderSendToCourierBtn(order, fullWidth);
      return (
        <div style={{ display: 'flex', flexDirection: fullWidth ? 'column' : 'row', flexWrap: 'wrap', gap: 8 }}>
          {renderDownloadReceiptBtn(order, fullWidth)}
          {renderCompleteOrderBtn(order, fullWidth)}
        </div>
      );
    }
    if (order.status === 'on_way' && order.consignment_id) return renderDownloadReceiptBtn(order, fullWidth);
    return fullWidth ? null : <span aria-label="No courier receipt">—</span>;
  };

  const handleOrderAction = (order: Order, action: OrderAction) => {
    if (action === 'delete') return deleteOrder(order.id);

    const apply = () => void updateStatus(order.id, action);
    if (action === 'on_way') {
      return askConfirm(
        'কুরিয়ারে পাঠানো হিসেবে চিহ্নিত করবেন?',
        'অর্ডারটি Courier-এ আছে ট্যাবে যাবে। এই অপশনটি শুধু অর্ডারের স্ট্যাটাস বদলায়।',
        apply,
        'কুরিয়ার ট্যাবে সরান'
      );
    }
    if (action === 'cancelled') {
      return askConfirm(
        'অর্ডার বাতিল করবেন?',
        order.consignment_id || order.status === 'on_way'
          ? 'অর্ডারটি Failed / Cancelled ট্যাবে যাবে। কুরিয়ার বুকিং বাতিল করতে সংশ্লিষ্ট কুরিয়ার সার্ভিসে ব্যবস্থা নিন।'
          : 'অর্ডারটি Failed / Cancelled ট্যাবে যাবে।',
        apply,
        'অর্ডার বাতিল করুন',
        true
      );
    }
    if (action === 'pending') {
      return askConfirm('New Orders-এ সরাবেন?', 'অর্ডারটি আবার New Orders ট্যাবে দেখা যাবে।', apply, 'সরান');
    }
    apply();
  };

  const renderOrderActions = (order: Order, fullWidth = false) => (
    <div className={fullWidth ? 'order-action order-action-wide' : 'order-action'}>
      <select
        aria-label={`Actions for order ${order.order_id}`}
        defaultValue=""
        disabled={Boolean(orderMutations[order.id])}
        onChange={e => {
          const select = e.currentTarget;
          const action = select.value as OrderAction;
          select.value = '';
          handleOrderAction(order, action);
        }}
      >
        <option value="" disabled>{orderMutations[order.id] === 'status' ? 'Updating…' : 'Action'}</option>
        {ORDER_ACTIONS[order.status].map(action => (
          (!fullWidth || action !== 'delete') && <option key={action} value={action}>{ACTION_LABELS[action]}</option>
        ))}
      </select>
      <ChevronDown size={15} aria-hidden="true" />
    </div>
  );

  return (
    <>
      <Toaster
        position="top-right"
        toastOptions={{
          style: {
            background: '#1a1a2e',
            color: '#fff',
            border: '1px solid rgba(255,255,255,0.12)',
            whiteSpace: 'pre-line',
            fontSize: 14,
          },
        }}
      />

      <div className="page-heading" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 20 }}>
        <div className="order-header-row" style={{ display: 'flex', justifyContent: 'space-between', width: '100%', alignItems: 'center' }}>
          <div>
            <h1 className="page-title">Order Management</h1>
            <p className="page-subtitle">Track, update and manage customer orders.</p>
          </div>
          <div className="order-header-actions" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            onClick={() => setShowManualOrder(true)}
            style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'linear-gradient(135deg, #4a9eff 0%, #2563eb 100%)', color: '#fff', border: 'none', padding: '10px 16px', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap', boxShadow: '0 2px 10px rgba(74,158,255,0.35)' }}
          >
            <Plus size={16} /> নতুন অর্ডার
          </button>
          <div className="order-search-wrap" style={{ position: 'relative', width: 280 }}>
            <Search size={16} color="rgba(255,255,255,0.4)" style={{ position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)' }} />
            <input
              type="text"
              placeholder="Search ID, Name or Phone..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              style={{ width: '100%', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', padding: '10px 14px 10px 38px', borderRadius: 8, color: '#fff', fontSize: 13, outline: 'none' }}
            />
          </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 5, width: '100%' }}>
          {TABS.map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              style={{
                padding: '8px 16px', borderRadius: 20, fontSize: 13, fontWeight: 500,
                cursor: 'pointer', border: '1px solid', transition: 'all 0.15s', whiteSpace: 'nowrap',
                background: activeTab === tab.id ? '#4a9eff' : 'rgba(255,255,255,0.05)',
                color: activeTab === tab.id ? '#fff' : 'rgba(255,255,255,0.6)',
                borderColor: activeTab === tab.id ? '#4a9eff' : 'rgba(255,255,255,0.1)',
              }}
            >
              {tab.label}
              <span style={{ background: activeTab === tab.id ? 'rgba(255,255,255,0.2)' : 'rgba(255,255,255,0.1)', padding: '2px 8px', borderRadius: 10, marginLeft: 8, fontSize: 11 }}>
                {tabCount(tab.id)}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="data-table-wrap" style={{ marginTop: 20 }}>
        <table className="data-table">
          <thead>
            <tr>
              <th>Customer</th>
              <th>Order Date</th>
              <th>Product Image</th>
              <th>Product Size</th>
              <th>Address</th>
              <th>Total</th>
              {showCourierColumn && <th>{courierColumnLabel}</th>}
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={tableColumnCount} className="empty-state">Loading orders...</td></tr>
            ) : filteredOrders.length === 0 ? (
              <tr><td colSpan={tableColumnCount} className="empty-state">No orders found in this status.</td></tr>
            ) : (
              filteredOrders.map(order => (
                <tr key={order.id} style={{ cursor: 'pointer' }} onClick={() => setSelectedOrder(order)}>
                  {/* Customer */}
                  <td data-label="Customer">
                    <div>
                      <p style={{ fontWeight: 600, fontSize: 13 }}>{order.customer_name}</p>
                      <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', marginTop: 2 }}>{order.phone}</p>
                    </div>
                  </td>

                  {/* Order Date & Time */}
                  <td data-label="Order Date">
                    <div>
                      <p style={{ fontSize: 12, fontWeight: 600, color: 'rgba(255,255,255,0.75)' }}>{fmtDateTime(order.placed_at).date}</p>
                      <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', marginTop: 2 }}>{fmtDateTime(order.placed_at).time}</p>
                    </div>
                  </td>

                  {/* Product Image */}
                  <td data-label="Product Image">
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {order.items?.map((item, idx) => (
                        <div key={idx} style={{ width: 44, height: 44, borderRadius: 6, overflow: 'hidden', background: 'rgba(255,255,255,0.1)', position: 'relative', border: '1px solid rgba(255,255,255,0.1)' }} title={item.product_name}>
                          {item.image_url ? (
                            <img src={item.image_url} alt={item.product_name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                          ) : (
                            <ShoppingBag size={16} color="rgba(255,255,255,0.3)" style={{ position: 'absolute', top: 14, left: 14 }} />
                          )}
                          {item.quantity > 1 && (
                            <span style={{
                              position: 'absolute',
                              bottom: 2,
                              right: 2,
                              background: 'rgba(0,0,0,0.75)',
                              color: '#fff',
                              fontSize: 9,
                              fontWeight: 700,
                              padding: '1px 3px',
                              borderRadius: 3,
                              lineHeight: 1
                            }}>
                              x{item.quantity}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </td>

                  {/* Product Size */}
                  <td data-label="Product Size">
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      {order.items?.map((item, idx) => {
                        const sizeVal = item.size || '—';
                        return (
                          <span key={idx} style={{
                            fontSize: 11,
                            fontWeight: 700,
                            color: item.size ? '#4a9eff' : 'rgba(255,255,255,0.3)',
                            background: item.size ? 'rgba(74,158,255,0.1)' : 'transparent',
                            border: item.size ? '1px solid rgba(74,158,255,0.25)' : 'none',
                            borderRadius: 4,
                            padding: item.size ? '2px 6px' : '0',
                            display: 'inline-block'
                          }}>
                            {sizeVal}
                          </span>
                        );
                      })}
                    </div>
                  </td>

                  {/* Address */}
                  <td data-label="Address">
                    <div style={{
                      maxWidth: 200,
                      fontSize: 12,
                      color: 'rgba(255,255,255,0.7)',
                      lineHeight: 1.4,
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis'
                    }} title={order.address}>
                      {order.address}
                    </div>
                  </td>

                  {/* Total */}
                  <td data-label="Total"><span style={{ fontWeight: 600 }}>{fmt(order.total)}</span></td>

                  {showCourierColumn && (
                    <td data-label={courierColumnLabel} onClick={e => e.stopPropagation()}>
                      {renderCourierControls(order)}
                    </td>
                  )}
                  <td data-label="Action" onClick={e => e.stopPropagation()}>
                    {renderOrderActions(order)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Order Detail Modal */}
      {selectedOrder && (
        <div className="modal-overlay" onClick={() => { setSelectedOrder(null); setIsEditing(false); }}>
          <div className="modal-box" style={{ maxWidth: 800, padding: 0 }} onClick={e => e.stopPropagation()}>
            {/* Modal Header */}
            <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.1)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(0,0,0,0.2)' }}>
              <div>
                <h2 style={{ fontSize: 18, fontWeight: 600, color: '#fff', marginBottom: 4 }}>Order: {selectedOrder.order_id}</h2>
                <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.5)' }}>Placed on {new Date(selectedOrder.placed_at).toLocaleString()}</p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span className="badge badge-active" style={{ fontSize: 12, textTransform: 'uppercase', background: 'rgba(255,255,255,0.1)' }}>
                  {selectedOrder.status.replace('_', ' ')}
                </span>
                <button onClick={() => { setSelectedOrder(null); setIsEditing(false); }} style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.5)', cursor: 'pointer' }}>
                  <X size={20} />
                </button>
              </div>
            </div>

            <div className="order-detail-grid">
              {/* Left: Items + Delivery */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <h3 style={{ fontSize: 14, fontWeight: 600, color: 'rgba(255,255,255,0.7)', textTransform: 'uppercase', letterSpacing: 1, margin: 0 }}>Items Ordered</h3>
                  {!isEditing && (
                    <button
                      onClick={() => startEditing(selectedOrder)}
                      style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'rgba(74,158,255,0.1)', border: '1px solid rgba(74,158,255,0.3)', color: '#4a9eff', fontSize: 12, fontWeight: 600, padding: '5px 10px', borderRadius: 6, cursor: 'pointer' }}
                    >
                      <Plus size={13} /> প্রোডাক্ট যোগ / এডিট
                    </button>
                  )}
                </div>
                {isEditing && selectedOrder.consignment_id && (
                  <div style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 8, background: 'rgba(245,166,35,0.1)', border: '1px solid rgba(245,166,35,0.3)', color: '#f5a623', fontSize: 12, lineHeight: 1.5 }}>
                    ⚠️ এই অর্ডারটি ইতিমধ্যে কুরিয়ারে পাঠানো হয়েছে। এখানে পরিবর্তন করলে Steadfast-এ COD অ্যামাউন্ট নিজে থেকে আপডেট হবে না — কুরিয়ার প্যানেলেও ঠিক করে নিন।
                  </div>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 24 }}>
                  {!isEditing ? (
                    selectedOrder.items?.map((item, i) => (
                      <div key={i} style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, border: '1px solid rgba(255,255,255,0.07)', overflow: 'hidden' }}>
                        {/* ── Product row ── */}
                        <div style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '12px 14px' }}>
                          <div style={{ width: 52, height: 52, borderRadius: 7, background: 'rgba(255,255,255,0.1)', overflow: 'hidden', position: 'relative', flexShrink: 0 }}>
                            {item.image_url
                              ? <img src={item.image_url} alt={item.product_name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                              : <ShoppingBag size={20} color="rgba(255,255,255,0.3)" style={{ position: 'absolute', top: 16, left: 16 }} />
                            }
                          </div>
                          <div style={{ flex: 1 }}>
                            <p style={{ fontWeight: 600, fontSize: 14, color: '#fff', marginBottom: 3 }}>{item.product_name}</p>
                            <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.45)' }}>{fmt(item.price)} × {item.quantity}</p>
                          </div>
                          <p style={{ fontWeight: 700, fontSize: 15, color: '#fff', flexShrink: 0 }}>{fmt(item.price * item.quantity)}</p>
                        </div>

                        {/* ── Size & Color section ── */}
                        {(item.size || item.color) && (
                          <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', padding: '10px 14px', background: 'rgba(0,0,0,0.15)', display: 'flex', gap: 20, alignItems: 'center', flexWrap: 'wrap' }}>
                            {item.size && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span style={{ fontSize: 10, fontWeight: 700, color: 'rgba(255,255,255,0.35)', textTransform: 'uppercase', letterSpacing: 1 }}>SIZE</span>
                                <span style={{ fontSize: 15, fontWeight: 800, color: '#4a9eff', background: 'rgba(74,158,255,0.12)', border: '1.5px solid rgba(74,158,255,0.35)', borderRadius: 6, padding: '3px 12px', letterSpacing: 0.5 }}>
                                  {item.size}
                                </span>
                              </div>
                            )}
                            {item.color && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span style={{ fontSize: 10, fontWeight: 700, color: 'rgba(255,255,255,0.35)', textTransform: 'uppercase', letterSpacing: 1 }}>COLOR</span>
                                {item.color.startsWith('http') || item.color.startsWith('/')
                                  ? (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                      <img
                                        src={item.color}
                                        alt="selected color"
                                        onClick={() => setZoomedColor(item.color!)}
                                        style={{ width: 40, height: 40, borderRadius: 6, objectFit: 'cover', border: '2px solid rgba(255,255,255,0.25)', flexShrink: 0, cursor: 'zoom-in', transition: 'transform 0.15s', }}
                                        onMouseEnter={e => (e.currentTarget.style.transform = 'scale(1.08)')}
                                        onMouseLeave={e => (e.currentTarget.style.transform = 'scale(1)')}
                                      />
                                      <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>ক্লিক করে বড় দেখুন</span>
                                    </div>
                                  )
                                  : (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                      <div style={{ width: 28, height: 28, borderRadius: 6, background: item.color, border: '2px solid rgba(255,255,255,0.2)', flexShrink: 0 }} />
                                      <span style={{ fontSize: 12, fontWeight: 600, color: '#fff' }}>{item.color}</span>
                                    </div>
                                  )
                                }
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    ))
                  ) : (
                    <>
                      <LinesEditor
                        lines={editForm.items}
                        setLines={updater => setEditForm(prev => ({ ...prev, items: updater(prev.items) }))}
                        onRemoveSaved={id => setRemovedItemIds(prev => [...prev, id])}
                      />
                      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                        <button onClick={() => setIsEditing(false)} style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: 'rgba(255,255,255,0.7)', fontSize: 13, padding: '8px 14px', borderRadius: 6, cursor: 'pointer' }}>Cancel</button>
                        <button onClick={saveCustomerInfo} disabled={isSavingEdit} style={{ background: '#4a9eff', border: 'none', color: '#fff', fontSize: 13, fontWeight: 700, padding: '8px 16px', borderRadius: 6, cursor: isSavingEdit ? 'not-allowed' : 'pointer', opacity: isSavingEdit ? 0.6 : 1 }}>{isSavingEdit ? 'Saving...' : 'Save Changes'}</button>
                      </div>
                    </>
                  )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <h3 style={{ fontSize: 14, fontWeight: 600, color: 'rgba(255,255,255,0.7)', textTransform: 'uppercase', letterSpacing: 1, margin: 0 }}>Delivery Information</h3>
                  {!isEditing ? (
                    <button
                      onClick={() => startEditing(selectedOrder)}
                      style={{ background: 'none', border: 'none', color: '#4a9eff', fontSize: 12, cursor: 'pointer' }}
                    >
                      Edit Info
                    </button>
                  ) : (
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button onClick={() => setIsEditing(false)} style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.5)', fontSize: 12, cursor: 'pointer' }}>Cancel</button>
                      <button onClick={saveCustomerInfo} disabled={isSavingEdit} style={{ background: '#4a9eff', border: 'none', color: '#fff', fontSize: 12, padding: '4px 8px', borderRadius: 4, cursor: isSavingEdit ? 'not-allowed' : 'pointer', opacity: isSavingEdit ? 0.6 : 1 }}>{isSavingEdit ? 'Saving...' : 'Save'}</button>
                    </div>
                  )}
                </div>
                <div style={{ background: 'rgba(255,255,255,0.03)', padding: 16, borderRadius: 8, border: '1px solid rgba(255,255,255,0.05)', marginBottom: 20 }}>
                  {!isEditing ? (
                    <>
                      <p style={{ fontSize: 15, fontWeight: 600, color: '#fff', marginBottom: 4 }}>{selectedOrder.customer_name}</p>
                      <p style={{ fontSize: 14, color: '#4a9eff', marginBottom: 8 }}>{selectedOrder.phone}</p>
                      <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.7)', lineHeight: 1.5 }}>{selectedOrder.address}</p>
                      {selectedOrder.ip_address && (
                        <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                          <span style={{ fontSize: 10, fontWeight: 700, color: 'rgba(255,255,255,0.35)', textTransform: 'uppercase', letterSpacing: 1 }}>Client IP</span>
                          <p style={{ fontSize: 13, fontFamily: 'monospace', color: 'rgba(255,255,255,0.6)', marginTop: 4 }}>
                            {selectedOrder.ip_address}
                          </p>
                        </div>
                      )}
                    </>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <input value={editForm.name} onChange={e => setEditForm({ ...editForm, name: e.target.value })} style={{ width: '100%', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', padding: '8px', borderRadius: 4, color: '#fff', fontSize: 13 }} placeholder="Customer Name" />
                      <input value={editForm.phone} onChange={e => setEditForm({ ...editForm, phone: e.target.value })} style={{ width: '100%', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', padding: '8px', borderRadius: 4, color: '#fff', fontSize: 13 }} placeholder="Phone Number" />
                      <textarea value={editForm.address} onChange={e => setEditForm({ ...editForm, address: e.target.value })} style={{ width: '100%', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', padding: '8px', borderRadius: 4, color: '#fff', fontSize: 13, resize: 'vertical', minHeight: 60 }} placeholder="Full Delivery Address" />
                    </div>
                  )}
                </div>

                {/* Courier & Fraud Assessment */}
                {!isEditing && (
                  <div style={{ marginTop: 24 }}>
                    <h3 style={{ fontSize: 14, fontWeight: 600, color: 'rgba(255,255,255,0.7)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 16 }}>কুরিয়ার ও ফ্রড চেক রিপোর্ট</h3>
                    <div style={{ background: 'rgba(255,255,255,0.03)', padding: 16, borderRadius: 8, border: '1px solid rgba(255,255,255,0.05)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 10, color: ratioData.meta?.stale ? '#f5a623' : 'rgba(255,255,255,0.35)' }}>
                          {ratioData.meta?.fetched_at
                            ? `${ratioData.meta.stale ? '⚠️ পুরোনো (সেভ করা) ডেটা দেখানো হচ্ছে — সর্বশেষ' : 'সর্বশেষ আপডেট'}: ${formatFetchedAt(ratioData.meta.fetched_at)}`
                            : ''}
                          {ratioData.meta?.next_retry_at
                            ? ` · পরবর্তী চেষ্টা: ${formatFetchedAt(ratioData.meta.next_retry_at)}`
                            : ''}
                        </span>
                        <button
                          onClick={() => fetchRatioData(selectedOrder.phone, true)}
                          disabled={ratioData.loading}
                          title="BD Courier থেকে নতুন করে ডেটা আনুন (এপিআই সার্চ লিমিট খরচ হবে)"
                          style={{
                            background: 'rgba(74,158,255,0.1)',
                            color: '#4a9eff',
                            border: '1px solid rgba(74,158,255,0.25)',
                            padding: '4px 10px',
                            borderRadius: 6,
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: ratioData.loading ? 'not-allowed' : 'pointer',
                            opacity: ratioData.loading ? 0.5 : 1,
                          }}
                        >
                          রিফ্রেশ
                        </button>
                      </div>
                      {ratioData.loading ? (
                        <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.5)' }}>কুরিয়ার ডেলিভারি হিস্ট্রি ও কাস্টমার রিপোর্ট লোড হচ্ছে...</p>
                      ) : ratioData.error ? (
                        <p style={{ fontSize: 13, color: '#ff4a4a' }}>রিপোর্ট লোড করতে ব্যর্থ হয়েছে: {ratioData.error}</p>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                          {/* BD Courier Stats */}
                          <div>
                            <span style={{ fontSize: 10, fontWeight: 700, color: 'rgba(255,255,255,0.35)', textTransform: 'uppercase', letterSpacing: 1 }}>BD Courier রিপোর্ট (সব কুরিয়ার)</span>
                            {ratioData.steadfast ? (
                              ratioData.steadfast.error ? (
                                <div style={{
                                  marginTop: 8,
                                  padding: 12,
                                  borderRadius: 8,
                                  background: 'rgba(255,74,74,0.06)',
                                  border: '1px solid rgba(255,74,74,0.2)',
                                  fontSize: 12,
                                  color: '#ff4a4a',
                                  fontWeight: 600,
                                  lineHeight: 1.5
                                }}>
                                  {ratioData.steadfast.error.toLowerCase().includes('rate limit')
                                    ? '⚠️ BD Courier এপিআই সার্চ লিমিট শেষ হয়েছে (Rate Limit Exceeded)। অনুগ্রহ করে আপনার মার্চেন্ট পোর্টালে লিমিট চেক করুন বা পরবর্তীতে চেষ্টা করুন।'
                                    : `⚠️ ত্রুটি: ${ratioData.steadfast.error}`}
                                </div>
                              ) : (
                                <div style={{ marginTop: 8 }}>
                                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(90px, 1fr))', gap: 12 }}>
                                    <div>
                                      <p style={{ fontSize: 20, fontWeight: 800, color: (ratioData.steadfast.success_rate ?? 0) >= 80 ? '#44d375' : (ratioData.steadfast.success_rate ?? 0) >= 50 ? '#f5a623' : '#ff4a4a', margin: 0 }}>{ratioData.steadfast.success_rate}%</p>
                                      <p style={{ fontSize: 10, color: 'rgba(255,255,255,0.4)', margin: '2px 0 0' }}>সাকসেস রেট (%)</p>
                                    </div>
                                    <div>
                                      <p style={{ fontSize: 20, fontWeight: 800, color: '#fff', margin: 0 }}>{ratioData.steadfast.total}</p>
                                      <p style={{ fontSize: 10, color: 'rgba(255,255,255,0.4)', margin: '2px 0 0' }}>মোট পার্সেল</p>
                                    </div>
                                    <div>
                                      <p style={{ fontSize: 20, fontWeight: 800, color: '#44d375', margin: 0 }}>{ratioData.steadfast.success}</p>
                                      <p style={{ fontSize: 10, color: 'rgba(255,255,255,0.4)', margin: '2px 0 0' }}>ডেলিভারড</p>
                                    </div>
                                    <div>
                                      <p style={{ fontSize: 20, fontWeight: 800, color: '#ff4a4a', margin: 0 }}>{ratioData.steadfast.cancel}</p>
                                      <p style={{ fontSize: 10, color: 'rgba(255,255,255,0.4)', margin: '2px 0 0' }}>ক্যানসেল</p>
                                    </div>
                                    <div>
                                      <p style={{ fontSize: 20, fontWeight: 800, color: (ratioData.steadfast.fraud_reports?.length ?? 0) > 0 ? '#ff4a4a' : '#fff', margin: 0 }}>{ratioData.steadfast.fraud_reports?.length ?? 0}</p>
                                      <p style={{ fontSize: 10, color: 'rgba(255,255,255,0.4)', margin: '2px 0 0' }}>ফ্রড রিপোর্ট</p>
                                    </div>
                                  </div>

                                  {/* Per-courier breakdown */}
                                  {ratioData.steadfast.couriers && ratioData.steadfast.couriers.length > 0 && (
                                    <div style={{ marginTop: 14, overflowX: 'auto' }}>
                                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                                        <thead>
                                          <tr style={{ color: 'rgba(255,255,255,0.4)', fontSize: 10, textAlign: 'left' }}>
                                            <th style={{ padding: '6px 8px', fontWeight: 600 }}>কুরিয়ার</th>
                                            <th style={{ padding: '6px 8px', fontWeight: 600 }}>Total</th>
                                            <th style={{ padding: '6px 8px', fontWeight: 600 }}>OK</th>
                                            <th style={{ padding: '6px 8px', fontWeight: 600 }}>Cxl</th>
                                            <th style={{ padding: '6px 8px', fontWeight: 600 }}>Ratio</th>
                                          </tr>
                                        </thead>
                                        <tbody>
                                          {ratioData.steadfast.couriers.map(c => (
                                            <tr key={c.key} style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                                              <td style={{ padding: '8px', color: 'rgba(255,255,255,0.85)', fontWeight: 600 }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                  {c.logo && <img src={c.logo} alt="" height={16} style={{ height: 16, maxWidth: 60, objectFit: 'contain', background: '#fff', borderRadius: 3, padding: 2 }} />}
                                                  {c.name}
                                                </div>
                                              </td>
                                              <td style={{ padding: '8px', color: '#fff' }}>{c.total}</td>
                                              <td style={{ padding: '8px', color: '#44d375' }}>{c.success}</td>
                                              <td style={{ padding: '8px', color: c.cancel > 0 ? '#ff4a4a' : 'rgba(255,255,255,0.5)' }}>{c.cancel}</td>
                                              <td style={{ padding: '8px', color: 'rgba(255,255,255,0.8)' }}>{c.success_rate}%</td>
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    </div>
                                  )}

                                  {/* Fraud Warning / Recommendations */}
                                  <div style={{
                                    marginTop: 14,
                                    padding: 10,
                                    borderRadius: 6,
                                    background: (ratioData.steadfast.success_rate ?? 0) >= 80 ? 'rgba(68,211,117,0.05)' : (ratioData.steadfast.success_rate ?? 0) >= 50 ? 'rgba(245,166,35,0.05)' : 'rgba(255,74,74,0.05)',
                                    border: `1px solid ${(ratioData.steadfast.success_rate ?? 0) >= 80 ? 'rgba(68,211,117,0.15)' : (ratioData.steadfast.success_rate ?? 0) >= 50 ? 'rgba(245,166,35,0.15)' : 'rgba(255,74,74,0.15)'}`,
                                    fontSize: 12,
                                    color: (ratioData.steadfast.success_rate ?? 0) >= 80 ? '#44d375' : (ratioData.steadfast.success_rate ?? 0) >= 50 ? '#f5a623' : '#ff4a4a',
                                    fontWeight: 600,
                                    textAlign: 'center'
                                  }}>
                                    {(ratioData.steadfast.success_rate ?? 0) >= 80 ? (
                                      <span>✅ নিরাপদ কাস্টমার — অর্ডার কনফার্ম করতে পারেন।</span>
                                    ) : (ratioData.steadfast.success_rate ?? 0) >= 50 ? (
                                      <span>⚠️ মাঝারি রিস্ক — কাস্টমারের সাথে কথা বলে নিশ্চিত হয়ে নিন।</span>
                                    ) : (
                                      <span>🚨 উচ্চ রিস্ক / ফেইক কাস্টমার — এডভান্স পেমেন্ট ছাড়া অর্ডার পাঠাবেন না!</span>
                                    )}
                                  </div>

                                  {/* Fraud Reports/Comments from other merchants */}
                                  {ratioData.steadfast.fraud_reports && ratioData.steadfast.fraud_reports.length > 0 && (
                                    <div style={{ marginTop: 16 }}>
                                      <span style={{ fontSize: 10, fontWeight: 700, color: 'rgba(255,255,255,0.35)', textTransform: 'uppercase', letterSpacing: 1 }}>মার্চেন্ট ফিডব্যাক / কমেন্ট সমূহ ({ratioData.steadfast.fraud_reports.length})</span>
                                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 8 }}>
                                        {ratioData.steadfast.fraud_reports.map((report: any, idx: number) => {
                                          const commentText = typeof report === 'string'
                                            ? report
                                            : (report.comment || report.comments || report.reason || report.report || report.details || report.msg || report.message || '');
                                          const reporterName = typeof report === 'object'
                                            ? (report.name || report.customer_name || report.reported_name || report.merchant || report.shop || report.reported_by || '')
                                            : '';
                                          const reportDate = typeof report === 'object'
                                            ? (report.date || report.created_at || report.reported_at || report.time || report.timestamp || '')
                                            : '';
                                          const reportPhone = typeof report === 'object'
                                            ? (report.phone || report.number || '')
                                            : '';
                                          const courierName = typeof report === 'object' ? (report.courierName || report.courier_name || '') : '';
                                          const courierLogo = typeof report === 'object' && typeof report.courierLogo === 'string' ? report.courierLogo : '';
                                          const reportDateLabel = formatFetchedAt(reportDate) || reportDate;

                                          if (!commentText) return null;

                                          return (
                                            <div key={report?.id ?? idx} style={{ background: 'rgba(255,74,74,0.04)', border: '1px solid rgba(255,74,74,0.15)', borderRadius: 8, padding: '10px 12px' }}>
                                              {(reportPhone || reporterName || courierName) && (
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                                                  <span style={{ fontSize: 11, fontWeight: 600, color: '#ff4a4a' }}>
                                                    {reporterName || reportPhone}
                                                  </span>
                                                  {courierName && (
                                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 10, fontWeight: 600, color: 'rgba(255,255,255,0.6)' }}>
                                                      {courierLogo && <img src={courierLogo} alt="" height={14} style={{ height: 14, maxWidth: 50, objectFit: 'contain', background: '#fff', borderRadius: 3, padding: 1 }} />}
                                                      {courierName}
                                                    </span>
                                                  )}
                                                </div>
                                              )}
                                              <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.85)', lineHeight: 1.4, margin: 0 }}>
                                                {commentText}
                                              </p>
                                              {reportDateLabel && (
                                                <p style={{ fontSize: 9, color: 'rgba(255,255,255,0.35)', marginTop: 6, marginBottom: 0 }}>
                                                  {reportDateLabel}
                                                </p>
                                              )}
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )
                            ) : (
                              <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.3)', margin: '8px 0 0' }}>এই নাম্বারে কুরিয়ারে ইতিপূর্বে কোনো পার্সেল পাঠানোর গ্লোবাল রেকর্ড পাওয়া যায়নি।</p>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Right: Summary + Actions */}
              <div>
                <h3 style={{ fontSize: 14, fontWeight: 600, color: 'rgba(255,255,255,0.7)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 16 }}>Order Summary</h3>
                <div style={{ background: 'rgba(255,255,255,0.03)', padding: 16, borderRadius: 8, border: '1px solid rgba(255,255,255,0.05)', marginBottom: 24 }}>
                  {!isEditing ? (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10, fontSize: 13, color: 'rgba(255,255,255,0.7)' }}><span>Subtotal</span><span>{fmt(selectedOrder.subtotal)}</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10, fontSize: 13, color: 'rgba(255,255,255,0.7)' }}><span>Shipping</span><span>{fmt(selectedOrder.shipping)}</span></div>
                      {selectedOrder.discount > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10, fontSize: 13, color: '#f5a623' }}><span>Discount</span><span>-{fmt(selectedOrder.discount)}</span></div>
                      )}
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 12, paddingTop: 12, borderTop: '1px solid rgba(255,255,255,0.1)', fontSize: 16, fontWeight: 700, color: '#fff' }}>
                        <span>Total</span><span style={{ color: '#4a9eff' }}>{fmt(selectedOrder.total)}</span>
                      </div>
                    </>
                  ) : (() => {
                    const { subtotal, total } = calculateEditTotals(editForm);
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'rgba(255,255,255,0.7)' }}>
                          <span>Subtotal</span>
                          <span>{fmt(subtotal)}</span>
                        </div>
                        
                        <div>
                          <label style={{ display: 'block', fontSize: 11, color: 'rgba(255,255,255,0.5)', marginBottom: 4 }}>Shipping (৳)</label>
                          <input
                            type="number"
                            value={editForm.shipping}
                            onChange={e => setEditForm({ ...editForm, shipping: parseFloat(e.target.value) || 0 })}
                            style={{ width: '100%', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', padding: '6px 8px', borderRadius: 4, color: '#fff', fontSize: 13 }}
                          />
                        </div>
                        
                        <div>
                          <label style={{ display: 'block', fontSize: 11, color: 'rgba(255,255,255,0.5)', marginBottom: 4 }}>Discount (৳)</label>
                          <input
                            type="number"
                            value={editForm.discount}
                            onChange={e => setEditForm({ ...editForm, discount: parseFloat(e.target.value) || 0 })}
                            style={{ width: '100%', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', padding: '6px 8px', borderRadius: 4, color: '#fff', fontSize: 13 }}
                          />
                        </div>
                        
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 12, paddingTop: 12, borderTop: '1px solid rgba(255,255,255,0.1)', fontSize: 16, fontWeight: 700, color: '#fff' }}>
                          <span>Total</span>
                          <span style={{ color: '#4a9eff' }}>{fmt(total)}</span>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                <h3 style={{ fontSize: 14, fontWeight: 600, color: 'rgba(255,255,255,0.7)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 16 }}>Payment</h3>
                <div style={{ background: 'rgba(255,255,255,0.03)', padding: 16, borderRadius: 8, border: '1px solid rgba(255,255,255,0.05)', marginBottom: 24 }}>
                  <span className={`badge ${selectedOrder.payment_method === 'cash' ? 'badge-inactive' : 'badge-active'}`} style={{ fontSize: 13, display: 'block', textAlign: 'center', padding: '8px' }}>
                    {selectedOrder.payment_method === 'cash' ? 'Cash on Delivery' : 'Online Payment (' + selectedOrder.payment_method + ')'}
                  </span>
                  {selectedOrder.payment_method !== 'cash' && (
                    <p style={{ textAlign: 'center', fontSize: 12, color: '#44d375', marginTop: 8 }}>Paid: {fmt(selectedOrder.amount_paid)}</p>
                  )}
                </div>

                <h3 style={{ fontSize: 14, fontWeight: 600, color: 'rgba(255,255,255,0.7)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 16 }}>Actions</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>

                  {renderCourierControls(selectedOrder, true)}
                  {selectedOrder.status === 'incomplete' && (
                    <p style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                      Confirm the order with the customer before moving it to New Orders.
                    </p>
                  )}
                  {renderOrderActions(selectedOrder, true)}

                  <div style={{ marginTop: 8, paddingTop: 12, borderTop: '1px solid rgba(255,255,255,0.1)' }}>
                    <button
                      onClick={() => deleteOrder(selectedOrder.id)}
                      style={{ width: '100%', background: 'rgba(255,74,74,0.1)', color: '#ff4a4a', border: '1px dashed #ff4a4a', padding: '10px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                    >
                      Permanently Delete Order
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {showManualOrder && (
        <ManualOrderModal
          onClose={() => setShowManualOrder(false)}
          onCreated={(order) => {
            setShowManualOrder(false);
            setActiveTab('pending');
            fetchOrders(false);
            if (order) setSelectedOrder(order);
          }}
        />
      )}

      <ConfirmModal
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        message={confirmModal.message}
        onConfirm={confirmModal.onConfirm}
        onCancel={() => setConfirmModal({ ...confirmModal, isOpen: false })}
        confirmText={confirmModal.confirmText}
        isDanger={confirmModal.isDanger}
      />

      {/* ── Color Image Lightbox ── */}
      {zoomedColor && (
        <div
          onClick={() => setZoomedColor(null)}
          style={{
            position: 'fixed', inset: 0, zIndex: 99999,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'rgba(0,0,0,0.82)',
            backdropFilter: 'blur(12px)',
            WebkitBackdropFilter: 'blur(12px)',
            cursor: 'zoom-out',
            animation: 'fadeIn 0.18s ease',
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              position: 'relative',
              borderRadius: 16,
              overflow: 'hidden',
              boxShadow: '0 32px 80px rgba(0,0,0,0.7)',
              maxWidth: 'min(88vw, 480px)',
              maxHeight: 'min(88vh, 480px)',
              animation: 'scaleIn 0.18s ease',
            }}
          >
            <img
              src={zoomedColor}
              alt="Selected color"
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            />
            {/* Close button */}
            <button
              onClick={() => setZoomedColor(null)}
              style={{
                position: 'absolute', top: 10, right: 10,
                width: 32, height: 32, borderRadius: '50%',
                background: 'rgba(0,0,0,0.6)', border: 'none',
                color: '#fff', fontSize: 18, lineHeight: '32px', textAlign: 'center',
                cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                backdropFilter: 'blur(4px)',
              }}
            >
              <X size={16} />
            </button>
            {/* Label */}
            <div style={{
              position: 'absolute', bottom: 0, left: 0, right: 0,
              background: 'linear-gradient(transparent, rgba(0,0,0,0.7))',
              padding: '20px 16px 14px',
              color: '#fff', fontSize: 13, fontWeight: 600, textAlign: 'center',
              letterSpacing: 0.5,
            }}>
              Selected Color
            </div>
          </div>
          {/* Click outside hint */}
          <p style={{
            position: 'fixed', bottom: 24, left: 0, right: 0,
            textAlign: 'center', color: 'rgba(255,255,255,0.4)',
            fontSize: 12, pointerEvents: 'none',
          }}>
            যেকোনো জায়গায় ক্লিক করে বন্ধ করুন
          </p>
        </div>
      )}
      <style>{`
        @keyframes fadeIn { from { opacity: 0 } to { opacity: 1 } }
        @keyframes scaleIn { from { transform: scale(0.88); opacity: 0 } to { transform: scale(1); opacity: 1 } }
      `}</style>
    </>
  );
}

function ConfirmModal({ isOpen, title, message, onConfirm, onCancel, confirmText, isDanger }: {
  isOpen: boolean; title: string; message: string;
  onConfirm: () => void; onCancel: () => void;
  confirmText?: string; isDanger?: boolean;
}) {
  if (!isOpen) return null;
  return (
    <div className="modal-overlay" style={{ zIndex: 9999 }}>
      <div className="modal-box" style={{ maxWidth: 450, padding: 30, textAlign: 'center' }}>
        <div style={{ width: 60, height: 60, borderRadius: 30, background: isDanger ? 'rgba(255,74,74,0.1)' : 'rgba(74,158,255,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 20px' }}>
          {isDanger ? <X size={30} color="#ff4a4a" /> : <ShoppingBag size={30} color="#4a9eff" />}
        </div>
        <h2 style={{ fontSize: 20, fontWeight: 700, color: '#fff', marginBottom: 12 }}>{title}</h2>
        <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.6)', lineHeight: 1.6, marginBottom: 30 }}>{message}</p>
        <div style={{ display: 'flex', gap: 12 }}>
          <button onClick={onCancel} style={{ flex: 1, padding: '12px', borderRadius: 8, background: 'rgba(255,255,255,0.05)', color: '#fff', border: '1px solid rgba(255,255,255,0.1)', fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
          <button onClick={() => { onConfirm(); onCancel(); }} style={{ flex: 1, padding: '12px', borderRadius: 8, background: isDanger ? '#ff4a4a' : '#4a9eff', color: '#fff', border: 'none', fontWeight: 700, cursor: 'pointer' }}>{confirmText || 'Confirm'}</button>
        </div>
      </div>
    </div>
  );
}
