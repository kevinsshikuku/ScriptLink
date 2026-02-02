import { createServer } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import fs from "node:fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const start = async () => {
  const server = await createServer({
    configFile: path.resolve(__dirname, "../vite.config.js"),
    server: {
      port: 5200,
      strictPort: false
    }
  });

  await server.listen();
  const address = server.httpServer?.address();
  const port = typeof address === "object" && address ? address.port : 5173;
  const devUrl = `http://localhost:${port}`;

  console.log(`Vite running at ${devUrl}`);

  const electronBinary = process.platform === "win32" ? "electron.cmd" : "electron";
  const electronPath = path.resolve(
    __dirname,
    "../node_modules/.bin",
    electronBinary
  );

  const command = fs.existsSync(electronPath) ? electronPath : "electron";

  const child = spawn(command, ["."], {
    stdio: "inherit",
    env: {
      ...process.env,
      VITE_DEV_SERVER_URL: devUrl
    }
  });

  child.on("error", (error) => {
    console.error("Failed to start Electron:", error);
  });

  const shutdown = async (code = 0) => {
    try {
      await server.close();
    } catch {
      // Ignore server shutdown errors.
    }
    process.exit(code);
  };

  child.on("exit", (code) => {
    shutdown(code ?? 0);
  });

  process.on("SIGINT", async () => {
    child.kill();
    await shutdown(0);
  });
};

start().catch((error) => {
  console.error("Failed to start dev server", error);
  process.exit(1);
});
