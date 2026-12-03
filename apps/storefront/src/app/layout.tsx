import { Analytics } from "@vercel/analytics/next";
import { type ReactNode } from "react";

import { StripePreload } from "@/stripe/stripePreload";

import { FacebookPixel } from "../tracking/meta/meta-pixel";

// Since we have a root `not-found.tsx` page, a layout file
// is required, even if it's just passing children through.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <FacebookPixel />
      <Analytics />
      <StripePreload />
    </>
  );
}
