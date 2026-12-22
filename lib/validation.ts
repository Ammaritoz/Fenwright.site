import { z } from "zod";

// The message is shown to the visitor as it is, so it is written for them.
export const unsubscribeSchema = z.object({
  email: z
    .string({ required_error: "Enter your email address.", invalid_type_error: "Enter your email address." })
    .trim()
    .toLowerCase()
    .email("That doesn't look like a valid email address."),
});
