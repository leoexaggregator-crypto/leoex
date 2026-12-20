/**
 * Runs the API on several CPU cores.
 *
 * One Node process uses one core; this server has eight. The primary forks
 * API_WORKERS copies of main.js, which share port 3000 (the primary hands each
 * new connection to the next worker), and restarts any that die.
 *
 * Background loops must run exactly once: worker 0 keeps the carrier sync and
 * the WhatsApp dispatcher, the others have them switched off. Each worker gets
 * its own slice of the database pool so the total stays under Postgres's
 * max_connections. Rate limits that must hold across workers live in nginx
 * (0.leoex-ratelimit.conf); the in-app throttle is per worker.
 *
 *   node --env-file=… dist/cluster.js      (API_WORKERS, default 6)
 */
import cluster from 'node:cluster';
import { availableParallelism } from 'node:os';

const WORKERS = Math.max(1, Math.min(Number(process.env.API_WORKERS ?? 6) || 6, availableParallelism()));
const POOL_PER_WORKER = Number(process.env.DB_POOL_PER_WORKER ?? 12);

function withPool(url: string | undefined): string | undefined {
  if (!url) return url;
  return /connection_limit=\d+/.test(url)
    ? url.replace(/connection_limit=\d+/, `connection_limit=${POOL_PER_WORKER}`)
    : `${url}${url.includes('?') ? '&' : '?'}connection_limit=${POOL_PER_WORKER}`;
}

if (cluster.isPrimary) {
  const slots = new Map<number, number>(); // worker id → slot
  let stopping = false;
  const start = (slot: number) => {
    const env: Record<string, string> = {
      WORKER_SLOT: String(slot),
      DATABASE_URL: withPool(process.env.DATABASE_URL) ?? '',
      // Only slot 0 runs the loops; 0 switches a loop off.
      ...(slot === 0 ? {} : { CARRIER_SYNC_INTERVAL_MS: '0', WHATSAPP_DISPATCH_INTERVAL_MS: '0', WEEKLY_DUE_INTERVAL_MS: '0' }),
    };
    const w = cluster.fork(env);
    slots.set(w.id, slot);
  };
  for (let i = 0; i < WORKERS; i++) start(i);
  console.log(`[cluster] ${WORKERS} API workers, ${POOL_PER_WORKER} DB connections each`);

  cluster.on('exit', (w, code, signal) => {
    const slot = slots.get(w.id) ?? 0;
    slots.delete(w.id);
    if (stopping) return;
    console.error(`[cluster] worker ${slot} exited (${signal ?? code}) — restarting`);
    // A worker that dies at boot must not spin the CPU.
    setTimeout(() => start(slot), 1000);
  });
  const stop = () => {
    stopping = true;
    for (const w of Object.values(cluster.workers ?? {})) w?.process.kill('SIGTERM');
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
} else {
  await import('./main.js');
}
