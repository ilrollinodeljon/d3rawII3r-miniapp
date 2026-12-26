import { create } from 'zustand';
import { PRODUCTS } from './config';

const inStock = (i) => {
  const p = PRODUCTS.find((x) => x.id === i.productId);
  return !!p && !p.soldOut;
};

// ── Hardcoded promo codes (non-referral) ──────────────────────────────
const PROMO_CODES = {
  AMICO10: { type: 'percent', value: 10, description: '10% di sconto' },
  WELCOME10: { type: 'percent', value: 10, description: '10% di sconto benvenuto' },
  PRIMO10: { type: 'percent', value: 10, description: '10% primo ordine' },
};

// Fixed delivery fees — MUST match Worker orderValidation.js
export const DELIVERY_FEE_PAVIA = 10;
export const DELIVERY_FEE_OUTSIDE = 20;

/**
 * Same rules as Worker getDeliveryFee:
 * delivery_pavia / pavia / pv-mi-im → €10, everything else → €20
 */
export function getDeliveryFee(delivery) {
  const value = String(delivery || '').toLowerCase();
  const isPavia =
    value.includes('delivery_pavia') ||
    value.includes('pavia') ||
    value.includes('pv-mi-im');
  return isPavia ? DELIVERY_FEE_PAVIA : DELIVERY_FEE_OUTSIDE;
}

// ── Privacy: CloudStorage never stores address / phone / notes / user ─
const MAX_SAVED_ORDERS = 10;
const stripOrder = (o) => ({
  id: o.id,
  date: o.date,
  status: o.status,
  total: o.total,
  subtotal: o.subtotal,
  delivery: o.delivery,
  payment: o.payment,
  discount: o.discount
    ? { code: o.discount.code, amount: o.discount.amount }
    : null,
  cart: (o.cart || []).map((i) => ({
    productId: i.productId,
    name: i.name,
    emoji: i.emoji,
    qty: i.qty ?? i.grams,
    grams: i.qty ?? i.grams,
    unit: i.unit,
    strain: i.strain || null,
  })),
});
const stripCheckout = ({ address, notes, preferredDate, ...safe } = {}) => safe;

