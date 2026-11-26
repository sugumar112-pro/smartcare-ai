import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  CreditCard,
  Loader2,
  Mic,
  MicOff,
  Minus,
  Package,
  Plus,
  Send,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { apiRequest, formatMoney, formatTimestamp } from '../lib/api';
import type {
  AgentTaskRecord,
  CartItem,
  ChatMessageMetadata,
  ChatMessageRecord,
  CustomerSummary,
  ExecutionStep,
  OrderRecord,
  ProductItem,
  StockStatus,
  VerifiedCheckoutResponse,
} from '../types/smartcare';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  }
}

const VOICE_SHOPPING_PROMPTS = [
  'Show me black shirts.',
  'I want a blue formal shirt.',
  "Show me men's jeans.",
  'I need black pants in size L.',
  'Show me shirts under $100.',
  'Do you have white shirts in stock?',
];

const SUPPORT_DEMO_PROMPTS = [
  'I ordered a black shirt, but I received the wrong size. I want to return it.',
  'Where is my denim jacket order ORD-8852?',
  'Is the Obsidian Pleated Chino available, or what alternatives do you have?',
  'I want a full cash refund for ORD-8841.',
  'I want to return ORD-8790 even though it was delivered 45 days ago.',
];

function resolveStockStatus(product: ProductItem): StockStatus {
  if (product.stock_status) return product.stock_status;
  if (product.available_stock <= 0) return 'Out of Stock';
  const threshold = product.reorder_threshold ?? 8;
  if (product.available_stock <= threshold) return 'Low Stock';
  return 'In Stock';
}

function stockStatusColorClass(status: StockStatus): string {
  if (status === 'Out of Stock') return 'text-red-600 dark:text-red-400';
  if (status === 'Low Stock') return 'text-amber-600 dark:text-amber-400';
  return 'text-emerald-700 dark:text-emerald-400';
}

function parseMessageMetadata(raw?: string | null): ChatMessageMetadata | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ChatMessageMetadata;
  } catch {
    return null;
  }
}

interface ProductImageProps {
  src: string | null;
  alt: string;
  compact?: boolean;
}

const ProductImage: React.FC<ProductImageProps> = ({ src, alt, compact }) => {
  const [errored, setErrored] = useState(false);

  if (!src || errored) {
    return (
      <div
        className={`w-full ${
          compact ? 'aspect-[16/10]' : 'aspect-[4/3]'
        } bg-slate-100 dark:bg-slate-800 flex flex-col items-center justify-center p-4 text-slate-400 dark:text-slate-500`}
      >
        <ShoppingBag className="w-6 h-6 mb-1.5" />
        <span className="text-xs text-center font-medium">{alt}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setErrored(true)}
      className={`w-full ${compact ? 'aspect-[16/10]' : 'aspect-[4/3]'} object-cover bg-slate-100 dark:bg-slate-800`}
    />
  );
};

interface ChatProductCardProps {
  product: ProductItem;
  onBuyNow: (product: ProductItem) => void;
  refreshingId: string | null;
}

const ChatProductCard: React.FC<ChatProductCardProps> = ({ product, onBuyNow, refreshingId }) => {
  const status = resolveStockStatus(product);
  const outOfStock = product.available_stock <= 0 || status === 'Out of Stock';
  const busy = refreshingId === product.id;

  return (
    <article className="border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden bg-white dark:bg-slate-900 flex flex-col">
      <ProductImage src={product.image_url} alt={product.name} compact />
      <div className="p-3 space-y-2 flex-1 flex flex-col justify-between">
        <div>
          <div className="flex items-start justify-between gap-2">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 leading-snug">
              {product.name}
            </h4>
            <span className="text-sm font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 shrink-0">
              {formatMoney(product.price_cents)}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {product.category} · {product.color}
            {product.gender ? ` · ${product.gender}` : ''}
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
            Sizes: <span className="font-mono">{product.sizes.join(', ')}</span>
          </p>
        </div>

        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="text-xs space-y-0.5">
            <div className={`font-medium flex items-center gap-1 ${stockStatusColorClass(status)}`}>
              {outOfStock ? <AlertCircle className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              <span>{status}</span>
            </div>
            <div className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {product.available_stock} units available
            </div>
          </div>

          <button
            type="button"
            disabled={outOfStock || busy}
            onClick={() => onBuyNow(product)}
            className="px-3 py-1.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold tracking-wide whitespace-nowrap inline-flex items-center gap-1.5"
          >
            {busy ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Checking...</span>
              </>
            ) : outOfStock ? (
              <span>Unavailable</span>
            ) : (
              <span>BUY NOW</span>
            )}
          </button>
        </div>
      </div>
    </article>
  );
};

