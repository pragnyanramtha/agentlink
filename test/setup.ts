// Daemons started in-process must never drive the real agent CLIs installed on this machine.
process.env.AGENTLINK_CODEX_BIN ??= "/bin/false";
process.env.AGENTLINK_TMUX_BIN ??= "/bin/false";
