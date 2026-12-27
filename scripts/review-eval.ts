import { runReviewEvalCli } from '@/lib/code-space/eval/cli';

// Thin wrapper: the logic and its tests are in lib/code-space/eval.
async function main(): Promise<void> {
  const result = await runReviewEvalCli(process.argv.slice(2));
  console.log(result.output);
  process.exitCode = result.code;
}

void main();