export const useStore = create((set, get) => ({
  cart: [],
  orders: [],
  notifications: { new_products: true, promozioni: true, news: true },

  balance: 0,
  referralStats: {
    successfulReferrals: 0,
    totalEarned: 0,
  },

  checkoutData: {
    delivery: 'delivery_pavia',
    courier: 'inpost',
    payment: 'crypto',
    address: {},
    notes: '',
    discount: '',
  },

  appliedDiscount: null,
  discountError: '',

  saveToCloud: async (key, data) => {
    try {
      const tg = window.Telegram?.WebApp;
      if (!tg?.CloudStorage) return;
      tg.CloudStorage.setItem(key, JSON.stringify(data));
    } catch (e) {
      console.error(`Failed to save ${key}:`, e);
    }
  },

  loadFromCloud: (key, defaultValue, setter) => {
    try {
      const tg = window.Telegram?.WebApp;
      if (!tg?.CloudStorage) return;
      tg.CloudStorage.getItem(key, (err, value) => {
        if (!err && value) {
          try {
            setter(JSON.parse(value));
          } catch {
            /* ignore */
          }
        }
      });
    } catch (e) {
      console.error(`Failed to load ${key}:`, e);
    }
  },

  loadAllData: () => {
    get().loadFromCloud('cart', [], (d) => set({ cart: d.filter(inStock) }));
    get().loadFromCloud('orders', [], (d) => {
      const arr = Array.isArray(d) ? d : [];
      const clean = arr.slice(0, MAX_SAVED_ORDERS).map(stripOrder);
      set({ orders: clean });
      if (arr.some((o) => o && (o.address || o.user))) {
        get().saveToCloud('orders', clean);
      }
    });
    get().loadFromCloud('notifications', get().notifications, (d) =>
      set({ notifications: d })
    );
    get().loadFromCloud('checkoutData', get().checkoutData, (d) => {
      if (!d || typeof d !== 'object') return;
      set((s) => ({
        checkoutData: { ...s.checkoutData, ...stripCheckout(d) },
      }));
      if (d.address || d.notes) {
        get().saveToCloud('checkoutData', stripCheckout(get().checkoutData));
      }
    });
    get().loadFromCloud('referralStats', get().referralStats, (d) =>
      set({ referralStats: d })
    );
    get().loadFromCloud('balance', 0, (d) => set({ balance: d }));
  },

  updateCheckoutData: (newData) => {
    set((state) => ({
      checkoutData: { ...state.checkoutData, ...newData },
    }));
    get().saveToCloud('checkoutData', stripCheckout(get().checkoutData));
  },

  validateAndApplyDiscount: (code) => {
    const raw = (code ?? '').toUpperCase().trim();

    if (!raw) {
      set({ discountError: 'Inserisci un codice', appliedDiscount: null });
      return false;
    }

    if (raw.startsWith('RAW')) {
      const myUserId = window.Telegram?.WebApp?.initDataUnsafe?.user?.id;
      const myCode = myUserId ? `RAW${String(myUserId).slice(-6)}` : null;
      if (myCode && raw === myCode) {
        set({
          discountError: 'Non puoi usare il tuo stesso codice',
          appliedDiscount: null,
        });
        return false;
      }

      set({
        discountError: '',
        appliedDiscount: {
          code: raw,
          type: 'percent',
          value: 10,
          description: '10% di sconto',
          isReferral: true,
        },
      });
      get().updateCheckoutData({ discount: raw });
      return true;
    }

    const info = PROMO_CODES[raw];
    if (!info) {
      set({ discountError: 'Codice non valido', appliedDiscount: null });
      return false;
    }

    const userId =
      window.Telegram?.WebApp?.initDataUnsafe?.user?.id ?? 'guest';
    const storageKey = `usedDiscounts_${userId}`;
    const used = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (used.includes(raw)) {
      set({ discountError: 'Codice già utilizzato', appliedDiscount: null });
      return false;
    }

    set({
      discountError: '',
      appliedDiscount: {
        code: raw,
        type: info.type,
        value: info.value,
        description: '10% di sconto',
        isReferral: false,
      },
    });
    get().updateCheckoutData({ discount: raw });
    return true;
  },

  clearDiscount: () => {
    set({ appliedDiscount: null, discountError: '' });
    get().updateCheckoutData({ discount: '' });
  },

  markDiscountAsUsed: (code) => {
    const raw = (code ?? '').toUpperCase().trim();
    const userId =
      window.Telegram?.WebApp?.initDataUnsafe?.user?.id ?? 'guest';
    const storageKey = `usedDiscounts_${userId}`;
    const used = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (!used.includes(raw)) {
      localStorage.setItem(storageKey, JSON.stringify([...used, raw]));
    }
  },

  addBalance: (amount) => {
    set((state) => {
      const newBalance = (state.balance || 0) + amount;
      get().saveToCloud('balance', newBalance);
      return { balance: newBalance };
    });
  },

  incrementReferralSuccess: () => {
    set((state) => {
      const newStats = {
        successfulReferrals:
          (state.referralStats.successfulReferrals || 0) + 1,
        totalEarned: (state.referralStats.totalEarned || 0) + 10,
      };
      const newBalance = (state.balance || 0) + 10;
      get().saveToCloud('referralStats', newStats);
      get().saveToCloud('balance', newBalance);
      return { referralStats: newStats, balance: newBalance };
    });
  },

  validateCart: () => {
    const cart = get().cart;
    if (cart.length === 0) return { valid: false, error: 'Il carrello è vuoto' };

    let totalGrams = 0;
    let hasMrBrownOnly = true;

    for (const item of cart) {
      const qty = item.qty ?? item.grams ?? 0;
      if (!item.name?.toLowerCase().includes('mr brown')) {
        totalGrams += qty;
        hasMrBrownOnly = false;
      }
    }

    if (hasMrBrownOnly && cart.length === 1) {
      return {
        valid: false,
        error:
          'Mr. Brown non può essere ordinato da solo. Aggiungi almeno 10g di hash o weed.',
      };
    }
    if (totalGrams < 10 && !hasMrBrownOnly) {
      return { valid: false, error: 'Ordine minimo: 10g di hash/weed.' };
    }

    return { valid: true, error: null };
  },

  addToCart: (product, qty, strain) => {
    if (product?.soldOut) return;
    const existing = get().cart.find(
      (i) => i.productId === product.id && i.strain === strain
    );
    const image =
      product.media?.find((m) => m.type === 'image')?.url ||
      product.image ||
      '';
    const unit = product.unit ?? 'g';

    if (existing) {
      set((state) => ({
        cart: state.cart.map((i) =>
          i.productId === product.id && i.strain === strain
            ? { ...i, qty: i.qty + qty, grams: i.qty + qty }
            : i
        ),
      }));
    } else {
      set((state) => ({
        cart: [
          ...state.cart,
          {
            productId: product.id,
            name: product.name,
            emoji: product.emoji,
            image,
            qty,
            grams: qty,
            unit,
            strain: strain || null,
            prices: product.prices,
            minQty: product.minQty,
          },
        ],
      }));
    }
    get().saveToCloud('cart', get().cart);
  },

  removeFromCart: (productId, strain) => {
    set((state) => ({
      cart: state.cart.filter(
        (i) => !(i.productId === productId && i.strain === strain)
      ),
    }));
    get().saveToCloud('cart', get().cart);
  },

  updateQty: (productId, strain, qty) => {
    set((state) => ({
      cart: state.cart.map((i) =>
        i.productId === productId && i.strain === strain
          ? { ...i, qty, grams: qty }
          : i
      ),
    }));
    get().saveToCloud('cart', get().cart);
  },

  clearCart: () => {
    set({ cart: [] });
    get().saveToCloud('cart', []);
  },

  addOrder: (order) => {
    set((state) => ({
      orders: [stripOrder(order), ...state.orders].slice(0, MAX_SAVED_ORDERS),
    }));
    get().saveToCloud('orders', get().orders);
  },

  toggleNotification: (id) => {
    set((state) => ({
      notifications: {
        ...state.notifications,
        [id]: !state.notifications[id],
      },
    }));
    get().saveToCloud('notifications', get().notifications);
  },
}));

