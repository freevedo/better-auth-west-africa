import type { AuthContext } from "better-auth";

const MODEL = "smsCounter";

/** The table holding every Send Limit and Daily Cap count. Keys never contain a number or IP. */
export const counterSchema = {
  [MODEL]: {
    fields: {
      key: { type: "string", required: true, unique: true },
      count: { type: "number", required: true },
      expiresAt: { type: "number", bigint: true, required: true },
    },
  },
} as const;

type Row = { count: number; expiresAt: number | string };
type Adapter = AuthContext["adapter"];

/** When the counter stops refusing (ms since epoch), or null if it still has room. */
export async function fullUntil(adapter: Adapter, key: string, max: number) {
  const row = await adapter.findOne<Row>({ model: MODEL, where: [{ field: "key", value: key }] });
  if (!row) return null;
  const expiresAt = Number(row.expiresAt);
  return row.count >= max && expiresAt > Date.now() ? expiresAt : null;
}

/** The counter a use was counted in. Its expiry tells that window apart from a later one. */
export type Use = { key: string; count: number; expiresAt: number };

/**
 * Counts one use and returns it, or null when `max` is already reached. Each step is one
 * conditional write, so parallel requests can never pass `max` together.
 */
export async function countUse(
  adapter: Adapter,
  { key, max, expiresAt }: { key: string; max: number; expiresAt: number },
): Promise<Use | null> {
  const byKey = { field: "key", value: key };
  let failure: unknown = new Error("Could not update an SMS counter");
  // A lost race (the row appears, expires or is given back between two steps) is settled by a later
  // try. Each refund can cost the other callers one more try, hence the generous number.
  for (let attempt = 0; attempt < 20; attempt++) {
    const now = Date.now();
    const counted = await adapter.incrementOne<Row>({
      model: MODEL,
      where: [
        byKey,
        { field: "expiresAt", operator: "gt", value: now },
        { field: "count", operator: "lt", value: max },
      ],
      increment: { count: 1 },
    });
    if (counted) return { key, count: counted.count, expiresAt: Number(counted.expiresAt) };

    const restarted = await adapter.incrementOne<Row>({
      model: MODEL,
      where: [byKey, { field: "expiresAt", operator: "lte", value: now }],
      increment: {},
      set: { count: 1, expiresAt },
    });
    if (restarted) return { key, count: 1, expiresAt };

    if (await fullUntil(adapter, key, max)) return null;

    try {
      await adapter.create({ model: MODEL, data: { key, count: 1, expiresAt } });
      return { key, count: 1, expiresAt };
    } catch (error) {
      // Usually another insert won. A refund may already have deleted its row, so always retry.
      failure = error;
    }
  }
  throw failure;
}

/**
 * Gives back one use, unless its window is gone. A window left empty is deleted, so that the next
 * use gets a full one and not what remains of this one. Two overlapping refunds can leave a row at
 * 0 until its window ends, which passes no limit; not the cooldown, as its max is 1.
 */
export async function giveBackUse(adapter: Adapter, { key, expiresAt }: Use) {
  const sameWindow = [
    { field: "key", value: key },
    { field: "expiresAt", value: expiresAt },
  ];
  const deleted = await adapter.deleteMany({
    model: MODEL,
    where: [...sameWindow, { field: "count", operator: "lte", value: 1 }],
  });
  if (deleted) return;
  await adapter.incrementOne({
    model: MODEL,
    where: [...sameWindow, { field: "count", operator: "gt", value: 0 }],
    increment: { count: -1 },
  });
}

export async function deleteExpiredCounters(adapter: Adapter) {
  await adapter.deleteMany({
    model: MODEL,
    where: [{ field: "expiresAt", operator: "lte", value: Date.now() }],
  });
}
