import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { sessionIsCurrent } from './authSession.js';
import { readAll } from './readAll.js';
import { adminLiveTables } from '../../shared/adminLiveTables.mjs';
import { potentialMatchGroups } from '../../shared/potentialMatchGroups.mjs';

export async function notificationSnapshot(db) {
  const [lost, found, messages] = await Promise.all([
    readAll(db.from('lost_items').select('id,status').order('id')),
    readAll(db.from('found_items').select('id,status').order('id')),
    readAll(db.from('messages').select('id,conversation_id').eq('sender', 'user').order('id')),
  ]);
  let potential = [];
  if ([...lost, ...found].some(row => row.status === 'potential_match')) {
    const [logs, matches] = await Promise.all([
      readAll(db.from('activity_logs').select('id,action,details,timestamp').in('action', ['match', 'unmatch']).order('id')),
      readAll(db.from('matches').select('id,lost_item_id,found_item_id,status').in('status', ['confirmed', 'matched', 'potential_match']).order('id')),
    ]);
    potential = potentialMatchGroups(lost, found, logs, matches);
  }
  return { lost, found, messages, potential };
}

// One database subscription for all connected admin browsers. Only invalidations
// cross the stream; clients fetch data through the authenticated snapshot route.
export function createNotificationRouter(db, { jwtSecret = process.env.JWT_SECRET } = {}) {
  const router = Router();
  const clients = new Set();
  let channel, sequence = 0;
  const broadcast = table => {
    for (const response of clients) response.write('data: ' + JSON.stringify({ table }) + '\n\n');
  };
  router.use(async (req, res, next) => {
    try {
      if (!jwtSecret) return res.status(503).json({ error: 'Server sessions are not configured.' });
      const token = req.headers.authorization?.split(' ')[1];
      if (!token) return res.status(401).json({ error: 'Sign in required' });
      const claims = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
      const { data: user, error } = await db.from('users').select('role,status,session_version').eq('id', claims.id).single();
      if (error) return res.status(503).json({ error: 'Unable to verify notification access' });
      if (user && !sessionIsCurrent(claims, user)) return res.status(401).json({ error: 'Please sign in again.' });
      if (!user || !['admin', 'superadmin'].includes(user.role) || user.status !== 'active') {
        return res.status(403).json({ error: 'Administrator access required' });
      }
      next();
    } catch { res.status(401).json({ error: 'Invalid token' }); }
  });
  router.get('/', async (_req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await notificationSnapshot(db)); }
    catch { res.status(503).json({ error: 'Unable to load notifications' }); }
  });
  router.get('/stream', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    clients.add(res);
    if (!channel) {
      channel = db.channel('admin-notification-events:' + ++sequence);
      for (const table of adminLiveTables) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => broadcast(table));
      }
      channel.subscribe(status => {
        if (status === 'SUBSCRIBED') broadcast('all');
      });
    }
    res.write('data: {"table":"all"}\n\n');
    const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 20000);
    res.on('close', () => {
      clearInterval(heartbeat);
      clients.delete(res);
      if (!clients.size && channel) {
        const previous = channel;
        channel = null;
        void db.removeChannel(previous);
      }
    });
  });
  return router;
}
