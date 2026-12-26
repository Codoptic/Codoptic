/**
 * Adds the skills of a folder to the person's own Codoptic as one pack:
 *   npx tsx scripts/skills/add-pack.ts <folder> <pack> --about "<words>" --version <v> [--prefix bmad-] [--leave a,b]
 */
import { addSkillFolder } from '../../lib/code-space/runtime/claudeSkills';

const [dir, name, ...rest] = process.argv.slice(2);
const option = (key: string) => (rest.includes(`--${key}`) ? rest[rest.indexOf(`--${key}`) + 1] ?? '' : '');
if (!dir || !name) {
  console.error('Give a folder and a name for the pack.');
  process.exit(2);
}
void addSkillFolder({ dir, name, description: option('about'), version: option('version'), prefix: option('prefix'), leave: option('leave').split(',').filter(Boolean) }).then((done) => {
  console.log(done.ok ? `Added ${done.name}.` : done.reason);
  process.exit(done.ok ? 0 : 1);
});
