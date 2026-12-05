// Checks request input against a zod schema before the handler runs.
// Bad input is answered with 400 and a list of field problems; the handler only sees clean data.
import { AppError } from './errors.js';

/** @param {{ body?: import('zod').ZodType, query?: import('zod').ZodType, params?: import('zod').ZodType }} schemas */
export function validate(schemas) {
  return (req, _res, next) => {
    const clean = {};
    const fields = [];
    for (const part of ['params', 'query', 'body']) {
      const schema = schemas[part];
      if (!schema) continue;
      const r = schema.safeParse(req[part] ?? {});
      if (r.success) clean[part] = r.data;
      else
        for (const i of r.error.issues)
          fields.push({ field: [part, ...i.path].join('.'), message: i.message });
    }
    if (fields.length)
      return next(new AppError(400, 'VALIDATION', 'Please check the highlighted fields', { fields }));
    req.valid = clean;
    return next();
  };
}
