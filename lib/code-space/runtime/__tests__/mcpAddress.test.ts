import { describe, expect, it } from 'vitest';
import { readWhere } from '@/lib/plugins/readWhere';
import { addAction, addProblem } from '../../../../components/plugins/AddByAddress';

// Round six W6.4 (audit A3 F2, disproof D3 F2). A host pasted without https:// was sent down the command path and answered "a path must
// be absolute". A host is now an address with https:// in front; a mistyped scheme is named in words; a program is still a command.

describe('the add-by-address box', () => {
  it.each([
    ['https://mcp.notion.com/mcp', 'address', 'https://mcp.notion.com/mcp'],
    ['mcp.notion.com/mcp', 'address', 'https://mcp.notion.com/mcp'],
    ['mcp.example.com', 'address', 'https://mcp.example.com'],
    ['http://localhost:3000/mcp', 'address', 'http://localhost:3000/mcp'],
    ['localhost:3000/mcp', 'address', 'http://localhost:3000/mcp'],
    ['127.0.0.1:3000/mcp', 'address', 'http://127.0.0.1:3000/mcp'],
    ['192.168.1.5:8000/mcp', 'address', 'http://192.168.1.5:8000/mcp'],
    ['[::1]:3000', 'address', 'http://[::1]:3000'],
    ['8.8.8.8/mcp', 'address', 'https://8.8.8.8/mcp'],
    ['[2001:db8::1]/mcp', 'address', 'https://[2001:db8::1]/mcp'],
  ])('reads %s as an address', (text, kind, url) => {
    expect(readWhere(text)).toEqual({ kind, url });
    expect(addAction('Notion', text, '')).toMatchObject({ do: 'add', url });
  });

  it.each([
    ['npx -y @example/server', 'npx -y @example/server'],
    ['node', 'node'],
    ['/usr/local/bin/tool', '/usr/local/bin/tool'],
    ['server.js', 'server.js'],
  ])('reads %s as a command', (text, command) => {
    expect(readWhere(text)).toEqual({ kind: 'command', command });
    expect(addAction('Local', text, '')).toMatchObject({ command });
  });

  it('names a mistyped scheme in words and does not send it', () => {
    expect(readWhere('htps://mcp.example.com/mcp')).toEqual({ kind: 'problem', says: 'Start it with https:// (it starts with htps://).' });
    expect(addProblem('htps://mcp.example.com/mcp')).toContain('https://');
    expect(addProblem('https://mcp.example.com/mcp')).toBeNull();
  });
});
