import { type Checkout } from "@nimara/domain/objects/Checkout";
import {
  generateStandardCartMetadata,
  StandardCartView,
} from "@nimara/features/cart/shop-basic-cart/standard";
import { redirect } from "@nimara/i18n/routing";

import { clientEnvs } from "@/envs/client";
import { getCheckoutId, revalidateCart } from "@/features/checkout/server";
import {
  addPromoCodeAction,
  removePromoCodeAction,
} from "@/foundation/checkout/actions/promo-code";
import { getCurrentRegion } from "@/foundation/regions";
import { paths } from "@/foundation/routing/paths";
import { storefrontLogger } from "@/services/logging";
import { getServiceRegistry } from "@/services/registry";
import { getAccessToken } from "@/services/tokens";
import { ExpressCheckoutCart } from "@/stripe/express-checkout-provider";

import {
  deleteLineAction,
  deleteLineMarketplaceAction,
  updateLineQuantityAction,
} from "./_actions/cart-actions";
import { MarketplaceCartView } from "./_components/marketplace-cart-view";

export const generateMetadata = generateStandardCartMetadata;

export default async function Page(props: any) {
  const [services, region, accessToken] = await Promise.all([
    getServiceRegistry(),
    getCurrentRegion(),
    getAccessToken(),
  ]);

  const sharedProps = {
    ...props,
    services,
    accessToken,
    onCartUpdate: revalidateCart,
    region,
    logger: storefrontLogger,
    onLineQuantityChange: updateLineQuantityAction,
    paths: {
      home: paths.home.asPath(),
      checkout: paths.checkout.asPath(),
      checkoutSignIn: paths.checkout.asPath(),
    },
  };

  if (clientEnvs.NEXT_PUBLIC_MARKETPLACE_ENABLED) {
    return (
      <MarketplaceCartView
        {...sharedProps}
        onLineDelete={deleteLineMarketplaceAction}
      />
    );
  }

  const checkoutId = await getCheckoutId();

  let expressAmount = 0;
  let expressCurrency = "MXN";

  // Conservar el checkout para reutilizarlo en CartDetails.
  let checkout: Checkout | undefined;

  if (checkoutId) {
    const checkoutService = await services.getCheckoutService();
    const resultCheckout = await checkoutService.checkoutGet({
      checkoutId,
      languageCode: region.language.code,
      countryCode: region.market.countryCode,
      options: {
        cache: "no-store",
      },
    });

    if (!resultCheckout.ok) {
      redirect({
        href: "/api/checkout/clear",
        locale: region.language.locale,
      });
    }

    if (resultCheckout.ok) {
      checkout = resultCheckout.data.checkout;

      expressAmount =
        checkout.totalPrice.gross.amount - checkout.shippingPrice.gross.amount;

      expressCurrency = checkout.totalPrice.gross.currency;
    }
  }

  return (
    <StandardCartView
      {...sharedProps}
      onLineDelete={deleteLineAction}
      checkoutId={checkoutId}
      checkout={checkout}
      addPromoCodeAction={addPromoCodeAction}
      removePromoCodeAction={removePromoCodeAction}
      renderExpressCheckout={() =>
        checkoutId && expressAmount > 0 ? (
          <ExpressCheckoutCart
            checkoutId={checkoutId}
            amount={expressAmount}
            currency={expressCurrency}
          />
        ) : null
      }
    />
  );
}
