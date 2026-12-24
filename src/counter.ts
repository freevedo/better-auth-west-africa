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

/**
 * Counts one use and returns the new count, or null when `max` is already reached. Each step is one
 * conditional write, so parallel requests can never pass `max` together.
 */
export async function countUse(
  adapter: Adapter,
  { key, max, expiresAt }: { key: string; max: number; expiresAt: number },
): Promise<number | null> {
  const byKey = { field: "key", value: key };
  // A lost race (the row appears or expires between two steps) is settled by the next try.
  for (let attempt = 0; attempt < 5; attempt++) {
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
    if (counted) return counted.count;

    const restarted = await adapter.incrementOne<Row>({
      model: MODEL,
      where: [byKey, { field: "expiresAt", operator: "lte", value: now }],
      increment: {},
      set: { count: 1, expiresAt },
    });
    if (restarted) return 1;

    if (await fullUntil(adapter, key, max)) return null;

    try {
      await adapter.create({ model: MODEL, data: { key, count: 1, expiresAt } });
      return 1;
    } catch (error) {
      const exists = await adapter.findOne({ model: MODEL, where: [byKey] });
      if (!exists) throw error;
    }
  }
  throw new Error("Could not update an SMS counter");
}

export async function deleteExpiredCounters(adapter: Adapter) {
  await adapter.deleteMany({
    model: MODEL,
    where: [{ field: "expiresAt", operator: "lte", value: Date.now() }],
  });
}
