const fs = require("fs");

require("child_process").execFileSync(process.execPath, ["--check", "server.js"], { stdio: "inherit" });

const html = fs.readFileSync("index.html", "utf8");
const match = html.match(/<script>([\s\S]*)<\/script>/);

if (!match) {
  throw new Error("index.html script block not found");
}

new Function(match[1]);
console.log("Checks passed");
