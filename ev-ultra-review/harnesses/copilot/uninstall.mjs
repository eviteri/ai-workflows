import { main } from "../../dist/copilotInstaller.js"

await main(["--uninstall", ...process.argv.slice(2).filter((arg) => arg !== "--uninstall")])
