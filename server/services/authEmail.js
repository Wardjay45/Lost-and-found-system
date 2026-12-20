import nodemailer from 'nodemailer';
import { readFileSync } from 'node:fs';

const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const logoPath = new URL('../../web/public/logo.png', import.meta.url);

export function authEmailTemplate({ purpose, code }) {
  const registration = purpose === 'registration';
  const title = registration ? 'Verify your school email' : 'Reset your app password';
  const instruction = registration ? 'Enter this code in Lost & Found to finish creating your account.' : 'Enter this code in Lost & Found with your new password. This changes your app password only; your school Google password stays the same.';
  const text = `Lost & Found\n${title}\n\n${instruction}\n\n${code}\n\nThis code expires in 10 minutes and can be used once. Never share it.\nIf you did not request this, you can ignore this email.\n\nLost & Found | Report. Track. Recover.`;
  const html = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:24px 12px;background:#eef2ff;font-family:Arial,sans-serif;color:#172033"><table role="presentation" style="width:100%;max-width:560px;margin:auto;background:white;border-radius:20px;border:1px solid #d9e1ec"><tr><td style="padding:32px 24px"><img src="cid:lost-found-logo" alt="Lost and Found logo" width="64" height="64" style="display:block;margin-bottom:16px"><p style="color:#4338ca;font-weight:bold">LOST &amp; FOUND</p><h1 style="font-size:24px;line-height:1.3">${title}</h1><p style="line-height:1.6">${instruction}</p><p style="background:#eef2ff;padding:20px 12px;text-align:center;font-size:32px;letter-spacing:6px;font-weight:bold;color:#3730a3;border-radius:12px">${escapeHtml(code)}</p><p style="line-height:1.6">This code expires in <strong>10 minutes</strong> and can be used once. Never share it.</p><p style="line-height:1.6;color:#526278">If you did not request this, you can ignore this email.</p><hr style="border:0;border-top:1px solid #d9e1ec;margin:24px 0"><p style="font-size:12px;color:#526278">Lost &amp; Found &middot; Report. Track. Recover.</p></td></tr></table></body></html>`;
  return { subject: `Lost & Found - ${title}`, text, html };
}

export function createAuthEmailSender({ user = process.env.GMAIL_USER, appPassword = process.env.GMAIL_APP_PASSWORD, transport } = {}) {
  if (!user || !appPassword) throw Object.assign(new Error('Email delivery is not configured. Please contact the administrator.'), { status: 503 });
  const mailer = transport || nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user, pass: appPassword.replace(/\s/g, '') }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    disableFileAccess: true, disableUrlAccess: true });
  return async ({ email, purpose, code }) => {
    const content = authEmailTemplate({ purpose, code });
    const sent = await mailer.sendMail({ from: { name: 'Lost & Found', address: user }, to: email, ...content,
      attachments: [{ filename: 'logo.png', content: readFileSync(logoPath), cid: 'lost-found-logo' }],
      disableFileAccess: true, disableUrlAccess: true });
    if (!sent.accepted?.some(address => String(address).toLowerCase() === email.toLowerCase())) throw new Error('Email was not accepted.');
  };
}