export const CustomerPortal: React.FC = () => {
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [customers, setCustomers] = useState<CustomerSummary[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState('cust_maya');
  const [customerToken, setCustomerToken] = useState<string | null>(null);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [returns, setReturns] = useState<Array<{ id: string; order_id: string; reason: string; status: string; created_at: string }>>([]);
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [tasks, setTasks] = useState<AgentTaskRecord[]>([]);
  const [inputMessage, setInputMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(true);

  // Voice recognition state
  const [speechSupported, setSpeechSupported] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [speechPreview, setSpeechPreview] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Live stock -> Buy Now -> Cart -> Confirmed Checkout state
  const [refreshingProductId, setRefreshingProductId] = useState<string | null>(null);
  const [activeBuyProduct, setActiveBuyProduct] = useState<ProductItem | null>(null);
  const [selectedSize, setSelectedSize] = useState('');
  const [selectedQty, setSelectedQty] = useState(1);
  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [checkoutStep, setCheckoutStep] = useState<'configure' | 'summary' | 'verified'>('configure');
  const [shippingAddress, setShippingAddress] = useState('742 Mercer St, Apt 4B, Seattle, WA 98109');
  const [paymentMethod, setPaymentMethod] = useState('Card (Visa •••• 4242)');
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [verifiedReceipt, setVerifiedReceipt] = useState<VerifiedCheckoutResponse | null>(null);

  const loadCatalog = useCallback(async () => {
    const cat = await apiRequest<{ products: ProductItem[] }>('/api/storefront/catalog?businessId=biz_vesper');
    setProducts(cat.products);
  }, []);

  useEffect(() => {
    setSpeechSupported(Boolean(window.SpeechRecognition || window.webkitSpeechRecognition));
    Promise.all([
      apiRequest<{ products: ProductItem[] }>('/api/storefront/catalog?businessId=biz_vesper'),
      apiRequest<{ customers: CustomerSummary[] }>('/api/storefront/customers?businessId=biz_vesper'),
    ])
      .then(([cat, cust]) => {
        setProducts(cat.products);
        setCustomers(cust.customers);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load storefront.'))
      .finally(() => setLoadingCatalog(false));
  }, []);

  useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
    };
  }, []);

  const loadCustomerWorkspace = useCallback(async (custId: string) => {
    setError(null);
    try {
      const auth = await apiRequest<{ token: string }>('/api/auth/customer-session', {
        method: 'POST',
        body: { businessId: 'biz_vesper', customerId: custId },
      });
      setCustomerToken(auth.token);

      const [ordRes, convRes] = await Promise.all([
        apiRequest<{ orders: OrderRecord[]; returns: Array<{ id: string; order_id: string; reason: string; status: string; created_at: string }> }>(
          '/api/customer/orders',
          { token: auth.token }
        ),
        apiRequest<{ messages: ChatMessageRecord[]; tasks: AgentTaskRecord[] }>(
          '/api/customer/conversation',
          { token: auth.token }
        ),
      ]);
      setOrders(ordRes.orders);
      setReturns(ordRes.returns);
      setMessages(convRes.messages);
      setTasks(convRes.tasks);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load customer session.');
    }
  }, []);

  useEffect(() => {
    setCartItems([]);
    setCheckoutOpen(false);
    setVerifiedReceipt(null);
    loadCustomerWorkspace(selectedCustomerId);
  }, [selectedCustomerId, loadCustomerWorkspace]);

  const refreshCustomerData = useCallback(
    async (token: string) => {
      const [ordRes, convRes] = await Promise.all([
        apiRequest<{ orders: OrderRecord[]; returns: Array<{ id: string; order_id: string; reason: string; status: string; created_at: string }> }>(
          '/api/customer/orders',
          { token }
        ),
        apiRequest<{ messages: ChatMessageRecord[]; tasks: AgentTaskRecord[] }>(
          '/api/customer/conversation',
          { token }
        ),
      ]);
      setOrders(ordRes.orders);
      setReturns(ordRes.returns);
      setMessages(convRes.messages);
      setTasks(convRes.tasks);
      await loadCatalog();
    },
    [loadCatalog]
  );

  const handleSendMessage = useCallback(
    async (textToSend?: string, isVoiceInput = false) => {
      const body = (textToSend ?? inputMessage).trim();
      if (!body || !customerToken || sending) return;

      setSending(true);
      setError(null);
      if (!textToSend) setInputMessage('');

      try {
        const res = await apiRequest<{ task?: AgentTaskRecord }>('/api/customer/messages', {
          method: 'POST',
          token: customerToken,
          body: { message: body, voiceInput: isVoiceInput },
        });

        await refreshCustomerData(customerToken);
        if (res.task?.id) setExpandedTaskId(res.task.id);
        setTimeout(() => chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 80);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to send message.');
      } finally {
        setSending(false);
      }
    },
    [customerToken, inputMessage, refreshCustomerData, sending]
  );

  const stopVoiceListening = useCallback(() => {
    recognitionRef.current?.stop();
    setIsListening(false);
  }, []);

  const startVoiceListening = useCallback(() => {
    setVoiceError(null);
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      setVoiceError('Speech recognition is not supported in this browser. Type your request below.');
      return;
    }

    try {
      recognitionRef.current?.abort();
      const recognition = new SpeechRec();
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.lang = 'en-US';
      recognitionRef.current = recognition;

      let latestTranscript = '';

      recognition.onstart = () => {
        setIsListening(true);
        setSpeechPreview('');
      };

      recognition.onresult = (event: SpeechRecognitionEventLike) => {
        let interim = '';
        let finalText = '';
        for (let i = 0; i < event.results.length; i++) {
          const result = event.results[i];
          const chunk = result[0]?.transcript ?? '';
          if (result.isFinal) {
            finalText += chunk;
          } else {
            interim += chunk;
          }
        }
        latestTranscript = (finalText || interim).trim();
        setSpeechPreview(latestTranscript);
        setInputMessage(latestTranscript);

        if (finalText.trim()) {
          setIsListening(false);
          setSpeechPreview('');
          setInputMessage('');
          void handleSendMessage(finalText.trim(), true);
        }
      };

      recognition.onerror = (event: SpeechRecognitionErrorEventLike) => {
        setIsListening(false);
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setVoiceError('Microphone access was denied. Please enable mic permissions or type your request.');
        } else if (event.error === 'no-speech') {
          setVoiceError('No speech detected. Try speaking again or type your request.');
        } else if (event.error !== 'aborted') {
          setVoiceError(`Voice recognition error (${event.error}). You can type your request instead.`);
        }
      };

      recognition.onend = () => {
        setIsListening(false);
      };

      recognition.start();
    } catch {
      setIsListening(false);
      setVoiceError('Unable to start microphone input. Use text input below instead.');
    }
  }, [handleSendMessage]);

  const handleBuyNow = async (product: ProductItem) => {
    setCheckoutError(null);
    setVerifiedReceipt(null);
    setRefreshingProductId(product.id);

    try {
      const live = await apiRequest<{ product: ProductItem }>(
        `/api/storefront/products/${encodeURIComponent(product.id)}/live?businessId=biz_vesper`
      );
      const liveProd = live.product;
      setProducts((prev) => prev.map((p) => (p.id === liveProd.id ? { ...p, ...liveProd } : p)));

      if (liveProd.available_stock <= 0) {
        setError(`${liveProd.name} is currently out of stock and cannot be purchased.`);
        return;
      }

      setActiveBuyProduct(liveProd);
      setSelectedSize(liveProd.sizes.length === 1 ? liveProd.sizes[0] : '');
      setSelectedQty(1);
      setCheckoutStep('configure');
      setCheckoutOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify live stock.');
    } finally {
      setRefreshingProductId(null);
    }
  };

  const handleAddToCartAndReview = async () => {
    if (!activeBuyProduct || !customerToken) return;
    if (!selectedSize) {
      setCheckoutError('Please select a size before adding this item to your cart.');
      return;
    }

    setCheckoutBusy(true);
    setCheckoutError(null);

    try {
      const res = await apiRequest<{
        valid: boolean;
        product: ProductItem;
        selected_size: string;
        quantity: number;
        unit_price_cents: number;
        line_total_cents: number;
      }>('/api/customer/cart/validate', {
        method: 'POST',
        token: customerToken,
        body: {
          product_id: activeBuyProduct.id,
          selected_size: selectedSize,
          quantity: selectedQty,
        },
      });

      setCartItems((prev) => {
        const idx = prev.findIndex(
          (i) => i.product.id === res.product.id && i.selected_size === res.selected_size
        );
        const nextItem: CartItem = {
          product: res.product,
          selected_size: res.selected_size,
          quantity: res.quantity,
          unit_price_cents: res.unit_price_cents,
          line_total_cents: res.line_total_cents,
        };
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = nextItem;
          return copy;
        }
        return [...prev, nextItem];
      });
      setCheckoutStep('summary');
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Live stock validation failed.');
    } finally {
      setCheckoutBusy(false);
    }
  };

  const handleRemoveCartItem = (productId: string, size: string) => {
    setCartItems((prev) => prev.filter((i) => !(i.product.id === productId && i.selected_size === size)));
  };

  const handleConfirmPurchase = async () => {
    if (!customerToken || cartItems.length === 0) return;
    if (shippingAddress.trim().length < 5) {
      setCheckoutError('Please enter a complete shipping address.');
      return;
    }

    setCheckoutBusy(true);
    setCheckoutError(null);

    try {
      const res = await apiRequest<VerifiedCheckoutResponse>('/api/customer/checkout', {
        method: 'POST',
        token: customerToken,
        body: {
          confirmed: true,
          shipping_address: shippingAddress.trim(),
          payment_method: paymentMethod,
          items: cartItems.map((i) => ({
            product_id: i.product.id,
            selected_size: i.selected_size,
            quantity: i.quantity,
          })),
        },
      });

      setVerifiedReceipt(res);
      setCartItems([]);
      setCheckoutStep('verified');
      await refreshCustomerData(customerToken);
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Unable to complete confirmed purchase.');
    } finally {
      setCheckoutBusy(false);
    }
  };

  const cartSubtotalCents = cartItems.reduce((sum, item) => sum + item.line_total_cents, 0);
  const cartTotalUnits = cartItems.reduce((sum, item) => sum + item.quantity, 0);
  const activeCustomer = customers.find((c) => c.id === selectedCustomerId);
  const taskById = new Map(tasks.map((t) => [t.id, t]));

  return (
    <div className="mx-auto max-w-[1440px] px-6 py-8">
      {/* Storefront Intro & Customer Account Switcher */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 pb-8 border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-2xl">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
            Vesper Apparel Co. · Voice Shopping & Autonomous Support
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 text-balance">
            Speak or type to discover live inventory, buy instantly, or resolve orders.
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {cartTotalUnits > 0 && (
            <button
              type="button"
              onClick={() => {
                setCheckoutError(null);
                setVerifiedReceipt(null);
                setCheckoutStep('summary');
                setCheckoutOpen(true);
              }}
              className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-2"
            >
              <ShoppingCart className="w-4 h-4" />
              <span className="font-mono tabular-nums">
                Cart ({cartTotalUnits}) · {formatMoney(cartSubtotalCents)}
              </span>
            </button>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            <label htmlFor="customer-switcher" className="text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
              Active Customer Session
            </label>
            <select
              id="customer-switcher"
              value={selectedCustomerId}
              onChange={(e) => setSelectedCustomerId(e.target.value)}
              className="px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-slate-100"
            >
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {c.loyalty_tier}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Main 2-column Split: Left Storefront + Orders, Right Autonomous AI Voice Shopping & Support Chat */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 pt-8 items-start">
        {/* Left 7 columns: Catalog + Customer Orders */}
        <div className="lg:col-span-7 space-y-10">
          <section>
            <div className="flex items-baseline justify-between mb-4">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Current Collection</h2>
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {products.length} items · Live Inventory
              </span>
            </div>

            {loadingCatalog ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                {[1, 2, 3, 4].map((n) => (
                  <div
                    key={n}
                    className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden bg-white dark:bg-slate-900"
                  >
                    <div className="aspect-[4/3] bg-slate-100 dark:bg-slate-800" />
                    <div className="p-4 space-y-2">
                      <div className="h-4 w-3/4 bg-slate-200 dark:bg-slate-800 rounded" />
                      <div className="h-3 w-1/2 bg-slate-100 dark:bg-slate-800 rounded" />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                {products.map((product) => {
                  const status = resolveStockStatus(product);
                  const outOfStock = product.available_stock <= 0 || status === 'Out of Stock';
                  const busy = refreshingProductId === product.id;

                  return (
                    <article
                      key={product.id}
                      className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden bg-white dark:bg-slate-900 flex flex-col"
                    >
                      <ProductImage src={product.image_url} alt={product.name} />
                      <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                        <div>
                          <div className="flex items-start justify-between gap-3">
                            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {product.name}
                            </h3>
                            <span className="text-sm font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 shrink-0">
                              {formatMoney(product.price_cents)}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                            {product.category} · {product.color}
                            {product.gender ? ` · ${product.gender}` : ''}
                            {product.style ? ` · ${product.style}` : ''}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                            Sizes: <span className="font-mono">{product.sizes.join(', ')}</span>
                          </p>
                          <p className="text-xs text-slate-600 dark:text-slate-300 mt-2 line-clamp-2">
                            {product.description}
                          </p>
                        </div>

                        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
                          <div>
                            <span className={`font-medium ${stockStatusColorClass(status)}`}>
                              {status}
                            </span>
                            <span className="mx-1.5 text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {product.available_stock} units
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                handleSendMessage(
                                  `Tell me about the ${product.name} (${product.sku}), its price, and whether it is in stock.`
                                )
                              }
                              className="text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white underline underline-offset-4 whitespace-nowrap"
                            >
                              Ask AI
                            </button>
                            <button
                              type="button"
                              disabled={outOfStock || busy}
                              onClick={() => handleBuyNow(product)}
                              className="px-2.5 py-1.5 rounded bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold whitespace-nowrap"
                            >
                              {busy ? 'Checking...' : outOfStock ? 'Out of Stock' : 'BUY NOW'}
                            </button>
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Customer Orders & Verified Returns */}
          <section>
            <div className="flex items-baseline justify-between mb-4">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {activeCustomer ? `${activeCustomer.name}’s Orders` : 'Customer Orders'}
              </h2>
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {orders.length} order(s) · {returns.length} return(s)
              </span>
            </div>

            {orders.length === 0 ? (
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-6 text-sm text-slate-500 dark:text-slate-400 bg-white dark:bg-slate-900">
                No orders found for this customer account.
              </div>
            ) : (
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
                {orders.map((order) => (
                  <div key={order.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-slate-100">
                        <Package className="w-4 h-4 text-slate-400" />
                        <span className="font-mono tabular-nums">{order.order_number}</span>
                        <span aria-hidden="true">·</span>
                        <span>{order.status.replace(/_/g, ' ')}</span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        {(order.items || [])
                          .map((i) => `${i.product_name} (${i.selected_size}${i.quantity > 1 ? ` ×${i.quantity}` : ''})`)
                          .join(', ')}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                        {order.carrier ? `${order.carrier}${order.tracking_number ? ` · ${order.tracking_number}` : ''}` : 'Processing fulfillment'}
                      </p>
                    </div>

                    <div className="flex items-center gap-4 shrink-0">
                      <span className="text-sm font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                        {formatMoney(order.total_cents)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleSendMessage(`Check status and details for order ${order.order_number}.`)}
                        className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                      >
                        Check Status
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right 5 columns: Autonomous SMARTCARE AI Voice Shopping & Support Chat */}
        <aside className="lg:col-span-5 lg:sticky lg:top-6 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 flex flex-col h-[760px]">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                SMARTCARE AI Voice & Support
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Verified execution · {activeCustomer?.name ?? 'Customer'}
              </p>
            </div>
            <span className="text-xs font-mono text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4" />
              Live DB Synced
            </span>
          </div>

          {/* Voice Shopping & Support Quick Scenarios */}
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 space-y-2">
            <div>
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5 flex items-center gap-1.5">
                <Mic className="w-3.5 h-3.5" />
                Voice Shopping Examples
              </p>
              <div className="flex flex-wrap gap-1.5">
                {VOICE_SHOPPING_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={sending}
                    onClick={() => handleSendMessage(prompt, true)}
                    className="text-left text-xs px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-slate-400 dark:hover:border-slate-500 transition-colors disabled:opacity-50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                Order & Return Scenarios
              </p>
              <div className="flex flex-wrap gap-1.5">
                {SUPPORT_DEMO_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={sending}
                    onClick={() => handleSendMessage(prompt)}
                    className="text-left text-xs px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-slate-400 dark:hover:border-slate-500 transition-colors disabled:opacity-50"
                  >
                    {prompt.length > 44 ? `${prompt.slice(0, 44)}...` : prompt}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Conversation Messages + Automatic Product Display Cards */}
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
            {messages.map((msg) => {
              const linkedTask = msg.task_id ? taskById.get(msg.task_id) : undefined;
              const isCustomer = msg.sender_type === 'customer';
              const isSystem = msg.sender_type === 'system';
              const meta = parseMessageMetadata(msg.metadata_json);
              const matchedProducts = meta?.products ?? [];
              const alternativeProducts = meta?.alternatives ?? [];

              if (isSystem) {
                return (
                  <div key={msg.id} className="text-xs text-slate-500 dark:text-slate-400 py-1 border-b border-slate-100 dark:border-slate-800">
                    {msg.body}
                  </div>
                );
              }

              return (
                <div key={msg.id} className={`flex flex-col ${isCustomer ? 'items-end' : 'items-start'}`}>
                  <div
                    className={`max-w-[92%] rounded-lg px-4 py-3 text-sm leading-relaxed ${
                      isCustomer
                        ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{msg.body}</p>
                  </div>

                  {/* Automatic Product Cards Displayed in Chat */}
                  {!isCustomer && matchedProducts.length > 0 && (
                    <div className="mt-3 w-full space-y-2">
                      <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        Matching Products ({matchedProducts.length})
                      </p>
                      <div className={`grid grid-cols-1 ${matchedProducts.length > 1 ? 'sm:grid-cols-2' : ''} gap-3`}>
                        {matchedProducts.map((prod) => (
                          <ChatProductCard
                            key={prod.id}
                            product={prod}
                            onBuyNow={handleBuyNow}
                            refreshingId={refreshingProductId}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Similar In-Stock Alternatives if No Exact Match */}
                  {!isCustomer && alternativeProducts.length > 0 && (
                    <div className="mt-3 w-full space-y-2">
                      <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        Available Alternatives ({alternativeProducts.length})
                      </p>
                      <div className={`grid grid-cols-1 ${alternativeProducts.length > 1 ? 'sm:grid-cols-2' : ''} gap-3`}>
                        {alternativeProducts.map((prod) => (
                          <ChatProductCard
                            key={prod.id}
                            product={prod}
                            onBuyNow={handleBuyNow}
                            refreshingId={refreshingProductId}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="mt-1.5 flex items-center gap-2 text-xs text-slate-400 dark:text-slate-500">
                    <span className="font-mono tabular-nums">{formatTimestamp(msg.created_at)}</span>
                    {!isCustomer && meta?.voice_input && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300">
                          <Mic className="w-3 h-3" />
                          Voice Query
                        </span>
                      </>
                    )}
                    {!isCustomer && linkedTask && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 font-mono text-xs text-slate-600 dark:text-slate-300">
                          {linkedTask.verification_state === 'VERIFIED' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          ) : linkedTask.status === 'AWAITING_APPROVAL' ? (
                            <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                          ) : null}
                          {linkedTask.status}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedTaskId(expandedTaskId === linkedTask.id ? null : linkedTask.id)
                          }
                          className="underline underline-offset-2 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                        >
                          {expandedTaskId === linkedTask.id ? 'Hide trace' : 'Inspect trace'}
                        </button>
                      </>
                    )}
                  </div>

                  {/* Expandable Agent Execution Timeline */}
                  {!isCustomer && linkedTask && expandedTaskId === linkedTask.id && (
                    <div className="mt-2 w-full rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3 text-xs space-y-2">
                      <div className="flex items-center justify-between font-mono text-slate-600 dark:text-slate-300">
                        <span>Task {linkedTask.id}</span>
                        <span>Verification: {linkedTask.verification_state}</span>
                      </div>
                      <div className="divide-y divide-slate-200 dark:divide-slate-800">
                        {(JSON.parse(linkedTask.execution_plan_json || '[]') as ExecutionStep[]).map((step) => (
                          <div key={step.stepNumber} className="py-1.5">
                            <div className="flex items-center justify-between font-medium text-slate-800 dark:text-slate-200">
                              <span>
                                {step.stepNumber}. {step.agent}
                              </span>
                              <span className="font-mono text-slate-500">{step.toolName}</span>
                            </div>
                            {step.resultSummary && (
                              <p className="text-slate-500 dark:text-slate-400 mt-0.5 break-all">
                                {step.resultSummary}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {sending && (
              <div className="text-xs text-slate-500 dark:text-slate-400 py-2 flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Manager Agent & Product Agent are querying live inventory and verifying...</span>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          {/* Listening Indicator & Recognized Speech Preview */}
          {(isListening || speechPreview) && (
            <div className="mx-4 mb-2 px-3 py-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-900 dark:text-slate-100 inline-flex items-center gap-1.5">
                  <Volume2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  {isListening ? 'Listening... Speak naturally' : 'Recognized speech preview'}
                </span>
                {isListening && (
                  <button
                    type="button"
                    onClick={stopVoiceListening}
                    className="text-red-600 dark:text-red-400 font-medium hover:underline"
                  >
                    Stop listening
                  </button>
                )}
              </div>
              {speechPreview && (
                <p className="text-slate-700 dark:text-slate-300 italic">“{speechPreview}”</p>
              )}
            </div>
          )}

          {(error || voiceError) && (
            <div
              role="alert"
              className="mx-4 mb-2 p-2.5 rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{voiceError || error}</span>
            </div>
          )}

          {/* Voice Microphone + Text Input Fallback */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSendMessage();
            }}
            className="p-4 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2"
          >
            <button
              type="button"
              onClick={isListening ? stopVoiceListening : startVoiceListening}
              disabled={sending}
              aria-label={isListening ? 'Stop voice listening' : 'Start voice shopping'}
              title={
                speechSupported
                  ? isListening
                    ? 'Stop listening'
                    : 'Speak a shopping or support request'
                  : 'Browser speech recognition unavailable — type below'
              }
              className={`p-2.5 rounded-md border transition-colors shrink-0 ${
                isListening
                  ? 'border-red-500 bg-red-50 dark:bg-red-950/60 text-red-600 dark:text-red-400'
                  : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              } disabled:opacity-40`}
            >
              {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>

            <input
              type="text"
              value={inputMessage}
              onChange={(e) => setInputMessage(e.target.value)}
              placeholder={isListening ? 'Listening for voice command...' : 'Speak or type: "Show me black shirts"...'}
              disabled={sending}
              className="flex-1 px-3.5 py-2.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-slate-100"
            />

            <button
              type="submit"
              disabled={sending || !inputMessage.trim()}
              aria-label="Send message"
              className="px-4 py-2.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors disabled:opacity-40 inline-flex items-center gap-1.5 text-sm font-medium shrink-0"
            >
              <Send className="w-4 h-4" />
              <span>Send</span>
            </button>
          </form>
        </aside>
      </div>

      {/* BUY NOW -> Size & Quantity -> Cart Summary -> Verified Checkout Confirmation Modal */}
      {checkoutOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Purchase Checkout"
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {checkoutStep === 'configure'
                    ? 'Select Size & Quantity'
                    : checkoutStep === 'summary'
                    ? 'Order Summary & Confirmation'
                    : 'Verified Order Confirmation'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Live inventory check · {activeCustomer?.name ?? 'Customer'}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close checkout"
                onClick={() => setCheckoutOpen(false)}
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-5 max-h-[75vh] overflow-y-auto">
              {checkoutError && (
                <div
                  role="alert"
                  className="p-3 rounded-md border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{checkoutError}</span>
                </div>
              )}

              {checkoutStep === 'configure' && activeBuyProduct && (
                <div className="space-y-4">
                  <div className="flex gap-4 items-start">
                    <div className="w-28 shrink-0 rounded-md overflow-hidden border border-slate-200 dark:border-slate-800">
                      <ProductImage src={activeBuyProduct.image_url} alt={activeBuyProduct.name} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {activeBuyProduct.name}
                      </h4>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {activeBuyProduct.category} · {activeBuyProduct.color}
                      </p>
                      <p className="text-sm font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 mt-1.5">
                        {formatMoney(activeBuyProduct.price_cents)}
                      </p>
                      <p className={`text-xs font-medium mt-1 ${stockStatusColorClass(resolveStockStatus(activeBuyProduct))}`}>
                        {resolveStockStatus(activeBuyProduct)} · {activeBuyProduct.available_stock} units available
                      </p>
                    </div>
                  </div>

                  <div>
                    <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                      1. Select Size
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {activeBuyProduct.sizes.map((size) => (
                        <button
                          key={size}
                          type="button"
                          onClick={() => setSelectedSize(size)}
                          className={`px-3.5 py-2 text-xs font-mono font-medium rounded-md border transition-colors ${
                            selectedSize === size
                              ? 'border-slate-900 dark:border-slate-100 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                              : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-slate-500'
                          }`}
                        >
                          {size}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                      2. Select Quantity
                    </p>
                    <div className="inline-flex items-center border border-slate-300 dark:border-slate-700 rounded-md">
                      <button
                        type="button"
                        aria-label="Decrease quantity"
                        disabled={selectedQty <= 1}
                        onClick={() => setSelectedQty((q) => Math.max(1, q - 1))}
                        className="p-2 text-slate-700 dark:text-slate-200 disabled:opacity-40"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="px-4 text-sm font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                        {selectedQty}
                      </span>
                      <button
                        type="button"
                        aria-label="Increase quantity"
                        disabled={selectedQty >= activeBuyProduct.available_stock}
                        onClick={() => setSelectedQty((q) => Math.min(activeBuyProduct.available_stock, q + 1))}
                        className="p-2 text-slate-700 dark:text-slate-200 disabled:opacity-40"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <div>
                      <span className="text-xs text-slate-500 dark:text-slate-400">Line Subtotal</span>
                      <p className="text-base font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {formatMoney(activeBuyProduct.price_cents * selectedQty)}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={checkoutBusy || !selectedSize}
                      onClick={handleAddToCartAndReview}
                      className="px-4 py-2.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 text-xs font-semibold disabled:opacity-40 inline-flex items-center gap-2"
                    >
                      {checkoutBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShoppingCart className="w-3.5 h-3.5" />}
                      <span>Add to Cart & Review Order</span>
                    </button>
                  </div>
                </div>
              )}

              {checkoutStep === 'summary' && (
                <div className="space-y-4">
                  {cartItems.length === 0 ? (
                    <p className="text-sm text-slate-500 dark:text-slate-400">Your cart is empty.</p>
                  ) : (
                    <>
                      <div className="border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800">
                        {cartItems.map((item) => (
                          <div key={`${item.product.id}-${item.selected_size}`} className="p-3 flex items-center justify-between gap-3">
                            <div>
                              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                                {item.product.name}
                              </p>
                              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                                Size {item.selected_size} · Qty {item.quantity} × {formatMoney(item.unit_price_cents)}
                              </p>
                            </div>
                            <div className="flex items-center gap-3">
                              <span className="text-sm font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                                {formatMoney(item.line_total_cents)}
                              </span>
                              <button
                                type="button"
                                aria-label={`Remove ${item.product.name}`}
                                onClick={() => handleRemoveCartItem(item.product.id, item.selected_size)}
                                className="text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="space-y-3">
                        <div>
                          <label htmlFor="shipping-address" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                            Shipping Address
                          </label>
                          <input
                            id="shipping-address"
                            type="text"
                            value={shippingAddress}
                            onChange={(e) => setShippingAddress(e.target.value)}
                            className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                          />
                        </div>

                        <div>
                          <label htmlFor="payment-method" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                            Payment Method
                          </label>
                          <select
                            id="payment-method"
                            value={paymentMethod}
                            onChange={(e) => setPaymentMethod(e.target.value)}
                            className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                          >
                            <option value="Card (Visa •••• 4242)">Card (Visa •••• 4242)</option>
                            <option value="UPI Instant Pay">UPI Instant Pay</option>
                            <option value="Cash on Delivery">Cash on Delivery</option>
                          </select>
                        </div>
                      </div>

                      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                        <div className="flex items-center justify-between text-sm font-semibold text-slate-900 dark:text-slate-100">
                          <span>Verified Order Total</span>
                          <span className="font-mono tabular-nums">{formatMoney(cartSubtotalCents)}</span>
                        </div>

                        <div className="flex items-center justify-between gap-3">
                          <button
                            type="button"
                            onClick={() => setCheckoutOpen(false)}
                            className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                          >
                            Continue Shopping
                          </button>

                          <button
                            type="button"
                            disabled={checkoutBusy}
                            onClick={handleConfirmPurchase}
                            className="px-4 py-2.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold disabled:opacity-40 inline-flex items-center gap-2"
                          >
                            {checkoutBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CreditCard className="w-3.5 h-3.5" />}
                            <span>Confirm & Place Order</span>
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              {checkoutStep === 'verified' && verifiedReceipt && (
                <div className="space-y-4">
                  <div className="p-4 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 space-y-1.5">
                    <div className="flex items-center gap-2 text-sm font-semibold text-emerald-800 dark:text-emerald-300">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Order {verifiedReceipt.order.order_number} Verified</span>
                    </div>
                    <p className="text-xs text-emerald-700 dark:text-emerald-400">
                      {verifiedReceipt.verification.message}
                    </p>
                  </div>

                  <div className="border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                    {verifiedReceipt.order.items.map((item) => (
                      <div key={`${item.product_id}-${item.selected_size}`} className="p-3 flex items-center justify-between">
                        <div>
                          <p className="font-medium text-slate-900 dark:text-slate-100">{item.name}</p>
                          <p className="text-slate-500 dark:text-slate-400 font-mono">
                            Size {item.selected_size} · Qty {item.quantity}
                          </p>
                        </div>
                        <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                          {formatMoney(item.unit_price_cents * item.quantity)}
                        </span>
                      </div>
                    ))}
                    <div className="p-3 flex items-center justify-between font-semibold text-slate-900 dark:text-slate-100">
                      <span>Total Paid</span>
                      <span className="font-mono tabular-nums">{verifiedReceipt.order.total_formatted}</span>
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => setCheckoutOpen(false)}
                      className="px-4 py-2 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
