#!/usr/bin/env node
import { runCli } from "./cli-types.js";

process.exitCode = runCli(process.argv.slice(2));
