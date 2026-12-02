#!/usr/bin/env node
import { main } from "../lib/gosolid.js";

process.exitCode = main(process.argv.slice(2));
