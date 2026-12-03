"use client";

import {
  loadStripe,
  type StripeExpressCheckoutElement,
  type StripeExpressCheckoutElementConfirmEvent,
} from "@stripe/stripe-js";
import { useEffect, useRef, useState } from "react";

import { QUERY_PARAMS as PAYMENT_QUERY_PARAMS } from "@nimara/infrastructure/payment/consts";

const stripePromise = loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLIC_KEY!);

type ExpressCheckoutProps = {
  amount: number;
  checkoutId: string;
  currency: string;
  isDark?: boolean;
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

export function ExpressCheckout({
  checkoutId,
  amount,
  currency,
  isDark = false,
}: ExpressCheckoutProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  const [isReady, setIsReady] = useState(false);
  const [isAvailable, setIsAvailable] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let processing = false;

    let expressCheckout: StripeExpressCheckoutElement | undefined;

    let quotationId: string | null = null;

    let shippingRates: Array<{
      amount: number;
      displayName: string;
      id: string;
    }> = [];

    let shippingRequest: AbortController | undefined;

    // Stripe utiliza centavos para MXN.
    const stripeAmount = Math.round(amount * 100);

    const stripeCurrency = currency.toLowerCase();

    let currentAmount = stripeAmount;

    setIsReady(false);
    setIsAvailable(false);
    setIsProcessing(false);
    setError(null);

    async function initialize() {
      try {
        const stripe = await stripePromise;

        if (cancelled) {
          return;
        }

        if (!stripe || !containerRef.current) {
          throw new Error("No fue posible inicializar Stripe.");
        }

        // Inicialización diferida, sin PaymentIntent.
        const elements = stripe.elements({
          mode: "payment",
          amount: stripeAmount,
          currency: stripeCurrency,
          locale: "es-419",

          appearance: {
            theme: isDark ? "night" : "stripe",
            variables: {
              borderRadius: "5px",
            },
          },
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

          buttonHeight: 44,

          layout: {
            maxColumns: 1,
            maxRows: 3,
            overflow: "auto",
          },
        });

        function updateAmount(shippingAmount: number) {
          currentAmount = stripeAmount + shippingAmount;

          elements.update({
            amount: currentAmount,
          });
        }

        function getLineItems(shippingAmount: number) {
          return [
            {
              name: "Productos",
              amount: stripeAmount,
            },
            {
              name: "Envío",
              amount: shippingAmount,
            },
          ];
        }

        // ---------------------------------------------
        // READY
        // ---------------------------------------------

        expressCheckout.on("ready", (event) => {
          if (cancelled) {
            return;
          }

          setIsAvailable(
            Boolean(
              Object.values(event.availablePaymentMethods ?? {}).some(Boolean),
            ),
          );

          setIsReady(true);
        });

        // ---------------------------------------------
        // LOAD ERROR
        // ---------------------------------------------

        expressCheckout.on("loaderror", (event) => {
          if (cancelled) {
            return;
          }

          console.error("Stripe load error:", event);

          setIsReady(true);
          setIsAvailable(false);
        });

        // ---------------------------------------------
        // CLICK
        // ---------------------------------------------

        expressCheckout.on("click", (event) => {
          setError(null);

          quotationId = null;
          shippingRates = [];

          updateAmount(0);

          event.resolve({
            lineItems: [
              {
                name: "Productos",
                amount: stripeAmount,
              },
            ],
          });
        });

        // ---------------------------------------------
        // SHIPPING ADDRESS CHANGE
        // ---------------------------------------------

        expressCheckout.on("shippingaddresschange", async (event) => {
          shippingRequest?.abort();

          const controller = new AbortController();

          shippingRequest = controller;

          quotationId = null;
          shippingRates = [];

          try {
            const data = await postJson<ShippingMethodsResponse>(
              "/api/checkout/shipping-methods",
              {
                amount: amount,
                checkoutId,
                address: {
                  country_code: event.address.country?.toLowerCase(),

                  postal_code: event.address.postal_code,

                  area_level1: event.address.state,

                  area_level2: event.address.city,
                },
              },
              controller.signal,
            );

            if (cancelled || controller.signal.aborted) {
              event.reject();
              
return;
            }

            if (!data.shipping_methods?.length) {
              event.reject();
              
return;
            }

            quotationId = data.quotation_id;

            shippingRates = data.shipping_methods.map((method) => ({
              id: method.id,
              displayName: method.provider_name,
              amount: Math.round(method.total * 100),
              deliveryEstimate: {
                minimum: {
                  unit: "business_day" as const,
                  value: 1,
                },
                maximum: {
                  unit: "business_day" as const,
                  value: Math.max(1, method.days),
                },
              },
            }));

            const defaultShippingRate = shippingRates[0];

            updateAmount(defaultShippingRate.amount);

            event.resolve({
              shippingRates,

              lineItems: getLineItems(defaultShippingRate.amount),
            });
          } catch (err) {
            if (!controller.signal.aborted) {
              console.error("Shipping error:", err);
            }

            event.reject();
          }
        });

        // ---------------------------------------------
        // SHIPPING RATE CHANGE
        // ---------------------------------------------

        expressCheckout.on("shippingratechange", (event) => {
          const rate = shippingRates.find(
            (item) => item.id === event.shippingRate.id,
          );

          if (!rate) {
            event.reject();
            
return;
          }

          updateAmount(rate.amount);

          event.resolve({
            lineItems: getLineItems(rate.amount),
          });
        });

        // ---------------------------------------------
        // CANCEL
        // ---------------------------------------------

        expressCheckout.on("cancel", () => {
          shippingRequest?.abort();

          quotationId = null;
          shippingRates = [];

          updateAmount(0);
        });

        // ---------------------------------------------
        // CONFIRM PAYMENT
        // ---------------------------------------------

        expressCheckout.on("confirm", async (event) => {
          if (processing) {
            event.paymentFailed({
              reason: "fail",
            });

            return;
          }

          processing = true;

          setIsProcessing(true);
          setError(null);

          try {
            const shippingRate = shippingRates.find(
              (rate) => rate.id === event.shippingRate?.id,
            );

            if (!event.shippingAddress || !shippingRate || !quotationId) {
              throw new Error("La información de envío está incompleta.");
            }

            // Verificar los datos de Stripe Elements.
            const { error: submitError } = await elements.submit();

            if (submitError) {
              throw new Error(submitError.message);
            }

            // Guardar dirección y envío en el backend,
            // y crear el PaymentIntent definitivo.
            const shippingAddressInput =
              stripeExpressCheckoutToShippingAddressInput(event);
            const payment = await postJson<InitializePaymentResponse>(
              "/api/checkout/confirm-checkout-express",
              {
                checkoutId,
                quotationId,
                shippingRateId: shippingRate.id,
                shippingAddressInput: shippingAddressInput,
                billingDetails: event.billingDetails?.address,
                expectedAmount: currentAmount,
                currency: stripeCurrency,
                shippingMethodName: shippingRate.displayName,
                shippingMethodPrice: shippingRate.amount / 100,
                email: event.billingDetails?.email,
              },
            );

            if (
              payment.amount !== currentAmount ||
              payment.currency.toLowerCase() !== stripeCurrency
            ) {
              throw new Error(
                "El total de la compra ha cambiado. " +
                  "Actualiza tu carrito e intenta nuevamente.",
              );
            }

            if (!payment.clientSecret) {
              throw new Error("No se pudo inicializar el pago.");
            }

            if (cancelled) {
              throw new Error("El checkout fue cerrado.");
            }

            // Confirmar usando la misma instancia
            // de Elements que creó Express Checkout.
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

              confirmParams: {
                return_url: confirmationUrl.toString(),
              },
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

            event.paymentFailed({
              reason: "fail",
            });
          } finally {
            processing = false;

            if (!cancelled) {
              setIsProcessing(false);
            }
          }
        });

        expressCheckout.mount(containerRef.current);
      } catch (err) {
        console.error("Stripe initialization error:", err);

        if (!cancelled) {
          setIsReady(true);
          setIsAvailable(false);
        }
      }
    }

    void initialize();

    return () => {
      cancelled = true;

      shippingRequest?.abort();

      expressCheckout?.destroy();
    };
  }, [checkoutId, amount, currency, isDark]);

  return (
    <div className="space-y-3" hidden={isReady && !isAvailable}>
      {!isReady && (
        <div className="space-y-2">
          <div className="h-11 w-full animate-pulse rounded-md bg-muted" />

          <div className="h-11 w-full animate-pulse rounded-md bg-muted" />
        </div>
      )}

      <div ref={containerRef} />

      {isProcessing && (
        <p className="text-center text-sm text-muted-foreground">
          Procesando tu pago...
        </p>
      )}

      {error && (
        <p role="alert" className="text-sm font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
