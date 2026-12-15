"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  type ReactNode,
  useEffect,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from "react";

import { type Cart } from "@nimara/domain/objects/Cart";
import { type Checkout } from "@nimara/domain/objects/Checkout";
import type { AsyncResult } from "@nimara/domain/objects/Result";
import { type User } from "@nimara/domain/objects/User";
import { EmptyCart } from "@nimara/features/cart/shared/components/empty-cart";
import { applyOptimisticCartAction } from "@nimara/features/cart/shared/optimistic";
import { useCartCount } from "@nimara/features/cart/shared/providers/cart-count-provider";
import { ShoppingBag } from "@nimara/features/shared/shopping-bag/shopping-bag";
import { LocalizedLink } from "@nimara/i18n/routing";
import { getTrackingService } from "@nimara/infrastructure/tracking/service";
import { Button } from "@nimara/ui/components/button";
import { useToast } from "@nimara/ui/hooks";
import { cn } from "@nimara/ui/lib/utils";

import type { CartPromoCodeAction } from "../types";

const tracking = getTrackingService();

const QUANTITY_REQUEST_DELAY_MS = 500;

const FREE_SHIPPING_THRESHOLD = Number(process.env.FREE_SHIPPING_THRESHOLD ?? 950)

export interface CartDetailsProps {
  cart: Cart;
  checkout?: Checkout;
  addPromoCodeAction?: CartPromoCodeAction;
  removePromoCodeAction?: CartPromoCodeAction;
  expressCheckout?: ReactNode;
  isMarketplaceEnabled?: boolean;
  lineCheckoutIdMap?: Record<string, string>;
  onCartUpdate: (cartId: string) => Promise<void>;
  onLineDelete: (params: {
    cartId: string;
    lineId: string;
  }) => AsyncResult<{ success: true }>;
  onLineQuantityChange: (params: {
    cartId: string;
    lineId: string;
    quantity: number;
  }) => AsyncResult<{ success: true }>;
  paths: {
    checkout: string;
    checkoutSignIn: string;
    home: string;
  };
  user: User | null;
  vendorIdNames?: Record<string, string>;
}

