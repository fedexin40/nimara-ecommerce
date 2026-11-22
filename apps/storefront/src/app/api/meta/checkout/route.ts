import { type NextRequest, NextResponse } from "next/server";

import { addToBag } from "@nimara/features/product-detail-page/shared/actions/add-to-bag.core";

import { clientEnvs } from "@/envs/client";
import { setCheckoutId } from "@/features/checkout/server";
import {
  revalidateLocalizedPath,
  revalidateTag,
} from "@/foundation/cache/cache";
import { getCurrentRegion } from "@/foundation/regions";
import { paths } from "@/foundation/routing/paths";
import { storefrontLogger } from "@/services/logging";
import { getServiceRegistry } from "@/services/registry";
import { getAccessToken } from "@/services/tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// app/api/meta/checkout/route.ts
// Los nombres de las variables de entorno son propios de este ejemplo.
const MAX_LINES = 50;
const MAX_QUANTITY = 99;

type Item = { catalogId: string; quantity: number };
type Line = { quantity: number, variantId: string; };
type SaleorError = { code: string; message: string | null };

function log(message: string, details: Record<string, unknown> = {}) {
  storefrontLogger.error(`[meta-checkout] ${message}`, details);
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {throw new Error(`Falta configurar ${name}`);}
  
return value;
}

function redirectTo(url: URL) {
  const response = NextResponse.redirect(url, 303);

  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  
return response;
}

function parseProducts(params: URLSearchParams): Item[] {
  const values = params.getAll("products");

  if (values.length !== 1 || !values[0] || values[0].length > 8192) {
    throw new Error("El enlace no contiene una lista de productos válida.");
  }
  // URLSearchParams ya decodifica %3A y %2C. No volver a decodificar.
  const entries = values[0].split(",");

  if (entries.length > MAX_LINES) {throw new Error("El carrito contiene demasiados artículos.");}
  const items = new Map<string, number>();

  for (const entry of entries) {
    const parts = entry.split(":");
    const catalogId = parts[0]?.trim();

    if (
      parts.length !== 2 ||
      !catalogId ||
      catalogId.length > 255 ||
      !/^[1-9]\d*$/.test(parts[1])
    ) {
      log("Se omitió una entrada con producto o cantidad no válidos.");
      continue;
    }
    const quantity = (items.get(catalogId) ?? 0) + Number(parts[1]);

    if (!Number.isSafeInteger(quantity) || quantity > MAX_QUANTITY) {
      log("Se omitió una cantidad que excede el límite.", { catalogId });
      continue;
    }
    items.set(catalogId, quantity);
  }
  
return Array.from(items, ([catalogId, quantity]) => ({
    catalogId,
    quantity,
  }));
}

async function saleor<T>(
  query: string,
  variables: Record<string, unknown>,
  deadline: number,
): Promise<T> {
  const remaining = deadline - Date.now();

  if (remaining <= 0) {throw new Error("Se alcanzó el tiempo máximo para preparar el carrito.");}
  // Operaciones públicas; no se requiere un token administrativo.
  const response = await fetch(requiredEnv("SALEOR_API_URL"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    cache: "no-store",
    signal: AbortSignal.timeout(Math.min(12000, remaining)),
  });

  if (!response.ok) {throw new Error(`Saleor HTTP ${response.status}`);}
  const result = (await response.json()) as {
    data?: T;
    errors?: { message: string }[];
  };

  if (result.errors?.length || !result.data) {throw new Error("La operación GraphQL no pudo completarse.");}
  
return result.data;
}

async function resolveLines(
  items: Item[],
  channel: string,
  deadline: number,
): Promise<Line[]> {
  if (!items.length) {return [];}
  // sku: el id del catálogo de Meta coincide con el SKU de Saleor.
  // variant-id: coincide con el id GraphQL completo de ProductVariant.
  const mode = requiredEnv("META_CATALOG_ID_TYPE");

  if (mode !== "sku" && mode !== "variant-id") {throw new Error("META_CATALOG_ID_TYPE no es válido.");}
  const ids = items.map(({ catalogId }) => catalogId);
  const data = await saleor<{
    productVariants: {
      edges: { node: { id: string; sku: string | null } }[];
      pageInfo: { hasNextPage: boolean };
    };
  }>(
    `
    query MetaVariants($channel: String!, $ids: [ID!], $filter: ProductVariantFilterInput) {
      productVariants(first: 100, channel: $channel, ids: $ids, filter: $filter) {
        edges { node { id sku } }
        pageInfo { hasNextPage }
      }
    }
  `,
    {
      channel,
      ...(mode === "sku" ? { filter: { sku: ids } } : { ids }),
    },
    deadline,
  );

  if (data.productVariants.pageInfo.hasNextPage) {throw new Error("La búsqueda de variantes devolvió demasiados resultados.");}
  const variants = new Map(
    data.productVariants.edges.map(({ node }) => [
      mode === "sku" ? node.sku : node.id,
      node.id,
    ]),
  );

  
return items.flatMap(({ catalogId, quantity }) => {
    const variantId = variants.get(catalogId);

    if (!variantId) {
      log("Se omitió un artículo no disponible en el catálogo.", { catalogId });
      
return [];
    }
    
return [{ variantId, quantity }];
  });
}

