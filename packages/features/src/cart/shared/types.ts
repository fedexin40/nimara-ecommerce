import type { Locale } from "next-intl";

import type { AsyncResult } from "@nimara/domain/objects/Result";
import type { Logger } from "@nimara/foundation/logging/types";
import type { Region } from "@nimara/foundation/regions/types";
import type { ServiceRegistry } from "@nimara/infrastructure/types";
import type { ReactNode } from "react";
import type { Cart } from "@nimara/domain/objects/Cart";
import type { Checkout } from "@nimara/domain/objects/Checkout";
import type { Result } from "@nimara/domain/objects/Result";

/**
 * Type definition for the properties of the cart view and metadata, as it shares common parameters.
 * Every cart view should use this type to ensure consistency.
 * @property params - A promise that resolves to an object containing the locale.
 * @property searchParams - A promise that resolves to an object containing search parameters.
 */
export interface CartViewProps {
  accessToken: string | null;
  checkoutId: string | null;
  logger: Logger;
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
  params: Promise<{ locale: Locale }>;
  paths: {
    checkout: string;
    checkoutSignIn: string;
    home: string;
  };
  region: Region;
  searchParams: Promise<Record<string, string>>;
  services: ServiceRegistry;
  renderExpressCheckout?: (cart: Cart) => ReactNode;
  checkout?: Checkout;
  addPromoCodeAction?: CartPromoCodeAction;
  removePromoCodeAction?: CartPromoCodeAction;
}

export type CartPromoCodeAction = (params: {
  checkoutId: string;
  promoCode: string;
}) => Promise<Result<{ success: boolean }>>;
