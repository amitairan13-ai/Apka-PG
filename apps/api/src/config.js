// Reads settings from environment variables once, at startup.
// A missing or unsafe value stops the server with a clear message instead of failing later.
import { z } from 'zod';

const boolText = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z
      .string({ error: 'DATABASE_URL is required (the PostgreSQL connection address)' })
      .regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must start with postgres:// or postgresql://'),
    DATABASE_SSL: boolText,
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    JWT_SECRET: z
      .string({ error: 'JWT_SECRET is required (at least 32 random characters)' })
      .min(32, 'JWT_SECRET must be at least 32 characters'),
    WEB_DIST: z.string().optional(),
    // Send the sign-in cookie only over HTTPS. On by default in production.
    COOKIE_SECURE: z.enum(['true', 'false']).optional(),
    // New owner sign-ups allowed per internet address per hour (stops spam accounts).
    SIGNUPS_PER_IP_PER_HOUR: z.coerce.number().int().min(1).max(100000).default(10),
  })
  .superRefine((c, ctx) => {
    if (c.NODE_ENV === 'production' && /change-me/i.test(c.JWT_SECRET)) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_SECRET'],
        message: 'JWT_SECRET is still the example value',
      });
    }
  });

export class ConfigError extends Error {}

/** Returns a frozen config object, or throws ConfigError listing every problem. */
export function loadConfig(env = process.env) {
  const r = schema.safeParse(env);
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  - ${i.path.join('.') || 'config'}: ${i.message}`);
    throw new ConfigError(`Invalid server settings:\n${lines.join('\n')}`);
  }
  const c = r.data;
  return Object.freeze({
    env: c.NODE_ENV,
    isProd: c.NODE_ENV === 'production',
    port: c.PORT,
    databaseUrl: c.DATABASE_URL,
    databaseSsl: c.DATABASE_SSL,
    databasePoolMax: c.DATABASE_POOL_MAX,
    jwtSecret: c.JWT_SECRET,
    webDist: c.WEB_DIST,
    signupsPerIpPerHour: c.SIGNUPS_PER_IP_PER_HOUR,
    cookieSecure: c.COOKIE_SECURE ? c.COOKIE_SECURE === 'true' : c.NODE_ENV === 'production',
  });
}
