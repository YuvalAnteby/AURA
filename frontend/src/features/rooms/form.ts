import { z } from 'zod';

export const roomSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .refine((value) => Array.from(value).length <= 50),
  description: z
    .string()
    .trim()
    .refine((value) => Array.from(value).length <= 500),
});

/** Editable room fields before converting a cleared description to null. */
export type RoomFields = z.infer<typeof roomSchema>;
