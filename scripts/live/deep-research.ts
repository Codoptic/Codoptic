/** One real deep research run, with its timings and how each claim was judged. Run: npx tsx --env-file=.env.local scripts/live/deep-research.ts "question" [model] */
import { liveSearchAndRead, modelFromSession } from '@/lib/research/model';
import { startResearch } from '@/lib/research/runs';
import { sessionFromBody } from '@/lib/research/session';

async function main() {
  const [question, model] = process.argv.slice(2);
  if (!question) throw new Error('Give a question.');
  const session = await sessionFromBody({ model });
  if (!session.ok) throw new Error(session.error);
  const from = Date.now();
  const say = (text: string) => console.log(`${((Date.now() - from) / 1000).toFixed(0)}s ${text}`);
  const ask = modelFromSession(session.session);
  const spent: Record<string, number[]> = {};
  const handle = startResearch({ question, web: true, localDocs: [], emit: say, deps: { ...liveSearchAndRead(), model: async (label, system, user, signal) => {
    const began = Date.now();
    try { return await ask(label, system, user, signal); } finally { (spent[label] ??= []).push(Date.now() - began); }
  } } });
  const record = await handle.done;
  console.log(`\n${record.status} ${record.error ?? ''}\n${JSON.stringify(record.timings)}\n${JSON.stringify(record.check)}`);
  for (const [label, times] of Object.entries(spent)) console.log(`${label}: ${times.length} calls, ${Math.round(times.reduce((a, b) => a + b, 0) / times.length / 100) / 10} s each`);
  for (const claim of record.claims.filter((item) => item.status !== 'supported')) console.log(`[${claim.status}] ${claim.text.slice(0, 200)} | ${claim.note ?? ''}`);
  console.log(`\n${record.markdown}`);
}
void main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
