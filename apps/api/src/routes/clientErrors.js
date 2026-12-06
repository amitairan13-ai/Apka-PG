// Errors from people's browsers (a screen that crashed), sent by the app itself. Anyone may send
// one, signed in or not, so each internet address may send only a few, and only short text.
import express from 'express';
import { z } from 'zod';
import { validate } from '../http/validate.js';

const WINDOW = 10 * 60 * 1000;
const PER_IP = 30;

const body = z.object({
  message: z.string().trim().min(1).max(1000),
  place: z.string().max(400).default(''),
  stack: z.string().max(8000).default(''),
});

export function clientErrorRoutes({ problems }) {
  const r = express.Router();
  const seen = new Map(); // ip → { start, n }

  r.post('/', validate({ body }), (req, res) => {
    const now = Date.now();
    if (seen.size > 10_000) seen.clear(); // never grows without end
    const s = seen.get(req.ip);
    if (!s || now - s.start > WINDOW) seen.set(req.ip, { start: now, n: 1 });
    else if (++s.n > PER_IP) return res.status(204).end(); // quietly ignored
    const b = req.valid.body;
    problems.record({ source: 'browser', message: b.message, place: b.place, stack: b.stack });
    res.status(204).end();
  });

  return r;
}
