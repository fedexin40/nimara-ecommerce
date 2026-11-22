"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { FormProvider } from "react-hook-form";

import {
  type AppErrorCode,
  type BaseError,
} from "@nimara/domain/objects/Error";
import { type PaymentMethod } from "@nimara/domain/objects/Payment";
import { useRouter } from "@nimara/i18n/routing";
import { RadioGroup, RadioGroupItem } from "@nimara/ui/components/radio-group";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@nimara/ui/components/tabs";
import { useToast } from "@nimara/ui/hooks";
import { cn } from "@nimara/ui/lib/utils";

import { PaymentMethods } from "@/features/checkout/payment-methods";
import { usePaymentData } from "@/features/payment/hooks/use-payment-data";
import { isGlobalError } from "@/foundation/errors/errors";

import { updateBillingAddress } from "./actions";
import { BillingAddressSection } from "./components/billing-address-section";
import { NewPaymentMethodSection } from "./components/new-payment-method-section";
import { PlaceOrderButton } from "./components/place-order-button";
import { usePaymentForm } from "./hooks/use-payment-form";
import { usePaymentSubmit } from "./hooks/use-payment-submit";
import { PayPalPayment } from "./paypal";
import { type BillingAddressPath, type PaymentSchema } from "./schema";
import { type TabName } from "./tabs/address-tab";
import { type CommonPaymentProps } from "./types";

type PaymentProvidersType = "stripe" | "paypal" | "mercadopago";

type CheckoutPaymentProps = CommonPaymentProps & {
  paymentGatewayMethods: PaymentMethod[];
};

type MercadoPagoCreateOrderResponse = {
  checkout_url?: string;
  error?: string;
  id?: string;
};

/**
 * The standard checkout payment: a Saleor transaction backs the payment,
 * with saved payment methods offered next to the new-method element.
 */
