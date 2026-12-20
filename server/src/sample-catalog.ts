import { randomUUID } from "node:crypto";
import { dishes, outlets, type Shop, type MenuItem } from "@qless/shared";

export function sampleShop(
  index: number,
  ownerId: string,
  kitchen: string[] = [],
) {
  const { name, code, capacity, foods } = outlets[index];
  const shop: Shop = {
    _id: randomUUID(),
    name,
    code,
    ownerId,
    kitchen,
    openMinute: 0,
    closeMinute: 1440,
    staffCount: 5,
    ordersPerSlot: capacity / 5,
    averageBasketWeight: 5,
    minThroughput: 10,
    maxThroughput: 100,
    throughput: capacity,
    learningSince: Date.now(),
    paused: false,
    revision: 0,
    reductions: {},
    boosts: {},
  };
  const menu: MenuItem[] = foods.map((n, i) => {
    const [name, category, description, price, prepWeight] = dishes[n];
    return {
      _id: randomUUID(),
      shopId: shop._id,
      name,
      category,
      description,
      pricePaise: (price + (i > 1 ? index * 5 : 0)) * 100,
      prepWeight,
      available: !(index === 1 && i === 3),
    };
  });
  return { shop, menu };
}
