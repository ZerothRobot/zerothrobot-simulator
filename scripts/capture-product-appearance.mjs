// Compatibility entry point. New automation should use npm run test:browser.
import { main } from "./verify-browser.mjs";

await main();