function preserveTracking(params: URLSearchParams, target: URL) {
  for (const [key, value] of params) {
    if (
      key === "fbclid" ||
      key === "cart_origin" ||
      /^utm_[a-z0-9_]+$/i.test(key)
    ) {
      target.searchParams.append(key, value);
    }
  }
}

// HEAD no debe crear carritos.
export async function HEAD() {
  return new NextResponse(null, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const storefrontUrl = clientEnvs.NEXT_PUBLIC_STOREFRONT_URL;
  const fallbackUrl = new URL(
    paths.home.asPath(),
    clientEnvs.NEXT_PUBLIC_STOREFRONT_URL,
  );

  preserveTracking(params, fallbackUrl);
  if (!params.has("products")) {
    log("No se recibieron productos.");
    
return redirectTo(fallbackUrl);
  }

  try {
    const items = parseProducts(params);
    const coupons = params.getAll("coupon");
    let coupon: string | undefined = coupons[0]?.trim();

    if (coupons.length > 1 || (coupon?.length ?? 0) > 255) {
      log("Se ignoró un parámetro de cupón no válido.");
      coupon = undefined;
    }
    const deadline = Date.now() + 45000;

    const channel = requiredEnv("SALEOR_CHANNEL_SLUG");
    const checkoutUrl = new URL(paths.checkout.asPath(), storefrontUrl);

    preserveTracking(params, checkoutUrl);

    const [services, region, accessToken] = await Promise.all([
      getServiceRegistry(),
      getCurrentRegion(),
      getAccessToken(),
    ]);
    const lines = await resolveLines(items, channel, deadline);
    // null inicia un carrito nuevo. Se pasa el id devuelto a las siguientes adiciones.
    let cartId: string | null = null;
    let addedProducts = 0;

    for (const { variantId, quantity } of lines) {
      if (Date.now() >= deadline) {
        log("Se detuvo la carga por tiempo máximo; se conserva lo agregado.");
        break;
      }
      try {
        const result: Awaited<ReturnType<typeof addToBag>> = await addToBag(
          services,
          { variantId, quantity, clientProductVendorId: null },
          {
            region,
            cartId,
            accessToken: accessToken ?? null,
            cacheTTL: { cart: services.config.cacheTTL.cart },
          },
        );

        if (!result.ok) {
          log("No se pudo agregar una variante; se continúa con las demás.", {
            variantId,
            quantity,
            errors: result.errors,
          });
          continue;
        }
        cartId = result.data.cartId;
        addedProducts += 1;
      } catch (error) {
        log("Falló la carga de una variante; se continúa con las demás.", {
          variantId,
          quantity,
          message: error instanceof Error ? error.message : "Error inesperado",
        });
      }
    }

    if (!cartId || addedProducts === 0) {
      log("No se pudo agregar ningún producto; se vuelve a la tienda.");
      
return redirectTo(fallbackUrl);
    }

    // Las promociones automáticas las calcula Saleor. Aquí solo se agrega el cupón recibido.
    if (coupon) {
      try {
        const applied = await saleor<{
          checkoutAddPromoCode: {
            checkout: { id: string } | null;
            errors: SaleorError[];
          };
        }>(
          `
          mutation MetaCheckoutCoupon($checkoutId: ID!, $promoCode: String!) {
            checkoutAddPromoCode(checkoutId: $checkoutId, promoCode: $promoCode) {
              checkout { id }
              errors { code message }
            }
          }
        `,
          { checkoutId: cartId, promoCode: coupon },
          deadline,
        );

        if (
          applied.checkoutAddPromoCode.errors.length ||
          !applied.checkoutAddPromoCode.checkout
        ) {
          log("No se pudo aplicar el cupón; se continúa sin él.", {
            errors: applied.checkoutAddPromoCode.errors,
          });
        }
      } catch (error) {
        log("Falló la aplicación del cupón; se continúa sin él.", {
          message: error instanceof Error ? error.message : "Error inesperado",
        });
      }
    }

    // Los mismos helpers que utiliza tu addToBagAction.
    await setCheckoutId({ checkoutId: cartId, vendorKey: null });
    try {
      revalidateTag(`CHECKOUT:${cartId}`, "max");
      await revalidateLocalizedPath(paths.cart.asPath());
    } catch (error) {
      log("No se pudo revalidar la caché; el carrito ya está preparado.", {
        message: error instanceof Error ? error.message : "Error inesperado",
      });
    }

    return redirectTo(checkoutUrl);
  } catch (error) {
    log("No se pudo preparar el carrito.", {
      message: error instanceof Error ? error.message : "Error inesperado",
    });
    
return redirectTo(fallbackUrl);
  }
}
