import { runCommand } from "./commands.js";

const command = process.argv[2] ?? "help";
const internal = command === "session-activate" || command === "session-refresh";

try {
  const code = await runCommand(process.argv.slice(2));
  process.exitCode = code;
} catch (error) {
  if (internal) {
    // Session hooks must never add output to Claude's context. Fail closed and
    // leave the previous cached headlines in place.
    process.exitCode = 0;
  } else {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`WaitWisdom: ${message.replace(/[\r\n\t]+/g, " ")}`);
    process.exitCode = 1;
  }
}
