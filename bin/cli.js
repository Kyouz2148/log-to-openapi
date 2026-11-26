#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  generateFromCaptureFile,
  parseCaptureFile,
  startProxyRecorder,
  summarizeExchanges,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(path.join(__dirname, "../package.json"), "utf8"));

function printHelp() {
  console.log(`
log-to-openapi v${pkg.version}
Intercepta requisições HTTP de QA ou lê logs (.ndjson / .har) e gera OpenAPI 3.1,
coleção Postman v2.1, requests.http e testes automatizados.

SUBCOMANDOS:
  record    Inicia um proxy HTTP reverso para gravar sua sessão manual de QA
  generate  Converte logs (.ndjson / .har / .json) em OpenAPI e coleções
  inspect   Mostra um resumo dos endpoints e latências encontrados no log

USO:
  log-to-openapi record --target http://localhost:3000 [opções]
  log-to-openapi generate --input ./captures/qa-session.ndjson [opções]
  log-to-openapi inspect --input ./captures/qa-session.ndjson

OPÇÕES (record):
  -t, --target <url>          URL base da API alvo (ex: http://localhost:3000)
  -p, --port <número>         Porta local do proxy (padrão: 4000)
      --host <endereço>       Host bind do proxy (padrão: 127.0.0.1)
  -c, --capture <arquivo>     Arquivo .ndjson de captura (padrão: ./captures/qa-session.ndjson)
      --ignore <prefixos>     Prefixos ignorados separados por vírgula (ex: /health,/metrics)
      --no-auto-generate      Não gera OpenAPI/coleções ao encerrar com Ctrl+C

OPÇÕES (generate / record):
  -i, --input <arquivo>       Arquivo de entrada (.ndjson, .har ou .json)
  -o, --out <pasta>           Pasta de saída dos artefatos (padrão: ./docs-generated)
  -f, --format <lista>        all | openapi,yaml,postman,http,tests (padrão: all)
      --title <título>        Título da API na spec OpenAPI
      --api-version <ver>     Versão da API na spec (padrão: 1.0.0)
      --server <url>          Sobrescreve server URL na spec e coleções
      --dry-run               Simula sem gravar arquivos
      --json                  Exibe resumo estruturado em JSON
  -V, --version               Exibe versão da CLI
  -h, --help                  Exibe esta ajuda

EXEMPLOS:
  log-to-openapi record --target http://localhost:3000 --port 4000
  log-to-openapi generate --input ./captures/qa-session.ndjson --out ./api-docs
  log-to-openapi generate --input ./chrome-export.har --format openapi,postman
  log-to-openapi inspect --input ./captures/qa-session.ndjson
`.trim());
}