export const CheckoutPayment = ({
  addressFormRows,
  checkout,
  countries,
  countryCode,
  errorCode,
  formattedAddresses,
  paymentGatewayMethods,
  storeUrl,
  user,
}: CheckoutPaymentProps) => {
  const t = useTranslations();
  const router = useRouter();
  const { toast } = useToast();

  const [isProcessing, setIsProcessing] = useState(false);
  const [isMounted, setIsMounted] = useState(false);
  const [errors, setErrors] = useState<AppErrorCode[]>(
    errorCode ? [errorCode] : [],
  );
  const [PaymentProvider, setPaymentProvider] = useState<
    PaymentProvidersType | undefined
  >(undefined);
  const hasSavedPaymentMethods = paymentGatewayMethods.length > 0;
  const [paymentMethodTab, setPaymentMethodTab] = useState<TabName>(
    hasSavedPaymentMethods ? "saved" : "new",
  );
  const {
    initializeData,
    initializeGateway,
    initializeTransaction,
    setTransactionData,
    transactionData,
  } = usePaymentData({
    onErrors: setErrors,
  });
  const elementsRef = useRef<unknown>(null);
  const mercadoPagoInFlight = useRef(false);
  const mercadoPagoAttempt = useRef<{
    amount: number;
    checkoutId: string;
    currency: string;
    email: string | null;
    idempotencyKey: string;
  } | null>(null);

  const defaultPaymentMethod =
    paymentGatewayMethods.find(({ isDefault }) => isDefault)?.token ??
    paymentGatewayMethods[0]?.token;

  const {
    addressActiveTab,
    form,
    isCountryChanging,
    paymentMethod,
    sameAsShippingAddress,
    saveForFutureUse,
    setAddressActiveTab,
    setIsCountryChanging,
  } = usePaymentForm({
    addressFormRows,
    checkout,
    countries,
    countryCode,
    defaultPaymentMethod,
    errorCode,
    formattedAddresses,
    user,
  });

  const hasSelectedPaymentMethod = !!paymentMethod;
  const isAddingNewPaymentMethod = paymentMethodTab === "new";
  /**
   * The gateway SDK is booted from a session, so paying with a stored method —
   * which opens its session on submit — is ready before the SDK exists.
   */
  const isReady = isAddingNewPaymentMethod ? !!initializeData : true;
  const isLoading = !isReady || isProcessing;
  const canProceed =
    !isLoading &&
    (isAddingNewPaymentMethod ? isMounted : hasSelectedPaymentMethod);

  /**
   * Paying with a stored method asks the payment app for an intent bound to
   * that method, which the payment is then confirmed against. The intent is
   * confirmed directly, so the mounted payment element keeps its own.
   */
  const resolveTransactionData = async ({
    paymentMethod,
    saveForFutureUse,
  }: PaymentSchema) => {
    if (!isAddingNewPaymentMethod && paymentMethod) {
      const data = await initializeTransaction({
        id: checkout.id,
        amount: checkout.totalPrice.gross.amount,
        paymentMethodId: paymentMethod,
        saveForFutureUse,
      });

      if (!data) {
        router.refresh();

        return undefined;
      }

      return data;
    }

    return transactionData;
  };

  /**
   * A failed confirmation may leave the intent unusable, so remount the
   * payment element against a fresh one. Validation errors are exempt —
   * the shopper fixes the input in place and retries the same intent.
   */
  const handleExecuteFailure = async (
    executeErrors: BaseError[],
    { saveForFutureUse }: PaymentSchema,
  ) => {
    if (
      isAddingNewPaymentMethod &&
      !executeErrors.some(({ code }) => code === "PAYMENT_VALIDATION_ERROR")
    ) {
      setIsMounted(false);
      setTransactionData(undefined);

      const data = await initializeTransaction({
        id: checkout.id,
        amount: checkout.totalPrice.gross.amount,
        saveForFutureUse,
      });

      if (data) {
        setTransactionData(data);
      }

      return;
    }

    router.refresh();
  };

  const handleUpdateBillingAddress = async ({
    sameAsShippingAddress,
    saveAddressForFutureUse,
    billingAddress,
  }: PaymentSchema) => {
    delete billingAddress?.id;

    const result = await updateBillingAddress({
      checkout,
      input: {
        sameAsShippingAddress,
        saveAddressForFutureUse,
        billingAddress,
      },
      revalidateCheckout: false,
    });

    if (!result.ok) {
      const isMercadoPago =
        isAddingNewPaymentMethod && PaymentProvider === "mercadopago";
      let billingErrorMessage = isMercadoPago
        ? "Revisa los datos de facturación."
        : "Could not update billing address";

      result.errors.forEach(({ field, code }) => {
        if (isGlobalError(field)) {
          const message = t(`errors.${code}`);

          if (isMercadoPago) {
            billingErrorMessage = message;
          } else {
            toast({
              variant: "destructive",
              description: message,
            });
          }
        } else {
          form.setError(`billingAddress.${field}` as BillingAddressPath, {
            message: t(`errors.${code}`),
          });
        }
      });

      throw new Error(billingErrorMessage);
    }
  };

  const handleMercadoPagoPayment = async (values: PaymentSchema) => {
    if (mercadoPagoInFlight.current || isProcessing || isCountryChanging) {
      return;
    }

    mercadoPagoInFlight.current = true;
    form.clearErrors("root.mercadoPago");
    setIsProcessing(true);

    let isRedirecting = false;

    try {
      await handleUpdateBillingAddress(values);

      const { amount, currency } = checkout.totalPrice.gross;
      const email = checkout.email ?? null;
      let attempt = mercadoPagoAttempt.current;

      if (
        attempt?.checkoutId !== checkout.id ||
        attempt.email !== email ||
        attempt.amount !== amount ||
        attempt.currency !== currency
      ) {
        attempt = {
          checkoutId: checkout.id,
          email,
          amount,
          currency,
          idempotencyKey: crypto.randomUUID(),
        };
        mercadoPagoAttempt.current = attempt;
      }

      const response = await fetch("/api/mercadopago/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          checkoutId: checkout.id,
          email,
          amount,
          currency,
          idempotencyKey: attempt.idempotencyKey,
        }),
      });

      const result = (await response.json()) as MercadoPagoCreateOrderResponse;

      if (!response.ok || !result.checkout_url) {
        throw new Error(
          result.error ?? "No se pudo iniciar el pago con Mercado Pago.",
        );
      }

      const checkoutUrl = new URL(result.checkout_url);

      if (
        checkoutUrl.protocol !== "https:" ||
        checkoutUrl.hostname !== "www.mercadopago.com.mx"
      ) {
        throw new Error("Mercado Pago devolvió una URL de pago inválida.");
      }

      window.location.assign(checkoutUrl.href);
      isRedirecting = true;
    } catch (error) {
      form.setError("root.mercadoPago", {
        type: "server",
        message:
          error instanceof Error
            ? error.message
            : "No se pudo iniciar el pago con Mercado Pago.",
      });
    } finally {
      if (!isRedirecting) {
        mercadoPagoInFlight.current = false;
        setIsProcessing(false);
      }
    }
  };

  const handlePlaceOrder = usePaymentSubmit({
    checkout,
    elementsRef,
    form,
    initializeGateway,
    isAddingNewPaymentMethod,
    isProcessing,
    onExecuteFailure: handleExecuteFailure,
    resolveTransactionData,
    setErrors,
    setIsProcessing,
    storeUrl,
  });

  useEffect(() => {
    if (isAddingNewPaymentMethod) {
      form.setValue("paymentMethod", undefined);

      return;
    }

    /**
     * The payment element writes the picked method type into `paymentMethod`,
     * so restore the saved-method selection when switching back to the tab.
     */
    form.setValue("paymentMethod", defaultPaymentMethod);
    setIsMounted(false);
  }, [form, isAddingNewPaymentMethod, defaultPaymentMethod]);

  /**
   * Using a new payment method requires a new intent secret which the
   * payment element is then created against.
   */
  useEffect(() => {
    if (!isAddingNewPaymentMethod) {
      return;
    }

    let isCancelled = false;

    void (async () => {
      setIsMounted(false);
      setTransactionData(undefined);

      const data = await initializeTransaction({
        id: checkout.id,
        amount: checkout.totalPrice.gross.amount,
        saveForFutureUse,
      });

      if (isCancelled || !data) {
        return;
      }

      setTransactionData(data);
    })();

    return () => {
      isCancelled = true;
    };
  }, [
    checkout.id,
    checkout.totalPrice.gross.amount,
    isAddingNewPaymentMethod,
    saveForFutureUse,
  ]);

  return (
    <FormProvider {...form}>
      <form
        onSubmit={form.handleSubmit(
          isAddingNewPaymentMethod && PaymentProvider === "mercadopago"
            ? handleMercadoPagoPayment
            : handlePlaceOrder,
        )}
        noValidate
      >
        <div className="mb-8 space-y-6">
          <Tabs
            defaultValue={paymentMethodTab}
            onValueChange={(value) => setPaymentMethodTab(value as TabName)}
            className="grid gap-5"
          >
            <TabsList
              className={cn("grid w-full grid-cols-2", {
                hidden: !hasSavedPaymentMethods,
              })}
            >
              <TabsTrigger disabled={isLoading} value="saved">
                {t("payment.saved-methods")}
              </TabsTrigger>
              <TabsTrigger disabled={isLoading} value="new">
                {t("payment.new-method")}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="saved">
              <PaymentMethods methods={paymentGatewayMethods} />
            </TabsContent>

            <TabsContent value="new">
              <RadioGroup
                value={PaymentProvider}
                disabled={isProcessing}
                onValueChange={(value) =>
                  setPaymentProvider(value as PaymentProvidersType)
                }
                className="gap-4"
              >
                <label className="flex w-full cursor-pointer flex-col gap-3 rounded-md border p-4">
                  {/* Radio + descripción */}
                  <div className="flex w-full items-start gap-3">
                    <RadioGroupItem value="stripe" className="mt-1" />

                    <div className="flex-1">
                      <p className="font-medium">Paga con tu tarjeta u OXXO</p>
                      <p className="text-sm text-muted-foreground">
                        Paga con tu tarjeta de débito o 3 y 6 meses sin
                        intereses con tu tarjeta de credito, además de OXXO y
                        wallets.
                      </p>
                    </div>
                  </div>

                  {/* Contenido de Stripe */}
                  <div
                    className={cn("w-full", {
                      hidden: PaymentProvider !== "stripe",
                    })}
                  >
                    <div className="w-full">
                      <NewPaymentMethodSection
                        checkout={checkout}
                        initializeData={initializeData}
                        isMounted={isMounted}
                        isProcessing={isProcessing}
                        onReady={() => setIsMounted(true)}
                        ref={elementsRef}
                        showSaveForFutureUse={!!user}
                        transactionData={transactionData}
                      />
                    </div>

                    <div className="w-full">
                      <PlaceOrderButton
                        errors={errors}
                        isDisabled={isCountryChanging || !canProceed}
                        isLoading={isLoading}
                      />
                    </div>
                  </div>
                </label>

                <label className="flex cursor-pointer items-start gap-3 rounded-md border p-4">
                  <RadioGroupItem value="paypal" className="mt-1" />

                  <div className="flex-1">
                    <p className="font-medium">PayPal</p>
                    <p className="text-sm text-muted-foreground">
                      Paga con tu cuenta PayPal.
                    </p>

                    <div
                      className={cn("mt-4 w-full", {
                        hidden: PaymentProvider !== "paypal",
                      })}
                    >
                      <PayPalPayment
                        checkout={checkout}
                        onUpdateBillingAddress={form.handleSubmit(
                          handleUpdateBillingAddress,
                        )}
                      />
                    </div>
                  </div>
                </label>
                <div className="flex items-start gap-3 rounded-md border p-4">
                  <RadioGroupItem
                    id="payment-provider-mercadopago"
                    value="mercadopago"
                    className="mt-1"
                    disabled={isProcessing}
                  />

                  <div className="flex-1">
                    <label
                      htmlFor="payment-provider-mercadopago"
                      className="cursor-pointer font-medium"
                    >
                      Mercado Pago
                    </label>
                    <p className="text-sm text-muted-foreground">
                      Completa tu pago en Mercado Pago.
                    </p>

                    {PaymentProvider === "mercadopago" && (
                      <>
                        {form.formState.errors.root?.mercadoPago?.message && (
                          <p
                            role="alert"
                            className="mt-4 text-sm text-destructive"
                          >
                            {form.formState.errors.root.mercadoPago.message}
                          </p>
                        )}
                        <button
                          type="submit"
                          className="mt-4 w-full rounded-sm bg-[#00B1EA] px-4 py-3 font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50 md:w-3/4 lg:w-1/2"
                          disabled={isProcessing || isCountryChanging}
                        >
                          {isProcessing
                            ? "Abriendo Mercado Pago…"
                            : "Pagar con Mercado Pago"}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </RadioGroup>
            </TabsContent>
          </Tabs>

          <BillingAddressSection
            activeTab={addressActiveTab}
            addressFormRows={addressFormRows}
            countries={countries}
            countryCode={countryCode}
            formattedAddresses={formattedAddresses}
            hasShippingAddress={!!checkout.shippingAddress}
            isProcessing={isProcessing}
            isShippingRequired={checkout.isShippingRequired}
            onCountryChange={setIsProcessing}
            sameAsShippingAddress={sameAsShippingAddress}
            setActiveTab={setAddressActiveTab}
            setIsCountryChanging={setIsCountryChanging}
            user={user}
          />
        </div>
      </form>
    </FormProvider>
  );
};
