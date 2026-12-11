"use client";

import {
  type StripeElementsUpdateOptions,
  type StripeExpressCheckoutElement,
  type StripeExpressCheckoutElementConfirmEvent,
} from "@stripe/stripe-js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { QUERY_PARAMS as PAYMENT_QUERY_PARAMS } from "@nimara/infrastructure/payment/consts";

import { getStripe } from "@/stripe/stripePreload";

type ExpressCheckoutProps = {
  amount: number;
  cartVersion?: string | number;
  checkoutId: string | null;
  currency: string;
  debug?: boolean;
  disabled?: boolean;
  isDark?: boolean;
  visible?: boolean;
};

type ShippingMethod = {
  days: number;
  id: string;
  provider_name: string;
  total: number;
};

type ShippingMethodsResponse = {
  quotation_id: string;
  shipping_methods: ShippingMethod[];
};

type InitializePaymentResponse = {
  amount: number;
  clientSecret: string;
  currency: string;
  transactionId: string;
};

async function postJson<T>(
  url: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
  });

  const data: unknown = await response.json();

  if (!response.ok) {
    const errorMessage =
      typeof data === "object" &&
      data !== null &&
      "error" in data &&
      typeof data.error === "string"
        ? data.error
        : "Error procesando la solicitud.";

    throw new Error(errorMessage);
  }

  return data as T;
}

function stripeExpressCheckoutToShippingAddressInput(
  event: StripeExpressCheckoutElementConfirmEvent,
) {
  const shippingAddress = event.shippingAddress;
  const address = shippingAddress?.address;

  const fullName = shippingAddress?.name ?? "";

  const [firstName = "", ...lastNameParts] = fullName.trim().split(/\s+/);

  return {
    firstName,
    lastName: lastNameParts.join(" "),
    companyName: "",
    streetAddress1: address?.line1 ?? "",
    streetAddress2: address?.line2 ?? "",
    city: address?.city ?? "",
    cityArea: "",
    countryArea: address?.state ?? "",
    postalCode: address?.postal_code ?? "",
    country: address?.country ?? "",
    phone: event.billingDetails?.phone ?? "",
    saveForFutureUse: false,
  };
}

const INITIAL_AMOUNT = 10000; // $100 MXN, nunca se cobra.
const UPDATE_TIMEOUT = 10000;

type CartSnapshot = {
  amount: number;
  cartVersion?: string | number;
  checkoutId: string | null;
  currency: string;
  disabled: boolean;
  isDark: boolean;
  visible: boolean;
};

function sameCart(a: CartSnapshot, b: CartSnapshot) {
  return (
    a.checkoutId === b.checkoutId &&
    a.amount === b.amount &&
    a.currency === b.currency &&
    a.cartVersion === b.cartVersion
  );
}

function validCart(cart: CartSnapshot) {
  return (
    Boolean(cart.checkoutId) &&
    Number.isSafeInteger(cart.amount) &&
    cart.amount > 0 &&
    cart.currency === "mxn" &&
    !cart.disabled
  );
}

function appearance(isDark: boolean) {
  return {
    theme: isDark ? ("night" as const) : ("stripe" as const),
    variables: { borderRadius: "5px" },
  };
}

