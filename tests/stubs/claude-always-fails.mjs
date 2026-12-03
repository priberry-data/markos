#!/usr/bin/env node
// The tests' Claude Code (tests/setup-env.ts points MARKOS_CLAUDE_BIN here): it always fails, so no
// test can start the real CLI by accident (round 1 of the 7a review). A test that needs a stand-in
// sets MARKOS_CLAUDE_BIN to tests/stubs/fake-claude.mjs or fake-claude-engineer.mjs itself.
process.stderr.write('MarkOS tests: the real Claude Code never runs in the tests.\n')
process.exit(1)
