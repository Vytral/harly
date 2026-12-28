import { z } from "zod";

/** A query parameter that may repeat: `?stage=a&stage=b`. Values are OR'ed. */
export const repeated = <T extends z.ZodType>(value: T) => z.array(value).min(1).max(50).optional();

export const queryFlag = z.enum(["true", "false"]).optional();
