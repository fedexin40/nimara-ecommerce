"use client";

import type { Stripe } from "@stripe/stripe-js";
import { useEffect } from "react";

let stripePromise: Promise<Stripe | null> | null = null;

function preloadConnections() {
  const connections = [
    // Stripe
    {
      rel: "preconnect",
      href: "https://js.stripe.com",
    },
    {
      rel: "preconnect",
      href: "https://api.stripe.com",
    },
    {
      rel: "preconnect",
      href: "https://merchant-ui-api.stripe.com",
    },
    {
      rel: "preconnect",
      href: "https://b.stripecdn.com",
    },

    // Google Pay
    {
      rel: "preconnect",
      href: "https://pay.google.com",
    },

    // Stripe telemetry
    {
      rel: "dns-prefetch",
      href: "https://m.stripe.network",
    },
    {
      rel: "dns-prefetch",
      href: "https://m.stripe.com",
    },
    {
      rel: "dns-prefetch",
      href: "https://r.stripe.com",
    },

    // hCaptcha
    {
      rel: "dns-prefetch",
      href: "https://api.hcaptcha.com",
    },
    {
      rel: "dns-prefetch",
      href: "https://newassets.hcaptcha.com",
    },
  ];

  connections.forEach(({ rel, href }) => {
    if (document.querySelector(`link[rel="${rel}"][href="${href}"]`)) {
      return;
    }

    const link = document.createElement("link");

    link.rel = rel;
    link.href = href;

    document.head.appendChild(link);
  });
}

export function getStripe(): Promise<Stripe | null> {
  if (!stripePromise) {
    preloadConnections();

    stripePromise = import("@stripe/stripe-js/pure")
      .then(({ loadStripe }) =>
        loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLIC_KEY!),
      )
      .catch((error) => {
        stripePromise = null;
        throw error;
      });
  }

  return stripePromise;
}

export function StripePreload() {
  useEffect(() => {
    const preload = () => {
      void getStripe().catch(console.error);
    };

    let cleanup: (() => void) | undefined;

    const schedulePreload = () => {
      if ("requestIdleCallback" in window) {
        const id = window.requestIdleCallback(preload, {
          timeout: 1500,
        });

        cleanup = () => window.cancelIdleCallback(id);
      } else {
        const id = setTimeout(preload, 2000);

        cleanup = () => clearTimeout(id);
      }
    };

    if (document.readyState === "complete") {
      schedulePreload();
    } else {
      window.addEventListener("load", schedulePreload, {
        once: true,
      });
    }

    return () => {
      window.removeEventListener("load", schedulePreload);
      cleanup?.();
    };
  }, []);

  return null;
}
