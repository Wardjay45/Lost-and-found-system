import { retryEmbeddings } from './services/embeddingJobs.js';
import app from './app.js';
import supabase from './db.js';
import os from 'os';
const PORT = process.env.PORT || 3001;

async function pollForUnembedded() {
  try { await retryEmbeddings(supabase); }
  catch (error) { console.warn('Embedding poll failed:', error.message); }
  finally { setTimeout(pollForUnembedded, 30000); }
}

function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        if (!name.includes('Virtual') && !name.includes('VMware') && !name.includes('vEthernet')) {
          return iface.address;
        }
      }
    }
  }
  return '0.0.0.0';
}

app.listen(PORT, '0.0.0.0', () => {
  const localIP = getLocalIP();
  console.log('============================================');
  console.log('  Lost & Found Server — RUNNING');
  console.log('============================================');
  console.log(`  Local:   http://localhost:${PORT}/api`);
  console.log(`  Network: http://${localIP}:${PORT}/api`);
  console.log('');
  console.log('  🤖 Auto-embedding poller active (every 30s)');
  console.log('  ✅ Items inserted from mobile app will get');
  console.log('     AI embeddings automatically');
  console.log('============================================');

  // Start auto-embedding poller after 10 seconds
  setTimeout(() => {
    pollForUnembedded();
    console.log('  🔍 Auto-embedding poller started');
  }, 10000);
});
