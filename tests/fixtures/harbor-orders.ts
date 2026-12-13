// The ten past orders the team's store (Harbor Store) ships with for the ajoss test account, as its
// /account/orders page lists them. Used by the prediction tests and `npm run restock:eval -- --fixture`.
import type { NeedInfo, PastOrder } from "@/lib/store";

const order = (number: string, date: string, items: [string, number][]): PastOrder => ({
  storeId: "harbor-store",
  store: "Harbor Store",
  number,
  date,
  items: items.map(([name, unitPrice]) => ({ name, qty: 1, unitPrice })),
  source: "store",
});

export const harborOrders: PastOrder[] = [
  order("20048291", "2026-12-02", [
    ["Harbor Paper Towels, 2 Rolls", 5.97],
    ["Field & Pantry Whole Milk, 1 Gallon", 3.48],
    ["Field & Pantry Large Eggs, 12 Count", 2.79],
    ["Harbor White Sandwich Bread, 20 oz", 1.68],
    ["Sunny Vine Tomatoes, 1 lb", 2.49],
    ["Field & Pantry Yellow Onions, 3 lb", 1.99],
    ["Island Silken Tofu, 16 oz", 2.29],
    ["River Bakery French Baguette", 1.99],
    ["Harbor Green Onions, 1 Bunch", 1.49],
    ["Sunny Baby Potatoes, 1.5 lb", 3.49],
  ]),
  order("20048110", "2026-11-21", [
    ["ClearDay Paper Towels, 6 Triple Rolls", 14.87],
    ["Sunny Cherry Tomatoes, 1 Pint", 3.49],
    ["Stone Oven Sourdough Loaf", 4.49],
    ["Sunny Oat Unsweetened Oat Milk, 64 oz", 4.49],
    ["Gold Yolk Organic Eggs, 12 Count", 5.99],
    ["Sunny Sweet Onions, 2 lb", 2.99],
  ]),
  order("20047902", "2026-11-08", [
    ["Daybreak Nightstand Lamp", 18.97],
    ["SoftFold Select Paper Towels, 6 Rolls", 9.99],
    ["Harbor Cara Cara Oranges, 3 lb", 5.99],
    ["Gold Yolk Yukon Gold Potatoes, 3 lb", 4.99],
    ["Millhouse Whole Wheat Bread, 20 oz", 2.49],
  ]),
  order("20047644", "2026-10-25", [
    ["Lumen Brass Desk Lamp", 34.97],
    ["Harbor Red Onions, 2 lb", 2.49],
    ["Garden Beefsteak Tomatoes, 2 Count", 2.79],
    ["Harbor Roma Tomatoes, 2 lb", 2.98],
    ["Harbor White Sandwich Bread, 20 oz", 1.68],
  ]),
  order("20047418", "2026-10-11", [
    ["Harbor Saucepan, 3 qt", 18.97],
    ["Oakline Wooden Spoon Set", 14.97],
    ["Harbor Locking Tongs", 9.97],
    ["Meadow Lane 2% Milk, 1 Gallon", 3.28],
    ["Pasture Hill Brown Eggs, 12 Count", 4.29],
  ]),
  order("20047155", "2026-09-27", [
    ["Harbor Stainless Stock Pot, 12 qt", 29.97],
    ["Cozyknit Bed Pillows, 2 Pack", 19.97],
    ["Sunny Mandarin Oranges, 2 lb", 3.99],
  ]),
  order("20046901", "2026-09-14", [
    ["BrightWash Nonstick Skillet, 12 inch", 19.97],
    ["Cozyknit Down Alternative Pillow", 29.97],
    ["Harbor Balloon Whisk", 8.97],
    ["Garden Blood Oranges, 2 lb", 5.49],
  ]),
  order("20046620", "2026-08-30", [
    ["Lumen Ceramic Table Lamp", 24.97],
    ["Harbor Frying Pan, 10 inch", 24.97],
    ["Hearth Throw Pillow, 18 inch", 14.97],
  ]),
  order("20046388", "2026-08-12", [
    ["Harbor Saute Pan, 4 qt", 27.97],
    ["Meadow Lane Large Eggs, 18 Count", 4.89],
    ["Field & Pantry Russet Potatoes, 5 lb", 3.99],
    ["Cocoa Barn Chocolate Milk, Half Gallon", 2.99],
    ["Sunny Navel Oranges, 4 lb", 4.99],
  ]),
  order("20046012", "2026-07-28", [
    ["Oakline Cast Iron Skillet, 12 inch", 34.97],
    ["Harbor Saute Pan, 4 qt", 27.97],
    ["Harbor Balloon Whisk", 8.97],
  ]),
];

