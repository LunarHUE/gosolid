#!/usr/bin/env node
import { run } from "../lib/internal.js";

process.exitCode = await run(process.argv.slice(2));
