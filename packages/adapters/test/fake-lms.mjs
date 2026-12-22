#!/usr/bin/env node
// Stands in for LM Studio's own command line program.
if (process.argv.slice(2).join(' ') !== 'server start --bind 127.0.0.1') process.exit(2)
await fetch(`${process.env.FAKE_LM_STUDIO}/turn-on`)
