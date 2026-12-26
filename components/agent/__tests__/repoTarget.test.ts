import { describe, expect, it } from 'vitest';
import { repoName, repoTarget, scanKey } from '../repoTarget';

describe('repoTarget', () => {
  it('is ready as soon as a folder or an address is given', () => {
    expect(repoTarget({ sourceType: 'local', repoPath: '', authMode: 'none' }, ' /work/app ')).toBe('/work/app');
    expect(repoTarget({ sourceType: 'github', repoPath: '', authMode: 'none', repoUrl: 'https://github.com/a/b.git' }, '/old/folder')).toBe('https://github.com/a/b.git');
  });
  it('does not fall back to an old folder when GitHub is chosen without an address', () => {
    expect(repoTarget({ sourceType: 'github', repoPath: '/old/folder', authMode: 'none' }, '/old/folder')).toBe('');
  });
  it('treats a scan as the same only when folder, ignores and source match', () => {
    const local = { sourceType: 'local', repoPath: '', authMode: 'none' } as const;
    expect(scanKey('/a', ['dist'], local)).toBe(scanKey('/a', ['dist'], local));
    expect(scanKey('/a', ['dist'], local)).not.toBe(scanKey('/a', [], local));
    expect(scanKey('/a', [], local)).not.toBe(scanKey('/b', [], local));
  });
  it('names the diagram after the repository', () => {
    expect(repoName('https://github.com/a/b.git')).toBe('b');
    expect(repoName('/work/Back~')).toBe('Back');
    expect(repoName('')).toBe('diagram');
  });
});
