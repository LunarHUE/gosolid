#!/usr/bin/env node
import { run } from "../lib/gosolid.js";

process.exitCode = await run(process.argv.slice(2));
