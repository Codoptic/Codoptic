import { File, FileCode2 } from 'lucide-react';
import { detectCodeSpaceLanguage } from '@/lib/code-space/core';

export function fileIcon(path: string) {
  const language = detectCodeSpaceLanguage(path);
  if (language === 'typescript' || language === 'javascript') return <FileCode2 size={14} className="text-blue-300" />;
  if (language === 'css' || language === 'scss') return <FileCode2 size={14} className="text-pink-300" />;
  if (language === 'markdown') return <FileCode2 size={14} className="text-sky-300" />;
  if (language === 'json') return <FileCode2 size={14} className="text-yellow-300" />;
  return <File size={14} className="text-ink-400" />;
}
