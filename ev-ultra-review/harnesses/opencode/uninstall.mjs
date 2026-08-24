import { main } from "../../dist/opencodeInstaller.js"

await main(["--uninstall", ...process.argv.slice(2).filter((arg) => arg !== "--uninstall")])