async function handleRecord(values) {
  if (!values.target) {
    console.error("Erro: informe --target <url> (ex: --target http://localhost:3000).");
    process.exitCode = 1;
    return;
  }

  const port = Number(values.port || 4000);
  const captureFile = values.capture || "./captures/qa-session.ndjson";
  const ignorePaths = values.ignore
    ? values.ignore
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const recorder = await startProxyRecorder({
    targetUrl: values.target,
    port,
    host: values.host || "127.0.0.1",
    captureFile,
    ignorePaths,
    onCapture: (record, count) => {
      console.log(
        `[${count}] ${record.method} ${record.path} -> ${record.response.status} (${record.durationMs}ms)`,
      );
    },
  });

  console.log(`✔ Proxy QA ativo em ${recorder.listenUrl} -> encaminhando para ${recorder.targetUrl}`);
  console.log(`  • Gravando logs em: ${recorder.captureFile}`);
  console.log("  • Aponte seu navegador, Postman ou app para o proxy acima.");
  console.log("  • Pressione Ctrl+C quando terminar os testes de QA para gerar OpenAPI + coleções.\n");

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("\nEncerrando proxy...");
    await recorder.close();

    if (!values["no-auto-generate"] && recorder.getCapturedCount() > 0) {
      const formats = values.format
        ? values.format.split(",").map((s) => s.trim()).filter(Boolean)
        : ["all"];

      const generated = await generateFromCaptureFile(recorder.captureFile, {
        outDir: values.out || "./docs-generated",
        formats,
        title: values.title,
        version: values["api-version"],
        serverUrl: values.server || recorder.targetUrl,
      });

      console.log(`\n✔ ${generated.summary.uniqueEndpoints} endpoint(s) documentados em ${generated.outDir}:`);
      for (const file of generated.writtenFiles) {
        console.log(`  • ${file}`);
      }
    } else if (recorder.getCapturedCount() === 0) {
      console.log("Nenhuma requisição foi capturada.");
    }
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function handleGenerate(values) {
  const input = values.input || values.capture;
  if (!input) {
    console.error("Erro: informe --input <arquivo.ndjson|arquivo.har>.");
    process.exitCode = 1;
    return;
  }

  const formats = values.format
    ? values.format.split(",").map((s) => s.trim()).filter(Boolean)
    : ["all"];

  const result = await generateFromCaptureFile(input, {
    outDir: values.out || "./docs-generated",
    formats,
    title: values.title,
    version: values["api-version"],
    serverUrl: values.server,
    dryRun: values["dry-run"],
  });

  if (values.json) {
    console.log(
      JSON.stringify(
        {
          summary: result.summary,
          writtenFiles: result.writtenFiles,
          openApiSpec: result.openApiSpec,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(
    `✔ Analisadas ${result.summary.totalRequests} requisições (${result.summary.uniqueEndpoints} endpoints únicos)`,
  );
  if (values["dry-run"]) {
    console.log("\n--- Preview OpenAPI (YAML) ---\n");
    console.log(result.yamlContent.trimEnd());
    return;
  }

  for (const file of result.writtenFiles) {
    console.log(`  • Gerado: ${file}`);
  }
}

async function handleInspect(values) {
  const input = values.input || values.capture;
  if (!input) {
    console.error("Erro: informe --input <arquivo.ndjson|arquivo.har>.");
    process.exitCode = 1;
    return;
  }

  const exchanges = await parseCaptureFile(path.resolve(input));
  const summary = summarizeExchanges(exchanges);

  if (values.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  console.log(`Requisições: ${summary.totalRequests} | Endpoints únicos: ${summary.uniqueEndpoints}`);
  console.log(`Servidores: ${summary.servers.join(", ") || "não identificado"}`);
  console.log(`Autenticação detectada: ${summary.securitySchemes.join(", ") || "nenhuma"}\n`);

  for (const ep of summary.endpoints) {
    console.log(
      `${ep.method.padEnd(7)} ${ep.path.padEnd(36)} hits=${String(ep.hits).padEnd(3)} avg=${String(ep.avgDurationMs).padEnd(4)}ms status=[${ep.statuses.join(",")}]`,
    );
  }
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        target: { type: "string", short: "t" },
        port: { type: "string", short: "p", default: "4000" },
        host: { type: "string", default: "127.0.0.1" },
        capture: { type: "string", short: "c", default: "./captures/qa-session.ndjson" },
        ignore: { type: "string" },
        "no-auto-generate": { type: "boolean", default: false },
        input: { type: "string", short: "i" },
        out: { type: "string", short: "o", default: "./docs-generated" },
        format: { type: "string", short: "f", default: "all" },
        title: { type: "string" },
        "api-version": { type: "string", default: "1.0.0" },
        server: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        version: { type: "boolean", short: "V", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    console.error(`Erro nos argumentos: ${err.message}`);
    process.exitCode = 1;
    return;
  }

  const { values, positionals } = parsed;
  const subcommand = positionals[0];

  if (values.help || !subcommand) {
    printHelp();
    return;
  }
  if (values.version) {
    console.log(pkg.version);
    return;
  }

  try {
    if (subcommand === "record") {
      await handleRecord(values);
    } else if (subcommand === "generate") {
      await handleGenerate(values);
    } else if (subcommand === "inspect") {
      await handleInspect(values);
    } else {
      console.error(`Subcomando desconhecido "${subcommand}". Use: record, generate ou inspect.`);
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(`Erro: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

await main();
