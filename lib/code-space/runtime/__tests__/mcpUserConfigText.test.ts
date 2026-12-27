import { describe, expect, it } from 'vitest';
import { substituteUserConfig } from '../mcp/plugins';

// I: ${user_config.KEY} in a plugin's text. A secret value never lands in text the model reads; a hook gets it from the environment.

const values = { folder: 'notes', token: 'sk-SECRET-VALUE' };
const secret = new Set(['token']);

describe('plugin settings in text', () => {
  it('a plain setting is put in place', () => {
    expect(substituteUserConfig('Use ${user_config.folder}.', values, secret, 'model')).toBe('Use notes.');
  });

  it('a secret setting is never put in text the model reads', () => {
    const out = substituteUserConfig('Key: ${user_config.token}', values, secret, 'model');
    expect(out).not.toContain('sk-SECRET-VALUE');
    expect(out).toContain('a secret setting');
  });

  it('a hook reads a secret setting from its environment, never from the command text', () => {
    const out = substituteUserConfig('curl -H "$X" ${user_config.token}', values, secret, 'hook');
    expect(out).not.toContain('sk-SECRET-VALUE');
    expect(out).toContain('"$CLAUDE_PLUGIN_OPTION_TOKEN"');
  });

  it('a plain setting cannot become shell syntax in a hook, nor break out of a server\'s JSON', async () => {
    const odd = { folder: 'a"; touch pwned; echo "b' };
    const command = substituteUserConfig('printf %s ${user_config.folder}', odd, new Set(), 'hook');
    const { execFileSync } = await import('node:child_process');
    expect(execFileSync('/bin/sh', ['-c', command], { env: { CLAUDE_PLUGIN_OPTION_FOLDER: odd.folder } as never, encoding: 'utf8' })).toBe(odd.folder);
    expect(JSON.parse(substituteUserConfig('{"args":["${user_config.folder}"]}', odd, new Set(), 'server'))).toEqual({ args: [odd.folder] });
  });

  it('a setting that is not set is left empty, never printed as its name', () => {
    expect(substituteUserConfig('${user_config.folder}/x', {}, new Set(), 'model')).toBe('/x');
  });

  it('a server file cannot take a secret value: the reference is removed and reported', () => {
    const out = substituteUserConfig('{"args":["${user_config.token}"]}', values, secret, 'server');
    expect(out).not.toContain('sk-SECRET-VALUE');
    expect(out).toContain('""');
  });
});
