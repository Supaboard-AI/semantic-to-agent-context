import { parseArgs } from "node:util";
import { build } from "./commands/build.ts";
import { load } from "./commands/load.ts";
import { ConfigError } from "./config.ts";
import { EXIT, type Io, TOOL_NAME, TOOL_VERSION } from "./runtime.ts";

export { EXIT, type Io, TOOL_NAME, TOOL_VERSION };

const HELP = `${TOOL_NAME} ${TOOL_VERSION}: turn BI semantic layers into context for AI agents

Usage:
  ${TOOL_NAME} build [--config <file>] [--out <dir>] [--verbose]   Extract sources and write the context tree
  ${TOOL_NAME} load  [--config <file>] [--dry-run]     Load a built context into Supaboard (not implemented yet)

Options:
  -c, --config <file>  Config file (default: s2ac.config.yaml|yml|json in the current directory)
  -o, --out <dir>      Output directory, overriding output.dir from the config
      --verbose        Also log every HTTP request (method, URL without query, status, time)
      --dry-run        Show what load would change without writing
  -h, --help           Show this help
  -v, --version        Show the version
`;

/** Runs the CLI and returns the process exit code. Never calls process.exit, so it is testable. */
export async function run(argv: string[], io: Io): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    io.err(`${errorMessage(error)}\n\n${HELP}`);
    return EXIT.usage;
  }
  const { values, positionals } = parsed;

  if (values.version) {
    io.out(TOOL_VERSION);
    return EXIT.ok;
  }
  const [command, ...rest] = positionals;
  if (values.help || command === undefined || command === "help") {
    io.out(HELP);
    return command === undefined && !values.help ? EXIT.usage : EXIT.ok;
  }
  if (rest.length > 0) {
    io.err(`unexpected argument: ${rest[0]}\n\n${HELP}`);
    return EXIT.usage;
  }

  try {
    switch (command) {
      case "build":
        return await build(
          { config: values.config, out: values.out, verbose: values.verbose ?? false },
          io,
        );
      case "load":
        return await load({ config: values.config, dryRun: values["dry-run"] ?? false }, io);
      default:
        io.err(`unknown command: ${command}\n\n${HELP}`);
        return EXIT.usage;
    }
  } catch (error) {
    io.err(error instanceof ConfigError ? error.message : `error: ${errorMessage(error)}`);
    return EXIT.failure;
  }
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      config: { type: "string", short: "c" },
      out: { type: "string", short: "o" },
      "dry-run": { type: "boolean" },
      verbose: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
