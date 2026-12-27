// Deletes prescription photos older than 24 hours from private storage (the database column is cleared by mediship_sweep()).
// Schedule it hourly (Supabase Dashboard > Edge Functions > Schedule) and set CRON_SECRET so only the scheduler can call it.
// Logic lives in ../_shared/sweep.ts so it can be tested without Deno.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { sweepRx } from '../_shared/sweep.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const bucket = admin.storage.from('rx-images');

Deno.serve((req) => sweepRx(req, {
  secret: Deno.env.get('CRON_SECRET'),
  store: {
    sweep: async () => (await admin.rpc('mediship_sweep')).error,
    listFolders: async (offset, limit) => { const { data, error } = await bucket.list('', { limit, offset }); if (error) throw error; return data ?? []; },
    listFiles: async (folder, offset, limit) => { const { data, error } = await bucket.list(folder, { limit, offset }); if (error) throw error; return data ?? []; },
    remove: async (paths) => { const { error } = await bucket.remove(paths); if (error) throw error; },
  },
}));
