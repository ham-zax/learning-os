import type { Command } from "commander";
import { inspectDoctor } from "./doctor.js";
import { inspectSetup, SetupError } from "./setup.js";

export function registerOperatorCommands(program: Command, fallbackKnowledgeRoot?: () => string): void {
  const global = () => program.opts<{ dataDir?: string; reposConfig?: string; profile?: string }>();

  program.command("setup")
    .description("Inspect MCP setup and install explicitly selected configuration")
    .option("--dry-run", "Show planned changes without writing")
    .option("--confirm", "Apply changes to the explicit destinations")
    .option("--client-config <file>", "Claude Desktop JSON config file to merge")
    .option("--skill-destination <directory>", "Full destination directory for learning-os-teacher")
    .action((opts: { confirm?: boolean; dryRun?: boolean; clientConfig?: string; skillDestination?: string }) => {
      try {
        const { dataDir, reposConfig } = global();
        const result = inspectSetup({ ...opts, dataDir, reposConfigPath: reposConfig });
        console.log(`Setup mode: ${result.mode}`);
        console.log(`Package: learning-os ${result.installation.version} at ${JSON.stringify(result.installation.packageRoot)}`);
        console.log(`CLI entry: ${JSON.stringify(result.installation.executable)}`);
        console.log(`Learner store: ${JSON.stringify(result.runtime.dataDir)} (${result.runtime.dataDirSource})`);
        console.log(`Repository configuration: ${JSON.stringify(result.repositories.path)} (${result.repositories.source})`);
        if (!result.repositories.configured) console.log("  Register repositories there, then use --repos-config <file> when configuring MCP.");
        console.log("Claude Desktop stdio configuration:");
        console.log(JSON.stringify(result.stdio, null, 2));
        console.log("Authenticated Streamable HTTP example:");
        console.log(`  Start ${result.http.command} with LEARNING_OS_MCP_BEARER_TOKEN set in its environment.`);
        console.log(`  POST ${result.http.url} with ${result.http.authorization}.`);
        console.log("  Send JSON-RPC with Content-Type: application/json and Accept: application/json, text/event-stream.");
        if (result.clientConfig) console.log(`Client config: ${result.clientConfig.state} at ${JSON.stringify(result.clientConfig.path)}`);
        if (result.teacherSkill) console.log(`Teacher skill: ${result.teacherSkill.state} at ${JSON.stringify(result.teacherSkill.path)}`);
      } catch (error) {
        console.error(error instanceof SetupError ? error.message : "Learning OS could not inspect or apply setup.");
        process.exitCode = 1;
      }
    });

  program.command("doctor")
    .description("Check the installation and learner store without changing them")
    .option("--json", "Emit machine-readable JSON")
    .option("--mcp", "Check stdio MCP discovery with an isolated temporary store")
    .action(async (opts: { json?: boolean; mcp?: boolean }) => {
      const { dataDir, reposConfig, profile } = global();
      const result = await inspectDoctor({ dataDir, reposConfigPath: reposConfig, profile, mcp: opts.mcp, fallbackKnowledgeRoot: fallbackKnowledgeRoot?.() });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(`Learning OS doctor: ${result.state}`);
        for (const check of result.checks) {
          const details = check.details ? ` ${JSON.stringify(check.details)}` : "";
          console.log(`  [${check.state}] ${check.id}: ${check.message}${details}`);
        }
      }
      process.exitCode = result.exitCode;
    });
}
