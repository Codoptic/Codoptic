/**
 * Live run of the agentic diagram generator on a folder.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/live/diagram-agent.ts <folder> [kind] [out.codoptic]
 *
 * Uses FREE_ROUTER_MODEL (default fr-code) through Codoptic's provider chain. Prints each step and the final check.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { runDiagramAgent, type DiagramKind } from '@/lib/agent/diagram/diagramAgent';
import { firstPoolKey } from '@/lib/agent/providers/keyPool';
import { checkDiagramDsl, formatDiagramCheck } from '@/lib/dsl/check';

async function main(): Promise<void> {
  const root = path.resolve(process.argv[2] ?? '.');
  const kind = (process.argv[3] ?? 'architecture') as DiagramKind;
  const out = process.argv[4];
  const started = Date.now();
  const { dsl } = await runDiagramAgent(
    { root, projectName: path.basename(root), kind, session: { id: 'freerouter', model: process.env.FREE_ROUTER_MODEL || 'fr-code', apiKey: firstPoolKey('freerouter') } },
    (event) => {
      const t = ((Date.now() - started) / 1000).toFixed(0).padStart(4);
      if (event.type === 'result') return;
      console.log(`${t}s ${JSON.stringify(event).slice(0, 200)}`);
    },
  );
  if (!dsl) {
    process.exitCode = 1;
    return;
  }
  console.log(formatDiagramCheck(checkDiagramDsl(dsl)));
  if (out) writeFileSync(out, dsl);
  else console.log(dsl);
}

void main();
