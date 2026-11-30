import type { z } from "zod";

export function parseRows<T>(items: readonly unknown[], schema: z.ZodType<T>, field: string) {
  const rows: { value: T; index: number }[] = [];
  let firstReason: string | undefined;
  for (const [index, item] of items.entries()) {
    const result = schema.safeParse(item);
    if (result.success) {
      rows.push({ value: result.data, index });
    } else if (firstReason === undefined) {
      const issue = result.error.issues[0];
      const path = [`${field}[${index}]`, ...issue.path].join(".");
      firstReason = `${path}: ${issue.message}`;
    }
  }
  const dropped = items.length - rows.length;
  const warning = dropped ? `dropped ${dropped} ${dropped === 1 ? "row" : "rows"}; first error at ${firstReason}` : undefined;
  return { rows, warning };
}