export function getPriceForGrams(prices, qty) {
  if (!prices?.length || qty == null) return null;
  const norm = prices.map((t) => ({ qty: t.grams ?? t.pcs, price: t.price }));
  const exact = norm.find((t) => t.qty === qty);
  if (exact) return exact.price;
  const sorted = [...norm].sort((a, b) => b.qty - a.qty);
  const tier = sorted.find((t) => qty >= t.qty);
  if (!tier) return null;
  return Math.round((tier.price / tier.qty) * qty);
}

export function getCartTotal(cart) {
  return cart.reduce((sum, item) => {
    const qty = item.qty ?? item.grams;
    const price = getPriceForGrams(item.prices, qty);
    return sum + (price || 0);
  }, 0);
}

export function applyDiscount(subtotal, discount) {
  if (!discount || !subtotal) return subtotal;
  if (discount.type === 'percent') {
    return Math.round(subtotal * (1 - discount.value / 100));
  }
  if (discount.type === 'fixed') {
    return Math.max(0, subtotal - discount.value);
  }
  return subtotal;
}

/**
 * Final order total = discounted product subtotal + fixed delivery fee.
 * Must match Worker validateOrderTotal (tolerance ±€0.50).
 */
export function getOrderTotal(subtotal, discount, delivery) {
  const discounted = applyDiscount(subtotal, discount);
  const fee = getDeliveryFee(delivery);
  return Math.round((discounted + fee) * 100) / 100;
}
