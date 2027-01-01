/**
 * `codoptic completion zsh|bash|fish`: a shell script that completes the command names, the options and, for the run
 * commands, the run ids from the board. Print it once into the shell's completion folder, or source it from the profile.
 */
export const COMPLETION_SHELLS = ['zsh', 'bash', 'fish'] as const;
export type CompletionShell = (typeof COMPLETION_SHELLS)[number];

const COMMANDS = ['exec', 'sessions', 'rewind', 'mcp', 'runs', 'follow', 'send', 'answer', 'stop', 'approve', 'decline', 'completion', 'doctor', 'usage', 'export', 'acp'];
const OPTIONS = ['--json', '--yes', '--now', '--for-run', '--reason', '--base-url', '--allow-remote', '--cwd', '--help'];

/** Short run ids for completion, one per line. A failed lookup completes nothing, so the shell stays quiet. */
const RUN_IDS_COMMAND = 'codoptic runs --ids 2>/dev/null';

export function completionScript(shell: CompletionShell): string {
  const commands = COMMANDS.join(' ');
  const options = OPTIONS.join(' ');
  if (shell === 'zsh') {
    return `#compdef codoptic
# codoptic completion for zsh: eval "$(codoptic completion zsh)" or save it as _codoptic on your fpath.
_codoptic() {
  local -a commands
  commands=(${COMMANDS.map((command) => `'${command}'`).join(' ')})
  if (( CURRENT == 2 )); then
    _describe 'command' commands
    return
  fi
  case $words[2] in
    follow|send|answer|stop|approve|decline)
      if (( CURRENT == 3 )); then
        local -a ids
        ids=(\${(f)"$(${RUN_IDS_COMMAND})"})
        _describe 'run' ids
        return
      fi ;;
  esac
  _arguments '*:option:(${options})'
}
compdef _codoptic codoptic
`;
  }
  if (shell === 'bash') {
    return `# codoptic completion for bash: eval "$(codoptic completion bash)" in your profile.
_codoptic_complete() {
  local cur="\${COMP_WORDS[COMP_CWORD]}" cmd="\${COMP_WORDS[1]}"
  if (( COMP_CWORD == 1 )); then
    COMPREPLY=( $(compgen -W "${commands}" -- "$cur") )
    return
  fi
  case "$cmd" in
    follow|send|answer|stop|approve|decline)
      if (( COMP_CWORD == 2 )) && [[ "$cur" != -* ]]; then
        COMPREPLY=( $(compgen -W "$(${RUN_IDS_COMMAND} 2>/dev/null)" -- "$cur") )
        return
      fi ;;
  esac
  COMPREPLY=( $(compgen -W "${options}" -- "$cur") )
}
complete -F _codoptic_complete codoptic
`;
  }
  return `# codoptic completion for fish: codoptic completion fish | source, or save it under ~/.config/fish/completions/.
complete -c codoptic -f
${COMMANDS.map((command) => `complete -c codoptic -n "__fish_use_subcommand" -a ${command}`).join('\n')}
${OPTIONS.map((option) => `complete -c codoptic -l ${option.slice(2)}`).join('\n')}
complete -c codoptic -n "__fish_seen_subcommand_from follow send answer stop approve decline" -a "(${RUN_IDS_COMMAND} 2>/dev/null)"
`;
}