export const CartDetails = ({
  cart,
  checkout,
  addPromoCodeAction,
  removePromoCodeAction,
  expressCheckout,
  isMarketplaceEnabled,
  user,
  vendorIdNames,
  lineCheckoutIdMap,
  onLineQuantityChange,
  onLineDelete,
  onCartUpdate,
  paths,
}: CartDetailsProps) => {
  const t = useTranslations();
  const router = useRouter();
  const { toast } = useToast();
  const params = useSearchParams();
  const redirectReason = params.get("redirectReason") as
    | "INSUFFICIENT_STOCK"
    | "VARIANT_NOT_AVAILABLE"
    | null;

  const [optimisticCart, applyOptimistic] = useOptimistic(
    cart,
    applyOptimisticCartAction,
  );
  const [isPending, startTransition] = useTransition();
  const requestedQuantities = useRef(new Map<string, number>());
  const { applyCountDelta } = useCartCount();

  const inFlightRequests = useRef(0);
  const [isMutating, setIsMutating] = useState(false);

  const beginRequest = () => {
    inFlightRequests.current += 1;
    setIsMutating(true);
  };

  const endRequest = () => {
    inFlightRequests.current = Math.max(inFlightRequests.current - 1, 0);

    if (!inFlightRequests.current) {
      setIsMutating(false);
    }
  };

  // Actualizar el carrito y los importes de Express Checkout.
  const refreshCart = async (checkoutId: string) => {
    await onCartUpdate(checkoutId);

    if (checkout) {
      startTransition(() => {
        router.refresh();
      });
    }
  };

  const isCartValid = ![
    ...cart.problems.insufficientStock,
    ...cart.problems.variantNotAvailable,
  ].length;

  const isDisabled = isMutating || isPending || !isCartValid;

  const resolveCheckoutIdForLine = (lineId: string): string =>
    lineCheckoutIdMap?.[lineId] ?? cart.id;

  const showErrors = (errors: { code: string }[]) =>
    errors.forEach((error) => {
      toast({
        description: t(`errors.${error.code}`),
        variant: "destructive",
      });
    });

  const handleLineQuantityChange = async (lineId: string, quantity: number) => {
    const checkoutId = resolveCheckoutIdForLine(lineId);
    const line = cart.lines.find((entry) => entry.id === lineId);

    requestedQuantities.current.set(lineId, quantity);
    beginRequest();

    startTransition(async () => {
      applyOptimistic({ type: "update", lineId, quantity });

      applyCountDelta(lineId, quantity - (line?.quantity ?? 0));

      await new Promise((resolve) =>
        setTimeout(resolve, QUANTITY_REQUEST_DELAY_MS),
      );

      if (requestedQuantities.current.get(lineId) !== quantity) {
        endRequest();

        return;
      }

      requestedQuantities.current.delete(lineId);

      const result = await onLineQuantityChange({
        cartId: checkoutId,
        lineId,
        quantity,
      });

      endRequest();

      if (!result.ok) {
        showErrors(result.errors);

        return;
      }

      if (line && quantity !== line.quantity) {
        const isQuantityAdd = quantity > line.quantity;
        const changedQuantity = Math.abs(quantity - line.quantity);
        const unitAmount = line.total.amount / line.quantity;

        if (isQuantityAdd) {
          void tracking.trackAddToCart({
            product: line.product,
            price: { amount: unitAmount, currency: line.total.currency },
            quantity: changedQuantity,
          });
        } else {
          void tracking.trackRemoveFromCart({
            line: {
              ...line,
              quantity: changedQuantity,
              total: { ...line.total, amount: unitAmount * changedQuantity },
            },
          });
        }
      }

      await refreshCart(checkoutId);
    });
  };

  const handleLineDelete = async (lineId: string) => {
    if (!optimisticCart.lines.some((line) => line.id === lineId)) {
      return;
    }

    const checkoutId = resolveCheckoutIdForLine(lineId);
    const deletedLine = cart.lines.find((line) => line.id === lineId);

    requestedQuantities.current.delete(lineId);
    beginRequest();

    startTransition(async () => {
      applyOptimistic({ type: "delete", lineId });
      applyCountDelta(lineId, -(deletedLine?.quantity ?? 0));

      const result = await onLineDelete({ cartId: checkoutId, lineId });

      endRequest();

      if (!result.ok) {
        showErrors(result.errors);

        return;
      }

      if (deletedLine) {
        void tracking.trackRemoveFromCart({ line: deletedLine });
      }

      await refreshCart(checkoutId);
    });
  };

  // Aplicar o eliminar códigos de descuento utilizando
  // las acciones originales de Nimara.
  const handlePromoCode = async (
    action: CartPromoCodeAction,
    params: Parameters<CartPromoCodeAction>[0],
  ) => {
    beginRequest();

    try {
      const result = await action(params);

      if (result.ok && result.data.success) {
        await refreshCart(params.checkoutId);
      }

      return result;
    } finally {
      endRequest();
    }
  };

  useEffect(() => {
    void tracking.trackViewCart({ cart });
  }, []);

  useEffect(() => {
    if (redirectReason) {
      void onCartUpdate(cart.id);

      toast({
        description: t(`cart.errors.${redirectReason}`),
        variant: "destructive",
      });
    }
  }, [redirectReason, cart.id, toast, t, onCartUpdate]);

  // Calcular el total con descuentos aplicados,
  // pero sin incluir el costo de envío.
  const totalWithoutShipping = checkout
    ? {
        ...checkout.totalPrice.gross,
        amount:
          Math.max(
            0,
            Math.round(checkout.totalPrice.gross.amount * 100) -
              Math.round(checkout.shippingPrice.gross.amount * 100),
          ) / 100,
      }
    : null;

  // Calcular cuánto falta para alcanzar el envío gratis.
  // Usar el total con descuentos, sin incluir el costo de envío.
  // Calcular cuánto falta para alcanzar el envío gratis.
  // Usar el total con descuentos, sin incluir el costo de envío.
  const remainingForFreeShipping =
    !isMarketplaceEnabled &&
    checkout?.isShippingRequired &&
    totalWithoutShipping &&
    String(totalWithoutShipping.currency) === "MXN"
      ? Math.max(
          0,
          Math.round(FREE_SHIPPING_THRESHOLD * 100) -
            Math.round(totalWithoutShipping.amount * 100),
        ) / 100
      : null;

  if (!optimisticCart.lines.length) {
    return <EmptyCart paths={{ home: paths.home }} />;
  }

  return (
    <div className="space-y-8">
      <ShoppingBag>
        <ShoppingBag.Header />
        <ShoppingBag.Lines
          isMarketplaceEnabled={isMarketplaceEnabled}
          onLineQuantityChange={handleLineQuantityChange}
          onLineDelete={handleLineDelete}
          problems={cart.problems}
          vendorIdNames={vendorIdNames}
          lines={optimisticCart.lines}
        />

        <hr className="border-stone-200" />
        {/* Formulario original de descuentos de Nimara */}
        {!isMarketplaceEnabled && checkout && (
          <ShoppingBag.DiscountCode
            checkout={checkout}
            addPromoCodeAction={
              addPromoCodeAction
                ? (params) => handlePromoCode(addPromoCodeAction, params)
                : undefined
            }
            removePromoCodeAction={
              removePromoCodeAction
                ? (params) => handlePromoCode(removePromoCodeAction, params)
                : undefined
            }
          />
        )}

        <ShoppingBag.Pricing>
          <ShoppingBag.Subtotal
            price={
              checkout?.subtotalPrice.gross ??
              optimisticCart.subtotal
            }
          />

          {/* Descuento aplicado */}
          {!!checkout?.discount?.amount && (
            <ShoppingBag.Discount discount={checkout.discount} />
          )}

          {/* Envío: importe restante para alcanzar el envío gratis */}
          {remainingForFreeShipping !== null && (
            <div
              className="flex items-baseline justify-between gap-4 text-sm"
              aria-live="polite"
            >
              <span>Envío</span>

              {remainingForFreeShipping > 0 ? (
                <span className="text-right text-muted-foreground">
                  Faltan{" "}
                  <span className="font-medium">
                    {new Intl.NumberFormat("es-MX", {
                      style: "currency",
                      currency: "MXN",
                    }).format(remainingForFreeShipping)}
                  </span>{" "}
                  para envío gratis
                </span>
              ) : (
                <span className="text-right font-medium text-emerald-700 dark:text-emerald-400">
                  Gratis
                </span>
              )}
            </div>
          )}

          {/* Total después de descuentos, sin incluir el envío */}
          {!isMarketplaceEnabled && totalWithoutShipping && (
            <>
              <hr className="my-2 border-stone-200" />

              <div
                className="flex items-baseline justify-between gap-4 text-sm font-semibold"
                aria-live="polite"
              >
                <span>
                  {remainingForFreeShipping === 0 ||
                  checkout?.isShippingRequired === false
                    ? "Total"
                    : "Total antes de envío"}
                </span>

                <span className="whitespace-nowrap text-right">
                  {new Intl.NumberFormat("es-MX", {
                    style: "currency",
                    currency: String(totalWithoutShipping.currency),
                  }).format(totalWithoutShipping.amount)}
                </span>
              </div>
            </>
          )}
        </ShoppingBag.Pricing>
      </ShoppingBag>

      <div className="mx-auto w-full max-w-md text-center">
        {/* Express Checkout */}
        {expressCheckout && (
          <div className="mb-4 space-y-4">
            <div
              inert={isDisabled || isPending}
              className={cn("w-full", {
                "pointer-events-none opacity-50":
                  isDisabled || isPending,
              })}
            >
              {expressCheckout}
            </div>
          </div>
        )}

        <Button
          asChild
          size="lg"
          disabled={isDisabled}
          loading={isMutating}
          className="h-[48px] w-full"
        >
          <LocalizedLink
            href={!!user ? paths.checkout : paths.checkoutSignIn}
            className={cn({
              "pointer-events-none opacity-50": isDisabled,
            })}
          >
            {t("common.go-to-checkout")}
          </LocalizedLink>
        </Button>
      </div>
    </div>
  );
};
