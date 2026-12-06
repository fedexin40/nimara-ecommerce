"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { ExpressCheckout } from "./express-checkout";

type CartData = {
  amount: number;
  cartVersion?: string | number;
  checkoutId: string;
  currency: string;
  disabled?: boolean;
  isDark?: boolean;
};

type ExpressCheckoutContextValue = {
  setCart: (cart: CartData | null) => void;
  setContainer: (container: HTMLDivElement | null) => void;
};

const ExpressCheckoutContext =
  createContext<ExpressCheckoutContextValue | null>(null);

export function ExpressCheckoutProvider({ children }: { children: ReactNode }) {
  const [cart, setCart] = useState<CartData | null>(null);

  const [container, setContainer] = useState<HTMLDivElement | null>(null);

  const [fallbackContainer, setFallbackContainer] =
    useState<HTMLDivElement | null>(null);

  const updateCart = useCallback((data: CartData | null) => {
    setCart(data);
  }, []);

  const updateContainer = useCallback((element: HTMLDivElement | null) => {
    setContainer(element);
  }, []);

  const visible = Boolean(container && cart?.checkoutId && cart.amount > 0);

  const portalContainer = container ?? fallbackContainer;

  return (
    <ExpressCheckoutContext.Provider
      value={{
        setCart: updateCart,
        setContainer: updateContainer,
      }}
    >
      <div className="flex w-full min-w-0 flex-col">
        {children}

        {/* Contenedor alternativo cuando no estamos en el carrito */}
        <div
          ref={setFallbackContainer}
          inert
          aria-hidden="true"
          className="pointer-events-none fixed left-0 top-0 w-full max-w-md opacity-0"
        />

        {/* Renderizar Express Checkout en el contenedor registrado */}
        {portalContainer &&
          createPortal(
            <div
              inert={!visible}
              aria-hidden={!visible}
              className={
                visible
                  ? "relative w-full min-w-0"
                  : "pointer-events-none fixed left-0 top-0 w-full max-w-md opacity-0"
              }
            >
              <ExpressCheckout
                checkoutId={cart?.checkoutId ?? null}
                amount={cart?.amount ?? 0}
                currency={cart?.currency ?? "MXN"}
                isDark={cart?.isDark ?? false}
                disabled={cart?.disabled ?? false}
                cartVersion={cart?.cartVersion}
                visible={visible}
                debug={false}
              />
            </div>,
            portalContainer,
          )}
      </div>
    </ExpressCheckoutContext.Provider>
  );
}

export function ExpressCheckoutCart({
  checkoutId,
  amount,
  currency,
  isDark = false,
  disabled = false,
  cartVersion,
}: CartData) {
  const context = useContext(ExpressCheckoutContext);

  if (!context) {
    throw new Error("ExpressCheckoutCart requiere ExpressCheckoutProvider.");
  }

  const { setCart, setContainer } = context;

  useLayoutEffect(() => {
    setCart({
      checkoutId,
      amount,
      currency,
      isDark,
      disabled,
      cartVersion,
    });
  }, [checkoutId, amount, currency, isDark, disabled, cartVersion, setCart]);

  // Limpiar el carrito únicamente al desmontar el componente.
  useLayoutEffect(() => {
    return () => {
      setCart(null);
    };
  }, [setCart]);

  // Contenedor donde se renderizarán los botones de Stripe.
  return <div ref={setContainer} className="w-full" />;
}
