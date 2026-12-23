import { File, FileCode2 } from 'lucide-react';
import { detectCodeSpaceLanguage } from '@/lib/code-space/core';

export function fileIcon(path: string) {
  const language = detectCodeSpaceLanguage(path);
  if (language === 'typescript' || language === 'javascript') return <FileCode2 size={14} className="text-accent" />;
  if (language === 'css' || language === 'scss') return <FileCode2 size={14} className="text-danger" />;
  if (language === 'markdown') return <FileCode2 size={14} className="text-accent" />;
  if (language === 'json') return <FileCode2 size={14} className="text-warn" />;
  return <File size={14} className="text-ink-400" />;
}
