import { Truck, Undo2 } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Image from "next/image";
import {
  Banknote,
  Building2,
  CreditCard,
  Landmark,
  Wallet,
  CalendarCheck2,
} from "lucide-react";

import { type Product } from "@nimara/domain/objects/Product";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@nimara/ui/components/alert";

type Props = {
  product: Product;
};

const paymentMethods = [
  {
    label: "Tarjetas",
    icon: CreditCard,
  },
  {
    label: "Transferencia",
    icon: Landmark,
  },
  {
    label: "Efectivo",
    icon: Banknote,
  },
  {
    label: "Mercado Pago",
    icon: Wallet,
  },
  {
    label: "PayPal",
    icon: Building2,
  },
  {
    label: "Meses sin intereses",
    icon: CalendarCheck2,
  },
];

export const ProductHighlights = async (props: Props) => {
  const t = await getTranslations("products");

  const { hasFreeShipping, hasFreeReturn } = props.product.attributes.reduce(
    (acc, attr) => {
      if (attr.slug === "free-shipping" && attr.values.some((v) => v.boolean)) {
        acc.hasFreeShipping = true;
      }

      if (attr.slug === "free-return" && attr.values.some((v) => v.boolean)) {
        acc.hasFreeReturn = true;
      }

      return acc;
    },
    { hasFreeShipping: false, hasFreeReturn: false },
  );

  return (
    <div className="mt-4">
      {hasFreeShipping && (
        <Alert className="text-primary">
          <Truck className="size-4" />
          <AlertTitle>{t("free-shipping")}</AlertTitle>
          <AlertDescription>{t("standard-parcel")}</AlertDescription>
        </Alert>
      )}

      {hasFreeReturn && (
        <Alert className="mt-4">
          <Undo2 className="size-4" />
          <AlertTitle>{t("free-30-days")}</AlertTitle>
        </Alert>
      )}

      <section
        aria-labelledby="payment-methods-title"
        className="w-full rounded-2xl border border-neutral-200 px-4 py-6 sm:px-6 sm:py-8 mt-4"
      >
        <div className="mb-6 text-center">
          <h2
            id="payment-methods-title"
            className="text-base font-semibold tracking-tight text-neutral-900 dark:text-neutral-100 sm:text-lg"
          >
            Paga como prefieras
          </h2>

          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400 sm:text-sm">
            Múltiples opciones de pago para tu comodidad
          </p>
        </div>

        <div className="grid grid-cols-3 gap-3">
          {paymentMethods.map(({ label, icon: Icon }) => (
            <div
              key={label}
              className="flex min-h-24 flex-col items-center justify-center gap-3 px-2 py-4 text-center"
            >
              <Icon
                aria-hidden="true"
                className="h-6 w-6 text-neutral-700 dark:text-neutral-300"
                strokeWidth={1.5}
              />

              <span className="text-xs font-medium leading-snug text-neutral-700 dark:text-neutral-300">
                {label}
              </span>
            </div>
          ))}
        </div>

        <p className="mt-5 text-xs text-neutral-400 dark:text-neutral-500">
          Opciones disponibles según el método de pago seleccionado
        </p>
      </section>
    </div>
  );
};
