import { NextResponse } from "next/server";

export const runtime = "nodejs";

type CreateMercadoPagoOrderInput = {
  amount?: unknown;
  checkoutId?: unknown;
  currency?: unknown;
  email?: unknown;
  idempotencyKey?: unknown;
};

type MercadoPagoOrder = {
  checkout_url?: string;
  id?: string;
};

export async function POST(request: Request) {
  const accessToken = process.env.MERCADOPAGO_ACCESS_TOKEN;
  const configuredReturnUrl = process.env.MERCADOPAGO_RETURN_URL;

  if (!accessToken || !configuredReturnUrl) {
    return NextResponse.json(
      { error: "Falta configurar Mercado Pago en el servidor." },
      { status: 500 },
    );
  }

  const returnUrl: URL;

  returnUrl = new URL(configuredReturnUrl);

  const origin = request.headers.get("origin");

  if (origin && origin !== new URL(request.url).origin) {
    return NextResponse.json({ error: "Origen inválido." }, { status: 403 });
  }

  let input: CreateMercadoPagoOrderInput;

  try {
    input = (await request.json()) as CreateMercadoPagoOrderInput;
  } catch {
    return NextResponse.json({ error: "Solicitud inválida." }, { status: 400 });
  }

  if (
    !input ||
    typeof input.checkoutId !== "string" ||
    !input.checkoutId.trim() ||
    typeof input.email !== "string" ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email) ||
    typeof input.amount !== "number" ||
    !Number.isFinite(input.amount) ||
    input.amount <= 0 ||
    input.currency !== "MXN" ||
    typeof input.idempotencyKey !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.idempotencyKey,
    )
  ) {
    return NextResponse.json({ error: "Solicitud inválida." }, { status: 400 });
  }

  try {
    const totalAmount = input.amount.toFixed(2);

    if (Number(totalAmount) <= 0) {
      return NextResponse.json(
        { error: "El importe debe ser mayor a cero." },
        { status: 400 },
      );
    }

    returnUrl.searchParams.set("provider", "mercadopago");
    returnUrl.searchParams.set("checkoutId", input.checkoutId);

    const response = await fetch("https://api.mercadopago.com/v1/orders", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "X-Idempotency-Key": input.idempotencyKey,
      },
      body: JSON.stringify({
        type: "online",
        processing_mode: "manual",
        total_amount: totalAmount,
        external_reference: input.checkoutId,
        payer: { email: input.email },
        items: [
          {
            title: "Joyeria Proyecto 705",
            quantity: 1,
            unit_price: totalAmount,
          },
        ],
        config: {
          online: {
            success_url: returnUrl.href,
            failure_url: new URL("/checkout", returnUrl).href,
            pending_url: returnUrl.href,
            auto_return: "approved",
          },
        },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });

    if (!response.ok) {
      console.error("Mercado Pago create-order HTTP", response.status);

      return NextResponse.json(
        { error: "Mercado Pago no pudo iniciar el pago. Intenta nuevamente." },
        { status: 502 },
      );
    }

    const order = (await response.json()) as MercadoPagoOrder;

    if (
      !order ||
      typeof order.id !== "string" ||
      !order.id ||
      typeof order.checkout_url !== "string" ||
      !order.checkout_url
    ) {
      throw new Error("La respuesta de Mercado Pago está incompleta.");
    }

    const checkoutUrl = new URL(order.checkout_url);

    if (
      checkoutUrl.protocol !== "https:" ||
      checkoutUrl.hostname !== "www.mercadopago.com.mx"
    ) {
      throw new Error("La URL de pago de Mercado Pago es inválida.");
    }

    return NextResponse.json(
      { id: order.id, checkout_url: checkoutUrl.href },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      {
        error:
          "No se pudo comunicar con el proveedor de pago. Intenta nuevamente.",
      },
      { status: 502 },
    );
  }
}
