// `npm start`: the API server and the page, together. `npm run start:fake` swaps Mainnet for the
// scripted fake of test/. Stop both with Ctrl+C.
import { spawn } from "node:child_process";

const fake = process.argv.includes("--fake");
const node = process.execPath;
const children = [
  spawn(node, fake ? ["test/fake-main.ts"] : ["--env-file-if-exists=.env", "server/main.ts"], { stdio: "inherit" }),
  // The page reads PORT from the same .env, to forward /api to the right place. Only fake mode
  // forwards /fake-privy (vite.config.ts).
  spawn(node, ["--env-file-if-exists=.env", "node_modules/vite/bin/vite.js"], { stdio: "inherit", env: { ...process.env, ...(fake && { FAKE_MODE: "1" }) } }),
];
const stopAll = () => children.forEach((child) => child.kill("SIGTERM"));
// One stops (a configuration error, a busy port): stop the other, and report the failure.
for (const child of children) {
  child.on("exit", (code) => {
    stopAll();
    process.exitCode ||= code ?? 0;
  });
}
process.on("SIGINT", stopAll);
process.on("SIGTERM", stopAll);
