import { useState, useEffect } from 'react';
import {
  useStore,
  getCartTotal,
  getPriceForGrams,
  applyDiscount,
  getOrderTotal,
  getDeliveryFee,
} from '../store';
import { DELIVERY_METHODS, SHOP_CONFIG } from '../config';
import { sendOrderToTelegram } from '../utils/telegram';

export default function CartPage() {
  const cart = useStore((s) => s.cart);
  const updateQty = useStore((s) => s.updateQty);
  const removeFromCart = useStore((s) => s.removeFromCart);
  const clearCart = useStore((s) => s.clearCart);
  const addOrder = useStore((s) => s.addOrder);
  const checkoutData = useStore((s) => s.checkoutData);
  const updateCheckoutData = useStore((s) => s.updateCheckoutData);

  const appliedDiscount = useStore((s) => s.appliedDiscount);
  const discountError = useStore((s) => s.discountError);
  const validateAndApplyDiscount = useStore((s) => s.validateAndApplyDiscount);
  const validateCart = useStore((s) => s.validateCart);
  const markDiscountAsUsed = useStore((s) => s.markDiscountAsUsed);

  const [delivery, setDelivery] = useState(checkoutData.delivery);
  const [courier, setCourier] = useState(checkoutData.courier);
  const [payment, setPayment] = useState(checkoutData.payment || 'cash');
  const [address, setAddress] = useState(checkoutData.address || {});
  const [notes, setNotes] = useState(checkoutData.notes || '');
  const [discount, setDiscount] = useState(checkoutData.discount || '');
  const [preferredDate, setPreferredDate] = useState(
    checkoutData.preferredDate || ''
  );
  const [location, setLocation] = useState(null);
  const [locating, setLocating] = useState(false);
  const [sending, setSending] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState('');
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);

  const subtotal = getCartTotal(cart);
  const isDelivery = delivery === 'delivery_pavia';
  const deliveryMethod = DELIVERY_METHODS.find((d) => d.id === delivery);
  const courierObj = deliveryMethod?.couriers?.find((c) => c.id === courier);
  const user = window.Telegram?.WebApp?.initDataUnsafe?.user;

  const cartValidation = validateCart();

  const validateRequiredFields = () => {
    if (!isDelivery) return { valid: true };

    if (!address.indirizzo?.trim()) {
      return {
        valid: false,
        error: "Inserisci l'indirizzo di consegna.",
      };
    }
    if (
      !address.telegram ||
      address.telegram.replace('@', '').trim().length === 0
    ) {
      return {
        valid: false,
        error:
          "Inserisci il tuo username Telegram per completare l'ordine.",
      };
    }
    return { valid: true };
  };

  const requiredFieldsValidation = validateRequiredFields();

  // Match Worker: discounted products + fixed delivery fee
  const discountedSubtotal = applyDiscount(subtotal, appliedDiscount);
  const discountAmount = Math.max(0, subtotal - discountedSubtotal);
  const deliveryFee = getDeliveryFee(delivery);
  const finalTotal = getOrderTotal(subtotal, appliedDiscount, delivery);

  const requestLocation = () => {
    if (!navigator.geolocation) {
      setError('Geolocalizzazione non supportata.');
      return;
    }
    setLocating(true);
    setError('');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude: lat, longitude: lng } = pos.coords;
        let label = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
        try {
          const r = await fetch(
            `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`
          );
          const d = await r.json();
          label = d.display_name?.split(',').slice(0, 3).join(', ') || label;
        } catch {
          /* keep coords label */
        }
        setLocation({ lat, lng, label });
        setLocating(false);
        window.Telegram?.WebApp?.HapticFeedback?.impactOccurred('light');
      },
      (err) => {
        setLocating(false);
        setError(
          err.code === 1
            ? 'Permesso posizione negato. Abilitalo nelle impostazioni.'
            : 'Impossibile ottenere la posizione. Riprova.'
        );
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const getNextDays = () => {
    const days = [];
    const today = new Date();
    const weekdays = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];

    for (let i = 1; i < 8; i++) {
      const date = new Date(today);
      date.setDate(today.getDate() + i);
      const dayName = weekdays[date.getDay()];
      const dayNum = date.getDate();
      const month = date
        .toLocaleString('it-IT', { month: 'short' })
        .toUpperCase();
      const value = date.toISOString().split('T')[0];
      days.push({ value, dayName, dayNum, month });
    }
    return days;
  };

  const nextDays = getNextDays();

  useEffect(() => {
    setDelivery(checkoutData.delivery);
    setCourier(checkoutData.courier);
    setPayment(checkoutData.payment || 'cash');
    setAddress(checkoutData.address || {});
    setNotes(checkoutData.notes || '');
    setDiscount(checkoutData.discount || '');
    setPreferredDate(checkoutData.preferredDate || '');
  }, [checkoutData]);

  const setField = (k, v) => {
    const newAddress = { ...address, [k]: v };
    setAddress(newAddress);
    updateCheckoutData({ address: newAddress });
  };

  const updatePreferredDate = (date) => {
    setPreferredDate(date);
    updateCheckoutData({ preferredDate: date });
  };

  const availablePayments = [
    { id: 'cash', label: 'Cash', icon: '💵' },
    { id: 'crypto', label: 'Crypto', icon: '₿' },
    ...(isDelivery
      ? []
      : [{ id: 'iban', label: 'IBAN/Bonifico', icon: '🏦' }]),
  ];

  const handleSubmit = async () => {
    if (cart.length === 0) return;

    if (!cartValidation.valid) {
      setError(cartValidation.error);
      return;
    }

    if (!requiredFieldsValidation.valid) {
      setAttemptedSubmit(true);
      setError(requiredFieldsValidation.error);
      return;
    }

    if (!isDelivery && subtotal < SHOP_CONFIG.minOrderShipping) {
      setError(
        `Ordine minimo €${SHOP_CONFIG.minOrderShipping} per la spedizione.`
      );
      return;
    }

    setSending(true);
    setError('');
    try {
      // Prefer delivery id so Worker fee rules always match; label also works
      // if it contains "pavia" / "pv-mi-im".
      await sendOrderToTelegram({
        user,
        cart,
        total: finalTotal,
        subtotal,
        discountCode: appliedDiscount?.code || discount,
        discountAmount,
        delivery: delivery || deliveryMethod?.label,
        courier: isDelivery ? null : courierObj?.label,
        address,
        location,
        payment: availablePayments.find((p) => p.id === payment)?.label,
        notes,
        preferredDate,
      });

      const newOrder = {
        id: Date.now(),
        cart: [...cart],
        total: finalTotal,
        subtotal,
        discount: appliedDiscount
          ? { code: appliedDiscount.code, amount: discountAmount }
          : null,
        date: new Date().toISOString(),
        status: 'In attesa',
        delivery,
        preferredDate,
        payment,
        // Avoid storing full address / phone in client history (PII)
        user: user
          ? {
              id: user.id,
              first_name: user.first_name,
              username: user.username,
            }
          : null,
      };
      addOrder(newOrder);

      if (appliedDiscount) {
        markDiscountAsUsed(appliedDiscount.code);
      }

      clearCart();
      setSuccess(true);
      window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred('success');
    } catch (e) {
      console.error('Order submission failed:', e?.message || e);
      setError(
        e?.message || "Errore nell'invio. Riprova o contatta il supporto."
      );
      window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred('error');
    } finally {
      setSending(false);
    }
  };

  if (success) {
    return (
      <div className="page fade-up">
        <div
          className="container"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            height: '70vh',
          }}
        >
          <div style={{ fontSize: 64 }}>✅</div>
          <h2
            style={{
              fontFamily: 'var(--font-display)',
              fontSize: 28,
              marginTop: 16,
              textAlign: 'center',
            }}
          >
            Ordine inviato!
          </h2>
          <p
            style={{
              color: 'var(--text-sub)',
              textAlign: 'center',
              marginTop: 8,
              lineHeight: 1.6,
            }}
          >
            Verrai contattato al più presto per confermare l&apos;ordine e i
            dettagli di pagamento.
          </p>
          <div className="spacer-20" />
          <button
            className="btn btn-gold"
            onClick={() => setSuccess(false)}
            style={{ maxWidth: 280 }}
          >
            Torna allo shop
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="page fade-up">
      <div className="container">
        <h2 className="section-title">🛒 Carrello</h2>

        {cart.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">🛒</div>
            <p>Il carrello è vuoto</p>
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {cart.map((item, i) => {
                const itemPrice = getPriceForGrams(
                  item.prices,
                  item.qty || item.grams
                );
                const sizes = item.prices
                  .map((p) => p.grams ?? p.pcs)
                  .sort((a, b) => a - b);
                const currentIndex = sizes.indexOf(item.qty || item.grams);
                return (
                  <div key={i} className="cart-item">
                    <img
                      src={item.image}
                      alt={item.name}
                      onError={(e) => {
                        e.target.src =
                          'https://placehold.co/64x64/141414/888?text=IMG';
                      }}
                    />
                    <div className="cart-item-info">
                      <div className="cart-item-name">
                        {item.name} {item.emoji}
                      </div>
                      <div className="cart-item-sub">
                        {item.qty || item.grams}
                        {item.unit} · {itemPrice ? `€${itemPrice}` : '—'}
                        {item.strain ? ` · ${item.strain}` : ''}
                      </div>
                      <div className="qty-stepper" style={{ marginTop: 10 }}>
                        <button
                          className="qty-btn"
                          onClick={() => {
                            if (currentIndex <= 0)
                              removeFromCart(item.productId, item.strain);
                            else
                              updateQty(
                                item.productId,
                                item.strain,
                                sizes[currentIndex - 1]
                              );
                          }}
                        >
                          −
                        </button>
                        <span className="qty-val">
                          {item.qty || item.grams}
                          {item.unit}
                        </span>
                        <button
                          className="qty-btn"
                          onClick={() => {
                            if (currentIndex < sizes.length - 1)
                              updateQty(
                                item.productId,
                                item.strain,
                                sizes[currentIndex + 1]
                              );
                          }}
                          disabled={currentIndex >= sizes.length - 1}
                        >
                          +
                        </button>
                      </div>
                    </div>
                    <button
                      className="delete-btn"
                      onClick={() =>
                        removeFromCart(item.productId, item.strain)
                      }
                    >
                      🗑️
                    </button>
                  </div>
                );
              })}
            </div>

            <div className="spacer-16" />

            {!cartValidation.valid && (
              <div
                style={{
                  background: 'rgba(255,68,58,0.1)',
                  border: '1px solid rgba(255,68,58,0.4)',
                  color: '#ff6b6b',
                  padding: '12px 16px',
                  borderRadius: 12,
                  marginBottom: 16,
                }}
              >
                ⚠️ {cartValidation.error}
              </div>
            )}

            <div className="total-row">
              <span className="total-label">Subtotale</span>
              <span className="total-value">€{subtotal}</span>
            </div>

            {appliedDiscount && (
              <div
                className="total-row"
                style={{ color: 'var(--gold-light)' }}
              >
                <span className="total-label">
                  Sconto ({appliedDiscount.code})
                </span>
                <span>-€{discountAmount}</span>
              </div>
            )}

            <div className="total-row">
              <span className="total-label">Consegna</span>
              <span>€{deliveryFee}</span>
            </div>

            <div
              className="total-row"
              style={{ fontSize: 20, fontWeight: 800, marginTop: 8 }}
            >
              <span className="total-label">Totale finale</span>
              <span>€{finalTotal}</span>
            </div>

            <div className="spacer-20" />

            <div className="section-box">
              <div className="section-box-title">🚚 Tipo di consegna</div>
              <div className="delivery-grid" style={{ marginTop: 12 }}>
                {DELIVERY_METHODS.map((d) => (
                  <div
                    key={d.id}
                    className={`delivery-option ${
                      delivery === d.id ? 'active' : ''
                    }`}
                    onClick={() => {
                      setDelivery(d.id);
                      updateCheckoutData({ delivery: d.id, payment: 'cash' });
                      setPayment('cash');
                    }}
                  >
                    <div style={{ fontSize: 20, marginBottom: 4 }}>{d.icon}</div>
                    {d.label}
                  </div>
                ))}
              </div>

              {deliveryMethod?.note && (
                <div className="notice" style={{ marginTop: 12 }}>
                  ⚠️ {deliveryMethod.note}
                </div>
              )}

              {!isDelivery && deliveryMethod?.couriers && (
                <>
                  <div className="spacer-12" />
                  <div style={{ fontWeight: 600, marginBottom: 10 }}>
                    Scegli corriere
                  </div>
                  <div className="courier-grid">
                    {deliveryMethod.couriers.map((c) => (
                      <div
                        key={c.id}
                        className={`courier-option ${
                          courier === c.id ? 'active' : ''
                        }`}
                        onClick={() => {
                          setCourier(c.id);
                          updateCheckoutData({ courier: c.id });
                        }}
                      >
                        <div className="courier-icon">{c.icon}</div>
                        {c.label}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="section-box" style={{ marginTop: 16 }}>
              <div className="section-box-title">
                {isDelivery
                  ? `📍 ${deliveryMethod?.label}`
                  : `${courierObj?.icon} ${courierObj?.label}`}
              </div>

              <div className="field-group" style={{ marginTop: 8 }}>
                {!isDelivery && (
                  <div className="field-row">
                    <input
                      className="field"
                      placeholder="Nome"
                      value={address.nome || ''}
                      onChange={(e) => setField('nome', e.target.value)}
                      autoComplete="given-name"
                    />
                    <input
                      className="field"
                      placeholder="Cognome"
                      value={address.cognome || ''}
                      onChange={(e) => setField('cognome', e.target.value)}
                      autoComplete="family-name"
                    />
                  </div>
                )}

                <input
                  className="field"
                  placeholder="Indirizzo completo"
                  value={address.indirizzo || ''}
                  onChange={(e) => setField('indirizzo', e.target.value)}
                  autoComplete="street-address"
                  style={
                    attemptedSubmit && !address.indirizzo?.trim()
                      ? { borderColor: 'var(--red)' }
                      : undefined
                  }
                />

                <div className="field-row">
                  <input
                    className="field"
                    placeholder="Città"
                    value={address.citta || ''}
                    onChange={(e) => setField('citta', e.target.value)}
                    style={{ flex: 1 }}
                    autoComplete="address-level2"
                  />

                  {isDelivery && (
                    <div style={{ display: 'flex', alignItems: 'center', flex: 1 }}>
                      <span
                        style={{
                          padding: '12px 8px',
                          background: 'var(--surface)',
                          border: '1px solid var(--border)',
                          borderRight: 'none',
                          borderRadius: '12px 0 0 12px',
                          color: 'var(--text-sub)',
                          fontSize: '15px',
                        }}
                      >
                        @
                      </span>
                      <input
                        className="field"
                        style={{
                          borderRadius: '0 12px 12px 0',
                          marginBottom: 0,
                          flex: 1,
                          borderColor:
                            attemptedSubmit &&
                            (!address.telegram ||
                              address.telegram.replace('@', '').trim()
                                .length === 0)
                              ? 'var(--red)'
                              : undefined,
                        }}
                        placeholder="username Telegram *"
                        value={(address.telegram || '').replace('@', '')}
                        onChange={(e) =>
                          setField(
                            'telegram',
                            '@' + e.target.value.replace('@', '')
                          )
                        }
                        autoComplete="username"
                      />
                    </div>
                  )}
                </div>

                <input
                  className="field"
                  placeholder="Numero di Telefono"
                  type="tel"
                  value={address.telefono || ''}
                  onChange={(e) => setField('telefono', e.target.value)}
                  autoComplete="tel"
                />
              </div>
            </div>

            <div className="section-box">
              <div className="section-box-title">
                📅 Data preferita di consegna
              </div>
              <div
                style={{
                  display: 'flex',
                  gap: '10px',
                  overflowX: 'auto',
                  padding: '12px 0',
                  scrollbarWidth: 'none',
                  msOverflowStyle: 'none',
                }}
              >
                {nextDays.map((day) => (
                  <div
                    key={day.value}
                    className={`date-chip ${
                      preferredDate === day.value ? 'active' : ''
                    }`}
                    onClick={() => updatePreferredDate(day.value)}
                    style={{
                      minWidth: '78px',
                      textAlign: 'center',
                      padding: '14px 10px',
                      borderRadius: '16px',
                      border: '2px solid var(--border)',
                      background:
                        preferredDate === day.value
                          ? 'var(--gold)'
                          : 'var(--surface)',
                      color:
                        preferredDate === day.value ? '#000' : 'var(--text)',
                      cursor: 'pointer',
                      transition: 'all 0.2s',
                      flexShrink: 0,
                    }}
                  >
                    <div style={{ fontSize: '13px', opacity: 0.8 }}>
                      {day.dayName}
                    </div>
                    <div
                      style={{
                        fontSize: '24px',
                        fontWeight: 700,
                        margin: '6px 0 2px',
                      }}
                    >
                      {day.dayNum}
                    </div>
                    <div style={{ fontSize: '11px', opacity: 0.7 }}>
                      {day.month}
                    </div>
                  </div>
                ))}
              </div>
              <p className="field-hint" style={{ marginTop: 12 }}>
                Seleziona il giorno preferito (soggetto a disponibilità)
              </p>
            </div>

            <div className="section-box">
              <div className="section-box-title">💳 Metodo di pagamento</div>
              <div className="payment-grid" style={{ marginTop: 12 }}>
                {availablePayments.map((m) => (
                  <div
                    key={m.id}
                    className={`payment-option ${
                      payment === m.id ? 'active' : ''
                    }`}
                    onClick={() => {
                      setPayment(m.id);
                      updateCheckoutData({ payment: m.id });
                    }}
                  >
                    <div className="pay-icon">{m.icon}</div>
                    {m.label}
                  </div>
                ))}
              </div>
            </div>

            <div className="section-box">
              <div className="section-box-title">🎟️ Codice Sconto</div>
              <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
                <input
                  type="text"
                  placeholder="Inserisci codice"
                  value={discount}
                  onChange={(e) => setDiscount(e.target.value.toUpperCase())}
                  style={{
                    flex: 1,
                    padding: '14px 16px',
                    borderRadius: 12,
                    border: '1px solid var(--border)',
                    background: 'var(--surface2)',
                    color: '#fff',
                    fontSize: 15,
                  }}
                />
                <button
                  onClick={() => validateAndApplyDiscount(discount)}
                  style={{
                    padding: '0 28px',
                    borderRadius: 12,
                    background:
                      discount.length > 3
                        ? 'var(--gold-light)'
                        : 'var(--surface)',
                    color:
                      discount.length > 3 ? '#000' : 'var(--text-sub)',
                    fontWeight: 700,
                  }}
                  disabled={discount.length < 4}
                >
                  Applica
                </button>
              </div>

              {discountError && (
                <p style={{ color: '#ff6b6b', marginTop: 8, fontSize: 14 }}>
                  {discountError}
                </p>
              )}

              {appliedDiscount && (
                <div
                  style={{
                    marginTop: 12,
                    padding: '12px 14px',
                    background: 'rgba(200,168,75,0.15)',
                    border: '1px solid rgba(200,168,75,0.4)',
                    borderRadius: 12,
                  }}
                >
                  ✅ <strong>{appliedDiscount.code}</strong> —{' '}
                  {appliedDiscount.type === 'percent'
                    ? `${appliedDiscount.value}% di sconto`
                    : `€${appliedDiscount.value} di sconto`}
                  <br />
                  <strong>-€{discountAmount}</strong> applicati
                </div>
              )}
            </div>

            {error && (
              <p className="error-text" style={{ margin: '12px 0' }}>
                ⚠️ {error}
              </p>
            )}

            <button
              className="btn btn-ghost"
              onClick={handleSubmit}
              disabled={
                sending || cart.length === 0 || !cartValidation.valid
              }
            >
              {sending
                ? '⏳ Invio in corso...'
                : `🛒 Invia Ordine - €${finalTotal}`}
            </button>

            <div className="spacer-20" />
          </>
        )}
      </div>
    </div>
  );
}
