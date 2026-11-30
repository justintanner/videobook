import { z } from "zod";

export const optionalString = z.string().nullish().transform((value) => value ?? undefined);
export const optionalCount = z.number().nonnegative().nullish().transform((value) => value ?? undefined);