const groups: Record<string, string[]> = {
  "paper towels": ["Harbor Paper Towels, 2 Rolls", "ClearDay Paper Towels, 6 Triple Rolls", "SoftFold Select Paper Towels, 6 Rolls"],
  milk: ["Field & Pantry Whole Milk, 1 Gallon", "Sunny Oat Unsweetened Oat Milk, 64 oz", "Meadow Lane 2% Milk, 1 Gallon", "Cocoa Barn Chocolate Milk, Half Gallon"],
  eggs: ["Field & Pantry Large Eggs, 12 Count", "Gold Yolk Organic Eggs, 12 Count", "Pasture Hill Brown Eggs, 12 Count", "Meadow Lane Large Eggs, 18 Count"],
  bread: ["Harbor White Sandwich Bread, 20 oz", "River Bakery French Baguette", "Stone Oven Sourdough Loaf", "Millhouse Whole Wheat Bread, 20 oz"],
  tomatoes: ["Sunny Vine Tomatoes, 1 lb", "Sunny Cherry Tomatoes, 1 Pint", "Garden Beefsteak Tomatoes, 2 Count", "Harbor Roma Tomatoes, 2 lb"],
  onions: ["Field & Pantry Yellow Onions, 3 lb", "Harbor Green Onions, 1 Bunch", "Sunny Sweet Onions, 2 lb", "Harbor Red Onions, 2 lb"],
  potatoes: ["Sunny Baby Potatoes, 1.5 lb", "Gold Yolk Yukon Gold Potatoes, 3 lb", "Field & Pantry Russet Potatoes, 5 lb"],
  oranges: ["Harbor Cara Cara Oranges, 3 lb", "Sunny Mandarin Oranges, 2 lb", "Garden Blood Oranges, 2 lb", "Sunny Navel Oranges, 4 lb"],
  tofu: ["Island Silken Tofu, 16 oz"],
};
const durable = [
  "Daybreak Nightstand Lamp", "Lumen Brass Desk Lamp", "Lumen Ceramic Table Lamp", "Harbor Saucepan, 3 qt", "Oakline Wooden Spoon Set",
  "Harbor Locking Tongs", "Harbor Stainless Stock Pot, 12 qt", "Cozyknit Bed Pillows, 2 Pack", "BrightWash Nonstick Skillet, 12 inch",
  "Cozyknit Down Alternative Pillow", "Harbor Balloon Whisk", "Harbor Frying Pan, 10 inch", "Hearth Throw Pillow, 18 inch",
  "Harbor Saute Pan, 4 qt", "Oakline Cast Iron Skillet, 12 inch",
];

/** What the model should answer for these products (keys are lower case, as lib/shop/needs.ts stores them). */
export const harborNeeds: Record<string, NeedInfo> = {
  ...Object.fromEntries(Object.entries(groups).flatMap(([need, names]) => names.map((n) => [n.toLowerCase(), { need, consumable: true }]))),
  ...Object.fromEntries(durable.map((n) => [n.toLowerCase(), { need: n.toLowerCase().split(",")[0], consumable: false }])),
};
