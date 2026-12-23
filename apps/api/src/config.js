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
      // Pasted values often come with spaces or quotes around them.
      .transform((v) => v.trim().replace(/^(['"])(.*)\1$/, '$2'))
      .superRefine((v, ctx) => {
        if (/^postgres(ql)?:\/\//.test(v)) return;
        ctx.addIssue({
          code: 'custom',
          message:
            v === ''
              ? 'DATABASE_URL is empty. On Railway, a ${{…}} reference that names no database becomes empty: set it with Add Reference → your database → DATABASE_URL'
              : v.includes('${{')
                ? 'DATABASE_URL still holds a ${{…}} reference that was not filled in. Check the database name in it'
                : // Only the first few letters, never the address itself (it holds the password).
                  `DATABASE_URL must start with postgres:// or postgresql:// (it starts with "${v.slice(0, 6).replace(/[^a-z:/]/gi, '?')}…")`,
        });
      }),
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
    // Cloudflare R2 for ID photos. All four, or none (then photos are kept in the database).
    R2_ACCOUNT_ID: z.string().optional(),
    R2_ACCESS_KEY_ID: z.string().optional(),
    R2_SECRET_ACCESS_KEY: z.string().optional(),
    R2_BUCKET: z.string().optional(),
    R2_ENDPOINT: z.url().optional(), // only for tests; normally built from the account id
    // The founder panel's login (Apka PG's own team). Both, or neither (then no founder login).
    FOUNDER_MOBILE: z
      .string()
      .transform((v) => v.replace(/[\s-]/g, ''))
      .transform((v) => (/^[6-9][0-9]{9}$/.test(v) ? `+91${v}` : v))
      .pipe(z.string().regex(/^\+91[6-9][0-9]{9}$/, 'FOUNDER_MOBILE must be a 10-digit Indian mobile number'))
      .optional(),
    FOUNDER_PASSWORD: z
      .string()
      .min(10, 'FOUNDER_PASSWORD must be at least 10 characters')
      .max(128)
      .optional(),
    FOUNDER_NAME: z.string().trim().min(1).max(80).default('Founder'),
    // Optional: where problem alerts go (a Discord, Slack or Telegram webhook address). Kept secret.
    ALERT_WEBHOOK_URL: z
      .string()
      .trim()
      .transform((v) => v.replace(/^(['"])(.*)\1$/, '$2'))
      .pipe(z.url({ protocol: /^https$/, error: 'ALERT_WEBHOOK_URL must be an https:// address' }))
      .optional()
      .or(z.literal('').transform(() => undefined)),
    // The app's own address, for links in alerts. Railway sets RAILWAY_PUBLIC_DOMAIN by itself.
    PUBLIC_URL: z.url().optional(),
    // The tenant app's address (its own Railway service), for the links owners send to tenants.
    TENANT_APP_URL: z
      .url({ protocol: /^https?$/, error: 'TENANT_APP_URL must be the tenant app address, like https://…' })
      .optional()
      .or(z.literal('').transform(() => undefined)),
    RAILWAY_PUBLIC_DOMAIN: z.string().optional(),
  })
  .superRefine((c, ctx) => {
    const r2 = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'];
    const given = r2.filter((k) => c[k]);
    if (given.length && given.length < r2.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['R2'],
        message: `set all of ${r2.join(', ')} or none (missing: ${r2.filter((k) => !c[k]).join(', ')})`,
      });
    }
    if (Boolean(c.FOUNDER_MOBILE) !== Boolean(c.FOUNDER_PASSWORD)) {
      ctx.addIssue({
        code: 'custom',
        path: ['FOUNDER'],
        message: 'set both FOUNDER_MOBILE and FOUNDER_PASSWORD, or neither',
      });
    }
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
    r2: c.R2_BUCKET
      ? Object.freeze({
          endpoint: c.R2_ENDPOINT || `https://${c.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
          bucket: c.R2_BUCKET,
          accessKeyId: c.R2_ACCESS_KEY_ID,
          secretAccessKey: c.R2_SECRET_ACCESS_KEY,
        })
      : null,
    founder: c.FOUNDER_MOBILE
      ? Object.freeze({ mobile: c.FOUNDER_MOBILE, password: c.FOUNDER_PASSWORD, name: c.FOUNDER_NAME })
      : null,
    alertWebhookUrl: c.ALERT_WEBHOOK_URL || null,
    publicUrl:
      c.PUBLIC_URL?.replace(/\/$/, '') ||
      (c.RAILWAY_PUBLIC_DOMAIN ? `https://${c.RAILWAY_PUBLIC_DOMAIN}` : null),
    tenantAppUrl: c.TENANT_APP_URL?.replace(/\/$/, '') || null,
    cookieSecure: c.COOKIE_SECURE ? c.COOKIE_SECURE === 'true' : c.NODE_ENV === 'production',
  });
}
