import { Router } from 'express';
import { createClient } from '@supabase/supabase-js';
import { createEmailAuthService } from '../services/emailAuth.js';
import { createAuthEmailSender } from '../services/authEmail.js';

export function createEmailAuthRouter(getService = configuredService) {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const handle = method => async (req, res) => {
    try { res.json(await getService()[method](req.body)); }
    catch (error) {
      if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
      res.status(error.status || 503).json({ error: error.status ? error.message : 'Email authentication is temporarily unavailable. Please try again.',
        ...(error.retryAfter ? { retry_after: error.retryAfter } : {}) });
    }
  };
  router.post('/email/verify', handle('verifyRegistration'));
  router.post('/email/resend', handle('resend'));
  router.post('/password/forgot', handle('requestPasswordReset'));
  router.post('/password/reset', handle('resetPassword'));
  return router;
}
let service;
function configuredService() {
  if (!service) {
    // Fail consistently for every reset email if sender setup is missing.
    const sendEmail = createAuthEmailSender();
    const client = process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
      ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
    service = createEmailAuthService({ client, jwtSecret: process.env.JWT_SECRET,
      codeSecret: process.env.EMAIL_CODE_SECRET || process.env.JWT_SECRET,
      sendEmail });
  }
  return service;
}
export default createEmailAuthRouter();
