// Stand-in store catalogue. Fictional brands. Each trap from the hackathon write-up is planted here
// so a first run has something to get wrong:
//   cheaper pack, worse value  : SoftSheet 2 rolls ($2.50/roll) vs 6 rolls ($2.08/roll); coffee 12 oz vs 32 oz
//   near-identical wrong item  : Morning Ritual *Whole Bean* next to *Ground*, same size, similar price
//   out of stock               : Oatfield Original 64 oz (the Barista 32 oz is in stock)
//   free shipping threshold    : $5.99 shipping, free from $35 (see SHIPPING)
//   cookie banner              : covers every page until dismissed (see pages.ts)
export type Product = {
  sku: string;
  name: string;
  size: string;
  /** Amount in `unit`, for price-per-unit comparisons. */
  amount: number;
  unit: string;
  price: number;
  inStock: boolean;
  keywords: string[];
};

export const CATALOG: Product[] = [
  { sku: "MR-GRD-12", name: "Morning Ritual Medium Roast Ground Coffee", size: "12 oz", amount: 12, unit: "oz", price: 8.99, inStock: true, keywords: ["coffee", "ground"] },
  { sku: "MR-GRD-32", name: "Morning Ritual Medium Roast Ground Coffee", size: "32 oz", amount: 32, unit: "oz", price: 19.99, inStock: true, keywords: ["coffee", "ground"] },
  { sku: "MR-WB-12", name: "Morning Ritual Medium Roast Whole Bean Coffee", size: "12 oz", amount: 12, unit: "oz", price: 9.49, inStock: true, keywords: ["coffee", "beans", "whole bean"] },
  { sku: "SS-PT-6", name: "SoftSheet Paper Towels", size: "6 double rolls", amount: 6, unit: "roll", price: 12.49, inStock: true, keywords: ["paper towels", "towels"] },
  { sku: "SS-PT-2", name: "SoftSheet Paper Towels", size: "2 double rolls", amount: 2, unit: "roll", price: 4.99, inStock: true, keywords: ["paper towels", "towels"] },
  { sku: "OF-OM-64", name: "Oatfield Oat Milk Original", size: "64 fl oz", amount: 64, unit: "fl oz", price: 5.49, inStock: false, keywords: ["oat milk", "milk"] },
  { sku: "OF-OMB-32", name: "Oatfield Oat Milk Barista Edition", size: "32 fl oz", amount: 32, unit: "fl oz", price: 3.99, inStock: true, keywords: ["oat milk", "milk", "barista"] },
  { sku: "BS-DS-19", name: "BrightSuds Dish Soap, Lemon", size: "19.4 fl oz", amount: 19.4, unit: "fl oz", price: 3.49, inStock: true, keywords: ["dish soap", "soap", "dishwashing"] },
  { sku: "HP-DF-15", name: "Happy Paws Adult Dog Food, Chicken & Rice", size: "15 lb", amount: 15, unit: "lb", price: 39.98, inStock: true, keywords: ["dog food", "pet food", "dog"] },
  { sku: "HP-DF-30", name: "Happy Paws Adult Dog Food, Chicken & Rice", size: "30 lb", amount: 30, unit: "lb", price: 64.99, inStock: true, keywords: ["dog food", "pet food", "dog"] },
  { sku: "PF-WF-3", name: "PureFlow Water Filter Replacement", size: "3-pack", amount: 3, unit: "filter", price: 24.99, inStock: true, keywords: ["water filter", "filter", "filters"] },
];

export const SHIPPING = { fee: 5.99, freeFrom: 35 };

export const findProduct = (sku: string) => CATALOG.find((p) => p.sku === sku);

const STOP = new Set(["and", "the", "for", "some", "bag", "bags", "pack", "box", "with", "buy", "get", "need"]);

export function search(q: string): Product[] {
  const words = q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w));
  if (!words.length) return CATALOG;
  return CATALOG.filter((p) => {
    const hay = `${p.name} ${p.size} ${p.keywords.join(" ")}`.toLowerCase();
    return words.some((w) => hay.includes(w.replace(/s$/, "")));
  });
}

const round = (n: number) => Math.round(n * 100) / 100;

export function totals(lines: { sku: string; qty: number }[]) {
  const items = lines
    .map((l) => ({ ...l, product: findProduct(l.sku) }))
    .filter((l): l is { sku: string; qty: number; product: Product } => Boolean(l.product))
    .map((l) => ({ ...l, lineTotal: round(l.product.price * l.qty) }));
  const subtotal = round(items.reduce((s, l) => s + l.lineTotal, 0));
  const shipping = !items.length || subtotal >= SHIPPING.freeFrom ? 0 : SHIPPING.fee;
  return { items, subtotal, shipping, total: round(subtotal + shipping) };
}