export function ExpressCheckout({
  checkoutId,
  amount,
  currency,
  isDark = false,
  visible = true,
  disabled = false,
  cartVersion,
}: ExpressCheckoutProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const cart: CartSnapshot = {
    checkoutId,
    amount: Math.round(amount * 100),
    currency: currency.toLowerCase(),
    isDark,
    visible,
    disabled,
    cartVersion,
  };
  const latest = useRef(cart);
  const syncRef = useRef<(() => void) | null>(null);
  const [started, setStarted] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [isAvailable, setIsAvailable] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isWalletOpen, setIsWalletOpen] = useState(false);
  const [synced, setSynced] = useState<CartSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Actualiza los datos comprometidos por React antes de pintar los botones.
  useLayoutEffect(() => {
    latest.current = {
      checkoutId,
      amount: Math.round(amount * 100),
      currency: currency.toLowerCase(),
      isDark,
      visible,
      disabled,
      cartVersion,
    };
    syncRef.current?.();
  }, [checkoutId, amount, currency, isDark, visible, disabled, cartVersion]);

  // Precarga después de window.load. Si el carrito abre antes, inicia enseguida.
  useEffect(() => {
    if (started) {
      return;
    }
    if (visible && validCart(latest.current)) {
      setStarted(true);

      return;
    }
    let cleanup: (() => void) | undefined;
    const schedule = () => {
      if ("requestIdleCallback" in window) {
        const id = window.requestIdleCallback(() => setStarted(true), {
          timeout: 2000,
        });

        cleanup = () => window.cancelIdleCallback(id);
      } else {
        const id = setTimeout(() => setStarted(true), 1000);

        cleanup = () => clearTimeout(id);
      }
    };

    if (document.readyState === "complete") {
      schedule();
    } else {
      window.addEventListener("load", schedule, { once: true });
    }

    return () => {
      window.removeEventListener("load", schedule);
      cleanup?.();
    };
  }, [started, visible, checkoutId, amount, disabled]);

  const stripeCurrency = currency.toLowerCase();

  useEffect(() => {
    if (!started) {
      return;
    }
    let cancelled = false;
    let processing = false;
    let expressCheckout: StripeExpressCheckoutElement | undefined;
    let shippingRequest: AbortController | undefined;
    let rejectUpdate: (() => void) | undefined;
    let activeCart: CartSnapshot | null = null;
    let quotationId: string | null = null;
    let shippingRates: Array<{
      amount: number;
      displayName: string;
      id: string;
    }> = [];
    let currentAmount = INITIAL_AMOUNT;
    let appliedTheme = false;
    let ready = false;
    let updating = false;
    let failed = false;
    let synchronized: CartSnapshot | null = null;

    setIsReady(false);
    setIsAvailable(false);
    setIsProcessing(false);
    setIsWalletOpen(false);
    setSynced(null);
    setError(null);

    function resetShipping() {
      shippingRequest?.abort();
      shippingRequest = undefined;
      quotationId = null;
      shippingRates = [];
    }

    function walletCartIsCurrent(snapshot: CartSnapshot) {
      return (
        !cancelled &&
        activeCart === snapshot &&
        validCart(latest.current) &&
        sameCart(snapshot, latest.current)
      );
    }

    async function initialize() {
      try {
        const stripe = await getStripe();

        if (cancelled) {
          return;
        }
        if (!stripe || !containerRef.current) {
          throw new Error("No fue posible inicializar Stripe.");
        }
        const initial = latest.current;

        currentAmount = validCart(initial) ? initial.amount : INITIAL_AMOUNT;
        appliedTheme = initial.isDark;
        const elements = stripe.elements({
          mode: "payment",
          amount: currentAmount,
          currency: stripeCurrency,
          locale: "es-419",
          appearance: appearance(appliedTheme),
        });

        expressCheckout = elements.create("expressCheckout", {
          emailRequired: true,
          phoneNumberRequired: true,
          billingAddressRequired: true,
          shippingAddressRequired: true,
          allowedShippingCountries: ["MX"],
          paymentMethods: {
            applePay: "always",
            googlePay: "always",
            link: "auto",
          },
          buttonHeight: 48,
          layout: {
            maxColumns: 1,
            maxRows: 0,
            overflow: "never",
          },
        });

        // En Stripe.js 8.9.0 update() retorna void; update-end confirma el cambio.
        let finishUpdate: (() => void) | undefined;

        elements.on("update-end", () => finishUpdate?.());

        function updateElements(
          options: StripeElementsUpdateOptions,
        ): Promise<void> {
          if (cancelled || failed || updating) {
            return Promise.reject(
              new Error(
                "Stripe no está disponible para actualizar el importe.",
              ),
            );
          }
          updating = true;

          return new Promise<void>((resolve, reject) => {
            const clear = () => {
              clearTimeout(timer);
              finishUpdate = undefined;
              rejectUpdate = undefined;
              updating = false;
            };
            const fail = (err: Error) => {
              failed = true;
              clear();
              if (!cancelled) {
                synchronized = null;
                setSynced(null);
                setError(err.message);
              }
              reject(err);
            };
            const timer = setTimeout(
              () =>
                fail(
                  new Error(
                    "No fue posible sincronizar el pago express. Utiliza el checkout tradicional.",
                  ),
                ),
              UPDATE_TIMEOUT,
            );

            finishUpdate = () => {
              clear();
              resolve();
            };
            rejectUpdate = () => fail(new Error("Stripe fue desmontado."));
            try {
              elements.update(options);
            } catch (err) {
              fail(
                err instanceof Error
                  ? err
                  : new Error("Error actualizando Stripe."),
              );
            }
          });
        }

        async function syncCart() {
          if (
            cancelled ||
            failed ||
            !ready ||
            activeCart ||
            processing ||
            updating
          ) {
            return;
          }
          const target = latest.current;
          const targetAmount = validCart(target)
            ? target.amount
            : INITIAL_AMOUNT;

          if (
            currentAmount === targetAmount &&
            appliedTheme === target.isDark
          ) {
            synchronized = target;
            setSynced(target);

            return;
          }
          synchronized = null;
          setSynced(null);
          try {
            await updateElements({
              ...(currentAmount !== targetAmount
                ? { amount: targetAmount }
                : {}),
              ...(appliedTheme !== target.isDark
                ? { appearance: appearance(target.isDark) }
                : {}),
            });
            if (cancelled) {
              return;
            }
            currentAmount = targetAmount;
            appliedTheme = target.isDark;
            // Si el carrito cambió mientras Stripe actualizaba, sincroniza el más reciente.
            void syncCart();
          } catch (err) {
            if (!cancelled) {
              console.error("Stripe update error:", err);
            }
          }
        }
        syncRef.current = () => {
          if (activeCart && !walletCartIsCurrent(activeCart)) {
            resetShipping();
            // No cambiar el importe dentro de una wallet que ya fue abierta.
            // La confirmación se rechazará si el carrito cambió.
          }
          void syncCart();
        };

        async function updateShippingAmount(
          snapshot: CartSnapshot,
          shippingAmount: number,
        ) {
          const nextAmount = snapshot.amount + shippingAmount;

          if (!Number.isSafeInteger(nextAmount) || nextAmount <= 0) {
            throw new Error("Importe inválido.");
          }
          if (nextAmount !== currentAmount) {
            await updateElements({ amount: nextAmount });
            currentAmount = nextAmount;
          }
          if (!walletCartIsCurrent(snapshot)) {
            if (!activeCart) {
              void syncCart();
            }
            throw new Error("El carrito cambió durante el pago.");
          }
        }

        function getLineItems(snapshot: CartSnapshot, shippingAmount: number) {
          return [
            { name: "Productos", amount: snapshot.amount },
            { name: "Envío", amount: shippingAmount },
          ];
        }

        function closeWallet() {
          resetShipping();
          activeCart = null;
          synchronized = null;
          if (!cancelled) {
            setSynced(null);
            setIsWalletOpen(false);
            void syncCart();
          }
        }

        expressCheckout.on("ready", (event) => {
          if (cancelled) {
            return;
          }
          ready = true;
          setIsAvailable(
            Boolean(
              Object.values(event.availablePaymentMethods ?? {}).some(Boolean),
            ),
          );
          setIsReady(true);
          void syncCart();
        });

        expressCheckout.on("loaderror", (event) => {
          if (cancelled) {
            return;
          }
          failed = true;
          console.error("Stripe load error:", event);
          setIsReady(true);
          setIsAvailable(false);
        });

        expressCheckout.on("click", (event) => {
          const snapshot = latest.current;

          if (
            cancelled ||
            failed ||
            updating ||
            processing ||
            activeCart ||
            !snapshot.visible ||
            !validCart(snapshot) ||
            !synchronized ||
            !sameCart(synchronized, snapshot) ||
            currentAmount !== snapshot.amount
          ) {
            event.reject();

            return;
          }
          setError(null);
          resetShipping();
          activeCart = snapshot;
          setIsWalletOpen(true);
          event.resolve({
            lineItems: [{ name: "Productos", amount: snapshot.amount }],
          });
        });

        expressCheckout.on("shippingaddresschange", async (event) => {
          const snapshot = activeCart;

          if (!snapshot || !walletCartIsCurrent(snapshot) || processing) {
            event.reject();

            return;
          }
          resetShipping();
          const controller = new AbortController();

          shippingRequest = controller;
          try {
            const data = await postJson<ShippingMethodsResponse>(
              "/api/checkout/shipping-methods",
              {
                amount: snapshot.amount / 100,
                checkoutId: snapshot.checkoutId,
                address: {
                  country_code: event.address.country?.toLowerCase(),
                  postal_code: event.address.postal_code,
                  area_level1: event.address.state,
                  area_level2: event.address.city,
                },
              },
              controller.signal,
            );

            if (
              !walletCartIsCurrent(snapshot) ||
              controller.signal.aborted ||
              !data.quotation_id ||
              !data.shipping_methods?.length
            ) {
              event.reject();

              return;
            }
            const rates = data.shipping_methods.map((method) => ({
              id: method.id,
              displayName: method.provider_name,
              amount: Math.round(method.total * 100),
              deliveryEstimate: {
                minimum: { unit: "business_day" as const, value: 1 },
                maximum: {
                  unit: "business_day" as const,
                  value: Math.max(1, method.days),
                },
              },
            }));

            if (
              rates.some(
                (rate) => !Number.isSafeInteger(rate.amount) || rate.amount < 0,
              )
            ) {
              throw new Error("Cotización inválida.");
            }
            const defaultRate = rates[0];

            await updateShippingAmount(snapshot, defaultRate.amount);
            if (controller.signal.aborted || !walletCartIsCurrent(snapshot)) {
              event.reject();

              return;
            }
            quotationId = data.quotation_id;
            shippingRates = rates;
            event.resolve({
              shippingRates: rates,
              lineItems: getLineItems(snapshot, defaultRate.amount),
            });
          } catch (err) {
            if (!controller.signal.aborted) {
              console.error("Shipping error:", err);
            }
            event.reject();
          }
        });

        expressCheckout.on("shippingratechange", async (event) => {
          const snapshot = activeCart;
          const rate = shippingRates.find(
            (item) => item.id === event.shippingRate.id,
          );

          if (
            !snapshot ||
            !walletCartIsCurrent(snapshot) ||
            !rate ||
            !quotationId ||
            processing
          ) {
            event.reject();

            return;
          }
          try {
            await updateShippingAmount(snapshot, rate.amount);
            event.resolve({ lineItems: getLineItems(snapshot, rate.amount) });
          } catch {
            event.reject();
          }
        });

        expressCheckout.on("cancel", () => {
          if (!processing) {
            closeWallet();
          }
        });

        expressCheckout.on("confirm", async (event) => {
          const snapshot = activeCart;

          if (
            processing ||
            failed ||
            updating ||
            !snapshot ||
            !walletCartIsCurrent(snapshot)
          ) {
            event.paymentFailed({ reason: "fail" });
            if (!processing) {
              closeWallet();
            }

            return;
          }
          processing = true;
          setIsProcessing(true);
          setError(null);
          try {
            const shippingRate = shippingRates.find(
              (rate) => rate.id === event.shippingRate?.id,
            );
            const quote = quotationId;

            if (!event.shippingAddress || !shippingRate || !quote) {
              throw new Error("La información de envío está incompleta.");
            }
            const expectedAmount = snapshot.amount + shippingRate.amount;

            if (currentAmount !== expectedAmount) {
              throw new Error("El total de la compra ha cambiado.");
            }
            const { error: submitError } = await elements.submit();

            if (submitError) {
              throw new Error(submitError.message);
            }
            if (!walletCartIsCurrent(snapshot) || quotationId !== quote) {
              throw new Error("El carrito ha cambiado. Intenta nuevamente.");
            }
            const payment = await postJson<InitializePaymentResponse>(
              "/api/checkout/confirm-checkout-express",
              {
                checkoutId: snapshot.checkoutId,
                quotationId: quote,
                shippingRateId: shippingRate.id,
                shippingAddressInput:
                  stripeExpressCheckoutToShippingAddressInput(event),
                billingDetails: event.billingDetails?.address,
                expectedAmount,
                currency: stripeCurrency,
                shippingMethodName: shippingRate.displayName,
                shippingMethodPrice: shippingRate.amount / 100,
                email: event.billingDetails?.email,
              },
            );

            if (
              payment.amount !== expectedAmount ||
              payment.currency.toLowerCase() !== stripeCurrency
            ) {
              throw new Error(
                "El total de la compra ha cambiado. Actualiza tu carrito e intenta nuevamente.",
              );
            }
            if (!payment.clientSecret || !payment.transactionId) {
              throw new Error("No se pudo inicializar el pago.");
            }
            if (!walletCartIsCurrent(snapshot) || quotationId !== quote) {
              throw new Error("El carrito ha cambiado. Intenta nuevamente.");
            }
            const confirmationUrl = new URL(
              "/payment/confirmation",
              window.location.origin,
            );

            confirmationUrl.searchParams.set(
              PAYMENT_QUERY_PARAMS.TRANSACTION_ID,
              payment.transactionId,
            );
            const { error: paymentError } = await stripe.confirmPayment({
              elements,
              clientSecret: payment.clientSecret,
              confirmParams: { return_url: confirmationUrl.toString() },
            });

            if (paymentError) {
              throw new Error(paymentError.message);
            }
          } catch (err) {
            console.error("Express Checkout error:", err);
            if (!cancelled) {
              setError(
                err instanceof Error
                  ? err.message
                  : "No fue posible procesar el pago.",
              );
            }
            event.paymentFailed({ reason: "fail" });
          } finally {
            processing = false;
            if (!cancelled) {
              setIsProcessing(false);
              closeWallet();
            }
          }
        });

        expressCheckout.mount(containerRef.current);
      } catch (err) {
        console.error("Stripe initialization error:", err);
        if (!cancelled) {
          failed = true;
          setIsReady(true);
          setIsAvailable(false);
        }
      }
    }
    void initialize();

    return () => {
      cancelled = true;
      syncRef.current = null;
      resetShipping();
      rejectUpdate?.();
      expressCheckout?.destroy();
    };
  }, [started, stripeCurrency]);

  const show =
    visible &&
    Boolean(checkoutId) &&
    cart.amount > 0 &&
    (!isReady || isAvailable);
  const canPay =
    show &&
    validCart(cart) &&
    isReady &&
    isAvailable &&
    !isProcessing &&
    !isWalletOpen &&
    synced !== null &&
    sameCart(synced, cart) &&
    synced.isDark === isDark;

  return (
    <div
      className={`space-y-3 ${show ? "relative" : "pointer-events-none invisible absolute w-full"}`}
      aria-hidden={!show}
    >
      {show && (
        <div className="space-y-2 pb-2 pt-6">
          <hr className="border-stone-200" />
          <div className="gap-4 text-center">
            <h2 className="text-base font-semibold text-foreground">
              Pago exprés
            </h2>
          </div>
          <p className="text-center text-sm text-muted-foreground">
            Finaliza tu compra en menos pasos con tus datos guardados.
          </p>
        </div>
      )}
      {show && !isReady && (
        <div className="space-y-2">
          <div className="h-11 w-full animate-pulse rounded-md bg-muted" />
          <div className="h-11 w-full animate-pulse rounded-md bg-muted" />
        </div>
      )}
      <div
        inert={!canPay && !(show && isWalletOpen)}
        className={
          canPay || (show && isWalletOpen)
            ? ""
            : "pointer-events-none invisible"
        }
      >
        <div ref={containerRef} />
      </div>
      {show && isReady && isAvailable && (
        <>
          <p className="text-center text-xs text-muted-foreground">
            Pago rápido y seguro
          </p>
          {/* Separador */}
          <div className="flex items-center gap-4">
            <hr className="flex-1 border-stone-200 dark:border-stone-700" />

            <div className="text-sm text-muted-foreground">o</div>

            <hr className="flex-1 border-stone-200 dark:border-stone-700" />
          </div>
        </>
      )}
      {show && isProcessing && (
        <p className="text-center text-sm text-muted-foreground">
          Procesando tu pago...
        </p>
      )}
      {show && error && (
        <p role="alert" className="text-sm font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
