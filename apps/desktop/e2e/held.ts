// Run by Electron before the app of a test (`-r`): the app starts when the test says so. Playwright
// is on its way in for a moment after Electron starts, and where the app loads a page just then it
// can wait for that page without end. Nor would a test hear of the first window.
import { app } from "electron";

const real = app.whenReady.bind(app);
const said = new Promise<void>((go) => {
  Object.assign(globalThis, { startTheApp: go });
});
app.whenReady = () => said.then(real);
