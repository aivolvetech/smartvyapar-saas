import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

export const uuidSchema = z.string().uuid();

export function validateInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new BadRequestException('Invalid request payload');
  }
  return result.data;
}
