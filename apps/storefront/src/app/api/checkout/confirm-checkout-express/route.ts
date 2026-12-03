import { NextResponse } from "next/server";

import { updateBillingAddress } from "@/features/payment/checkout/actions";
import {
  createCheckoutShippingAddress,
  updateCheckoutDeliveryMethod,
  updateCheckoutUserDetailsAction,
} from "@/foundation/checkout";
import { getCurrentRegion } from "@/foundation/regions";
import { getServiceRegistry } from "@/services/registry";

type ExpressShippingRequestBody = {
  checkoutId: string;
  currency: string;
  email: string;
  // NUEVO
  expectedAmount: number;
  quotationId: string;

  shippingAddressInput: Parameters<
    typeof createCheckoutShippingAddress
  >[0]["input"];
  shippingMethodName: string;
  shippingMethodPrice: number;
  shippingRateId: string;
};

const normalizeCarrierName = (value: string) => value.trim().toLowerCase();

export async function POST(request: Request) {
  try {
    const {
      checkoutId,
      shippingMethodName,
      shippingMethodPrice,
      shippingAddressInput,
      email,

      // NUEVO
      expectedAmount,
      currency,
      quotationId,
      shippingRateId,
    } = (await request.json()) as ExpressShippingRequestBody;

    // CORRECCIÓN: validar checkoutId antes de consultar Saleor.
    if (!checkoutId) {
      return NextResponse.json(
        { ok: false, error: "checkoutId is required." },
        { status: 400 },
      );
    }

    const getUpdatedCheckout = async () => {
      const checkoutResult = await checkoutService.checkoutGet({
        checkoutId,
        languageCode: region.language.code,
        countryCode: shippingAddressInput.country ?? region.market.countryCode,
        options: {
          cache: "no-store",
        },
      });

      if (!checkoutResult.ok || !checkoutResult.data?.checkout) {
        return null;
      }

      return checkoutResult.data.checkout;
    };

    if (!shippingMethodName) {
      return NextResponse.json(
        { ok: false, error: "shippingMethodName is required." },
        { status: 400 },
      );
    }

    if (shippingMethodPrice === undefined || shippingMethodPrice === null) {
      return NextResponse.json(
        { ok: false, error: "shippingMethodPrice is required." },
        { status: 400 },
      );
    }

    if (!shippingAddressInput) {
      return NextResponse.json(
        { ok: false, error: "shippingAddressInput is required." },
        { status: 400 },
      );
    }

    // NUEVO: validar el precio del envío.
    if (
      typeof shippingMethodPrice !== "number" ||
      !Number.isFinite(shippingMethodPrice) ||
      shippingMethodPrice < 0
    ) {
      return NextResponse.json(
        { ok: false, error: "Invalid shippingMethodPrice." },
        { status: 400 },
      );
    }

    // NUEVO: validar el importe recibido de Express Checkout.
    // El importe debe estar expresado en centavos.
    if (!Number.isSafeInteger(expectedAmount) || expectedAmount <= 0) {
      return NextResponse.json(
        { ok: false, error: "Invalid expectedAmount." },
        { status: 400 },
      );
    }

    // NUEVO: validar la moneda.
    if (typeof currency !== "string" || currency.toUpperCase() !== "MXN") {
      return NextResponse.json(
        { ok: false, error: "Invalid currency." },
        { status: 400 },
      );
    }

    // NUEVO: validar los identificadores de la cotización.
    if (!quotationId || !shippingRateId) {
      return NextResponse.json(
        {
          ok: false,
          error: "Shipping quotation and rate are required.",
        },
        { status: 400 },
      );
    }

    const [services, region] = await Promise.all([
      getServiceRegistry(),
      getCurrentRegion(),
    ]);

    const checkoutService = await services.getCheckoutService();

    const shippingAddressResult = await createCheckoutShippingAddress({
      id: checkoutId,
      input: shippingAddressInput,
    });

    if (!shippingAddressResult.ok) {
      return NextResponse.json(shippingAddressResult, { status: 400 });
    }

    let checkout = await getUpdatedCheckout();

    if (!checkout) {
      return NextResponse.json(
        {
          ok: false,
          error: "Checkout not found after shipping address update.",
        },
        { status: 404 },
      );
    }

    const updateEmailResult = await updateCheckoutUserDetailsAction({
      checkout,
      email,
    });

    if (!updateEmailResult.ok) {
      return NextResponse.json(
        { ok: false, error: "Email was not updated." },
        { status: 400 },
      );
    }

    // CORRECCIÓN: obtener el checkout actualizado.
    checkout = await getUpdatedCheckout();

    if (!checkout) {
      return NextResponse.json(
        {
          ok: false,
          error: "Checkout not found after email update.",
        },
        { status: 404 },
      );
    }

    const billingAddressResult = await updateBillingAddress({
      checkout,
      input: {
        sameAsShippingAddress: false,
        billingAddress: shippingAddressInput,
        saveAddressForFutureUse: false,
      },
      revalidateCheckout: false,
    });

    if (!billingAddressResult.ok) {
      return NextResponse.json(billingAddressResult.errors, { status: 400 });
    }

    const shippingMethods = checkout.shippingMethods;

    // CORRECCIÓN: Express Checkout envía el precio en pesos.
    // Convertirlo a centavos para realizar la comparación.
    const stripePrice = Math.round(Number(shippingMethodPrice) * 100);

    const selectedShippingMethod = shippingMethods
      ?.filter(
        (method: {
          id: string;
          name: string;
          price: {
            amount: number;
            currency: string;
          };
        }) =>
          normalizeCarrierName(method.name).includes(
            normalizeCarrierName(shippingMethodName),
          ),
      )
      .sort((a, b) => {
        const priceA = Math.round(a.price.amount * 100);
        const priceB = Math.round(b.price.amount * 100);

        const diffA = Math.abs(priceA - stripePrice);
        const diffB = Math.abs(priceB - stripePrice);

        if (diffA !== diffB) {
          return diffA - diffB;
        }

        return priceA - priceB;
      })[0];

    if (!selectedShippingMethod) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Selected shipping method name and price are not available for this checkout.",
        },
        { status: 400 },
      );
    }

    const deliveryMethodResult = await updateCheckoutDeliveryMethod({
      id: checkoutId,
      deliveryMethodId: selectedShippingMethod.id,
    });

    if (!deliveryMethodResult.ok) {
      return NextResponse.json(deliveryMethodResult, { status: 400 });
    }

    // CORRECCIÓN: obtener el checkout después de asignar el envío.
    checkout = await getUpdatedCheckout();

    if (!checkout) {
      return NextResponse.json(
        {
          ok: false,
          error: "Checkout not found after delivery method update.",
        },
        { status: 404 },
      );
    }

    // --------------------------------------------------
    // NUEVO: VALIDACIÓN DEL IMPORTE REAL DE SALEOR
    // --------------------------------------------------

    const saleorAmount = checkout.totalPrice.gross.amount;
    const saleorCurrency = checkout.totalPrice.gross.currency;

    const saleorAmountInCents = Math.round(saleorAmount * 100);

    // Comparar el importe recibido desde Express Checkout
    // contra el importe real calculado por Saleor.
    if (expectedAmount !== saleorAmountInCents) {
      return NextResponse.json(
        {
          ok: false,
          error: "Checkout amount mismatch.",
          expectedAmount,
          actualAmount: saleorAmountInCents,
          refreshCheckout: true,
        },
        { status: 409 },
      );
    }

    // Validar que la moneda coincida.
    if (currency.toUpperCase() !== saleorCurrency.toUpperCase()) {
      return NextResponse.json(
        {
          ok: false,
          error: "Checkout currency mismatch.",
          refreshCheckout: true,
        },
        { status: 409 },
      );
    }

    // --------------------------------------------------
    // NUEVO: INICIALIZAR TRANSACCIÓN DE STRIPE
    // --------------------------------------------------

    const paymentService = await services.getPaymentService();

    const payment = await paymentService.paymentInitialize({
      id: checkoutId,

      // Utilizar el importe real de Saleor.
      // Nunca utilizar directamente expectedAmount.
      amount: saleorAmount,

      saveForFutureUse: false,
    });

    if (!payment.ok || !payment.data?.providerData?.clientSecret) {
      return NextResponse.json(
        {
          ok: false,
          error: "Payment initialization failed.",
        },
        { status: 400 },
      );
    }

    // --------------------------------------------------
    // RESPUESTA PARA EXPRESS CHECKOUT
    // --------------------------------------------------

    return NextResponse.json({
      ok: true,

      // NUEVO: datos requeridos por Express Checkout.
      clientSecret: payment.data.providerData.clientSecret,
      transactionId: payment.data?.transaction?.id,
      amount: saleorAmountInCents,
      currency: saleorCurrency.toLowerCase(),

      // Datos de la implementación original.
      shippingAddress: checkout.shippingAddress,
      billingAddress: checkout.billingAddress,
      deliveryMethod: checkout.deliveryMethod,
    });
  } catch (error) {
    console.error("Express shipping API error:", error);

    return NextResponse.json(
      { ok: false, error: "Internal server error." },
      { status: 500 },
    );
  }
}
