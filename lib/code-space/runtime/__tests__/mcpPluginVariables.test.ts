import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pluginVariables, substitutePluginVariables } from '../mcp/plugins';

// M9: a plugin's files may name its own folder, the project folder and a data folder that stays with the plugin. Nothing else is filled.

describe('plugin variables', () => {
  it('fills the three documented variables', () => {
    const vars = pluginVariables('/plugins/docs', '/work/repo', 'docs');
    const out = substitutePluginVariables('${CLAUDE_PLUGIN_ROOT}/bin ${CLAUDE_PROJECT_DIR} ${CLAUDE_PLUGIN_DATA}/cache', vars);
    expect(out).toBe(`/plugins/docs/bin /work/repo ${path.join(os.homedir(), '.codoptic', 'plugin-data', 'docs')}/cache`);
  });

  it('leaves other ${...} text alone', () => {
    const vars = pluginVariables('/p', '/r', 'docs');
    expect(substitutePluginVariables('${HOME} ${user_config.token}', vars)).toBe('${HOME} ${user_config.token}');
  });

  it('keeps the data folder inside Codoptic\'s own folder, even for a name that would walk out', () => {
    const vars = pluginVariables('/p', '/r', '../../etc');
    expect(vars.pluginData).toBe(path.join(os.homedir(), '.codoptic', 'plugin-data', 'invalid-plugin'));
  });
});
