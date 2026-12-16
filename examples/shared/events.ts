import { defineEvent } from "@meridian/events";
import { z } from "zod";

const OrderPlaced = z.object({
    id: z.string(),
    customerId: z.string(),
    total: z.number(),
    version: z.number().int().nonnegative(),
});

/** `state` mode: the highest `version` per order wins, whatever the arrival order. */
export const orderPlaced = defineEvent({
    type: "order.placed",
    mode: "state",
    schema: OrderPlaced,
    entity: (p) => ({ type: "order", id: p.id }),
    version: (p) => p.version,
});
