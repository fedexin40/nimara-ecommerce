import { CartCountProvider } from "@nimara/features/cart/shared/providers/cart-count-provider";

import { CACHE_TTL } from "@/config";
import { ContactFloating } from "@/features/chat/contact";
import { Footer } from "@/features/footer";
import { Header } from "@/features/header";
import { getCurrentRegion } from "@/foundation/regions";
import { getServiceRegistry } from "@/services/registry";
import { ExpressCheckoutProvider } from "@/stripe/express-checkout-provider";

import { Navigation } from "./_components/navigation";

export default async function Layout({ children }: LayoutProps<"/[locale]">) {
  const [region, services] = await Promise.all([
    getCurrentRegion(),
    getServiceRegistry(),
  ]);

  const cmsMenuService = await services.getCMSMenuService();
  const resultMenu = await cmsMenuService.menuGet({
    channel: region.market.channel,
    languageCode: region.language.code,
    slug: "navbar",
    options: {
      next: {
        tags: ["CMS:navbar"],
        revalidate: CACHE_TTL.cms,
      },
    },
  });

  return (
    <CartCountProvider>
      <div className="sticky top-0 isolate z-50 bg-background py-4 transition-colors md:pb-0">
        <Header />
        <ContactFloating />
        <Navigation menu={resultMenu.data?.menu} />
      </div>
      <main className="container flex h-screen flex-1 items-stretch">
        <ExpressCheckoutProvider>{children}</ExpressCheckoutProvider>
      </main>
      <Footer />
    </CartCountProvider>
  );
}
